import { once } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import { server } from '../src/server.mjs'

test('reject missing or short local token', () => {
  for (const v of [undefined, '', 'short']) assert.throws(() => server(v))
})

test('loopback operator API rejects browsers, invalid credentials and excessive input', async (t) => {
  const key = 'x'.repeat(40)
  const s = server(key)
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  t.after(() => s.close())
  const url = 'http://127.0.0.1:' + s.address().port + '/v1'
  const call = (extra = {}, body = '{"action":"bots.list"}') =>
    fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key,
        'content-type': 'application/json',
        ...extra,
      },
      body,
    })
  assert.equal((await call({ authorization: 'Bearer nope' })).status, 403)
  assert.equal((await call({ origin: 'https://example.org' })).status, 403)
  assert.equal((await call({}, 'a'.repeat(70000))).status, 413)
  const failed = await call({}, '{"sensitive"')
  assert.equal(failed.status, 400)
  assert.ok(!(await failed.text()).includes('sensitive'))
  const ok = await (await call()).json()
  assert.equal(ok.simulated, true)
  assert.deepEqual(ok.data.map((x) => x.platform).sort(), [
    'discord',
    'lark',
    'qq',
    'telegram',
    'weixin',
  ])
})
