import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { digest } from '../src/event.mjs'
import { telegramReceiver } from '../src/telegram-receiver.mjs'
import { hub } from '../src/hub.mjs'

const token = 't'.repeat(32)
const reply = { subscription: 'tg_reply', consumer: 'agent' }
const dmReply = { subscription: 'dm_reply', consumer: 'agent' }

const baseChannels = [
  { name: 'team', chatId: '-1001234567890', receive: 'all', recent: 5 },
  {
    name: 'team',
    chatId: '-1001234567890',
    topicId: '42',
    topic: 'dev',
    receive: 'all',
    recent: 5,
    reply,
    autoSession: true,
  },
  {
    name: 'team',
    chatId: '-1001234567890',
    topicId: '43',
    topic: 'ops',
    receive: 'mention',
    recent: 5,
  },
  {
    name: 'alice',
    kind: 'private',
    chatId: '90001',
    recent: 5,
    reply: dmReply,
  },
  {
    name: 'alice',
    kind: 'private',
    chatId: '90001',
    topicId: '77',
    topic: 'notes',
    recent: 5,
    reply: { subscription: 'priv_topic_reply', consumer: 'agent' },
    send: true,
  },
  {
    name: 'alerts',
    chatId: '-100999888777',
    receive: 'none',
    send: true,
  },
]

function setup(channels = baseChannels) {
  const host = telegramReceiver(token, {
    botId: '700001',
    alias: 'tg1',
    channels,
  })
  const sent = []
  host.state('ready', {
    selfId: '700001',
    selfUsername: 'WorldHelperBot',
    send: async (part) => sent.push(part),
  })
  return { host, call: (...args) => host.runtime.run(...args), sent }
}

test('telegram scopes support private, group, forum topics and private topics without leaking raw ids', () => {
  const { call } = setup()
  const devRow = call('ls', { on: 'tg1/team/topic/dev' })
  const privTopicRow = call('ls', { on: 'tg1/alice/topic/notes' })
  assert.equal(devRow.channel.kind, 'group')
  assert.equal(devRow.channel.segments[0], 'topic')
  assert.equal(devRow.autoSession, true)
  assert.equal(privTopicRow.channel.kind, 'private')
  assert.equal(privTopicRow.channel.segments[0], 'topic')
  assert.notEqual(devRow.key, privTopicRow.key)
  assert.notEqual(privTopicRow.key, call('ls', { on: 'tg1/alice' }).key)
  // Raw chat IDs, topic IDs and botId must never appear in ls output
  assert.doesNotMatch(
    JSON.stringify([devRow, privTopicRow]),
    /1001234567890|90001|700001|"42"|"77"/,
  )
  // Container node cannot be subscribed directly
  assert.throws(
    () =>
      call('subscriptions.create', {
        ...reply,
        on: 'tg1/team/topic',
        match: 'mention',
      }),
    /container_only/,
  )
  // Invalid configs fail closed
  for (const bad of [
    [{ name: 'x', chatId: '-1001', topicId: '1' }], // missing topic alias
    [{ name: 'x', chatId: '-1001', receive: 'none' }], // none without send
    [{ name: 'x', kind: 'private', chatId: '10', autoSession: true }], // private autoSession
  ])
    assert.throws(() => setup(bad))
})

