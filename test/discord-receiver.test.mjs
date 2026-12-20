import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { digest } from '../src/event.mjs'
import { discordReceiver } from '../src/discord-receiver.mjs'
import { hub } from '../src/hub.mjs'

const token = 'd'.repeat(32)
const APP_ID = '900000000000000001'
const GUILD_ID = '800000000000000001'
const BOT_ID = '700000000000000001'
const CHAN_GENERAL = '600000000000000001'
const THREAD_DEV = '600000000000000042'
const CHAN_DM = '500000000000000001'
const CHAN_ALERTS = '600000000000000099'

const reply = { subscription: 'dc_reply', consumer: 'agent' }
const react = {
  subscription: 'dc_react',
  consumer: 'op',
  choices: ['thumbsup', 'check_mark'],
}

const baseChannels = [
  {
    name: 'general',
    channelId: CHAN_GENERAL,
    receive: 'all',
    recent: 5,
    history: true,
  },
  {
    name: 'general',
    channelId: CHAN_GENERAL,
    threadId: THREAD_DEV,
    thread: 'dev',
    receive: 'all',
    recent: 5,
    reply,
    reactions: react,
    history: true,
    autoSession: true,
  },
  {
    name: 'dm',
    kind: 'private',
    channelId: CHAN_DM,
    recent: 5,
    reply: { subscription: 'dm_reply', consumer: 'agent' },
  },
  {
    name: 'alerts',
    channelId: CHAN_ALERTS,
    receive: 'none',
    send: true,
  },
]

function setup({
  channels = baseChannels,
  messageContentIntent = false,
  historyItems = [],
} = {}) {
  const host = discordReceiver(token, {
    applicationId: APP_ID,
    guildId: GUILD_ID,
    alias: 'dc1',
    messageContentIntent,
    channels,
  })
  const sent = []
  const deferred = []
  const historyCalls = []
  host.state('ready', {
    selfId: BOT_ID,
    send: async (part) => sent.push(part),
    deferInteraction: async (id, tok) => deferred.push({ id, tok }),
    history: async (channelId, limit) => {
      historyCalls.push({ channelId, limit })
      return historyItems
    },
  })
  return {
    host,
    call: (...args) => host.runtime.run(...args),
    sent,
    deferred,
    historyCalls,
  }
}

test('discord multi-level guild/channel/thread & DM scopes surface capability boundaries without leaking raw IDs', () => {
  const { call } = setup({ messageContentIntent: false })
  const general = call('ls', { on: 'dc1/general' })
  const thread = call('ls', { on: 'dc1/general/thread/dev' })
  const dm = call('ls', { on: 'dc1/dm' })
  assert.equal(thread.channel.segments[0], 'thread')
  assert.equal(thread.capabilities.messageContentIntent, false)
  assert.equal(
    thread.capabilities.contentVisibility,
    'mentions_only_without_intent',
  )
  assert.equal(thread.capabilities.interactionAckWindowMs, 3000)
  assert.equal(dm.capabilities.contentVisibility, 'full')
  assert.equal(general.children[0].on, 'dc1/general/thread')
  assert.doesNotMatch(
    JSON.stringify([general, thread, dm]),
    new RegExp(`${APP_ID}|${GUILD_ID}|${CHAN_GENERAL}|${THREAD_DEV}|${CHAN_DM}`),
  )

  const withIntent = setup({ messageContentIntent: true }).call('ls', {
    on: 'dc1/general/thread/dev',
  })
  assert.equal(withIntent.capabilities.messageContentIntent, true)
  assert.equal(withIntent.capabilities.contentVisibility, 'full')
})

