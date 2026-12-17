import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { receiver } from '../src/receiver.mjs'
import { channelKey } from '../src/event.mjs'

const channel = { kind: 'group', bot: 'app', peer: 'dev', platform: 'fixture' }
const key = channelKey(channel),
  name = 'example.mark',
  on = 'app/dev'
const row = {
  on,
  key,
  channel,
  events: ['mention'],
  receive: 'mention',
  actions: [name],
  extensions: [{ name, choices: ['OK', 'NO'] }],
}
const token = 'x'.repeat(32)
const actor = { subscription: 'current', consumer: 'test' }
function setup() {
  const host = receiver(token, { rows: [row], mode: 'test' })
  const call = host.runtime.run
  host.state('ready')
  const actions = []
  const other = { ...actor, subscription: 'other' }
  for (const sub of [actor, other])
    call('subscriptions.create', { ...sub, on, match: 'mention' })
  function accept(messageId) {
    host.accept(() => ({
      row,
      event: {
        mentioned: true,
        self: false,
        sender: 'user',
        messageId,
        text: 'hi',
      },
      extra: {
        ...actor,
        calls: new Map([
          [
            name,
            async (value) => {
              actions.push(value)
              if (value === 'NO') throw Error('internal')
            },
          ],
        ]),
      },
    }))
  }
  accept('one')
  const request = (s) => {
    const { deliveryId, event } = call('inbox.pull', s)
    return {
      ...s,
      on,
      name,
      scopeId: key,
      deliveryId,
      eventId: event.eventId,
      value: 'OK',
    }
  }
  return { host, call, actions, request, other, accept }
}
test('event actions cannot change owner, method, parameter or target', async () => {
  const { call, actions, request, other, accept } = setup()
  const p = request(actor)
  const run = (body) => call('extensions.call', body)
  const visible = () => call('ls', { on, eventId: p.eventId }).actions
  assert.deepEqual(visible(), [name])
  for (const bad of [
    request(other),
    { ...p, name: 'inbox.ack' },
    { ...p, on: 'other' },
    { ...p, value: 'other' },
    { ...p, scopeId: 'wrong' },
    { ...p, eventId: 'wrong' },
    { ...p, extra: 'redirect' },
  ])
    await assert.rejects(run(bad))
  assert.deepEqual(actions, [])
  const race = await Promise.allSettled([run(p), run(p)])
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  assert.deepEqual(visible(), [])
  assert.deepEqual(actions, ['OK'])
  call('inbox.ack', p)
  accept('two')
  const failed = { ...request(actor), value: 'NO' }
  await assert.rejects(run(failed), /action_unconfirmed/)
  await assert.rejects(run(failed), /no_action_permit/)
  assert.deepEqual(actions, ['OK', 'NO'])
})
test('ordinary CLI accepts a new adapter name without a platform switch', async (t) => {
  const { host, actions, request } = setup()
  host.server.listen(0, '127.0.0.1')
  await once(host.server, 'listening')
  t.after(() => host.server.close())
  const p = request(actor)
  const cli = (...extra) =>
    promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
        'call',
        name,
        on,
        '--event',
        p.eventId,
        '--delivery',
        p.deliveryId,
        '--scope-id',
        key,
        '--consumer',
        p.consumer,
        '--subscription',
        p.subscription,
        '--value',
        'OK',
        '--json',
        ...extra,
      ],
      {
        windowsHide: true,
        env: {
          SystemRoot: process.env.SystemRoot,
          WORLD_TOKEN: token,
          WORLD_PORT: String(host.server.address().port),
        },
      },
    )
  await assert.rejects(cli(), /invalid_extension/)
  await assert.rejects(cli('--live', '--value=OK'), /duplicate_option/)
  const { stdout } = await cli('--live')
  assert.deepEqual(JSON.parse(stdout), {
    applied: name,
    scopeId: key,
    eventId: p.eventId,
  })
  assert.deepEqual(actions, ['OK'])
})