test('structured mention detection (@username entity, text_mention, reply-to-bot) and topic isolation', async () => {
  const { host, call, sent } = setup()
  const devScope = 'tg1/team/topic/dev'
  const sub = { ...reply, on: devScope, match: 'mention' }
  call('subscriptions.create', sub)
  assert.throws(
    () => call('subscriptions.create', { ...sub, match: 'message' }),
    /reply_filter_required/,
  )

  // Plain text "@WorldHelperBot" WITHOUT entity is NOT a mention
  host.accept({
    message_id: 1,
    chat: { id: -1001234567890, type: 'supergroup' },
    message_thread_id: 42,
    from: { id: 5001, is_bot: false },
    text: '@WorldHelperBot hi without entity',
    entities: [],
  })
  assert.equal(call('inbox.pull', sub), null)
  assert.equal(call('ls', { on: devScope, messages: true }).messages.length, 1)

  // Bot sender and self sender are rejected
  host.accept({
    message_id: 2,
    chat: { id: -1001234567890, type: 'supergroup' },
    message_thread_id: 42,
    from: { id: 5002, is_bot: true },
    text: '@WorldHelperBot hi',
    entities: [{ type: 'mention', offset: 0, length: 15 }],
  })
  assert.equal(call('inbox.pull', sub), null)

  // 1) Structured @username entity mention -> strips leading mention & preserves threadId + replyToMessageId
  host.accept({
    message_id: 10,
    chat: { id: -1001234567890, type: 'supergroup' },
    message_thread_id: 42,
    from: { id: 5001, is_bot: false },
    text: '@worldhelperbot status report',
    entities: [{ type: 'mention', offset: 0, length: 15 }],
  })
  const p1 = call('inbox.pull', sub)
  assert.equal(p1.event.text, 'status report')
  assert.equal(p1.event.mentioned, true)
  assert.equal(p1.event.original, true)
  await call('reply', {
    ...reply,
    eventId: p1.event.eventId,
    deliveryId: p1.deliveryId,
    text: 'All green',
  })
  assert.deepEqual(sent.at(-1), {
    chatId: '-1001234567890',
    text: 'All green',
    replyToMessageId: '10',
    threadId: '42',
  })
  call('inbox.ack', { ...reply, deliveryId: p1.deliveryId })

  // 2) text_mention entity targeting bot selfId
  host.accept({
    message_id: 11,
    chat: { id: -1001234567890, type: 'supergroup' },
    message_thread_id: 42,
    from: { id: 5001, is_bot: false },
    text: 'Helper please check',
    entities: [{ type: 'text_mention', offset: 0, length: 6, user: { id: 700001 } }],
  })
  const p2 = call('inbox.pull', sub)
  assert.equal(p2.event.text, 'please check')
  assert.equal(p2.event.mentioned, true)
  call('inbox.ack', { ...reply, deliveryId: p2.deliveryId })

  // 3) Reply-to-bot message counts as mentioned (but not original command)
  host.accept({
    message_id: 12,
    chat: { id: -1001234567890, type: 'supergroup' },
    message_thread_id: 42,
    from: { id: 5001, is_bot: false },
    text: 'follow up',
    reply_to_message: { message_id: 9, from: { id: 700001, is_bot: true } },
  })
  const p3 = call('inbox.pull', sub)
  assert.equal(p3.event.mentioned, true)
  assert.equal(p3.event.original, undefined)
  call('inbox.ack', { ...reply, deliveryId: p3.deliveryId })

  // Sibling topic 43 does not bleed into topic 42 or root team chat
  host.accept({
    message_id: 13,
    chat: { id: -1001234567890, type: 'supergroup' },
    message_thread_id: 43,
    from: { id: 5001, is_bot: false },
    text: '@WorldHelperBot ops ping',
    entities: [{ type: 'mention', offset: 0, length: 15 }],
  })
  assert.equal(call('inbox.pull', sub), null)
  assert.equal(call('ls', { on: 'tg1/team', messages: true }).messages.length, 0)
  assert.equal(
    call('ls', { on: 'tg1/team/topic/ops', messages: true }).messages.length,
    1,
  )
})

