import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

test('demo runs without a server, matches the contract and confirms its one delivery', () => {
  const env = { ...process.env, WORLD_PORT: 'invalid', WORLD_TOKEN: '' }
  const file = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
  const out = JSON.parse(
    execFileSync(process.execPath, [file, 'demo', '--json'], {
      env,
      windowsHide: true,
    }),
  )
  const expected = JSON.parse(
    readFileSync(new URL('../contract/delivery.json', import.meta.url)),
  )
  assert.equal(out.privateChat, 'no_new_delivery')
  assert.equal(out.ordinary, 'no_new_delivery')
  assert.equal(out.repeated, 'no_new_delivery')
  assert.deepEqual(out.packet, expected)
  assert.equal(out.reply.action, 'would_reply')
  assert.equal(out.send.action, 'blocked')
  assert.equal(out.afterAck, null)
})
