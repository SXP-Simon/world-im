import { once } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import manifest from '../package.json' with { type: 'json' }

const {
  protocol,
  negotiate,
  qqReceiver,
  feishuReceiver,
  telegramReceiver,
  discordReceiver,
  cliAdapter,
  larkCliAdapter,
  hub,
  server,
} = await import(manifest.name + '/runtime')
const { protocol: contract } = await import(manifest.name + '/protocol')

test('host package exports only the embedding surface and checks version and features', () => {
  assert.equal(protocol, contract)
  for (const fn of [
    qqReceiver,
    feishuReceiver,
    telegramReceiver,
    discordReceiver,
    cliAdapter,
    larkCliAdapter,
    hub,
    server,
  ])
    assert.equal(typeof fn, 'function')
  assert.equal(
    negotiate({
      major: 1,
      required: [
        'qq.receiver',
        'qq.media',
        'inbox.lease',
        'telegram.receiver',
        'discord.receiver',
        'cli.adapter',
        'interactions',
        'message.chain',
      ],
    }),
    protocol,
  )
  assert.throws(
    () => negotiate({ major: 2, required: [] }),
    /incompatible_world_protocol/,
  )
  assert.throws(
    () => negotiate({ major: 1, required: ['not-a-feature'] }),
    /missing_world_feature/,
  )
  assert.throws(() => protocol.features.push('unexpected'))
})
test('protocol discovery is authenticated, marks simulation and does not advertise an account grant', async (t) => {
  const token = 'a'.repeat(32),
    service = server(token)
  t.after(() => service.close())
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  const ask = (params, auth = token) =>
    fetch('http://127.0.0.1:' + service.address().port + '/v1', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + auth,
      },
      body: JSON.stringify({ action: 'protocol', params }),
    })
  const params = { major: 1, required: ['scopes'] }
  assert.equal((await ask(params, 'x')).status, 403)
  assert.deepEqual(await (await ask(params)).json(), {
    simulated: true,
    data: { ...protocol, simulated: true },
  })
  assert.deepEqual(await (await ask({ ...params, major: 0 })).json(), {
    error: 'incompatible_world_protocol',
  })
  assert.deepEqual(
    await (await ask({ ...params, required: ['not-available'] })).json(),
    { error: 'missing_world_feature' },
  )
})
