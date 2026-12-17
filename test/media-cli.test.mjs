import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { qqPeer, qqReceiver } from '../src/qq-receiver.mjs'
import { hub } from '../src/hub.mjs'
test('send reads bytes on the CLI side, preserves a basename and uses authenticated binary transport', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'world-upload-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const appId = '123',
    token = 'k'.repeat(48),
    on = 'qq/room'
  const host = qqReceiver(token, {
    appId,
    channels: [
      {
        name: 'room',
        kind: 'group',
        peer: qqPeer(appId, 'group', 'target'),
        targetOpenid: 'target',
        send: true,
        sendMedia: true,
      },
    ],
  })
  const server = hub(token, [host])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const uploads = []
  host.state('ready')
  host.access({
    async permissions() {
      return { allow: true }
    },
    async sendProactive() {
      assert.fail()
    },
    async prepareMedia(k, id, m) {
      uploads.push(m)
      return async (guard) => assert.ok(guard())
    },
  })
  const port = String(server.address().port)
  const key = host.runtime.run('ls', { on }).key
  const run = (id, ...opts) =>
    promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
        'call',
        'send',
        on,
        '--scope-id',
        key,
        '--request-id',
        id,
        '--live',
        '--json',
        ...opts,
      ],
      {
        windowsHide: true,
        env: {
          SystemRoot: process.env.SystemRoot,
          WORLD_PORT: port,
          WORLD_TOKEN: token,
        },
      },
    )
  const path = join(root, '样本.bin'),
    data = Buffer.alloc(131073, 255)
  await writeFile(path, data)
  const r = await run('f', '--file', path)
  assert.equal(JSON.parse(r.stdout).scopeId, key)
  assert.ok(!r.stdout.includes('样本'))
  assert.deepEqual(uploads, [{ kind: 'file', name: '样本.bin', data }])
  await assert.rejects(run('f', '--file', path), /duplicate_output/)
  await assert.rejects(
    run('z', '--file', path, '--voice', path),
    /invalid_media_send/,
  )
  await assert.rejects(run('z', '--image', path), /invalid_image/)
  await assert.rejects(run('z', '--file', root), /media_read_failed/)
  const raw = (url, headers, body) =>
    fetch('http://127.0.0.1:' + port + url, { method: 'POST', headers, body })
  const type = { 'content-type': 'application/octet-stream' }
  const auth = { authorization: 'Bearer ' + token }
  assert.equal((await raw('/v1/media', type, data)).status, 403)
  assert.equal((await raw('/v1/media', { ...type, ...auth }, data)).status, 400)
  assert.equal(
    (await raw('/v1', { 'content-type': 'application/json', ...auth }, data))
      .status,
    413,
  )
  assert.equal(uploads.length, 1)
})
