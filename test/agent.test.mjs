import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('native tool runs only the event-scoped World CLI and reports no host details', async (t) => {
  const token = 'x'.repeat(44)
  const event = 'a'.repeat(64)
  const calls = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const data of req) body += data
    calls.push([req.url, req.headers.authorization, JSON.parse(body)])
    res.writeHead(calls.length === 1 ? 200 : 400, {
      'content-type': 'application/json',
    })
    res.end(
      JSON.stringify(
        calls.length === 1
          ? { result: { rotated: true, session: 's3' } }
          : { error: 'not_authorized' },
      ),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../src/agent.mjs', import.meta.url))],
    {
      env: {
        SystemRoot: process.env.SystemRoot,
        WORLD_HOOK_PORT: String(server.address().port),
        WORLD_AGENT_TOKEN: token,
        WORLD_HOOK_TOKEN: 'admin',
        WORLD_TOKEN: 'platform',
      },
      windowsHide: true,
    },
  )
  let output = ''
  child.stdout.on('data', (data) => {
    output += data
  })
  const closed = once(child, 'close')
  const call = (id, args, name = 'rotate_current') => ({
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  })
  const requests = [
    call(0, { event }),
    { id: 1, method: 'initialize' },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    call(3, { event, name: 'other' }),
    call(4, { event }, 'set'),
    call(5, { event: 'x & whoami' }),
    call(6, { event }),
    call(7, { event }),
  ]
  child.stdin.end(
    requests
      .map((r) => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n')
      .join(''),
  )
  assert.equal((await closed)[0], 0)
  const data = output
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  assert.equal(data[0].error.code, -32600)
  assert.deepEqual(
    data[2].result.tools.map((t) => t.name),
    ['rotate_current'],
  )
  for (const i of [3, 4, 5]) assert.equal(data[i].error.code, -32602)
  assert.match(data[6].result.content[0].text, /switched/)
  assert.equal(data[7].result.isError, true)
  assert.doesNotMatch(output, /xxxx|admin|s3|not_authorized/)
  assert.deepEqual(
    calls,
    [1, 2].map(() => [
      '/v1/hook',
      'Bearer ' + token,
      { op: 'rotate', current: true, event },
    ]),
  )
})

test('conversation tools relay exactly one approved text without publishing private identifiers', async (t) => {
  const calls = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const data of req) body += data
    const p = JSON.parse(body)
    calls.push([req.url, p])
    res.end(
      JSON.stringify({
        result: {
          kind: 'group',
          match: 'mention',
          automatic: 'final',
          reply: true,
          rotate: true,
          replied: true,
          secret: 'not-for-model',
        },
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../src/agent.mjs', import.meta.url))],
    {
      env: {
        SystemRoot: process.env.SystemRoot,
        WORLD_AGENT_TOKEN: 'q'.repeat(44),
        WORLD_AGENT_PROFILE: 'conversation',
        WORLD_HOOK_PORT: String(server.address().port),
      },
      windowsHide: true,
    },
  )
  const closed = once(child, 'close')
  let output = ''
  child.stdout.setEncoding('utf8').on('data', (s) => {
    output += s
  })
  const event = 'c'.repeat(64),
    text = '一段文字 & $value\n--scope other'
  const call = (name, args) => ({
    method: 'tools/call',
    params: { name, arguments: args },
  })
  child.stdin.end(
    [
      { method: 'initialize' },
      { method: 'tools/list' },
      call('inspect_current', { event }),
      call('reply_current', { event, text }),
      call('reply_current', { event, text, on: 'other' }),
      call('reply_current', { event, text: ' ' }),
      call('send', { event, text }),
    ]
      .map((p, id) => JSON.stringify({ id, jsonrpc: '2.0', ...p }) + '\n')
      .join(''),
  )
  assert.equal((await closed)[0], 0)
  const lines = output
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  assert.deepEqual(
    lines[1].result.tools.map((t) => t.name),
    ['rotate_current', 'inspect_current', 'reply_current'],
  )
  assert.deepEqual(JSON.parse(lines[2].result.content[0].text), {
    kind: 'group',
    match: 'mention',
    automatic: 'final',
    reply: true,
    rotate: true,
  })
  assert.match(lines[3].result.content[0].text, /answered once/)
  for (const i of [4, 5, 6]) assert.equal(lines[i].error.code, -32602)
  assert.doesNotMatch(output, /not-for-model|--scope other|qqqqqqq/)
  assert.deepEqual(calls, [
    ['/v1/current', { op: 'inspect', event }],
    ['/v1/current', { op: 'reply', event, text }],
  ])
})
