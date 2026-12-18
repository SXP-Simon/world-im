import test from 'node:test'
import assert from 'node:assert/strict'
import { qqPeer, qqReceiver } from '../src/qq-receiver.mjs'

const appId = '123'
const config = (name, kind = 'group') => ({
  name,
  kind,
  peer: qqPeer(appId, kind, name + '-secret'),
  permissions: true,
})
function fixture(options = {}) {
  const channels = [
    { ...config('a'), receive: 'all', ...options },
    config('b'),
    config('p', 'private'),
  ]
  const host = qqReceiver('t'.repeat(48), { appId, channels })
  host.state('ready')
  const ls = (name = 'a') => host.runtime.run('ls', { on: 'qq/' + name })
  const get = (name = 'a') =>
    host.runtime.run('permissions', { on: 'qq/' + name, scopeId: ls(name).key })
  const event = { kind: 'group', openid: 'a-secret', timestamp: 2 }
  return { host, ls, get, event }
}
test('explicit lookup requires the matching target, private and group state stays separate', async () => {
  assert.throws(() => fixture({ targetOpenid: 'b-secret' }), /invalid_target/)
  assert.throws(() => fixture({ permissions: 'true' }), /invalid_permissions/)
  const { host, ls, get } = fixture()
  let calls = []
  host.access({
    permissions: async (...args) => {
      calls.push(args)
      return { allow: false, receive: 'all', avatar: 'secret' }
    },
  })
  await assert.rejects(get(), /target_unknown/)
  host.accept({
    kind: 'c2c',
    openid: 'p-secret',
    senderOpenid: 'p-secret',
    messageId: 'msg',
    content: 'hi',
  })
  const p = await get('p')
  assert.equal(p.permissions.proactive, 'denied')
  assert.equal(p.permissions.receive, undefined)
  assert.deepEqual(calls, [['c2c', 'p-secret']])
  const { manifest: _manifest, ...lsRuntime } = ls('p')
  assert.ok(!JSON.stringify([lsRuntime, p]).includes('secret'))
  assert.ok(!JSON.stringify([ls('p'), p]).includes('p-secret'))
  assert.ok(!JSON.stringify([ls('p'), p]).includes('"avatar"'))
  assert.equal(ls().permissions.targetKnown, false)
  host.state('idle')
  assert.equal(ls('p').permissions.targetKnown, false)
})
test('gateway updates narrow local receive policy, separate the two switches, and invalidate racing reads', async () => {
  const { host, get, ls, event } = fixture({ targetOpenid: 'a-secret' })
  let finish
  host.access({
    permissions: () =>
      new Promise((r) => {
        finish = r
      }),
  })
  const pending = get()
  host.permission({ ...event, allow: false })
  finish({ allow: true, receive: 'all' })
  await assert.rejects(pending, /permission_changed/)
  host.permission({ ...event, timestamp: 1, allow: true })
  host.permission({ ...event, receive: 'only_mention' })
  assert.equal(ls().permissions.proactive, 'denied')
  assert.equal(ls().permissions.receive, 'only_mention')
  assert.equal(host.receivesGroup('a-secret', false), false)
  assert.equal(host.receivesGroup('a-secret', true), true)
  host.permission({ ...event, openid: 'b-secret', receive: 'all' })
  assert.equal(host.receivesGroup('b-secret', false), false)
  assert.equal(ls('b').permissions.proactive, 'unknown')
  host.permission({ ...event, removed: true, timestamp: 3 })
  await assert.rejects(get(), /target_unknown/)
  host.state('interrupted')
  assert.equal(ls().permissions.proactive, 'unknown')
})
test('failed read does not keep a stale allow, and local query throttling prevents a network burst', async () => {
  const { host, get, ls } = fixture({ targetOpenid: 'a-secret' })
  let n = 0
  host.access({
    async permissions() {
      if (++n === 2) throw Error('raw peer')
      return { allow: true }
    },
  })
  assert.equal((await get()).permissions.proactive, 'allowed')
  await assert.rejects(get(), /permission_unavailable/)
  assert.equal(ls().permissions.proactive, 'unknown')
  for (let i = 0; i < 28; i++) await get()
  await assert.rejects(get(), /permission_rate_limited/)
  assert.equal(n, 30)
})
