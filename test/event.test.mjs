import test from 'node:test'
import assert from 'node:assert/strict'
import { channelKey, message } from '../src/event.mjs'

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
