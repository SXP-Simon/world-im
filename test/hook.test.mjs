import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import { hookRequest, invokeHost } from '../src/hook.mjs'

const op = (line) => hookRequest(line.split(' ')).request
test('account defaults require a reviewed set, a single agent and a stable scope id for exceptions', async (t) => {
  const key = 'f'.repeat(64)
  const edit = 'set team --scope fs --agent ema --selection ' + key
  assert.deepEqual(op('ls --account fs'), { op: 'account.ls', account: 'fs' })
  assert.deepEqual(op('ls --accounts'), { op: 'account.ls' })
  assert.deepEqual(op(edit + ' --on mention --back origin'), {
    op: 'account.set',
    name: 'team',
    account: 'fs',
    agent: 'ema',
    back: 'origin',
    selection: key,
  })
  for (const action of ['pause', 'resume'])
    assert.deepEqual(
      op('set team --' + action + ' ' + key + ' --if-version 1'),
      { op: 'account.' + action, key, name: 'team', version: 1 },
    )
  for (const invalid of [
    'ls --accounts --account fs',
    'ls --account fs --messages',
    'ls --accounts --session s',
    'set team --scope fs --agent ema',
    'set team --pause abc --if-version 1',
    'set team --pause ' + key,
    'set team --resume ' + key + ' --pause ' + key + ' --if-version 1',
    edit + ' --session s1',
    edit + ' --share-context',
    edit + ' --observe',
    edit + ' --on message',
    edit + ' --emit each',
    edit + ' --back scope',
    edit.replace(' fs ', ' fs/team '),
  ])
    assert.throws(() => op(invalid), invalid)
  const paths = []
  const srv = createServer((req, res) => {
    paths.push(req.url)
    res.writeHead(403)
    res.end(JSON.stringify({ error: 'denied' }))
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  t.after(() => srv.close())
  for (const cmd of [
    edit,
    'ls --account fs',
    'set team --resume ' + key + ' --if-version 2',
  ]) {
    await assert.rejects(
      invokeHost(op(cmd), {
        WORLD_HOOK_PORT: String(srv.address().port),
        WORLD_HOOK_TOKEN: 'a'.repeat(48),
      }),
      /denied/,
    )
  }
  assert.deepEqual(paths, Array(3).fill('/v3/hook'))
})

test('independent output options never fall through to a legacy host', async (t) => {
  const line =
    'set daily --scope fs1/report --session s2 --on none --back scope --emit each --split line --markdown'
  const daily = op(line)
  assert.deepEqual(daily, {
    op: 'set',
    name: 'daily',
    scope: 'fs1/report',
    session: 's2',
    on: 'none',
    back: 'scope',
    emit: 'each',
    split: 'line',
    markdown: true,
  })
  for (const key of ['none', 'scope ', 'each', 'line'])
    assert.throws(() => op(line.replace(' ' + key, ' invalid ')))
  const urls = []
  const srv = createServer((req, res) => {
    urls.push(req.url)
    res.writeHead(403)
    res.end(JSON.stringify({ error: 'denied' }))
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  t.after(() => srv.close())
  const env = {
    WORLD_HOOK_PORT: String(srv.address().port),
    WORLD_HOOK_TOKEN: 'a'.repeat(48),
  }
  for (const req of [
    daily,
    op('ls --status'),
    op('set chat --session s2 --if-version 1'),
    op('set chat --session s2 --scope fs1/team --scope-id ' + 'a'.repeat(64)),
    op('set chat --scope fs1/dev --session s1 --back origin --emit none'),
  ])
    await assert.rejects(invokeHost(req, env), /denied/)
  assert.deepEqual(urls, Array(5).fill('/v2/hook'))
})
test('a saved scope selection carries both the path and key, never just the label', () => {
  const key = '1'.repeat(64)
  const pick = 'set notices --session s1 --scope fs1/team --scope-id '
  assert.deepEqual(op(pick + key), {
    op: 'set',
    name: 'notices',
    session: 's1',
    scope: { on: 'fs1/team', key },
  })
  assert.throws(() => op(pick + 'bogus'), /invalid_scope_id/)
  assert.throws(
    () => op('set notices --session s1 --if-version 1 --scope-id ' + key),
    /session_change_only/,
  )
})
test('changing only the session supplies no defaults and cannot change any policy', () => {
  const cmd = 'set chat --session s2 --if-version 1'
  assert.deepEqual(op(cmd + ' --json'), {
    op: 'set',
    name: 'chat',
    session: 's2',
    version: 1,
  })
  for (const extra of [
    '--share-context',
    '--observe',
    '--on mention',
    '--back none',
    '--split message',
    '--emit none',
    '--markdown',
  ]) {
    assert.throws(() => op(cmd + ' ' + extra), /session_change_only/)
  }
  assert.throws(() => op(cmd + ' --scope='), /scope_required/)
  assert.throws(() => op('set chat --if-version 1'), /session_required/)
})
test('hook grammar keeps the authority and generation distinct', () => {
  assert.deepEqual(
    op(
      'set chat --session s1 --scope qq1/dev --on mention --back origin --if-version 2',
    ),
    {
      op: 'set',
      name: 'chat',
      session: 's1',
      scope: 'qq1/dev',
      on: 'mention',
      back: 'origin',
      version: 2,
    },
  )
  assert.deepEqual(op('ls --session s1 --status'), {
    op: 'ls',
    session: 's1',
    status: true,
  })
  assert.deepEqual(op('ls --session s1 --messages'), {
    op: 'ls',
    session: 's1',
    messages: true,
  })
  assert.deepEqual(op('rotate --current'), { op: 'rotate', current: true })
  assert.deepEqual(op('rotate --current --event ev'), {
    op: 'rotate',
    current: true,
    event: 'ev',
  })
  assert.deepEqual(op('rotate chat --if-version 4'), {
    op: 'rotate',
    name: 'chat',
    version: 4,
  })
  assert.deepEqual(op('rm notes --if-version 2'), {
    op: 'rm',
    name: 'notes',
    version: 2,
  })
  for (const line of [
    'rm chat',
    'rm chat --if-version 0',
    'rm chat --if-version 1 --if-version 2',
    'set chat --session s1',
    'ls --current --messages',
    'ls --current --status',
    'ls --messages --status',
    'ls --token xyz',
    'rotate --current --if-version 3',
    'rotate --event evt',
    'rotate chat --current',
    'rotate chat --if-version 1 --event evt',
    'rotate chat --if-version 9007199254740992',
  ])
    assert.throws(() => op(line), line)
})

test('a real World process talks only to the host with its own credential', async (t) => {
  const token = randomBytes(32).toString('hex')
  const srv = createServer(async (req, res) => {
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/v1/hook')
    assert.equal(req.headers.authorization, 'Bearer ' + token)
    let s = ''
    for await (const chunk of req) s += chunk
    const input = JSON.parse(s)
    if (input.op === 'rm') {
      res.writeHead(400)
      res.end(JSON.stringify({ error: 'stale_hook' }))
    } else res.end(JSON.stringify({ result: input }))
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  t.after(() => srv.close())
  const env = {
    WORLD_HOOK_TOKEN: token,
    WORLD_HOOK_PORT: String(srv.address().port),
  }
  const cli = (args, childEnv, group = 'hook') =>
    promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
        group,
        ...args.split(' '),
        '--json',
      ],
      { env: childEnv, windowsHide: true, timeout: 8000 },
    )
  const { stdout } = await cli('ls --current', env)
  assert.deepEqual(JSON.parse(stdout), { op: 'ls', current: true })
  for (const cmd of [
    'ls --session s1',
    'set chat --session s1 --scope qq1/dev',
  ]) {
    const old = await cli(cmd, env)
    assert.equal((await cli(cmd, env, 'binding')).stdout, old.stdout)
  }
  await assert.rejects(
    cli('rm missing --if-version 3', env, 'binding'),
    /stale_hook/,
  )
  await assert.rejects(
    cli('rotate chat --if-version 1', env, 'binding'),
    /unknown_binding_operation/,
  )
  await assert.rejects(cli('ls', {}, 'binding'), /hook_host_not_configured/)
  await assert.rejects(cli('ls', {}), /hook_host_not_configured/)
  await assert.rejects(cli('rm missing --if-version 3', env), /stale_hook/)
  await assert.rejects(
    invokeHost({ op: 'ls' }, { ...env, WORLD_TOKEN: token }),
    /separate_service_tokens/,
  )
  await assert.rejects(
    invokeHost({ op: 'ls' }, { ...env, WORLD_HOOK_PORT: '123@x' }),
    /invalid_hook_host/,
  )
})
