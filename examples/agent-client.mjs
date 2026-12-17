import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

// A host-controlled Session client, never a shell launched by model text.
// No World, Penguin API, admin or other Session credentials in the child.
export async function exercise(
  controls,
  worker,
  cli,
  { session, hook, scope },
  task,
) {
  const token = () => randomBytes(32).toString('hex')
  const grant = token()
  const server = controls(worker, token(), { [session]: grant })
  const home = await mkdtemp(join(tmpdir(), 'im-client-'))
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    async function run(world, args) {
      const port = String(server.address().port)
      const command = world
        ? [
            fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
            'hook',
            ...args,
            '--json',
          ]
        : [resolve(cli), 'im', 'hook', ...args]
      const { stdout } = await promisify(execFile)(process.execPath, command, {
        cwd: home,
        windowsHide: true,
        timeout: 15000,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          TEMP: home,
          TMP: home,
          HOME: home,
          USERPROFILE: home,
          PENGUIN_HOME: home,
          ...(world
            ? { WORLD_HOOK_PORT: port, WORLD_HOOK_TOKEN: grant }
            : { PENGUIN_IM_PORT: port, PENGUIN_IM_TOKEN: grant }),
        },
      })
      return JSON.parse(stdout.trim().split('\n').at(-1))
    }
    const invoke = (...args) => run(false, args)
    const world = (...args) => run(true, args)
    const denied = async (...args) =>
      assert.rejects(invoke(...args), (err) => err.code === 1)
    const entries = await invoke('ls')
    assert.deepEqual(await world('ls'), entries)
    await assert.rejects(world('rotate', '--current'), /no_current_input/)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].name, hook)
    await denied('ls', '--current')
    await denied('rm', hook, '--if-version', String(entries[0].version))
    let action, error
    await task(async () => {
      try {
        const current = await invoke('ls', '--current')
        assert.deepEqual(await world('ls', '--current'), current)
        assert.equal(current.scope, scope)
        assert.equal(current.hookId, entries[0].id)
        assert.equal(current.hookVersion, entries[0].version)
        assert.equal(current.sessionId, session)
        assert.ok(current.eventId)
        action = ['rotate', '--current', '--event', current.eventId]
        const first = await world('rotate', '--current')
        assert.notEqual(first.session, session)
        assert.equal(first.version, current.hookVersion + 1)
        assert.deepEqual(await invoke(...action), first)
      } catch (e) {
        error = e
      }
    })
    if (error) throw error
    assert.ok(action, 'no active task')
    await denied(...action)
    await assert.rejects(world('rotate', '--current'), /no_current_input/)
    assert.deepEqual(await world('ls'), [])
    assert.deepEqual(await invoke('ls'), [])
  } finally {
    server.closeAllConnections()
    server.close()
    await rm(home, { recursive: true, force: true })
  }
}
