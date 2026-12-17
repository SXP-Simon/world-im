import assert from 'node:assert/strict'
import test from 'node:test'
import { channelKey, digest } from '../src/event.mjs'
import { receiver } from '../src/receiver.mjs'

const token = 'x'.repeat(32)
const channel = { platform: 'sample', bot: 'one', kind: 'group', peer: 'room' }
const key = channelKey(channel)
const row = {
  channel,
  key,
  on: 'one/room',
  events: [],
  recent: 3,
  receive: 'none',
  history: { enabled: true },
}
const params = {
  on: row.on,
  scopeId: key,
  messages: true,
  source: 'platform',
  limit: 1,
}
const item = { ref: digest(['history', key, '1']), text: 'hello', at: 72 }
const page = { scopeId: key, hasMore: true, omitted: 0, messages: [item] }
function fixture(readHistory, policy = row) {
  const service = receiver(token, {
    rows: [policy],
    mode: 'sample',
    readHistory,
  })
  service.state('ready')
  return {
    service,
    ls: (changes) => service.runtime.run('ls', { ...params, ...changes }),
  }
}

test('a standalone query-only adapter returns one page, without events, receipts or local records', async () => {
  let calls = 0
  const { ls, service } = fixture(async (target, count) => {
    calls++
    assert.equal(target, row)
    assert.equal(count, 1)
    return {
      ...page,
      secret: true,
      messages: [{ ...item, eventId: 'never', receipt: 'never' }],
    }
  })
  assert.deepEqual(await ls(), {
    ...page,
    on: row.on,
    source: 'platform',
    coverage: 'latest_page',
    complete: false,
  })
  assert.deepEqual(ls({ source: 'local' }).messages, [])
  assert.equal(service.runtime.run('status').queued, 0)
  await assert.rejects(ls({ scopeId: 'e'.repeat(64) }), /scope_mismatch/)
  assert.equal(calls, 1)
})
test('an empty page differs from unsupported, unauthorized and invalid results', async () => {
  const empty = fixture(async () => ({ ...page, hasMore: false, messages: [] }))
  assert.deepEqual((await empty.ls()).messages, [])
  await assert.rejects(fixture().ls(), /history_unsupported/)
  await assert.rejects(
    fixture(() => assert.fail(), { ...row, history: { enabled: false } }).ls(),
    /history_not_enabled/,
  )
  for (const [response, error] of [
    [{ ...page, scopeId: 'wrong' }, /history_scope_unconfirmed/],
    [{ ...page, omitted: 1 }, /history_unavailable/],
    [
      { ...page, messages: [{ ...item, ref: 'real_id' }] },
      /history_unavailable/,
    ],
    [
      { ...page, messages: [{ ...item, text: 't'.repeat(16385) }] },
      /history_unavailable/,
    ],
    [Error('history_denied'), /history_denied/],
    [Error('raw_sdk_error'), /history_unavailable/],
  ]) {
    await assert.rejects(
      fixture(async () => {
        if (response instanceof Error) throw response
        return response
      }).ls(),
      error,
    )
  }
})
test('a reconnect invalidates an in-flight page and a concurrent read cannot double the API cost', async () => {
  let done
  const { service, ls } = fixture(
    () =>
      new Promise((resolve) => {
        done = resolve
      }),
  )
  const first = ls()
  await assert.rejects(ls(), /history_busy/)
  service.state('interrupted')
  service.state('ready')
  done(page)
  await assert.rejects(first, /history_unavailable/)
  service.state('idle')
  await assert.rejects(ls(), /not_ready/)
})
