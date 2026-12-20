import test from 'node:test'
import assert from 'node:assert/strict'
import { Inbox } from '../src/inbox.mjs'
import {
  manifests,
  checkCompatibility,
  PENGUIN_IM_CONSUMER,
  PENGUIN_IM_RICH_CONSUMER,
  BOARD_AUDIT_CONSUMER,
} from '../src/runtime.mjs'

// Formally encodes ALL 6 scenarios from World-架构参考/probe.mjs
const group = {
  platform: 'discord',
  bot: 'demo',
  kind: 'group',
  peer: 'project',
  topic: null,
}
const thread = { ...group, segments: ['thread', '42'] }
const board = { ...group, platform: 'boardcli', kind: 'board' }

const plainMsg = {
  messageId: 'm1',
  sender: 'alice',
  self: false,
  mentioned: true,
  text: 'hello',
}
const richPartsMsg = {
  ...plainMsg,
  parts: [
    { type: 'mention', target: 'bob' },
    { type: 'text', text: 'hello' },
  ],
}
const clickInteraction = {
  type: 'interaction.created',
  sender: 'alice',
  action: 'button.confirm',
  interactionId: 'c1',
}

const SIX_PROBE_SCENARIOS = [
  {
    name: '1. 普通群消息',
    platform: manifests.discord,
    channel: group,
    input: plainMsg,
    spec: {
      kind: 'group',
      segments: null,
      eventType: 'message.created',
      version: 1,
      fields: ['text', 'mentioned', 'sender'],
    },
    expected: {
      legacy: { status: 'compatible', code: 'ok' },
      rich: { status: 'compatible', code: 'ok' },
      boardAudit: { status: 'incompatible', code: 'invalid_kind' },
    },
  },
  {
    name: '2. 话题消息',
    platform: manifests.discord,
    channel: thread,
    input: plainMsg,
    spec: {
      kind: 'group',
      segments: ['thread', '42'],
      eventType: 'message.created',
      version: 2,
      fields: ['text', 'mentioned', 'sender'],
    },
    expected: {
      legacy: { status: 'compatible', code: 'ok' },
      rich: { status: 'compatible', code: 'ok' },
      boardAudit: { status: 'incompatible', code: 'invalid_kind' },
    },
  },
  {
    name: '3. 带提及的消息链',
    platform: manifests.discord,
    channel: group,
    input: richPartsMsg,
    spec: {
      kind: 'group',
      segments: null,
      eventType: 'message.created',
      version: 1,
      fields: ['text', 'mentioned', 'sender', 'parts'],
    },
    expected: {
      legacy: { status: 'degraded', code: 'parts_dropped' },
      rich: { status: 'compatible', code: 'ok' },
      boardAudit: { status: 'incompatible', code: 'invalid_kind' },
    },
  },
  {
    name: '4. 频道按钮',
    platform: manifests.discord,
    channel: group,
    input: clickInteraction,
    spec: {
      kind: 'group',
      segments: null,
      eventType: 'interaction.created',
      version: 2,
      fields: ['interactionId', 'action', 'sender'],
    },
    expected: {
      legacy: { status: 'incompatible', code: 'unsupported_event' },
      rich: { status: 'compatible', code: 'ok' },
      boardAudit: { status: 'incompatible', code: 'invalid_kind' },
    },
  },
  {
    name: '5. 话题按钮',
    platform: manifests.discord,
    channel: thread,
    input: clickInteraction,
    spec: {
      kind: 'group',
      segments: ['thread', '42'],
      eventType: 'interaction.created',
      version: 2,
      fields: ['interactionId', 'action', 'sender'],
    },
    expected: {
      legacy: { status: 'incompatible', code: 'unsupported_event' },
      rich: { status: 'compatible', code: 'ok' },
      boardAudit: { status: 'incompatible', code: 'invalid_kind' },
    },
  },
  {
    name: '6. 看板消息',
    platform: manifests.board,
    channel: board,
    input: plainMsg,
    spec: {
      kind: 'board',
      segments: null,
      eventType: 'message.created',
      version: 2,
      fields: ['text', 'mentioned', 'sender'],
    },
    expected: {
      legacy: { status: 'incompatible', code: 'invalid_kind' },
      rich: { status: 'incompatible', code: 'invalid_kind' },
      boardAudit: { status: 'compatible', code: 'ok' },
    },
  },
]

