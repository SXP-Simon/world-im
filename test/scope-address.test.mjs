import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { channelKey, message } from '../src/event.mjs'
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
