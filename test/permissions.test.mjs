import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { receiver } from '../src/receiver.mjs'
import { hub } from '../src/hub.mjs'

test('permissions are explicit, tied to one endpoint and never resolved via another adapter', async (t) => {
  const token = 'x'.repeat(48)
  let queries = 0
  function adapter(name, key) {
    return receiver(token, {
      rows: [
        { on: name + '/room', key, channel: { bot: name, platform: name } },
      ],
      permissions() {
        queries++
        return { proactive: 'denied' }
      },
    })
  }
  const key = 'a'.repeat(64),
    other = 'b'.repeat(64)
  const a = adapter('qa', key),
    b = adapter('qb', other)
  const server = hub(token, [a, b])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const ls = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [
            fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
            'ls',
            'qa/room',
            '--json',
            ...args,
          ],
          {
            windowsHide: true,
            env: {
              ...process.env,
              WORLD_PORT: String(server.address().port),
              WORLD_TOKEN: token,
            },
          },
        )
      ).stdout,
    )
  assert.equal((await ls()).key, key)
  const flags = ['--permissions', '--scope-id', key]
  await assert.rejects(ls(...flags), /not_ready/)
  a.state('ready')
  await assert.rejects(ls('--permissions'), /invalid_permission_query/)
  await assert.rejects(ls(...flags, '--messages'), /invalid_permission_query/)
  await assert.rejects(
    ls('--permissions', '--scope-id', other),
    /scope_mismatch/,
  )
  assert.equal(queries, 0)
  assert.deepEqual(await ls(...flags), {
    on: 'qa/room',
    scopeId: key,
    permissions: { proactive: 'denied' },
  })
  assert.equal(queries, 1)
})
