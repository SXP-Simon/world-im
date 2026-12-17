import test from 'node:test'
import assert from 'node:assert/strict'
import { Simulator } from '../src/simulator.mjs'
import { qqReceiver, qqPeer } from '../src/qq-receiver.mjs'
import { scopes } from '../src/scopes.mjs'
test('containers have no implicit access and endpoint watch filters by advertised rights', () => {
  const w = new Simulator()
  const on = 'lark1/team/thread'
  assert.throws(() => w.watch({ on }, assert.fail), /container_only/)
  assert.throws(() => w.run('send', { on, dryRun: true }), /container_only/)
  assert.throws(
    () =>
      w.run('subscriptions.create', {
        on: on + '/43',
        match: 'message',
        subscription: 'test',
        consumer: 'agent',
      }),
    /outside_scope/,
  )
  const seen = []
  const stop = w.watch({ on: on + '/43' }, (e) => seen.push(e))
  for (const [suffix, mentioned] of [
    ['42', true],
    ['43', false],
    ['43', true],
  ])
    w.run('demo.inject', {
      on: on + '/' + suffix,
      messageId: 'a',
      sender: 'user',
      text: 'ok',
      self: false,
      mentioned,
    })
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].channel.segments, ['thread', '43'])
  stop()
})
test('an alias cannot share a root with another account or walk up a level', () => {
  const a = {
    on: 'demo/team',
    key: 'k',
    channel: { platform: 'demo', bot: 'a' },
  }
  for (const on of [
    'demo//x',
    'demo/../x',
    '/demo',
    'demo/',
    'demo/%2f',
    'demo/b',
  ])
    assert.throws(() =>
      scopes(
        [a, { ...a, on, key: 'k2', channel: { ...a.channel, bot: 'b' } }],
        () => ({}),
      ),
    )
  const channels = [
    { name: 'dev', kind: 'group', peer: qqPeer('bot', 'group', 'room') },
  ]
  assert.throws(
    () =>
      qqReceiver('a'.repeat(40), {
        appId: 'bot',
        alias: 'root/nested',
        channels,
      }),
    /invalid_id/,
  )
})
