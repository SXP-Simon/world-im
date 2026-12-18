import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Inbox } from '../src/inbox.mjs'
import { channelKey } from '../src/event.mjs'
import {
  explainRouting,
  manifests,
  PENGUIN_IM_CONSUMER,
  PENGUIN_IM_RICH_CONSUMER,
  BOARD_AUDIT_CONSUMER,
} from '../src/runtime.mjs'

const execFileAsync = promisify(execFile)
const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))

test('same Discord thread explains plain message, @mention, parts chain, button interaction, and board event with ZERO inbox mutation', () => {
  const threadChannel = {
    platform: 'discord',
    bot: 'dc_demo',
    kind: 'group',
    peer: 'project',
    topic: null,
    segments: ['thread', '42'],
  }
  const threadScopeKey = channelKey(threadChannel)
  const scope = {
    on: 'dc1/project/thread/42',
    key: threadScopeKey,
    kind: 'group',
    segments: ['thread', '42'],
    receive: 'all',
    actions: ['reply', 'reaction.add'],
  }

  // Live inbox registered for the exact same channel — explain must NEVER enqueue or touch it!
  const inbox = new Inbox()
  inbox.subscribe({
    subscription: 'sub-mention',
    consumer: 'penguin',
    channel: threadChannel,
    match: 'mention',
  })
  inbox.subscribe({
    subscription: 'sub-ix',
    consumer: 'penguin',
    channel: threadChannel,
    match: 'interaction',
  })

  const bindings = [
    {
      bindingName: 'thread-mention-legacy',
      sessionId: 's-mention',
      scopeKey: threadScopeKey,
      match: 'mention',
      consumerManifest: PENGUIN_IM_CONSUMER,
    },
    {
      bindingName: 'thread-all-messages',
      sessionId: 's-all',
      scopeKey: threadScopeKey,
      match: 'message',
      consumerManifest: PENGUIN_IM_CONSUMER,
    },
    {
      bindingName: 'thread-parts-strict-legacy',
      sessionId: 's-parts-legacy',
      scopeKey: threadScopeKey,
      match: 'mention',
      requiredFields: ['parts'],
      consumerManifest: PENGUIN_IM_CONSUMER,
    },
    {
      bindingName: 'thread-rich-handler',
      sessionId: 's-rich',
      scopeKey: threadScopeKey,
      match: 'mention',
      requiredFields: ['parts'],
      consumerManifest: PENGUIN_IM_RICH_CONSUMER,
    },
    {
      bindingName: 'thread-button-legacy',
      sessionId: 's-btn-legacy',
      scopeKey: threadScopeKey,
      match: 'interaction',
      consumerManifest: PENGUIN_IM_CONSUMER,
    },
    {
      bindingName: 'thread-button-rich',
      sessionId: 's-btn-rich',
      scopeKey: threadScopeKey,
      match: 'interaction',
      consumerManifest: PENGUIN_IM_RICH_CONSUMER,
    },
  ]

  // 1) Plain thread message (not mentioned)
  const plainRes = explainRouting({
    scope,
    scopeKey: threadScopeKey,
    platformManifest: manifests.discord,
    bindings,
    permissions: { proactive: 'unknown' },
    event: {
      type: 'message.created',
      version: 2,
      channel: threadChannel,
      messageId: 'm1',
      sender: 'alice',
      self: false,
      mentioned: false,
      text: '同步一下进度',
    },
  })
  assert.equal(plainRes.sideEffects, false)
  assert.equal(plainRes.eventSummary.version, 2)
  assert.equal(
    plainRes.matches.find((m) => m.bindingName === 'thread-mention-legacy')
      .decision,
    'skipped',
  )
  assert.equal(
    plainRes.matches.find((m) => m.bindingName === 'thread-mention-legacy').code,
    'not_mentioned',
  )
  assert.equal(
    plainRes.matches.find((m) => m.bindingName === 'thread-all-messages')
      .decision,
    'matched',
  )
  assert.equal(
    plainRes.actions.find((a) => a.name === 'reply').available,
    false,
  )
  assert.equal(
    plainRes.actions.find((a) => a.name === 'reaction.add').available,
    false,
  )
  assert.equal(plainRes.actions.find((a) => a.name === 'send').available, false)

  // 2) @mention in the same thread
  const mentionRes = explainRouting({
    scope,
    scopeKey: threadScopeKey,
    platformManifest: manifests.discord,
    bindings,
    permissions: { proactive: 'unknown' },
    event: {
      type: 'message.created',
      version: 2,
      channel: threadChannel,
      messageId: 'm2',
      sender: 'alice',
      self: false,
      mentioned: true,
      text: '帮我看下发布单',
    },
  })
  assert.equal(
    mentionRes.matches.find((m) => m.bindingName === 'thread-mention-legacy')
      .decision,
    'matched',
  )
  assert.equal(
    mentionRes.matches.find((m) => m.bindingName === 'thread-button-rich')
      .decision,
    'skipped',
  )
  const replyAction = mentionRes.actions.find((a) => a.name === 'reply')
  assert.equal(replyAction.available, true)
  assert.equal(replyAction.ttlMs, 60000)
  assert.equal(
    mentionRes.actions.find((a) => a.name === 'reaction.add').available,
    true,
  )

  // 3) Message chain with parts in the same thread
  const partsRes = explainRouting({
    scope,
    scopeKey: threadScopeKey,
    platformManifest: manifests.discord,
    bindings,
    event: {
      type: 'message.created',
      version: 2,
      channel: threadChannel,
      messageId: 'm3',
      sender: 'alice',
      self: false,
      mentioned: true,
      text: '@bob hello',
      parts: [
        { type: 'mention', target: 'bob' },
        { type: 'text', text: 'hello' },
      ],
    },
  })
  assert.equal(partsRes.eventSummary.hasParts, true)
  const legacyHit = partsRes.matches.find(
    (m) => m.bindingName === 'thread-mention-legacy',
  )
  assert.equal(legacyHit.decision, 'matched')
  assert.equal(legacyHit.compatibility.status, 'degraded')
  assert.equal(legacyHit.compatibility.code, 'parts_dropped')
  const strictLegacy = partsRes.matches.find(
    (m) => m.bindingName === 'thread-parts-strict-legacy',
  )
  assert.equal(strictLegacy.decision, 'incompatible')
  assert.equal(strictLegacy.code, 'missing_required_field')
  const richHit = partsRes.matches.find(
    (m) => m.bindingName === 'thread-rich-handler',
  )
  assert.equal(richHit.decision, 'matched')
  assert.equal(richHit.compatibility.status, 'compatible')

  // 4) Button click interaction in the same thread
  const clickRes = explainRouting({
    scope,
    scopeKey: threadScopeKey,
    platformManifest: manifests.discord,
    bindings,
    event: {
      type: 'interaction.created',
      version: 2,
      channel: threadChannel,
      interactionId: 'ix_1',
      sender: 'alice',
      action: 'button.confirm',
      value: 'approve',
    },
  })
  assert.equal(clickRes.eventSummary.type, 'interaction.created')
  assert.equal(
    clickRes.matches.find((m) => m.bindingName === 'thread-button-legacy')
      .decision,
    'incompatible',
  )
  assert.equal(
    clickRes.matches.find((m) => m.bindingName === 'thread-button-legacy').code,
    'unsupported_event',
  )
  assert.equal(
    clickRes.matches.find((m) => m.bindingName === 'thread-button-rich')
      .decision,
    'matched',
  )
  assert.equal(
    clickRes.matches.find((m) => m.bindingName === 'thread-mention-legacy')
      .decision,
    'incompatible',
  )
  assert.equal(clickRes.actions.find((a) => a.name === 'reply').available, true)
  assert.equal(
    clickRes.actions.find((a) => a.name === 'discord.defer').available,
    true,
  )
  assert.equal(
    clickRes.actions.find((a) => a.name === 'discord.defer').ttlMs,
    3000,
  )
  assert.equal(
    clickRes.actions.find((a) => a.name === 'reaction.add').available,
    false,
  )

  // 5) Board read-only event
  const boardRes = explainRouting({
    scope: { on: 'board1/sprint', kind: 'board', receive: 'all', actions: [] },
    platformManifest: manifests.board,
    bindings: [
      {
        bindingName: 'im-binding',
        match: 'message',
        consumerManifest: PENGUIN_IM_CONSUMER,
      },
      {
        bindingName: 'audit-binding',
        match: 'message',
        consumerManifest: BOARD_AUDIT_CONSUMER,
      },
    ],
    event: {
      type: 'message.created',
      version: 2,
      channel: {
        platform: 'board',
        bot: 'board1',
        kind: 'board',
        peer: 'sprint',
        topic: null,
      },
      messageId: 'b1',
      sender: 'alice',
      self: false,
      mentioned: false,
      text: 'Card moved',
    },
  })
  assert.equal(
    boardRes.matches.find((m) => m.bindingName === 'im-binding').decision,
    'incompatible',
  )
  assert.equal(
    boardRes.matches.find((m) => m.bindingName === 'im-binding').code,
    'invalid_kind',
  )
  assert.equal(
    boardRes.matches.find((m) => m.bindingName === 'audit-binding').decision,
    'matched',
  )
  assert.equal(boardRes.actions.every((a) => a.available === false), true)

  // ZERO side effects: live inbox has zero pending items!
  assert.deepEqual(inbox.pending('sub-mention', 'penguin'), [])
  assert.deepEqual(inbox.pending('sub-ix', 'penguin'), [])
})

