import test from 'node:test'
import assert from 'node:assert/strict'
import {
  address,
  channelKey,
  interaction,
  message,
  messageChain,
  resourceAddress,
} from '../src/event.mjs'
import { Inbox } from '../src/inbox.mjs'

const qq = { platform: 'qq', bot: 'q', kind: 'group', peer: 'same' }
const input = {
  channel: qq,
  messageId: '1',
  sender: 'a',
  self: false,
  mentioned: false,
  text: '@bot',
}
test('private, group, bot and topic identities do not alias', () => {
  const tg = { ...qq, platform: 'telegram' }
  const keys = [
    qq,
    { ...qq, kind: 'private' },
    { ...qq, bot: 'q2' },
    tg,
    { ...tg, topic: '1' },
    { ...tg, topic: '2' },
  ].map(channelKey)
  assert.equal(new Set(keys).size, 6)
  assert.equal(channelKey({ ...qq, alias: 'changed' }), keys[0])
})
test('message identity ignores mention upgrades, never infers them from text', () => {
  const e = message(input)
  assert.equal(e.mentioned, false)
  assert.equal(message({ ...input, mentioned: true }).eventId, e.eventId)
  assert.notEqual(message({ ...input, messageId: '2' }).eventId, e.eventId)
  assert.notEqual(
    message({ ...input, channel: { ...qq, kind: 'private' } }).eventId,
    e.eventId,
  )
})
test('reject ambiguous or unsupported sources', () => {
  assert.throws(() => channelKey({ ...qq, topic: '1' }))
  assert.throws(() => channelKey({ ...qq, peer: 'a/b' }))
  assert.throws(() => message({ ...input, mentioned: undefined }))
  assert.throws(() => message({ ...input, sender: '' }))
})

test('resourceAddress supports non-chat resource kinds and up to 32 segments', () => {
  const kinds = ['resource', 'video', 'post', 'board']
  const base = { platform: 'bili', bot: 'acct1', peer: 'BV1xx' }
  const addrs = kinds.map((kind) => resourceAddress({ ...base, kind }))
  assert.equal(new Set(addrs.map(channelKey)).size, kinds.length)
  assert.notEqual(
    channelKey({ ...base, kind: 'group' }),
    channelKey({ ...base, kind: 'resource' }),
  )
  const deep = resourceAddress({
    ...base,
    kind: 'board',
    segments: Array.from({ length: 32 }, (_, i) => 's' + i),
  })
  assert.equal(deep.segments.length, 32)
  assert.throws(
    () =>
      resourceAddress({
        ...base,
        kind: 'board',
        segments: Array(33).fill('x'),
      }),
    /invalid_segments/,
  )
  assert.throws(
    () => resourceAddress({ ...base, kind: 'group' }),
    /invalid_kind/,
  )
  assert.throws(
    () => address({ ...base, kind: 'video' }),
    /invalid_kind/,
  )
  assert.throws(
    () => resourceAddress({ ...base, kind: 'post', thread: '1' }),
    /use_scope_segments/,
  )
})

test('messageChain normalizes rich parts and attaches optionally on message without breaking text/media', () => {
  const chain = messageChain([
    { type: 'quote', messageId: 'm0', sender: 'u0', text: 'earlier' },
    { type: 'mention', target: 'bot1', name: 'Bot' },
    { type: 'text', text: ' check this' },
    { type: 'image', ref: 'img1', mime: 'image/png', name: 'shot.png', size: 42 },
    { type: 'voice', ref: 'v1', mime: 'audio/ogg', durationMs: 3200 },
    { type: 'file', ref: 'f1', name: 'spec.pdf', size: 1024 },
  ])
  assert.equal(chain.length, 6)
  assert.deepEqual(chain[1], { type: 'mention', target: 'bot1', name: 'Bot' })
  assert.equal(chain[4].durationMs, 3200)
  const msg = message({
    ...input,
    media: ['image', 'voice'],
    parts: chain,
  })
  assert.equal(msg.text, '@bot')
  assert.deepEqual(msg.media, ['image', 'voice'])
  assert.deepEqual(msg.parts, chain)
  // Without parts, message output stays 100% v1 compatible
  const plain = message(input)
  assert.equal('parts' in plain, false)
  assert.throws(() => messageChain([]), /invalid_parts/)
  assert.throws(() => messageChain([{ type: 'unknown' }]), /invalid_part/)
  assert.throws(
    () => messageChain([{ type: 'image', durationMs: 10 }]),
    /invalid_part/,
  )
  assert.throws(
    () => messageChain([{ type: 'quote' }]),
    /invalid_id/,
  )
})

test('interaction builds non-text v2 interaction.created events for chats and resources', () => {
  const chatInteraction = interaction({
    channel: {
      platform: 'discord',
      bot: 'dc1',
      kind: 'group',
      peer: 'chan1',
      segments: ['thread', 't1'],
    },
    interactionId: 'ix_1',
    sender: 'user_1',
    action: 'approval.confirm',
    value: 'yes',
    targetMessageId: 'msg_9',
    original: true,
  })
  assert.equal(chatInteraction.version, 2)
  assert.equal(chatInteraction.type, 'interaction.created')
  assert.equal(chatInteraction.action, 'approval.confirm')
  assert.equal(chatInteraction.value, 'yes')
  assert.equal(chatInteraction.targetMessageId, 'msg_9')
  assert.equal(chatInteraction.original, true)
  assert.equal('text' in chatInteraction, false)

  const resInteraction = interaction({
    channel: resourceAddress({
      platform: 'linear',
      bot: 'ws1',
      kind: 'board',
      peer: 'proj1',
      segments: ['card', '42'],
    }),
    interactionId: 'ix_2',
    sender: 'user_2',
    action: 'card.move',
    value: ['in_progress'],
  })
  assert.equal(resInteraction.version, 2)
  assert.equal(resInteraction.channel.kind, 'board')
  assert.notEqual(resInteraction.eventId, chatInteraction.eventId)
  assert.throws(
    () =>
      interaction({
        channel: qq,
        interactionId: 'ix_3',
        sender: 'u',
        action: 'bad action with spaces',
      }),
    /invalid_action/,
  )
  // Inbox delivers interaction.created only to interaction subscriptions
  const inbox = new Inbox()
  const chan = chatInteraction.channel
  inbox.subscribe({
    subscription: 'msg_sub',
    consumer: 'c1',
    channel: chan,
    match: 'message',
  })
  inbox.subscribe({
    subscription: 'ix_sub',
    consumer: 'c2',
    channel: chan,
    match: 'interaction',
  })
  const res = inbox.receive(chatInteraction, 'mention')
  assert.equal(res.status, 'queued')
  assert.equal(res.count, 1)
  assert.equal(inbox.pull('msg_sub', 'c1'), null)
  assert.equal(inbox.pull('ix_sub', 'c2').event.action, 'approval.confirm')
})
