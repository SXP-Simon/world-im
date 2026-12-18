import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest } from '../src/event.mjs'
import { cliAdapter, larkCliAdapter } from '../src/cli-adapter.mjs'

const token = 'c'.repeat(32)
const fixturePath = fileURLToPath(
  new URL('../examples/mock-lark-cli.mjs', import.meta.url),
)

const sampleEvents = [
  {
    schema: '2.0',
    header: {
      event_id: 'ev_1',
      event_type: 'im.message.receive_v1',
      app_id: 'cli_app',
      tenant_key: 't_key',
    },
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice' } },
      message: {
        message_id: 'om_100',
        chat_id: 'oc_team',
        thread_id: 'omt_42',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 build status?' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' } }],
      },
    },
  },
  {
    schema: '2.0',
    header: {
      event_id: 'ev_card_1',
      event_type: 'card.action.trigger',
      app_id: 'cli_app',
      tenant_key: 't_key',
    },
    event: {
      operator: { open_id: 'ou_alice' },
      context: {
        open_chat_id: 'oc_team',
        thread_id: 'omt_42',
        open_message_id: 'om_100',
      },
      action: { tag: 'deploy.approve', value: 'staging' },
    },
  },
]

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'world-cli-adapter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('larkCliAdapter maps schema & discovered scopes in ls, consumes NDJSON stream, and executes reply/send/history/extensions', async (t) => {
  const dir = makeTempDir(t)
  const logFile = join(dir, 'calls.ndjson')
  const eventsFile = join(dir, 'events.json')
  writeFileSync(eventsFile, JSON.stringify(sampleEvents))

  const reply = { subscription: 'lark_reply', consumer: 'agent' }
  const react = {
    subscription: 'lark_react',
    consumer: 'op',
    choices: ['THUMBSUP', 'DONE'],
  }

  const adapter = larkCliAdapter(token, {
    appId: 'cli_app',
    tenantKey: 't_key',
    selfOpenId: 'ou_bot',
    alias: 'lark1',
    command: process.execPath,
    baseArgs: [fixturePath],
    env: {
      MOCK_LARK_LOG: logFile,
      MOCK_LARK_EVENTS_FILE: eventsFile,
      MOCK_LARK_STREAM_MODE: 'steady',
    },
    channels: [
      {
        name: 'team',
        chatId: 'oc_team',
        receive: 'all',
        recent: 5,
        send: true,
        history: true,
      },
      {
        name: 'team',
        chatId: 'oc_team',
        threadId: 'omt_42',
        thread: '42',
        receive: 'all',
        recent: 5,
        reply,
        reactions: react,
        interactions: true,
        history: true,
      },
    ],
  })
  t.after(() => adapter.stop())

  // 1) ls exposes schema & actions without leaking raw chatId/appId/tenantKey
  const scope = 'lark1/team/thread/42'
  const row = adapter.call('ls', { on: scope })
  assert.equal(row.cli.adapter, 'lark')
  assert.deepEqual(row.cli.schema.watch, [
    'event',
    'consume',
    '--format',
    'ndjson',
  ])
  assert.deepEqual(row.actions, ['reply', 'reaction.add'])
  assert.doesNotMatch(JSON.stringify(row), /oc_team|omt_42|cli_app|t_key/)

  // 2) discover() invokes CLI and maps discovered scopes cleanly
  const discovered = await adapter.discover()
  assert.equal(discovered.length, 2)
  assert.equal(discovered[0].configured, true)
  assert.equal(discovered[0].on, 'lark1/team')
  assert.equal(discovered[1].configured, false)

  // 3) Subscribe BEFORE starting NDJSON stream
  const msgSub = { ...reply, on: scope, match: 'mention' }
  const reactSub = {
    subscription: react.subscription,
    consumer: react.consumer,
    on: scope,
    match: 'mention',
  }
  const ixSub = {
    subscription: 'lark_ix',
    consumer: 'agent',
    on: scope,
    match: 'interaction',
  }
  adapter.call('subscriptions.create', msgSub)
  adapter.call('subscriptions.create', reactSub)
  adapter.call('subscriptions.create', ixSub)

  const watched = []
  const stopWatch = adapter.runtime.watch(
    { on: scope, match: 'mention' },
    (e) => watched.push(e),
  )

  await adapter.start()
  // Wait for NDJSON frames from child process
  const deadline = Date.now() + 5000
  while (
    (!adapter.call('inbox.pull', msgSub) ||
      !adapter.call('inbox.pull', ixSub)) &&
    Date.now() < deadline
  ) {
    await new Promise((r) => setTimeout(r, 25))
  }
  stopWatch()

  const pkt = adapter.call('inbox.pull', msgSub)
  assert.ok(pkt)
  assert.equal(pkt.event.text, 'build status?')
  assert.equal(watched.length, 1)

  const ixPkt = adapter.call('inbox.pull', ixSub)
  assert.ok(ixPkt)
  assert.equal(ixPkt.event.type, 'interaction.created')
  assert.equal(ixPkt.event.action, 'deploy.approve')
  assert.equal(ixPkt.event.value, 'staging')

  // 4) Execute live reply, native extension reaction.add, proactive send, and platform history
  await adapter.call('reply', {
    ...reply,
    eventId: pkt.event.eventId,
    deliveryId: pkt.deliveryId,
    text: 'All green',
    markdown: true,
  })
  const rPkt = adapter.call('inbox.pull', reactSub)
  await adapter.call('extensions.call', {
    on: scope,
    scopeId: row.key,
    name: 'reaction.add',
    eventId: rPkt.event.eventId,
    deliveryId: rPkt.deliveryId,
    subscription: rPkt.subscription,
    consumer: rPkt.consumer,
    value: 'THUMBSUP',
  })
  const teamRow = adapter.call('ls', { on: 'lark1/team' })
  await adapter.call('send', {
    on: 'lark1/team',
    scopeId: teamRow.key,
    idempotencyKey: digest(['cli-send-1']),
    text: 'Release ready',
  })
  const hist = await adapter.call('ls', {
    on: scope,
    scopeId: row.key,
    messages: true,
    source: 'platform',
    limit: 10,
  })
  assert.deepEqual(
    hist.messages.map((m) => m.text),
    ['first message', 'second message'],
  )

  // Verify mock CLI actually received the exact subcommands
  const calls = readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l).argv)
  assert.ok(calls.some((a) => a[0] === 'im' && a[2] === 'reply'))
  assert.ok(calls.some((a) => a[0] === 'im' && a[1] === 'reactions'))
  assert.ok(calls.some((a) => a[0] === 'im' && a[2] === 'send'))
  assert.ok(calls.some((a) => a[0] === 'im' && a[2] === 'list'))

  await adapter.stop()
  assert.equal(adapter.call('status').streaming, false)
  assert.equal(adapter.call('status').connection, 'idle')
})