test('world binding explain CLI supports --sample and piped stdin JSON with zero tokens', async () => {
  // 1) --sample interaction --json
  const { stdout } = await execFileAsync(
    process.execPath,
    [cliPath, 'binding', 'explain', '--sample', 'interaction', '--json'],
    { env: {}, windowsHide: true, timeout: 8000 },
  )
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.sideEffects, false)
  assert.equal(parsed.eventSummary.type, 'interaction.created')
  assert.ok(
    parsed.matches.some(
      (m) =>
        m.bindingName === 'legacy-im-binding' && m.decision === 'incompatible',
    ),
  )
  assert.ok(
    parsed.matches.some(
      (m) =>
        m.bindingName === 'rich-approval-binding' && m.decision === 'matched',
    ),
  )

  // 2) Human-readable output
  const human = await execFileAsync(
    process.execPath,
    [cliPath, 'binding', 'explain', '--sample', 'board'],
    { env: {}, windowsHide: true, timeout: 8000 },
  )
  assert.match(human.stdout, /零副作用/)
  assert.match(human.stdout, /board-audit-watcher/)

  // 3) Piped JSON via stdin
  const payload = JSON.stringify({
    platform: 'discord',
    consumer: 'penguin-im',
    scope: { on: 'dc1/team', kind: 'group', receive: 'all', actions: ['reply'] },
    event: {
      type: 'message.created',
      version: 1,
      channel: {
        platform: 'discord',
        bot: 'dc1',
        kind: 'group',
        peer: 'team',
        topic: null,
      },
      messageId: 'm9',
      sender: 'alice',
      self: false,
      mentioned: true,
      text: 'hi',
      parts: [{ type: 'text', text: 'hi' }],
    },
    bindings: [{ bindingName: 'team-hook', match: 'mention' }],
  })
  const child = execFile(
    process.execPath,
    [cliPath, 'binding', 'explain', '--json'],
    { env: {}, windowsHide: true, timeout: 8000 },
  )
  const outPromise = new Promise((resolve, reject) => {
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    child.once('error', reject)
    child.once('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error('exit ' + code)),
    )
  })
  child.stdin.end(payload)
  const stdinParsed = JSON.parse(await outPromise)
  assert.equal(stdinParsed.sideEffects, false)
  assert.equal(stdinParsed.matches[0].decision, 'matched')
  assert.equal(stdinParsed.matches[0].compatibility.code, 'parts_dropped')
})
