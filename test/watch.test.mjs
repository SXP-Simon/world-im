import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { server } from '../src/server.mjs'
import { Simulator } from '../src/simulator.mjs'

const spec = { on: 'qq1/dev', match: 'mention' }
const input = {
  on: spec.on,
  messageId: 'm1',
  sender: 'sender',
  text: '第一行\n第二行',
  self: false,
  mentioned: true,
}
test('live listeners release capacity and never acknowledge a named subscription', () => {
  const s = new Simulator()
  const queued = { ...spec, subscription: 'ask', consumer: 'agent' }
  s.run('subscriptions.create', queued)
  for (let i = 0; i < 80; i++) s.watch(spec, assert.fail)()
  const events = []
  const stop = s.watch(spec, (event) => events.push(event))
  assert.throws(
    () => s.watch({ on: 'qq1/ops', match: 'message' }, assert.fail),
    /outside_scope/,
  )
  for (const extra of [
    { on: 'qq1/me' },
    { mentioned: false },
    { self: true },
    {},
    {},
  ])
    s.run('demo.inject', { ...input, ...extra })
  stop()
  s.run('demo.inject', { ...input, messageId: 'm2' })
  assert.deepEqual(events, [s.run('inbox.pull', queued).event])
  assert.equal(s.run('ls', { eventId: events[0].eventId }).reply, 'allowed')
})

for (const single of [true, false])
  test(
    single
      ? 'watch --once streams just the event on stdout, then releases its socket'
      : 'continuous watch reports receiver shutdown as a gap, never a successful EOF',
    { timeout: 15000 },
    async (t) => {
      const token = randomBytes(32).toString('hex')
      const s = server(token)
      s.listen(0, '127.0.0.1')
      await once(s, 'listening')
      const port = String(s.address().port)
      const child = spawn(
        process.execPath,
        [
          fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
          'watch',
          spec.on,
          '--event',
          'mention',
          ...(single ? ['--once'] : []),
          '--json',
        ],
        {
          env: { ...process.env, WORLD_TOKEN: token, WORLD_PORT: port },
          windowsHide: true,
        },
      )
      t.after(() => {
        child.kill()
        s.close()
        s.closeAllConnections()
      })
      const exit = once(child, 'close')
      let output = ''
      child.stdout.setEncoding('utf8').on('data', (part) => (output += part))
      const [ready] = await once(child.stderr, 'data', {
        signal: AbortSignal.timeout(8000),
      })
      assert.equal(JSON.parse(ready).watching, spec.on)
      let errors = ''
      child.stderr.setEncoding('utf8').on('data', (part) => (errors += part))
      const received = once(child.stdout, 'data')
      const res = await fetch('http://127.0.0.1:' + port + '/v1', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'demo.inject', params: input }),
      })
      const sent = await res.json()
      assert.equal(sent.data.count, 1)
      await received
      if (!single) {
        s.close()
        s.closeAllConnections()
      }
      assert.equal((await exit)[0], single ? 0 : 1)
      if (!single)
        assert.deepEqual(JSON.parse(errors), { error: 'watch_disconnected' })
      assert.equal(JSON.parse(output).text, input.text)
      assert.equal(JSON.parse(output).eventId, sent.data.eventId)
      assert.equal(JSON.parse(output).scope, spec.on)
      assert.equal(JSON.parse(output).scopeId, JSON.parse(output).key)
    },
  )
