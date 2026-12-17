import test from 'node:test'
import assert from 'node:assert/strict'
import { outbound } from '../src/outbound.mjs'
import { digest } from '../src/event.mjs'
const limits = { maxMessages: 2, maxChars: 10, markdown: true }
const row = {
  key: 'a',
  on: 'group',
  actions: ['send'],
  output: { scope: limits },
}
const req = {
  scopeId: 'a',
  on: 'group',
  text: 'one',
  idempotencyKey: digest(['one']),
}
test('proactive send pins both path and key, checks formatting and burns uncertain keys', async () => {
  const api = outbound(Date.now)
  let calls = 0
  const send = async () => {
    calls++
    throw Error('internal details')
  }
  for (const p of [
    { scopeId: 'b' },
    { on: 'other' },
    { target: 'other' },
    { markdown: 'true' },
    { text: 'x'.repeat(11) },
    { idempotencyKey: 'short' },
  ]) {
    await assert.rejects(api.send(row, send, { ...req, ...p }))
  }
  await assert.rejects(
    api.send({ ...row, actions: [] }, send, req),
    /send_not_enabled/,
  )
  assert.equal(calls, 0)
  const race = await Promise.allSettled([
    api.send(row, send, req),
    api.send(row, send, req),
  ])
  assert.deepEqual(
    race.map((x) => x.reason.message),
    ['send_unconfirmed', 'duplicate_output'],
  )
  assert.equal(calls, 1)
})
test('bounded parts, manual reply consumes remaining automatic eligibility', async () => {
  const api = outbound(Date.now)
  const sent = []
  const create = () => ({
    limits,
    send: async (text) => {
      sent.push(text)
    },
    count: 0,
  })
  const p = create()
  await api.reply(p, req)
  await assert.rejects(api.reply(p, req), /duplicate_output/)
  await api.reply(p, { ...req, text: 'two', idempotencyKey: digest(['two']) })
  assert.equal(p.send, undefined)
  await assert.rejects(api.reply(p, req), /no_reply_permit/)
  const q = create()
  await api.reply(q, { text: 'manual', eventId: 'e1' })
  assert.equal(q.send, undefined)
  assert.deepEqual(sent, ['one', 'two', 'manual'])
})
test('a platform error revokes any other parts without returning SDK diagnostics', async () => {
  const api = outbound(Date.now)
  const permit = {
    limits,
    count: 0,
    send: async () => {
      throw Error('private')
    },
  }
  await assert.rejects(api.reply(permit, req), /reply_unconfirmed/)
  assert.equal(permit.send, undefined)
})
