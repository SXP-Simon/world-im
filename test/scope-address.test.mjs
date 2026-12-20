import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { address, channelKey, message } from '../src/event.mjs'
import { replay } from '../src/replay.mjs'

const base = { platform: 'lark', bot: 'lark1', kind: 'group', peer: 'oc_team' }
const thread = (n) => ({ ...base, segments: ['thread', n] })
test('adapter descendants have independent identities and bounded unambiguous addresses', () => {
  const rows = [
    base,
    thread('42'),
    thread('43'),
    { ...thread('42'), bot: 'lark2' },
    { ...base, platform: 'custom', segments: ['a', 'b', 'c', '42'] },
  ]
  assert.equal(new Set(rows.map(channelKey)).size, rows.length)
  assert.equal(
    channelKey(thread('42')),
    channelKey({ ...thread('42'), alias: 'renamed' }),
  )
  for (const segments of [
    [],
    ['.'],
    ['a/b'],
    [''],
    ['..'],
    ['a', null],
    Array(33).fill('x'),
  ])
    assert.throws(() => channelKey({ ...base, segments }))
  assert.throws(
    () => channelKey({ ...base, thread: '42' }),
    /use_scope_segments/,
  )
  const raw = {
    messageId: 'm',
    sender: 'a',
    self: false,
    mentioned: true,
    text: 'x',
  }
  assert.equal(message({ ...raw, channel: base }).version, 1)
  const e = message({ ...raw, channel: thread('42') })
  assert.equal(e.version, 2)
  assert.notEqual(e.eventId, message({ ...raw, channel: thread('43') }).eventId)
})
test('lark replies do not invent threads and a thread cannot be replayed into its parent or sibling', () => {
  const f = JSON.parse(
    readFileSync(new URL('../examples/lark-mention.json', import.meta.url)),
  )
  Object.assign(f.event.message, { root_id: 'root', parent_id: 'p' })
  assert.ok(replay(base, f).mentioned)
  f.event.message.thread_id = '42'
  assert.throws(() => replay(base, f), /source_mismatch/)
  assert.throws(() => replay(thread('43'), f), /source_mismatch/)
  assert.ok(replay(thread('42'), f).mentioned)
})

test('telegram private topics use scope segments and stay isolated from private root and group topics', () => {
  const tgPrivate = {
    platform: 'telegram',
    bot: 'tg1',
    kind: 'private',
    peer: '10001',
  }
  const tgPrivateTopic = address({
    ...tgPrivate,
    segments: ['topic', '77'],
  })
  assert.deepEqual(tgPrivateTopic, {
    platform: 'telegram',
    bot: 'tg1',
    kind: 'private',
    peer: '10001',
    topic: null,
    segments: ['topic', '77'],
  })
  const keys = [
    tgPrivate,
    tgPrivateTopic,
    { ...tgPrivate, segments: ['topic', '78'] },
    { ...tgPrivate, kind: 'group', topic: '77' },
    { ...tgPrivate, kind: 'group', segments: ['topic', '77'] },
  ].map(channelKey)
  assert.equal(new Set(keys).size, 5)
  assert.throws(
    () => address({ ...tgPrivate, topic: '77' }),
    /invalid_topic/,
  )
  const msg = message({
    channel: tgPrivateTopic,
    messageId: 'm1',
    sender: '10001',
    self: false,
    mentioned: false,
    text: 'hello topic',
  })
  assert.equal(msg.version, 2)
  assert.deepEqual(msg.channel.segments, ['topic', '77'])
})
