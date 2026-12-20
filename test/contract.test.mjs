import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Simulator } from '../src/simulator.mjs'

test('published v1 example matches the exact inbox output and digest order', () => {
  const expected = JSON.parse(
    readFileSync(new URL('../contract/delivery.json', import.meta.url)),
  )
  const w = new Simulator()
  const s = {
    on: 'qq1/dev',
    consumer: 'agent',
    subscription: 'ask',
    match: 'mention',
  }
  w.run('subscriptions.create', s)
  w.run('demo.inject', {
    on: s.on,
    messageId: 'm1',
    sender: 'alice',
    mentioned: true,
    self: false,
    text: '几点集合？',
  })
  assert.deepEqual(w.run('inbox.pull', s), expected)
})