test('messageContentIntent distinguishes missing content from empty text and enforces guild/thread isolation', async () => {
  const noIntent = setup({ messageContentIntent: false })
  const scope = 'dc1/general/thread/dev'

  // Unmentioned guild message with empty content & no attachments when intent=false -> dropped as missingContent
  noIntent.host.accept({
    t: 'MESSAGE_CREATE',
    d: {
      id: '1001',
      type: 0,
      guild_id: GUILD_ID,
      channel_id: THREAD_DEV,
      channel: { parent_id: CHAN_GENERAL },
      author: { id: '2001', bot: false },
      content: '',
      mentions: [],
    },
  })
  assert.equal(noIntent.call('status').missingContent, 1)
  assert.equal(
    noIntent.call('ls', { on: scope, messages: true }).messages.length,
    0,
  )

  // Foreign guild is silently rejected
  noIntent.host.accept({
    t: 'MESSAGE_CREATE',
    d: {
      id: '1002',
      type: 0,
      guild_id: '999999999999999999',
      channel_id: THREAD_DEV,
      author: { id: '2001', bot: false },
      content: `<@${BOT_ID}> hi`,
      mentions: [{ id: BOT_ID }],
    },
  })
  assert.equal(
    noIntent.call('ls', { on: scope, messages: true }).messages.length,
    0,
  )

  // Attachment-only message with empty content IS delivered (genuinely empty caption, not missing intent)
  noIntent.host.accept({
    t: 'MESSAGE_CREATE',
    d: {
      id: '1003',
      type: 0,
      guild_id: GUILD_ID,
      channel_id: THREAD_DEV,
      author: { id: '2001', bot: false },
      content: '',
      mentions: [],
      attachments: [{ content_type: 'image/png' }],
    },
  })
  assert.equal(
    noIntent.call('ls', { on: scope, messages: true }).messages.length,
    1,
  )

  // With messageContentIntent: true, unmentioned empty text is NOT counted as missingContent
  const withIntent = setup({ messageContentIntent: true })
  withIntent.host.accept({
    t: 'MESSAGE_CREATE',
    d: {
      id: '1004',
      type: 0,
      guild_id: GUILD_ID,
      channel_id: THREAD_DEV,
      author: { id: '2001', bot: false },
      content: '',
      mentions: [],
    },
  })
  assert.equal(withIntent.call('status').missingContent, 0)
  assert.equal(
    withIntent.call('ls', { on: scope, messages: true }).messages.length,
    1,
  )
})

test('non-text interaction.created defers within 3s ack boundary, delivers to interaction sub, and supports reply without exposing token', async () => {
  const { host, call, sent, deferred } = setup()
  const scope = 'dc1/general/thread/dev'
  const msgSub = {
    subscription: 'msg_sub',
    consumer: 'agent',
    on: scope,
    match: 'mention',
  }
  const ixSub = {
    ...reply,
    on: scope,
    match: 'interaction',
  }
  call('subscriptions.create', msgSub)
  call('subscriptions.create', ixSub)

  const watched = []
  const stop = host.runtime.watch({ on: scope, match: 'interaction' }, (e) =>
    watched.push(e),
  )

  host.accept({
    t: 'INTERACTION_CREATE',
    d: {
      id: '50001',
      type: 3,
      token: 'secret_ephemeral_discord_token_xyz',
      guild_id: GUILD_ID,
      channel_id: THREAD_DEV,
      channel: { parent_id: CHAN_GENERAL },
      member: { user: { id: '3001', bot: false } },
      message: { id: '40001' },
      data: { custom_id: 'deploy.approve', values: ['prod'] },
    },
  })
  stop()

  // Deferred immediately via client.deferInteraction
  assert.deepEqual(deferred, [
    { id: '50001', tok: 'secret_ephemeral_discord_token_xyz' },
  ])
  assert.equal(call('status').deferredInteractions, 1)

  // Delivered ONLY to interaction subscription, NOT message/mention subscription
  assert.equal(call('inbox.pull', msgSub), null)
  const pkt = call('inbox.pull', ixSub)
  assert.equal(pkt.event.type, 'interaction.created')
  assert.equal(pkt.event.action, 'deploy.approve')
  assert.deepEqual(pkt.event.value, ['prod'])
  assert.equal('text' in pkt.event, false)
  assert.equal(watched.length, 1)
  assert.doesNotMatch(
    JSON.stringify(pkt),
    /secret_ephemeral_discord_token_xyz|50001|40001|3001/,
  )

  // Reply to the interaction routes back to exact channel + thread + target message
  await call('reply', {
    ...reply,
    eventId: pkt.event.eventId,
    deliveryId: pkt.deliveryId,
    text: 'Approved for prod!',
  })
  assert.deepEqual(sent.at(-1), {
    channelId: CHAN_GENERAL,
    text: 'Approved for prod!',
    replyToMessageId: '40001',
    threadId: THREAD_DEV,
  })
})

