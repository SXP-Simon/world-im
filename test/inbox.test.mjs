import test from 'node:test'
import assert from 'node:assert/strict'
import { Inbox } from '../src/inbox.mjs'
const channel = { platform: 'qq', bot: 'q', kind: 'group', peer: '7' }
const event = {
  channel,
  messageId: 'm',
  sender: 'x',
  self: false,
  mentioned: true,
  text: 'demo',
}
function prepare(options) {
  const box = new Inbox(options)
  box.subscribe({
    subscription: 'ask',
    consumer: 'agent',
    channel,
    match: 'mention',
  })
  return box
}

for (const first of [true, false])
  for (const scope of ['all', 'mention']) {
    test('one mention regardless of order ' + first + ' scope ' + scope, () => {
      const box = prepare()
      for (const mentioned of [first, !first])
        box.receive({ ...event, mentioned }, scope)
      const packet = box.pull('ask', 'agent')
      assert.ok(packet.event.mentioned)
      box.ack('ask', 'agent', packet.deliveryId)
      box.receive(event, scope)
      assert.equal(box.pull('ask', 'agent'), null)
    })
  }
test('two subscriptions can acknowledge independently, with no shared mutable text', () => {
  const box = prepare()
  box.subscribe({
    subscription: 'read',
    consumer: 'observer',
    channel,
    match: 'message',
  })
  box.receive({ ...event, mentioned: false }, 'all')
  assert.equal(box.pull('ask', 'agent'), null)
  box.receive(event, 'all')
  const a = box.pull('ask', 'agent')
  a.event.text = 'changed'
  assert.equal(box.pull('ask', 'agent').event.text, 'demo')
  assert.throws(() => box.pull('ask', 'observer'))
  assert.throws(() => box.ack('read', 'observer', a.deliveryId))
  box.ack('ask', 'agent', a.deliveryId)
  assert.ok(box.pull('read', 'observer'))
})
test('private collision, self and denied scope create no delivery', () => {
  const box = prepare()
  box.receive({ ...event, channel: { ...channel, kind: 'private' } }, 'all')
  box.receive({ ...event, self: true }, 'all')
  box.receive(event, 'unknown')
  assert.equal(box.pull('ask', 'agent'), null)
})
test('an unacknowledged delivery expires and conflicting changes fail', () => {
  let now = 0
  const box = prepare({ now: () => now, ttl: 20 })
  assert.throws(() =>
    box.subscribe({
      subscription: 'ask',
      consumer: 'other',
      channel,
      match: 'message',
    }),
  )
  box.receive(event, 'mention')
  now = 20
  assert.equal(box.pull('ask', 'agent'), null)
})
