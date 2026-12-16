import assert from 'node:assert/strict'
import test from 'node:test'
import { Inbox } from '../src/inbox.mjs'

const qq = {
  platform: 'qq',
  bot: 'q1',
  kind: 'group',
  peer: 'same',
  topic: null,
}
const tg = { platform: 'telegram', bot: 'tg1', kind: 'group', peer: '-7' }
const channels = [
  qq,
  { ...qq, kind: 'private' },
  { ...qq, bot: 'q2' },
  { ...tg, topic: '42' },
  { ...tg, topic: '43' },
]
const make = (channel, n, mentioned) => ({
  channel,
  messageId: String(n),
  sender: 'speaker' + (n % 3),
  self: false,
  mentioned,
  text: 'scope-' + channels.indexOf(channel) + '-' + n,
})

test('five overlapping address spaces, reused IDs, reverse acknowledgements', () => {
  const box = new Inbox({ now: () => 0 })
  const subs = channels.map((channel, i) => {
    const subscription = 'sub' + i
    const consumer = 'reader' + i
    box.subscribe({
      subscription,
      consumer,
      channel,
      match: i === 0 ? 'mention' : 'message',
    })
    return [subscription, consumer]
  })
  for (let n = 0; n < 64; n++) {
    for (const channel of channels) {
      // Switch the order and repeat one notification. These are three
      // deliveries of the same logical message, never three different texts.
      for (const mentioned of [n % 2 === 0, n % 2 !== 0, true]) {
        box.receive(make(channel, n, mentioned), 'all')
      }
    }
  }
  const ids = new Set()
  for (let i = channels.length - 1; i >= 0; i--) {
    for (let n = 0; n < 64; n++) {
      const d = box.pull(...subs[i])
      assert.deepEqual(d.event.channel, channels[i])
      assert.equal(d.event.text, 'scope-' + i + '-' + n)
      assert.equal(d.event.sender, 'speaker' + (n % 3))
      assert.equal(d.event.messageId, String(n))
      if (i === 0) assert.equal(d.event.mentioned, true)
      assert.equal(ids.has(d.deliveryId), false)
      ids.add(d.deliveryId)
      assert.throws(
        () => box.ack(...subs[(i + 1) % channels.length], d.deliveryId),
        /no_pending/,
      )
      box.ack(...subs[i], d.deliveryId)
    }
    assert.equal(box.pull(...subs[i]), null)
  }
  assert.equal(ids.size, 320)
})

test('capacity rejects the whole fan-out, including its first recipient', () => {
  let now = 0
  const box = new Inbox({ now: () => now, ttl: 10 })
  // 63*65 leaves exactly one free slot.
  for (let i = 0; i < 63; i++)
    box.subscribe({
      subscription: 's' + i,
      consumer: 'c',
      channel: qq,
      match: 'message',
    })
  for (let n = 0; n < 65; n++) box.receive(make(qq, n, true), 'all')
  box.subscribe({
    subscription: 'other',
    consumer: 'r',
    channel: qq,
    match: 'message',
  })
  for (let n = 0; n < 65; n++) {
    const first = box.pull('s0', 'c')
    box.ack('s0', 'c', first.deliveryId)
  }
  assert.throws(() => box.receive(make(qq, 65, true), 'all'), /capacity/)
  assert.equal(box.pull('s0', 'c'), null)
  assert.equal(box.pull('other', 'r'), null)
  now = 10
  assert.equal(box.receive(make(qq, 65, true), 'all').count, 64)
})
