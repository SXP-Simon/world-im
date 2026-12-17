// Cross-repository contract test. No bot credentials or model calls.
import { Simulator } from '../src/simulator.mjs'
import { spawnSync } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
assert.ok(process.argv[2], 'Pass the built Penguin CLI')
const cli = resolve(process.argv[2])
const cwd = mkdtempSync(join(tmpdir(), 'world-platforms-'))
const env = { ...process.env, PENGUIN_HOME: join(cwd, 'home') }
for (const k of ['WORLD_TOKEN', 'PENGUIN_API_TOKEN', 'PENGUIN_API_URL'])
  delete env[k]
function command(args, input) {
  const res = spawnSync(
    process.execPath,
    [cli, 'trigger', ...args, '--db', 'bench.db'],
    {
      cwd,
      env,
      input: input ? JSON.stringify(input) : '',
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    },
  )
  assert.equal(res.status, 0, res.stderr)
  return JSON.parse(res.stdout)
}
const w = new Simulator()
const cases = [
  ['qq-mention', 'qq1/dev', 'mention'],
  ['tg-topic', 'tg1/team/topic/42', 'message'],
  ['lark-mention', 'lark1/team', 'mention'],
  ['discord-mention', 'dc1/team', 'mention'],
]
const keys = new Set()
try {
  for (const [name, on, match] of cases) {
    const sub = { subscription: name, consumer: 'test', on, match }
    const { key } = w.run('subscriptions.create', sub)
    keys.add(key)
    command([
      'set',
      name,
      '--on',
      key,
      '--event',
      match,
      '--subscription',
      name,
      '--consumer',
      'test',
      '--to',
      name,
      '--back',
      'origin',
    ])
    const frame = JSON.parse(
      readFileSync(new URL(name + '.json', import.meta.url)),
    )
    assert.equal(w.run('demo.replay', { on, frame }).status, 'queued')
    assert.equal(w.run('demo.replay', { on, frame }).status, 'no_new_delivery')
  }
  assert.equal(keys.size, cases.length)
  for (const [name, on] of cases.toReversed()) {
    const sub = { subscription: name, consumer: 'test' }
    const d = w.run('inbox.pull', sub)
    const p = command(['plan', name], d)
    assert.equal(p.session, name)
    assert.equal(p.eventId, d.event.eventId)
    assert.equal(w.run('reply', { eventId: p.eventId, dryRun: true }).on, on)
    w.run('inbox.ack', { ...sub, deliveryId: d.deliveryId })
    assert.equal(w.run('inbox.pull', sub), null)
    console.log('simulation OK', name)
  }
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
