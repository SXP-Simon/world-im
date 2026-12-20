import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { identityRequest } from '../src/identity.mjs'
import { hookRequest, invokeHost } from '../src/hook.mjs'

const sender = 'b'.repeat(64)
const group = 'begin --binding a --if-version 2 --role operator'
const steward = 'begin --binding d --if-version 7 --role steward'
const parse = (line) => identityRequest(line.split(' ')).request

test('reviewed binding versions and sender digests are mandatory for group roles', () => {
  for (const role of ['operator', 'reporter'])
    assert.deepEqual(
      parse(group.replace('operator', role) + ' --sender ' + sender),
      {
        op: 'identity.begin',
        name: 'a',
        version: 2,
        role,
        sender,
      },
    )
  assert.deepEqual(parse(steward + ' --target a@2 --target b@5'), {
    op: 'identity.begin',
    name: 'd',
    version: 7,
    role: 'steward',
    targets: [
      { name: 'a', version: 2 },
      { name: 'b', version: 5 },
    ],
  })
  assert.equal(
    parse(steward + ' --target a@2 --sender ' + sender).sender,
    sender,
  )
  assert.deepEqual(parse('confirm challenge --sender ' + sender), {
    op: 'identity.confirm',
    id: 'challenge',
    sender,
  })
  assert.deepEqual(parse('revoke grant'), {
    op: 'identity.revoke',
    id: 'grant',
  })
  for (const line of [
    group,
    group + ' --sender name',
    group + ' --sender ' + sender + ' --target b@1',
    group + ' --sender ' + sender + ' --sender ' + sender,
    group + ' --sender ' + sender + ' --binding other',
    group.replace('operator', 'owner') + ' --sender ' + sender,
    steward,
    steward + ' --target a@1 --target a@2',
    steward + ' --target d@7',
    steward + ' --target a@1@2',
    steward + ' --target a',
    steward + ' --target a@9007199254740992',
    steward + ' --target a@0',
    steward.replace(' --if-version 7', '') + ' --target a@1',
    steward +
      Array.from({ length: 9 }, (_, i) => ' --target x' + i + '@1').join(''),
    'ls --sender ' + sender,
    'ls --current',
    'pending extra',
    'confirm challenge',
    'confirm challenge --sender name',
    'confirm challenge --sender ' + sender + ' --role operator',
    'revoke',
    'revoke id extra',
    'grant owner',
  ])
    assert.throws(() => parse(line), line)
  assert.throws(() => hookRequest(['health', 'extra']))
  assert.throws(() => hookRequest(['health', '--current']))
})

test('owner commands use only /v4/hook and never retry older endpoints or accept an agent profile', async (t) => {
  const seen = []
  const token = 'c'.repeat(48)
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    seen.push([req.method, req.url, req.headers.authorization])
    const request = JSON.parse(raw)
    if (request.op === 'identity.revoke') {
      res.writeHead(403)
      res.end(JSON.stringify({ error: 'denied' }))
    } else res.end(JSON.stringify({ result: request }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const env = {
    WORLD_HOOK_PORT: String(server.address().port),
    WORLD_HOOK_TOKEN: token,
  }
  const cli = (line, childEnv = env) =>
    promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
        ...line.split(' '),
        '--json',
      ],
      { env: childEnv, windowsHide: true, timeout: 8000 },
    )
  const rows = [
    ['identity ls', { op: 'identity.ls' }],
    ['identity pending', { op: 'identity.pending' }],
    [
      'identity ' + group + ' --sender ' + sender,
      parse(group + ' --sender ' + sender),
    ],
    [
      'identity confirm id --sender ' + sender,
      parse('confirm id --sender ' + sender),
    ],
    ['binding health', { op: 'binding.health' }],
  ]
  for (const [cmd, expected] of rows) {
    const { stdout } = await cli(cmd)
    assert.deepEqual(JSON.parse(stdout), expected)
  }
  await assert.rejects(cli('identity revoke id'), /denied/)
  await assert.rejects(cli('hook health'), /unknown_hook_operation/)
  await assert.rejects(cli('identity ls', {}), /hook_host_not_configured/)
  await assert.rejects(
    cli('identity ls', { ...env, WORLD_AGENT_PROFILE: 'delegated' }),
    /owner_only/,
  )
  await assert.rejects(
    invokeHost({ op: 'binding.health' }, { ...env, WORLD_AGENT_TOKEN: token }),
    /owner_only/,
  )
  assert.deepEqual(
    seen,
    Array(rows.length + 1).fill(['POST', '/v4/hook', 'Bearer ' + token]),
  )
})
