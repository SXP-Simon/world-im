import test from 'node:test'
import assert from 'node:assert/strict'
import { qqReceiver } from '../src/qq-receiver.mjs'
import { feishuReceiver } from '../src/feishu-receiver.mjs'

const token = 'm'.repeat(48)
const account = { appId: 'app', tenantKey: 'tenant' }
const qq = (c) => qqReceiver(token, { ...account, channels: [c] })
const fs = (...channels) => feishuReceiver(token, { ...account, channels })
const group = {
  kind: 'group',
  name: 'team',
  peer: 'a'.repeat(64),
  exclusive: true,
}
const chat = { chatId: 'oc_main', name: 'dev' }

test('QQ account enrolment is opt-in and cannot take over a shared group or private chat', () => {
  const list = (c) => qq(c).runtime.run('ls', { on: 'qq/team' })
  const normal = list(group)
  assert.equal(normal.autoSession, undefined)
  const selected = list({ ...group, autoSession: true })
  assert.deepEqual(selected, { ...normal, autoSession: true })
  for (const extra of [
    { exclusive: false },
    { kind: 'private' },
    { autoSession: 'true' },
  ])
    assert.throws(
      () => qq({ ...group, autoSession: true, ...extra }),
      /invalid_auto_session/,
    )
})

test('Feishu auto sessions apply only to the selected exact input, independent of replies', () => {
  const thread = {
    ...chat,
    thread: '42',
    threadId: 'omt_42',
    autoSession: true,
  }
  const sibling = { ...chat, thread: '43', threadId: 'omt_43' }
  const { runtime } = fs(chat, thread, sibling)
  const [{ bot }] = runtime.run('ls')
  const rows = runtime.run('ls', { on: bot })
  assert.deepEqual(
    rows.filter((r) => r.autoSession).map((r) => r.on),
    ['fs/dev/thread/42'],
  )
  const leaf = runtime.run('ls', { scopeId: rows[1].key })
  assert.equal(leaf.autoSession, true)
  assert.deepEqual(leaf.actions, [])
  assert.deepEqual(leaf.events, ['mention'])
  for (const extra of [
    { kind: 'private' },
    { receive: 'none', send: true },
    { autoSession: 1 },
  ])
    assert.throws(
      () => fs({ ...chat, autoSession: true, ...extra }),
      /invalid_auto_session/,
    )
})
