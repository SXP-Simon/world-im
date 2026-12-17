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

test('per-scope checkpoints exclude backlog and duplicate copies, new epochs start fresh', () => {
  const box = prepare()
  const subscribe = (b, subscription = 'ask', peer = '7') =>
    b.subscribe({
      subscription,
      consumer: 'agent',
      channel: { ...channel, peer },
      match: 'mention',
      checkpoint: true,
    }).cursor
  const start = subscribe(box)
  box.receive(event, 'all')
  const cut = subscribe(box)
  assert.equal(cut.seq, start.seq + 1)
  assert.equal(subscribe(box, 'elsewhere', '8').seq, 0)
  assert.deepEqual(subscribe(box, 'later'), cut)
  box.receive(event, 'all')
  box.receive({ ...event, messageId: 'after' }, 'all')
  for (const name of ['ask', 'later']) {
    const [a, b] = box.pending(name, 'agent')
    assert.deepEqual(a.cursor, cut)
    assert.equal(b.cursor.seq, cut.seq + 1)
    assert.equal(b.cursor.epoch, cut.epoch)
    assert.equal(box.pull(name, 'agent').cursor, undefined)
  }
  assert.notEqual(subscribe(prepare()).epoch, cut.epoch)
})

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