test('private topics route independently, controllers authorize /new per exact scope, and proactive send is opt-in', async () => {
  const probe = setup()
  const devKey = probe.call('ls', { on: 'tg1/team/topic/dev' }).key
  const controllerDigest = digest([devKey, '5001'])
  const { host, call, sent } = setup(
    baseChannels.map((c) =>
      c.topic === 'dev' ? { ...c, controllers: [controllerDigest] } : c,
    ),
  )

  const devSub = { ...reply, on: 'tg1/team/topic/dev', match: 'mention' }
  const privTopicSub = {
    subscription: 'priv_topic_reply',
    consumer: 'agent',
    on: 'tg1/alice/topic/notes',
    match: 'message',
  }
  const privRootSub = { ...dmReply, on: 'tg1/alice', match: 'message' }
  call('subscriptions.create', devSub)
  call('subscriptions.create', privTopicSub)
  call('subscriptions.create', privRootSub)

  // Controller sends /new@WorldHelperBot -> authorized canRotate: true
  host.accept({
    message_id: 20,
    chat: { id: -1001234567890, type: 'supergroup' },
    message_thread_id: 42,
    from: { id: 5001, is_bot: false },
    text: '/new@WorldHelperBot',
    entities: [{ type: 'bot_command', offset: 0, length: 19 }],
  })
  const ctrlPkt = call('inbox.pull', devSub)
  assert.equal(ctrlPkt.event.text, '/new')
  assert.equal(ctrlPkt.event.canRotate, true)
  call('inbox.ack', { ...reply, deliveryId: ctrlPkt.deliveryId })

  // Forwarded /new from same controller -> canRotate: false
  host.accept({
    message_id: 21,
    chat: { id: -1001234567890, type: 'supergroup' },
    message_thread_id: 42,
    from: { id: 5001, is_bot: false },
    text: '@WorldHelperBot /new',
    entities: [{ type: 'mention', offset: 0, length: 15 }],
    forward_date: 1700000000,
  })
  const fwdPkt = call('inbox.pull', devSub)
  assert.equal(fwdPkt.event.canRotate, undefined)
  call('inbox.ack', { ...reply, deliveryId: fwdPkt.deliveryId })

  // Private topic message delivers ONLY to private topic, NOT private root
  host.accept({
    message_id: 30,
    chat: { id: 90001, type: 'private' },
    message_thread_id: 77,
    from: { id: 90001, is_bot: false },
    text: 'save this note',
  })
  assert.equal(call('inbox.pull', privRootSub), null)
  const ptPkt = call('inbox.pull', privTopicSub)
  assert.equal(ptPkt.event.text, 'save this note')
  assert.equal(ptPkt.event.canRotate, false)
  await call('reply', {
    subscription: 'priv_topic_reply',
    consumer: 'agent',
    eventId: ptPkt.event.eventId,
    deliveryId: ptPkt.deliveryId,
    text: 'Saved!',
  })
  assert.deepEqual(sent.at(-1), {
    chatId: '90001',
    text: 'Saved!',
    replyToMessageId: '30',
    threadId: '77',
  })

  // Proactive send on alerts (send-only) and private topic (opt-in)
  const alertsRow = call('ls', { on: 'tg1/alerts' })
  assert.equal(host.owns({ chat: { id: -100999888777, type: 'supergroup' } }), false)
  await call('send', {
    on: 'tg1/alerts',
    scopeId: alertsRow.key,
    idempotencyKey: digest(['alert-1']),
    text: 'Deploy complete',
  })
  assert.deepEqual(sent.at(-1), {
    chatId: '-100999888777',
    text: 'Deploy complete',
  })

  const privTopicRow = call('ls', { on: 'tg1/alice/topic/notes' })
  await call('send', {
    on: 'tg1/alice/topic/notes',
    scopeId: privTopicRow.key,
    idempotencyKey: digest(['note-1']),
    text: 'Daily reminder',
    markdown: true,
  })
  assert.deepEqual(sent.at(-1), {
    chatId: '90001',
    text: 'Daily reminder',
    threadId: '77',
    parseMode: 'MarkdownV2',
  })

  // Send-disabled scope rejects proactive send
  const teamRow = call('ls', { on: 'tg1/team' })
  await assert.rejects(
    call('send', {
      on: 'tg1/team',
      scopeId: teamRow.key,
      idempotencyKey: digest(['nope']),
      text: 'blocked',
    }),
    /send_not_enabled/,
  )
})

test('telegramReceiver integrates with watch and hub', async (t) => {
  const { host } = setup()
  const srv = hub(token, [host])
  t.after(() => {
    srv.emit('world-stop')
    srv.close()
    srv.closeAllConnections()
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const received = []
  const stop = host.runtime.watch(
    { on: 'tg1/alice/topic/notes', match: 'message' },
    (e) => received.push(e),
  )
  host.accept({
    message_id: 99,
    chat: { id: 90001, type: 'private' },
    message_thread_id: 77,
    from: { id: 90001, is_bot: false },
    text: 'live watch ping',
  })
  stop()
  assert.equal(received.length, 1)
  assert.equal(received[0].text, 'live watch ping')
  const res = await fetch('http://127.0.0.1:' + srv.address().port + '/v1', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + token,
    },
    body: JSON.stringify({ action: 'status', params: {} }),
  })
  const json = await res.json()
  assert.equal(json.data.mode, 'multi')
  assert.equal(json.data.adapters[0].mode, 'telegram')
  assert.equal(json.data.adapters[0].connection, 'ready')
})
