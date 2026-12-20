import test from 'node:test'
import assert from 'node:assert/strict'
import { Simulator } from '../src/simulator.mjs'

const spec = {
  subscription: 'ask',
  consumer: 'agent',
  match: 'mention',
  on: 'qq1/dev',
}
const input = {
  on: spec.on,
  messageId: '1',
  sender: 'bob',
  mentioned: true,
  self: false,
  text: 'synthetic',
}
test('same peer, separate inboxes and permissions; cannot override reply origin', () => {
  let now = 0
  const s = new Simulator(() => now)
  const { key } = s.run('subscriptions.create', spec)
  assert.notEqual(key, s.run('capabilities', { on: 'qq1/me' }).key)
  assert.equal(
    s.run('demo.inject', { ...input, on: 'qq1/me' }).status,
    'no_new_delivery',
  )
  const { eventId } = s.run('demo.inject', input)
  assert.equal(
    s.run('capabilities', { on: 'qq1/me', eventId }).reply,
    'no_matching_event',
  )
  assert.equal(s.run('capabilities', { on: spec.on, eventId }).reply, 'allowed')
  assert.equal(s.run('send', { on: spec.on, dryRun: true }).action, 'blocked')
  assert.equal(s.run('reply', { eventId, dryRun: true }).on, spec.on)
  assert.throws(() => s.run('reply', { eventId, dryRun: true, on: 'qq1/me' }))
  assert.throws(() => s.run('reply', { eventId }))
  now = 60_000
  assert.throws(() => s.run('reply', { eventId, dryRun: true }))
})
test('unknown permission fails closed; topics have independent capability records', () => {
  const s = new Simulator()
  const send = (on) => s.run('send', { on, dryRun: true })
  assert.equal(send('qq1/ops').action, 'blocked')
  assert.equal(send('tg1/team/topic/42').action, 'would_send')
  assert.equal(send('tg1/team/topic/43').action, 'blocked')
  assert.throws(() => s.run('send', { on: 'tg1/team/topic/42' }))
  assert.equal(
    s.run('demo.inject', { ...input, on: 'qq1/ops', mentioned: false }).status,
    'outside_scope',
  )
})
