import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { qqPeer, qqReceiver } from '../src/qq-receiver.mjs'
import { hub } from '../src/hub.mjs'

const token = 'h'.repeat(36)
const source = (appId, alias) =>
  qqReceiver(token, {
    appId,
    alias,
    channels: [
      { name: 'team', kind: 'group', peer: qqPeer(appId, 'group', 'peer') },
    ],
  })
test('reject duplicate keys and ambiguous platform roots', () => {
  assert.throws(
    () => hub(token, [source('1', 'one'), source('1', 'alias')]),
    /duplicate_channel/,
  )
  assert.throws(
    () => hub(token, [source('1', 'one'), source('2', 'one')]),
    /ambiguous_root/,
  )
})
test('one operator endpoint with isolated accounts, subscriptions and live taps', async (t) => {
  const a = source('1', 'one'),
    b = source('2', 'two')
  const server = hub(token, [a, b])
  t.after(() => {
    server.emit('world-stop')
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const post = (action, params = {}) =>
    fetch('http://127.0.0.1:' + server.address().port + '/v1', {
      method: 'POST',
      body: JSON.stringify({ action, params }),
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
      },
    })
  const call = async (...args) => {
    const { data, error } = await (await post(...args)).json()
    if (error) throw Error(error)
    return data
  }
  for (const s of [a, b]) s.state('ready')
  assert.deepEqual(
    (await call('ls')).map((s) => s.on),
    ['one', 'two'],
  )
  const row = await call('ls', { on: 'two/team' })
  assert.equal((await call('ls', { scopeId: row.key })).on, 'two/team')
  await assert.rejects(
    call('ls', { on: 'one/team', scopeId: row.key }),
    /scope_mismatch/,
  )
  await assert.rejects(call('ls', { eventId: 'wrong' }), /scope_only/)
  const sub = {
    consumer: 'c',
    subscription: 's',
    match: 'mention',
    on: 'one/team',
  }
  await call('subscriptions.create', sub)
  await assert.rejects(
    call('subscriptions.create', { ...sub, on: 'two/team' }),
    /subscription_conflict/,
  )
  const stream = await post('watch', { on: 'two/team' })
  const evt = {
    kind: 'group',
    openid: 'peer',
    messageId: 'same',
    senderOpenid: 'u',
    content: 'data',
  }
  b.accept(evt)
  assert.equal(await call('inbox.pull', sub), null)
  a.accept(evt)
  const packet = await call('inbox.pull', sub)
  assert.notEqual(packet.event.key, row.key)
  a.state('idle')
  await assert.rejects(call('inbox.pull', sub), /no_access/)
  b.accept({ ...evt, messageId: 'after', content: 'still watching' })
  const reader = stream.body.getReader()
  let text = ''
  while (!text.includes('still watching')) {
    const { done, value } = await reader.read()
    assert.equal(done, false)
    text += new TextDecoder().decode(value)
  }
  assert.equal(text.trim().split('\n').length, 2)
  await reader.cancel()
  await call('subscriptions.create', { ...sub, on: 'two/team' })
  assert.deepEqual(
    (await call('status')).adapters.map((x) => x.connection),
    ['idle', 'ready'],
  )
})
