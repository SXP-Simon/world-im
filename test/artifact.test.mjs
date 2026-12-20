import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { artifactHelp, artifactRequest } from '../src/artifact.mjs'

test('approval help refers to the live host deadline instead of the entire task', () => {
  assert.match(artifactHelp, /remainingMs/)
  assert.doesNotMatch(artifactHelp, /\d+ seconds/)
})

const event = '1'.repeat(64)
const sender = 'a'.repeat(64)
const file =
  process.platform === 'win32'
    ? 'Z:\\private-holder\\absent report.txt'
    : '/private-holder/absent report.txt'
const fields = { event, binding: 'b', 'if-version': '5', sender, file }
const args = (edits = {}) => [
  'approve',
  ...Object.entries({ ...fields, ...edits }).flatMap(([key, value]) =>
    value === undefined ? [] : ['--' + key, value],
  ),
]
const expected = { event, name: 'b', version: 5, sender }

test('approval requires exactly one reviewed binding, sender, event and absolute file path', () => {
  assert.deepEqual(artifactRequest(args()).request, {
    op: 'artifact.approve',
    ...expected,
    path: file,
  })
  for (const key of Object.keys(fields)) {
    assert.throws(() => artifactRequest(args({ [key]: undefined })))
    assert.throws(() => artifactRequest([...args(), '--' + key, fields[key]]))
  }
  for (const invalid of [
    ['ls', '--current'],
    ['ls', '--file', file],
    ['send'],
    [...args(), '--live'],
    args({ event: sender.toUpperCase() }),
    args({ sender: 'nickname' }),
    args({ binding: '../other' }),
    args({ 'if-version': '0' }),
    args({ file: 'relative.txt' }),
    args({ file: '//remote/share/private.txt' }),
    args({ file: file + '\n' }),
  ])
    assert.throws(() => artifactRequest(invalid))
})

test('only the owner host gets the path and the CLI redacts success, task listings and failures', async (t) => {
  const requests = []
  const token = 'b'.repeat(48)
  let response
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    requests.push([
      req.method,
      req.url,
      req.headers.authorization,
      JSON.parse(raw),
    ])
    res.writeHead(response.error ? 400 : 200)
    res.end(JSON.stringify(response))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const cli = (cmd, env = {}) =>
    promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
        'artifact',
        ...cmd,
        '--json',
      ],
      {
        windowsHide: true,
        timeout: 8000,
        env: {
          WORLD_HOOK_PORT: String(server.address().port),
          WORLD_HOOK_TOKEN: token,
          ...env,
        },
      },
    )
  const row = { ...expected, remainingMs: 31200 }
  response = { result: [{ ...row, path: file, text: 'private' }] }
  assert.deepEqual(JSON.parse((await cli(['ls'])).stdout), [row])
  response = { result: { approved: true, path: file, artifactId: 'secret' } }
  assert.deepEqual(JSON.parse((await cli(args())).stdout), { approved: true })
  const prefix = ['POST', '/v4/hook', 'Bearer ' + token]
  assert.deepEqual(requests, [
    [...prefix, { op: 'artifact.ls' }],
    [...prefix, { op: 'artifact.approve', ...expected, path: file }],
  ])
  for (const env of [
    { WORLD_AGENT_TOKEN: token },
    { WORLD_AGENT_PROFILE: 'delegated' },
  ])
    await assert.rejects(cli(args(), env), /owner_only/)
  assert.equal(requests.length, 2)

  for (const [cmd, payload, code] of [
    [args(), { error: 'cannot open ' + file }, 'hook_request_failed'],
    [args(), { result: { path: file } }, 'approval_unconfirmed'],
    [['ls'], { result: [{ ...row, name: file }] }, 'invalid_id'],
    [['ls'], { result: [{ ...row, remainingMs: 0 }] }, 'invalid_host_response'],
  ]) {
    response = payload
    await assert.rejects(cli(cmd), (err) => {
      assert.equal(err.stdout, '')
      assert.deepEqual(JSON.parse(err.stderr), { error: code })
      return true
    })
  }
  assert.equal(requests.length, 6)
})
