import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { currentTimeout } from '../src/current.mjs'

const event = 'f'.repeat(64)
const token = 'q'.repeat(44)
const artifactId = 'A_b-'.repeat(6)
const proposalId = 'a'.repeat(24)
const names = ['group-a', 'group_b']
const text = '一段文字\n--scope other & $value'
const operations = [
  ['list_bindings', {}],
  ['propose_bindings', { mode: 'share', names }],
  ['create_report', { text }],
  ['send_artifact', { artifactId }],
]

test('only delegated listing can wait out the 25s file approval window', () => {
  assert.deepEqual(currentTimeout('list_bindings'), {
    fetchMs: 30000,
    childMs: 35000,
  })
  for (const name of [
    'rotate_current',
    'inspect_current',
    'reply_current',
    'reply',
    'propose_bindings',
    'create_report',
    'send_artifact',
  ]) {
    assert.deepEqual(currentTimeout(name), { fetchMs: 20000, childMs: 32000 })
  }
})

async function host(t, receipt) {
  const calls = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const action = JSON.parse(body)
    calls.push([req.url, req.headers.authorization, action])
    res.end(JSON.stringify({ result: receipt?.(action) }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return { calls, port: String(server.address().port) }
}

async function invoke(port, profile, args, input) {
  const child = spawn(process.execPath, args, {
    env: {
      SystemRoot: process.env.SystemRoot,
      WORLD_AGENT_PROFILE: profile,
      WORLD_AGENT_TOKEN: token,
      WORLD_HOOK_PORT: port,
    },
    windowsHide: true,
  })
  let output = ''
  child.stdout.setEncoding('utf8').on('data', (s) => {
    output += s
  })
  const closed = once(child, 'close')
  child.stdin.end(input)
  return { code: (await closed)[0], output }
}

async function agent(port, calls, profile = 'delegated') {
  const requests = [
    { method: 'initialize' },
    { method: 'tools/list' },
    ...calls.map(([name, args]) => ({
      method: 'tools/call',
      params: { name, arguments: { event, ...args } },
    })),
  ]
  const { code, output } = await invoke(
    port,
    profile,
    [fileURLToPath(new URL('../src/agent.mjs', import.meta.url))],
    requests
      .map((r, id) => JSON.stringify({ id, jsonrpc: '2.0', ...r }) + '\n')
      .join(''),
  )
  assert.equal(code, 0)
  assert.doesNotMatch(output, /host-secret|qqqqqq|--scope other/)
  const [, list, ...results] = output
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  return { tools: list.result.tools, results }
}

test('full provider tool declarations omit uniqueItems but duplicate targets never reach the host', async (t) => {
  const { port, calls } = await host(t)
  const { tools, results } = await agent(port, [
    ['propose_bindings', { mode: 'share', names: ['a', 'a'] }],
  ])
  assert.equal(tools.length, 7)
  assert.doesNotMatch(JSON.stringify(tools), /"uniqueItems":/)
  const proposal = tools.find((t) => t.name === 'propose_bindings')
  const selection = proposal.inputSchema.properties.names
  assert.equal(selection.minItems, 2)
  assert.equal(selection.maxItems, 8)
  assert.equal(results[0].error.code, -32602)
  assert.deepEqual(calls, [])
})

test('delegated tools relay only task fields and return narrow receipts', async (t) => {
  const binding = { name: names[0], scope: 'qq1/g1', version: 2 }
  const artifact = { artifactId, name: '报告.txt', size: 43 }
  const receipt = {
    bindings: {
      bindings: [{ ...binding, key: 'host-secret', session: 'host-secret' }],
      artifacts: [{ ...artifact, path: 'host-secret' }],
    },
    propose: { proposalId },
    report: { artifactId, approved: true },
    send: { sent: true },
  }
  const { calls, port } = await host(t, ({ op }) => ({
    ...receipt[op],
    internal: 'host-secret',
  }))
  const { tools, results } = await agent(port, [
    ...operations,
    ['propose_bindings', { mode: 'split', names }],
  ])
  assert.deepEqual(
    tools.map((a) => a.name),
    [
      'rotate_current',
      'inspect_current',
      'reply_current',
      ...operations.map(([name]) => name),
    ],
  )
  for (const { inputSchema } of tools)
    assert.equal(inputSchema.additionalProperties, false)
  const rotate = tools.find(t => t.name === 'rotate_current')
  assert.match(rotate.description, /private chat or a group where the bot was mentioned/)
  assert.match(rotate.description, /host decides/i)
  assert.match(rotate.description, /other bindings keep their sessions/i)
  assert.deepEqual(Object.keys(rotate.inputSchema.properties), ['event'])
  assert.match(tools[4].description, /personal confirmation/)
  assert.deepEqual(
    results.map((r) => JSON.parse(r.result.content[0].text)),
    [
      { bindings: [binding], artifacts: [artifact] },
      { pending: true },
      { artifactId, approved: true },
      { sent: true },
      { pending: true },
    ],
  )
  assert.deepEqual(
    calls,
    [
      { op: 'bindings', event },
      { op: 'propose', event, mode: 'share', names },
      { op: 'report', event, text },
      { op: 'send', event, artifactId },
      { op: 'propose', event, mode: 'split', names },
    ].map((action) => ['/v1/current', 'Bearer ' + token, action]),
  )
})

test('only the private preview can carry a confirmation code', async (t) => {
  const propose = operations[1]
  const { port } = await host(t, ({ mode }) =>
    mode === 'share'
      ? { pending: true, summary: '/confirm ' + proposalId }
      : { pending: false, proposalId },
  )
  const { results } = await agent(port, [
    propose,
    ['propose_bindings', { mode: 'split', names }],
  ])
  assert.deepEqual(JSON.parse(results[0].result.content[0].text), {
    pending: true,
  })
  assert.equal(results[1].result.isError, true)
  assert.ok(!JSON.stringify(results).includes(proposalId))
})

test('no profile upgrade, approval, path, extra target, duplicate group or oversized report', async (t) => {
  const { port, calls } = await host(t)
  for (const profile of [undefined, 'conversation']) {
    const { results } = await agent(port, operations, profile ?? '')
    for (const r of results) assert.equal(r.error.code, -32602)
  }
  const { results } = await agent(port, [
    ['list_bindings', { scope: 'other' }],
    ['confirm_bindings', { proposalId }],
    ['propose_bindings', { mode: 'share', names, approved: true }],
    ['propose_bindings', { mode: 'confirm', names }],
    ...[['a'], ['a', 'a'], ['a', '../b'], Array.from('123456789')].map(
      (names) => ['propose_bindings', { mode: 'split', names }],
    ),
    ...[
      '',
      ' leading',
      'trailing\n',
      'a\0',
      'a\x1b',
      '\ud800',
      'x'.repeat(4001),
    ].map((text) => ['create_report', { text }]),
    ['create_report', { text, path: 'other' }],
    ['send_artifact', { artifactId, target: 'other' }],
    ['send_artifact', { artifactId: '../' + artifactId }],
    ['send_artifact', { artifactId, event: 'bad' }],
  ])
  for (const r of results) assert.equal(r.error.code, -32602)
  assert.deepEqual(calls, [])
})

test('unconfirmed operations reveal no private details and do not retry', async (t) => {
  const { port, calls } = await host(t, () => ({
    bindings: [],
    artifacts: [{ artifactId, name: 'D:\\host-secret', size: 43 }],
    proposalId: 'host-secret',
    approved: false,
    artifactId,
    sent: false,
  }))
  const { results } = await agent(port, operations)
  for (const r of results) assert.equal(r.result.isError, true)
  assert.equal(calls.length, 4)
})

test('the task CLI independently rejects overrides and missing live flags', async (t) => {
  const { port, calls } = await host(t)
  for (const [profile, flags, fields] of [
    ['conversation', ['--live'], { artifactId }],
    ['delegated', [], { artifactId }],
    ['delegated', ['--live', '--event', event], { artifactId }],
    ['delegated', ['--live'], { artifactId, event }],
    ['delegated', ['--live'], { artifactId, op: 'reply' }],
    ['delegated', ['--live'], { path: 'file.txt' }],
  ]) {
    const { code, output } = await invoke(
      port,
      profile,
      [
        fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
        'call',
        'send_artifact',
        '--current',
        '--event',
        event,
        ...flags,
      ],
      JSON.stringify(fields),
    )
    assert.equal(code, 1)
    assert.equal(output, '')
  }
  assert.deepEqual(calls, [])
})
