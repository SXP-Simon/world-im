// Optional interoperability check. The World server itself never imports a harness.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

assert.ok(process.argv[2], 'Pass a built Penguin CLI entry point')
const penguin = resolve(process.argv[2])
const entry = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const cwd = mkdtempSync(join(tmpdir(), 'world-interop-'))
const local = { ...process.env, PENGUIN_HOME: join(cwd, 'home') }
delete local.WORLD_TOKEN
delete local.WORLD_PORT
const env = {
  ...local,
  WORLD_TOKEN: randomBytes(32).toString('hex'),
  WORLD_PORT: '0',
}
const service = spawn(process.execPath, [entry, 'serve'], {
  cwd,
  env,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
})

function call(script, args, environment, data) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: environment,
    input: data ? JSON.stringify(data) : '',
    windowsHide: true,
    encoding: 'utf8',
    timeout: 15000,
  })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}
const world = (...args) => call(entry, [...args, '--json'], env)
const trigger = (args, data) =>
  call(penguin, ['trigger', ...args, '--db', 'routing.db'], local, data)

try {
  const lines = createInterface({ input: service.stdout })
  const [line] = await once(lines, 'line', {
    signal: AbortSignal.timeout(10000),
  })
  env.WORLD_PORT = String(JSON.parse(line).port)
  const sub = world(
    'subscriptions',
    'create',
    'ask',
    '--on',
    'qq1/dev',
    '--consumer',
    'agent',
    '--event',
    'mention',
  )
  const pull = () => world('inbox', 'pull', 'ask', '--consumer', 'agent')
  const inject = (on, ...flags) =>
    world(
      'demo',
      'inject',
      on,
      '--sender',
      'alice',
      '--id',
      'm1',
      '--text',
      '几点集合？',
      ...flags,
    )
  trigger([
    'set',
    'dev',
    '--on',
    sub.key,
    '--event',
    'mention',
    '--subscription',
    'ask',
    '--consumer',
    'agent',
    '--to',
    's1',
    '--back',
    'origin',
  ])
  inject('qq1/me', '--mention')
  inject('qq1/dev')
  assert.equal(pull(), null)
  inject('qq1/dev', '--mention')
  const packet = pull()
  const p = trigger(['explain', 'dev'], packet)
  assert.equal(p.session, 's1')
  assert.deepEqual(trigger(['plan', 'dev'], packet), p)
  assert.equal(trigger(['plan', 'dev'], pull()).reason, 'duplicate')
  const result = trigger(['preview', packet.deliveryId])
  assert.equal(result.action, 'check_world_reply')
  assert.equal(
    world('reply', '--event', result.eventId, '--dry-run').on,
    'qq1/dev',
  )
  assert.equal(world('send', 'qq1/dev', '--dry-run').action, 'blocked')
  trigger(['move', 'dev', '--from', 's1', '--to', 's2', '--if-version', '1'])
  assert.equal(trigger(['preview', p.deliveryId]).reason, 'stale_binding')
  world('inbox', 'ack', 'ask', packet.deliveryId, '--consumer', 'agent')
  assert.equal(pull(), null)
  trigger(['unset', 'dev', '--from', 's2', '--if-version', '2'])
  assert.deepEqual(trigger(['list']), [])
  console.log(
    'PASS · isolated, mentioned once, deduplicated, origin checked, stale plan blocked, acked, unbound',
  )
} finally {
  if (service.exitCode === null && service.signalCode === null) {
    const done = once(service, 'exit')
    service.kill()
    await done
  }
  rmSync(cwd, { recursive: true, force: true })
}