test('all 6 probe.mjs scenarios queue in Inbox and match compatibility matrix across legacy IM, rich IM, and board-audit consumers', () => {
  for (const s of SIX_PROBE_SCENARIOS) {
    // Confirm World Inbox accepts and produces the exact expected event type & version
    const inbox = new Inbox()
    const match =
      s.input.type === 'interaction.created' ? 'interaction' : 'message'
    inbox.subscribe({
      subscription: 'sample',
      consumer: 'penguin',
      channel: s.channel,
      match,
    })
    const received = inbox.receive({ ...s.input, channel: s.channel }, 'all')
    assert.equal(received.status, 'queued', s.name)
    const packet = inbox.pull('sample', 'penguin')
    assert.equal(packet.event.type, s.spec.eventType, s.name)
    assert.equal(packet.event.version, s.spec.version, s.name)

    // 1) Legacy text-only IM consumer
    const legacyRes = checkCompatibility(s.platform, PENGUIN_IM_CONSUMER, s.spec)
    assert.equal(legacyRes.status, s.expected.legacy.status, `${s.name} (legacy)`)
    assert.equal(legacyRes.code, s.expected.legacy.code, `${s.name} (legacy)`)
    assert.ok(legacyRes.reason.length > 0)
    if (legacyRes.status === 'degraded') {
      assert.ok(legacyRes.warnings.length > 0)
      assert.match(legacyRes.reason, /parts/)
    }

    // 2) Rich IM consumer (supports parts + interactions)
    const richRes = checkCompatibility(
      s.platform,
      PENGUIN_IM_RICH_CONSUMER,
      s.spec,
    )
    assert.equal(richRes.status, s.expected.rich.status, `${s.name} (rich)`)
    assert.equal(richRes.code, s.expected.rich.code, `${s.name} (rich)`)

    // 3) Board audit consumer
    const boardRes = checkCompatibility(s.platform, BOARD_AUDIT_CONSUMER, s.spec)
    assert.equal(
      boardRes.status,
      s.expected.boardAudit.status,
      `${s.name} (board-audit)`,
    )
    assert.equal(
      boardRes.code,
      s.expected.boardAudit.code,
      `${s.name} (board-audit)`,
    )
  }
})

test('binding rules requiring parts fail closed on legacy IM consumer and succeed on rich IM consumer', () => {
  const spec = {
    kind: 'group',
    segments: null,
    eventType: 'message.created',
    version: 1,
    fields: ['text', 'mentioned', 'sender', 'parts'],
    requiredFields: ['parts'],
  }
  const legacy = checkCompatibility('discord', 'penguin-im', spec)
  assert.equal(legacy.status, 'incompatible')
  assert.equal(legacy.code, 'missing_required_field')
  assert.deepEqual(legacy.missingFields, ['parts'])
  assert.match(legacy.reason, /parts/)

  const rich = checkCompatibility('discord', 'penguin-im-rich', spec)
  assert.equal(rich.status, 'compatible')
  assert.equal(rich.code, 'ok')
  assert.deepEqual(rich.missingFields, [])
})

test('platform-side limits catch read-only write requests, unsupported events, and unsupported segments', () => {
  // Read-only board rejects reply/send actions even for board-audit consumer
  const boardWrite = checkCompatibility(manifests.board, BOARD_AUDIT_CONSUMER, {
    kind: 'board',
    eventType: 'message.created',
    version: 2,
    actions: ['reply'],
  })
  assert.equal(boardWrite.status, 'incompatible')
  assert.equal(boardWrite.code, 'platform_read_only')
  assert.match(boardWrite.reason, /只读/)

  // QQ does not emit interaction.created or support thread segments
  const qqIx = checkCompatibility(manifests.qq, PENGUIN_IM_RICH_CONSUMER, {
    kind: 'group',
    eventType: 'interaction.created',
    version: 2,
  })
  assert.equal(qqIx.status, 'incompatible')
  assert.equal(qqIx.code, 'platform_unsupported_event')

  const qqThread = checkCompatibility(manifests.qq, PENGUIN_IM_CONSUMER, {
    kind: 'group',
    segments: ['thread', '42'],
    eventType: 'message.created',
    version: 2,
  })
  assert.equal(qqThread.status, 'incompatible')
  assert.equal(qqThread.code, 'platform_unsupported_segments')

  // Telegram private topic is compatible with both IM consumers
  const tgPrivateTopic = checkCompatibility(
    manifests.telegram,
    PENGUIN_IM_CONSUMER,
    {
      kind: 'private',
      segments: ['topic', '99'],
      eventType: 'message.created',
      version: 2,
    },
  )
  assert.equal(tgPrivateTopic.status, 'compatible')
  assert.equal(tgPrivateTopic.code, 'ok')
})
