import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

test('real child processes share the service and acknowledge one event', async (t) => {
  const file = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
  const env = {
    ...process.env,
    WORLD_PORT: '0',
    WORLD_TOKEN: randomBytes(32).toString('hex'),
  }
  const service = spawn(process.execPath, [file, 'serve'], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(() => service.kill())
  const lines = createInterface({ input: service.stdout })
  const [line] = await once(lines, 'line', {
    signal: AbortSignal.timeout(10000),
  })
  env.WORLD_PORT = String(JSON.parse(line).port)
  function call(...args) {
    const child = spawnSync(process.execPath, [file, ...args, '--json'], {
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
      input:
        args[1] === 'replay'
          ? readFileSync(
              new URL('../examples/qq-mention.json', import.meta.url),
            )
          : '',
    })
    assert.equal(child.status, 0, child.stderr)
    return JSON.parse(child.stdout)
  }
  assert.deepEqual(call('ls'), call('bots', 'list'))
  assert.deepEqual(
    call('ls', 'qq1').map((r) => r.on),
    call('channels', 'list', '--bot', 'qq1').map((r) => r.alias),
  )
  assert.deepEqual(
    call('ls', 'lark1/team').children.map((r) => r.on),
    ['lark1/team/thread'],
  )
  assert.equal(call('ls', 'lark1/team/thread').length, 2)
  assert.notEqual(
    call('ls', 'lark1/team/thread/42').key,
    call('ls', 'lark1/team/thread/43').key,
  )
  assert.deepEqual(call('ls', 'weixin1').events, ['message'])
  assert.deepEqual(call('ls', 'qq1/ops').events, ['mention'])
  assert.equal(call('ls', 'qq1/dev').dryRunOnly, true)
  const oldKey = call('ls', 'lark1/team/thread/42').key
  assert.equal(call('ls', '--scope-id', oldKey).on, 'lark1/team/thread/42')
  assert.throws(
    () => call('ls', 'lark1/team/thread/43', '--scope-id', oldKey),
    /scope_mismatch/,
  )
  assert.throws(() => call('call', 'demo', 'inject'), /unknown_action/)
  assert.throws(() => call('call', 'send', 'qq1/dev'), /simulation_only/)
  const spec = call(
    'subscriptions',
    'create',
    'dev',
    '--on',
    'qq1/dev',
    '--event',
    'mention',
    '--consumer',
    'agent',
  )
  const send = [
    'demo',
    'inject',
    'qq1/dev',
    '--id',
    'm',
    '--sender',
    'a',
    '--text',
    'demo',
  ]
  call(...send)
  const pull = () => call('inbox', 'pull', 'dev', '--consumer', 'agent')
  assert.equal(pull(), null)
  call(...send, '--mention')
  const packet = pull()
  const recent = call(
    'ls',
    'qq1/dev',
    '--messages',
    '--limit',
    '20',
    '--since',
    '1h',
  )
  assert.equal(recent.messages.length, 1)
  assert.equal(recent.messages[0].mentioned, true)
  assert.equal(recent.messages[0].eventId, packet.event.eventId)
  assert.equal(recent.complete, false)
  assert.deepEqual(call('ls', 'qq1/dev', '--messages', '20'), recent)
  assert.deepEqual(
    call(
      'ls',
      'qq1/dev',
      '--messages',
      '--scope-id',
      recent.scopeId,
      '--source',
      'local',
    ),
    recent,
  )
  for (const [args, error] of [
    [['--source', 'local'], /messages_required/],
    [['--messages', '--source', 'cloud'], /invalid_source/],
    [['--messages', '--source', 'platform'], /history_scope_required/],
    [['--messages', '--scope-id', 'a'.repeat(64)], /scope_mismatch/],
    [
      ['--messages', '--source', 'platform', '--scope-id', recent.scopeId],
      /history_unsupported/,
    ],
    [
      [
        '--messages',
        '51',
        '--source',
        'platform',
        '--scope-id',
        recent.scopeId,
      ],
      /invalid_limit/,
    ],
    [
      [
        '--messages',
        '--source',
        'platform',
        '--scope-id',
        recent.scopeId,
        '--since',
        '5s',
      ],
      /history_since_unsupported/,
    ],
  ])
    assert.throws(() => call('ls', 'qq1/dev', ...args), error)
  assert.deepEqual(call('ls', 'qq1/me', '--messages').messages, [])
  assert.throws(() => call('ls', 'qq1', '--messages'), /container_only/)
  assert.throws(() => call('ls', 'qq1/me', '--limit', '1'), /messages_required/)
  assert.throws(
    () => call('ls', 'qq1/me', '--messages', '--since', '2h'),
    /invalid_since/,
  )
  assert.throws(
    () => call('ls', 'qq1/me', '--messages', '--limit', '0'),
    /invalid_limit/,
  )
  assert.throws(
    () => call('ls', 'qq1/me', '--messages', '--event', 'x'),
    /messages_scope_required/,
  )
  const ref = ['--event', packet.event.eventId]
  assert.equal(call('ls', ...ref).on, 'qq1/dev')
  assert.equal(call('ls', 'qq1/dev', ...ref).on, 'qq1/dev')
  assert.throws(() => call('ls', 'qq1/me', ...ref), /origin_only/)
  assert.equal(call('call', 'reply', ...ref, '--dry-run').on, 'qq1/dev')
  assert.equal(call('call', 'send', 'qq1/dev', '--dry-run').action, 'blocked')
  assert.equal(spec.key, packet.event.key)
  assert.equal(
    call('reply', '--event', packet.event.eventId, '--dry-run').on,
    'qq1/dev',
  )
  assert.equal(call('send', 'qq1/dev', '--dry-run').action, 'blocked')
  call('inbox', 'ack', 'dev', packet.deliveryId, '--consumer', 'agent')
  assert.equal(pull(), null)
  call('demo', 'replay', 'qq1/dev')
  assert.equal(pull().event.text, '几点集合？')
})