test('unexpected CLI stream exit reports stream gap (never silent EOF) and destroys HTTP watch streams', async (t) => {
  const dir = makeTempDir(t)
  const eventsFile = join(dir, 'events.json')
  writeFileSync(eventsFile, JSON.stringify([sampleEvents[0]]))

  const adapter = larkCliAdapter(token, {
    appId: 'cli_app',
    tenantKey: 't_key',
    selfOpenId: 'ou_bot',
    alias: 'larkcrash',
    command: process.execPath,
    baseArgs: [fixturePath],
    env: {
      MOCK_LARK_EVENTS_FILE: eventsFile,
      MOCK_LARK_STREAM_MODE: 'crash',
    },
    channels: [
      {
        name: 'team',
        chatId: 'oc_team',
        threadId: 'omt_42',
        thread: '42',
        receive: 'all',
      },
    ],
  })
  t.after(async () => {
    await adapter.stop()
    adapter.server.close()
    adapter.server.closeAllConnections()
  })

  adapter.server.listen(0, '127.0.0.1')
  await once(adapter.server, 'listening')

  const gapPromise = once(adapter.server, 'gap')
  const watchRes = await fetch(
    'http://127.0.0.1:' + adapter.server.address().port + '/v1',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({
        action: 'watch',
        params: { on: 'larkcrash/team/thread/42', match: 'mention' },
      }),
    },
  )
  assert.equal(watchRes.status, 200)
  await adapter.start()
  await gapPromise

  const status = adapter.call('status')
  assert.equal(status.connection, 'interrupted')
  assert.equal(status.gaps, 1)
  assert.equal(status.lastExit.code, 2)

  // Reading the HTTP watch stream MUST fail or terminate due to gap destruction
  let disconnected = false
  try {
    const reader = watchRes.body.getReader()
    while (true) {
      const { done } = await reader.read()
      if (done) break
    }
    disconnected = true
  } catch {
    disconnected = true
  }
  assert.equal(disconnected, true)
})

test('dry-run and write-confirmation guardrails prevent unconfirmed writes and support non-chat resource scopes', async (t) => {
  const dir = makeTempDir(t)
  const logFile = join(dir, 'calls.ndjson')
  let approved = false
  const confirmCalls = []

  const adapter = cliAdapter(token, {
    platform: 'boardcli',
    botId: 'ws_1',
    alias: 'board1',
    command: process.execPath,
    baseArgs: [fixturePath],
    env: { MOCK_LARK_LOG: logFile },
    onConfirmWrite: async (req) => {
      confirmCalls.push(req)
      return approved
    },
    channels: [
      {
        name: 'sprint',
        peerId: 'board_99',
        kind: 'board',
        send: true,
        confirmWrite: true,
      },
    ],
    buildSendArgs: ({ route, text }) => [
      'im',
      'messages',
      'send',
      '--chat-id',
      route.peerId,
      '--text',
      text,
    ],
  })
  t.after(() => adapter.stop())
  adapter.state('ready')

  const row = adapter.call('ls', { on: 'board1/sprint' })
  assert.equal(row.channel.kind, 'board')
  assert.equal(row.cli.confirmWrite, true)

  // Dry run validates without spawning or asking confirmation
  const plan = adapter.call('send', {
    on: 'board1/sprint',
    scopeId: row.key,
    text: 'Move card 42',
    dryRun: true,
  })
  assert.equal(plan.dryRun, true)
  assert.equal(plan.confirmWriteRequired, true)
  assert.equal(confirmCalls.length, 0)

  // Denied write confirmation fails closed without burning idempotencyKey
  const idemKey = digest(['board-write-1'])
  await assert.rejects(
    adapter.call('send', {
      on: 'board1/sprint',
      scopeId: row.key,
      idempotencyKey: idemKey,
      text: 'Move card 42',
    }),
    /write_confirmation_denied/,
  )
  assert.equal(confirmCalls.length, 1)

  // Approved write succeeds with the same idempotencyKey
  approved = true
  const res = await adapter.call('send', {
    on: 'board1/sprint',
    scopeId: row.key,
    idempotencyKey: idemKey,
    text: 'Move card 42',
  })
  assert.deepEqual(res, { sent: idemKey, scopeId: row.key })
  assert.equal(confirmCalls.length, 2)
})
