import assert from 'node:assert/strict'
import test from 'node:test'
import { digest } from '../src/event.mjs'
import { feishuReceiver } from '../src/feishu-receiver.mjs'

const token = 'a'.repeat(32)
const reply = { subscription: 'reply42', consumer: 'penguin' }
const team = { name: 'team', chatId: 'oc_alpha', receive: 'all', recent: 5 }
const thread = { ...team, threadId: 'omt_forty_two', thread: '42', reply }
const report = {
  name: 'report',
  chatId: 'oc_report',
  send: true,
  receive: 'none',
}
const config = {
  appId: 'cli_app',
  tenantKey: 't_secret',
  alias: 'fs1',
  channels: [
    team,
    thread,
    { ...team, thread: '43', threadId: 'omt_43' },
    report,
  ],
}
const scope = 'fs1/team/thread/42'
const dm = { name: 'dm', kind: 'private', chatId: 'oc_dm' }
const event = {
  appId: 'cli_app',
  tenantKey: 't_secret',
  senderId: 'ou_me',
  senderType: 'user',
  chatId: team.chatId,
  threadId: thread.threadId,
  chatType: 'group',
  messageId: 'om_msg',
  messageType: 'text',
  content: JSON.stringify({ text: '@_user_1 /new' }),
  mentions: [{ key: '@_user_1', openId: 'ou_bot' }],
}
function setup(channels = config.channels) {
  const host = feishuReceiver(token, { ...config, channels })
  const sent = []
  host.state('ready', { selfOpenId: 'ou_bot', send: async (p) => sent.push(p) })
  return { host, call: (...args) => host.runtime.run(...args), sent }
}
const sub = { ...reply, on: scope, match: 'mention' }
test('aliases do not define identity and containers do not inherit thread authority', () => {
  const { call } = setup()
  const row = call('ls', { on: scope })
  assert.equal(row.output.origin.maxMessages, 4)
  assert.equal(row.output.scope, undefined)
  assert.equal(call('ls', { on: 'fs1/team' }).children[0].on, 'fs1/team/thread')
  assert.deepEqual(
    call('ls', { on: 'fs1/team/thread' }).map((x) => x.on),
    [scope, 'fs1/team/thread/43'],
  )
  assert.throws(
    () => call('subscriptions.create', { ...sub, on: 'fs1/team/thread' }),
    /container_only/,
  )
  assert.throws(
    () => call('subscriptions.create', { ...sub, match: 'message' }),
    /reply_filter_required/,
  )
  const renamed = setup([{ ...thread, name: 'dev', thread: 'launch' }]).call(
    'ls',
    { scopeId: row.key },
  )
  assert.equal(renamed.on, 'fs1/dev/thread/launch')
  assert.doesNotMatch(
    JSON.stringify(row),
    /oc_alpha|omt_forty_two|t_secret|cli_app|ou_me/,
  )
  for (const channels of [
    [team, { ...thread, chatId: 'other' }],
    [{ ...thread, send: true }],
    [team, { ...team, name: 'two' }],
    [{ ...thread, threadId: undefined }],
    [{ ...report, reply }],
  ])
    assert.throws(() => setup(channels))
})
test('retain only exact authorized threads, user metadata and structured mentions', () => {
  const { host, call } = setup()
  call('subscriptions.create', sub)
  const list = (on) => call('ls', { on, messages: true }).messages
  for (const patch of [
    { appId: 'other' },
    { tenantKey: 'other' },
    { senderType: 'app' },
    { senderId: 'ou_bot' },
    { threadId: 'unlisted' },
    { threadId: undefined, parentId: 'om_parent' },
    { chatId: 'other' },
    { chatType: 'p2p' },
    { messageType: 'post' },
  ])
    host.accept({ ...event, ...patch })
  for (const on of ['fs1/team', scope, 'fs1/team/thread/43'])
    assert.equal(list(on).length, 0)
  host.accept({ ...event, mentions: [], messageId: 'typed' })
  host.accept({
    ...event,
    mentions: [{ key: '@_user_1', openId: 'ou_other' }],
    messageId: 'other',
  })
  host.accept({ ...event, threadId: 'omt_43' })
  assert.equal(call('inbox.pull', sub), null)
  assert.equal(list(scope).length, 2)
  assert.equal(list('fs1/team/thread/43').length, 1)
  assert.equal(list('fs1/team').length, 0)
  host.accept(event)
  const packet = call('inbox.pull', sub)
  assert.equal(packet.event.text, '/new')
  assert.equal(packet.event.canRotate, false)
  assert.doesNotMatch(
    JSON.stringify(packet),
    /om_msg|ou_me|ou_bot|omt_forty_two/,
  )
})
test('sender control is local to one exact scope and only original direct input qualifies', () => {
  const key = setup().call('ls', { on: scope }).key
  const controller = digest([key, event.senderId])
  const { host, call } = setup([{ ...thread, controllers: [controller] }, dm])
  call('subscriptions.create', sub)
  for (const [i, patch] of [
    {},
    { parentId: 'p' },
    { rootId: 'r' },
    { senderId: 'other' },
    { mentions: [...event.mentions, { key: '@_user_2', openId: 'other' }] },
  ].entries()) {
    host.accept({ ...event, ...patch, messageId: 'm' + i })
    const p = call('inbox.pull', sub)
    assert.equal(p.event.canRotate === true, i === 0)
    call('inbox.ack', { ...reply, deliveryId: p.deliveryId })
  }
  const priv = {
    on: 'fs1/dm',
    subscription: 'dm',
    consumer: 'penguin',
    match: 'message',
  }
  call('subscriptions.create', priv)
  host.accept({
    ...event,
    chatType: 'p2p',
    chatId: dm.chatId,
    threadId: undefined,
    mentions: [],
    content: '{"text":"/new"}',
  })
  assert.equal(call('inbox.pull', priv).event.canRotate, false)
})
test('route bounded parts by original message, send only to an explicitly enabled chat', async () => {
  const { host, call, sent } = setup()
  call('subscriptions.create', sub)
  host.accept(event)
  const packet = call('inbox.pull', reply)
  const p = {
    ...reply,
    eventId: packet.event.eventId,
    deliveryId: packet.deliveryId,
    text: 'answer',
  }
  const available = () => call('inbox.pending', reply)[0].replyAvailable
  await assert.rejects(
    call('reply', { ...p, chatId: report.chatId }),
    /invalid_reply/,
  )
  for (let i = 0; i < 4; i++) {
    assert.equal(available(), true)
    const part = { ...p, markdown: true, idempotencyKey: digest(['part', i]) }
    await call('reply', part)
    if (!i) await assert.rejects(call('reply', part), /duplicate_output/)
  }
  assert.equal(available(), false)
  assert.equal(sent.length, 4)
  assert.ok(
    sent.every(
      (x) =>
        x.messageId === event.messageId && x.thread && x.markdown && !x.chatId,
    ),
  )
  const on = 'fs1/report'
  const row = call('ls', { on })
  assert.deepEqual(row.events, [])
  assert.throws(
    () => call('subscriptions.create', { ...sub, on }),
    /outside_scope/,
  )
  assert.equal(
    host.owns({ ...event, chatId: report.chatId, threadId: undefined }),
    false,
  )
  const send = {
    on,
    scopeId: row.key,
    idempotencyKey: digest(['daily']),
    text: 'daily',
  }
  await assert.rejects(call('send', { ...send, on: scope }), /scope_mismatch/)
  await assert.rejects(
    call('send', { ...send, on: scope, scopeId: packet.event.key }),
    /send_not_enabled/,
  )
  assert.deepEqual(await call('send', send), {
    sent: send.idempotencyKey,
    scopeId: row.key,
  })
  assert.equal(sent.at(-1).chatId, report.chatId)
  assert.equal(sent.at(-1).messageId, undefined)
  host.state('idle')
  assert.throws(() => call('send', send), /not_ready/)
})
test('opt-in reactions use a separate pending receipt and cannot grant text replies', async () => {
  const reactions = {
    subscription: 'react',
    consumer: 'op',
    choices: ['THUMBSUP'],
  }
  for (const choices of [[], ['OK', 'OK'], ['invalid value']])
    assert.throws(
      () => setup([{ ...thread, reactions: { ...reactions, choices } }]),
      /invalid_reactions/,
    )
  const { host, call, sent } = setup([
    { ...thread, reactions, reply: undefined },
  ])
  const row = call('ls', { on: scope })
  assert.deepEqual(row.actions, ['reaction.add'])
  assert.deepEqual(row.output, {})
  const spec = { ...reactions, on: scope, match: 'mention' }
  assert.throws(
    () => call('subscriptions.create', { ...spec, match: 'message' }),
    /action_filter_required/,
  )
  call('subscriptions.create', spec)
  host.accept(event)
  const [p] = call('inbox.pending', spec)
  assert.equal(p.replyAvailable, false)
  const request = {
    on: scope,
    scopeId: row.key,
    name: 'reaction.add',
    eventId: p.event.eventId,
    subscription: p.subscription,
    consumer: p.consumer,
    deliveryId: p.deliveryId,
    value: 'THUMBSUP',
  }
  await assert.rejects(
    call('extensions.call', { ...request, value: 'OK' }),
    /invalid_choice/,
  )
  await call('extensions.call', request)
  await assert.rejects(call('extensions.call', request), /no_action_permit/)
  assert.deepEqual(sent, [{ messageId: 'om_msg', reaction: 'THUMBSUP' }])
})