test('mention stripping, reaction.add extension, platform history, proactive send, and hub integration', async (t) => {
  const scope = 'dc1/general/thread/dev'
  const { host, call, sent, historyCalls } = setup({
    messageContentIntent: true,
    historyItems: [
      {
        id: '9002',
        channel_id: THREAD_DEV,
        author: { id: '2001', bot: false },
        content: 'newer message',
        timestamp: '2026-01-02T00:00:00.000Z',
      },
      {
        id: '9001',
        channel_id: THREAD_DEV,
        author: { id: '2002', bot: false },
        content: 'older message',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ],
  })

  const sub = { ...reply, on: scope, match: 'mention' }
  const reactSub = {
    subscription: react.subscription,
    consumer: react.consumer,
    on: scope,
    match: 'mention',
  }
  call('subscriptions.create', sub)
  call('subscriptions.create', reactSub)

  host.accept({
    t: 'MESSAGE_CREATE',
    d: {
      id: '20001',
      type: 0,
      guild_id: GUILD_ID,
      channel_id: THREAD_DEV,
      author: { id: '2001', bot: false },
      content: `<@!${BOT_ID}> ship it`,
      mentions: [{ id: BOT_ID }],
    },
  })
  const pkt = call('inbox.pull', sub)
  assert.equal(pkt.event.text, 'ship it')
  assert.equal(pkt.event.original, true)

  const reactPkt = call('inbox.pull', reactSub)
  const row = call('ls', { on: scope })
  await call('extensions.call', {
    on: scope,
    scopeId: row.key,
    name: 'reaction.add',
    eventId: reactPkt.event.eventId,
    deliveryId: reactPkt.deliveryId,
    subscription: reactPkt.subscription,
    consumer: reactPkt.consumer,
    value: 'thumbsup',
  })
  assert.deepEqual(sent.at(-1), {
    channelId: THREAD_DEV,
    messageId: '20001',
    reaction: 'thumbsup',
  })

  // Platform history query returns chronological order and verifies exact scope
  const hist = await call('ls', {
    on: scope,
    scopeId: row.key,
    messages: true,
    source: 'platform',
    limit: 10,
  })
  assert.equal(hist.source, 'platform')
  assert.deepEqual(
    hist.messages.map((m) => m.text),
    ['older message', 'newer message'],
  )
  assert.deepEqual(historyCalls, [{ channelId: THREAD_DEV, limit: 10 }])

  // Proactive send on alerts channel
  const alertsRow = call('ls', { on: 'dc1/alerts' })
  await call('send', {
    on: 'dc1/alerts',
    scopeId: alertsRow.key,
    idempotencyKey: digest(['dc-alert-1']),
    text: 'Incident resolved',
  })
  assert.deepEqual(sent.at(-1), {
    channelId: CHAN_ALERTS,
    text: 'Incident resolved',
  })

  // Hub integration
  const srv = hub(token, [host])
  t.after(() => {
    srv.emit('world-stop')
    srv.close()
    srv.closeAllConnections()
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const res = await fetch('http://127.0.0.1:' + srv.address().port + '/v1', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + token,
    },
    body: JSON.stringify({ action: 'status', params: {} }),
  })
  const json = await res.json()
  assert.equal(json.data.adapters[0].mode, 'discord')
})

test('discord platform history fails closed on foreign channel items and controllers authorize /new per exact scope', async () => {
  const probe = setup()
  const scope = 'dc1/general/thread/dev'
  const devKey = probe.call('ls', { on: scope }).key
  const controllerDigest = digest([devKey, '2001'])

  const { host, call } = setup({
    messageContentIntent: true,
    channels: baseChannels.map((c) =>
      c.thread === 'dev' ? { ...c, controllers: [controllerDigest] } : c,
    ),
    historyItems: [
      {
        id: '9101',
        channel_id: CHAN_GENERAL, // wrong channel! should be THREAD_DEV
        author: { id: '2001', bot: false },
        content: 'leaked parent message',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ],
  })

  await assert.rejects(
    call('ls', {
      on: scope,
      scopeId: devKey,
      messages: true,
      source: 'platform',
      limit: 5,
    }),
    /history_scope_unconfirmed/,
  )

  const sub = { ...reply, on: scope, match: 'mention' }
  call('subscriptions.create', sub)
  host.accept({
    t: 'MESSAGE_CREATE',
    d: {
      id: '30001',
      type: 0,
      guild_id: GUILD_ID,
      channel_id: THREAD_DEV,
      author: { id: '2001', bot: false },
      content: `<@${BOT_ID}> /new`,
      mentions: [{ id: BOT_ID }],
    },
  })
  const ctrlPkt = call('inbox.pull', sub)
  assert.equal(ctrlPkt.event.text, '/new')
  assert.equal(ctrlPkt.event.canRotate, true)
  call('inbox.ack', { ...reply, deliveryId: ctrlPkt.deliveryId })

  // Reply-to-bot /new is NOT original -> canRotate is undefined/false
  host.accept({
    t: 'MESSAGE_CREATE',
    d: {
      id: '30002',
      type: 19,
      guild_id: GUILD_ID,
      channel_id: THREAD_DEV,
      author: { id: '2001', bot: false },
      content: '/new',
      mentions: [],
      referenced_message: { id: '29999', author: { id: BOT_ID } },
    },
  })
  const replyPkt = call('inbox.pull', sub)
  assert.equal(replyPkt.event.mentioned, true)
  assert.equal(replyPkt.event.canRotate, undefined)
})
