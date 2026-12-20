import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { feishuReceiver } from '../src/feishu-receiver.mjs'

test('world call send requires an explicit live request, fixed destination and deduplication key', async (t) => {
  const token = 'c'.repeat(32)
  const host = feishuReceiver(token, {
    appId: 'app',
    tenantKey: 'tenant',
    channels: [
      { name: 'daily', chatId: 'oc_chat', send: true, receive: 'none' },
    ],
  })
  const sent = []
  host.state('ready', { selfOpenId: 'bot', send: async (p) => sent.push(p) })
  host.server.listen(0, '127.0.0.1')
  await once(host.server, 'listening')
  t.after(() => host.server.close())
  async function cli(...args) {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
        ...args,
        '--json',
      ],
      {
        windowsHide: true,
        env: {
          SystemRoot: process.env.SystemRoot,
          WORLD_TOKEN: token,
          WORLD_PORT: String(host.server.address().port),
        },
      },
    )
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (s) => {
      stdout += s
    })
    child.stderr.on('data', (s) => {
      stderr += s
    })
    child.stdin.on('error', () => {}).end('report\n')
    const [code] = await once(child, 'close')
    if (code) throw Error(JSON.parse(stderr).error)
    return JSON.parse(stdout)
  }
  const target = 'fs/daily'
  const row = await cli('ls', target)
  const request = [
    'call',
    'send',
    target,
    '--live',
    '--scope-id',
    row.key,
    '--request-id',
    'report-1',
    '--markdown',
  ]
  await assert.rejects(cli(...request, '--dry-run'), /invalid_live_send/)
  await assert.rejects(cli(...request.slice(1)), /invalid_live_send/)
  await assert.rejects(cli(...request.slice(0, 6)), /invalid_live_send/)
  for (const extra of [
    ['--request-id=another'],
    ['--scope-id', row.key],
    ['--live'],
  ])
    await assert.rejects(cli(...request, ...extra), /duplicate_option/)
  await assert.rejects(
    cli(...request.map((x) => (x === row.key ? 'a'.repeat(64) : x))),
    /scope_mismatch/,
  )
  assert.equal(sent.length, 0)
  const result = await cli(...request)
  assert.equal(result.scopeId, row.key)
  assert.equal(result.sent, sent[0].idempotencyKey)
  await assert.rejects(cli(...request), /duplicate_output/)
  await assert.rejects(
    cli(...request, '--request-id', 'new-id'),
    /duplicate_option/,
  )
  assert.deepEqual(sent, [
    {
      chatId: 'oc_chat',
      text: 'report',
      markdown: true,
      idempotencyKey: result.sent,
    },
  ])
})
