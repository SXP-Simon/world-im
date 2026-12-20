import assert from 'node:assert/strict'
import test from 'node:test'
import { digest } from '../src/event.mjs'
import { qqReceiver, qqPeer } from '../src/qq-receiver.mjs'
function setup(options = {}) {
  const appId = '42',
    channels = ['a', 'b', 'p'].map((name) => {
      const kind = name === 'p' ? 'private' : 'group'
      return {
        kind,
        name,
        send: name !== 'b',
        permissions: true,
        peer: qqPeer(appId, kind, name),
        targetOpenid: name,
        ...options,
      }
    })
  let time = 123
  const host = qqReceiver('k'.repeat(48), { appId, channels }, () => time)
  const ls = (name = 'a') => host.runtime.run('ls', { on: 'qq/' + name })
  const attempt = (i, name = 'a', extra = {}) =>
    host.runtime.run('send', {
      on: 'qq/' + name,
      scopeId: ls(name).key,
      text: 'hi',
      idempotencyKey: digest([i]),
      ...extra,
    })
  const calls = []
  const access = {
    permissions: async (...a) => {
      calls.push(a)
      return { allow: true }
    },
    sendProactive: async (kind, id, text, guard) => {
      assert.ok(guard())
      calls.push([kind, id, text])
    },
  }
  host.state('ready')
  host.access(access)
  return {
    host,
    ls,
    attempt,
    calls,
    access,
    advance(ms = 60001) {
      time += ms
    },
  }
}
test('proactive QQ requires a live client, independent local opt-in and fresh per-peer approval', async () => {
  assert.throws(() => setup({ send: 'true' }), /invalid_send/)
  const { host, ls, attempt, calls, access } = setup()
  assert.equal(ls().output.scope.maxMessages, 1)
  assert.equal(ls().permissions.proactive, 'unknown')
  await assert.rejects(attempt(0, 'b'), /send_not_enabled/)
  await assert.rejects(
    attempt(1, 'a', { scopeId: ls('b').key }),
    /scope_mismatch/,
  )
  await assert.rejects(attempt(2, 'a', { markdown: true }), /invalid_output/)
  await attempt(3)
  await assert.rejects(attempt(3), /duplicate_output/)
  await attempt(4, 'p')
  assert.deepEqual(calls, [
    ['group', 'a'],
    ['group', 'a', 'hi'],
    ['c2c', 'p'],
    ['c2c', 'p', 'hi'],
  ])
  access.permissions = async () => ({ allow: false })
  await assert.rejects(attempt(5), /send_denied/)
  assert.ok(!ls().actions.includes('send'))
  assert.equal(ls('p').permissions.proactive, 'allowed')
  host.permission({ kind: 'group', openid: 'a', timestamp: 10, allow: true })
  assert.ok(ls().actions.includes('send'))
  host.state('interrupted')
  assert.ok(!ls().actions.includes('send'))
})
test('revocation during token exchange prevents POST and unknown outcomes never retry', async () => {
  const { host, attempt, access, ls } = setup()
  let sent = 0
  access.sendProactive = async (_k, _id, _t, live) => {
    host.permission({
      kind: 'group',
      openid: 'a',
      allow: false,
      timestamp: 123,
    })
    if (!live()) throw Error('send_denied')
    sent++
  }
  await assert.rejects(attempt(1), /send_denied/)
  assert.equal(sent, 0)
  assert.equal(ls().permissions.proactive, 'denied')
  access.sendProactive = async () => {
    sent++
    throw Error('raw account error')
  }
  await assert.rejects(attempt(2, 'p'), /send_unconfirmed/)
  await assert.rejects(attempt(2, 'p'), /duplicate_output/)
  assert.equal(sent, 1)
})
test('an unavailable query API or missing friendship is not a user opt-out', async () => {
  for (const [name, code] of [
    ['p', 'relationship_missing'],
    ['a', 'permission_api_denied'],
  ]) {
    const { attempt, ls, access, host, calls } = setup()
    access.permissions = async () => {
      throw Error(code)
    }
    await assert.rejects(attempt(1, name), new RegExp(code))
    assert.equal(ls(name).permissions.proactive, 'unknown')
    assert.equal(ls(name).permissions.lookupError, code)
    assert.ok(!ls(name).actions.includes('send'))
    assert.deepEqual(calls, [])
    access.permissions = async () => ({ allow: true })
    await host.runtime.run('permissions', {
      on: ls(name).on,
      scopeId: ls(name).key,
    })
    assert.equal(ls(name).permissions.lookupError, undefined)
    assert.ok(ls(name).actions.includes('send'))
  }
})
test('a full day of group attempts does not mute the other group or a DM', async () => {
  const { attempt, advance, calls } = setup({ send: true })
  for (let i = 0; i < 1000; i++) {
    if (i % 20 === 0) advance()
    await attempt(i)
  }
  advance()
  await assert.rejects(attempt(1000), /send_rate_limited/)
  await attempt(1001, 'b')
  await attempt(1002, 'p')
  assert.equal(calls.filter((c) => c.length === 3 && c[1] === 'a').length, 1000)
  advance(86400001)
  await attempt(1003)
  assert.deepEqual(calls.at(-1), ['group', 'a', 'hi'])
})
test('short private burst limits expire without blocking group sends', async () => {
  const { attempt, advance } = setup()
  for (let i = 0; i < 5; i++) await attempt(i, 'p')
  await assert.rejects(attempt(5, 'p'), /send_rate_limited/)
  await attempt(6, 'a')
  advance(1000)
  await attempt(7, 'p')
})
test('per-target budget is enforced even across unique request ids', async () => {
  const { attempt, advance, calls } = setup()
  for (let i = 0; i < 20; i++) await attempt(i)
  await assert.rejects(attempt(20), /send_rate_limited/)
  assert.equal(calls.filter((c) => c.length === 3).length, 20)
  advance()
  await attempt(21)
})
