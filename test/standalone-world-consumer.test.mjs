import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const scriptPath = fileURLToPath(
  new URL('../examples/standalone-world-consumer.mjs', import.meta.url),
)

test('standalone-world-consumer.mjs has zero Penguin imports or references', async () => {
  const source = await readFile(scriptPath, 'utf8')
  assert.doesNotMatch(source, /@penguinharness/i)
  assert.doesNotMatch(source, /penguin-world-integrated/i)
  assert.doesNotMatch(source, /PENGUIN_/i)
})

test('node examples/standalone-world-consumer.mjs --self-test runs cleanly with zero Penguin env vars', async () => {
  const cleanEnv = {}
  for (const key of ['SystemRoot', 'PATH', 'Path', 'COMSPEC', 'TEMP', 'TMP']) {
    if (process.env[key] !== undefined) cleanEnv[key] = process.env[key]
  }
  assert.equal(
    Object.keys(cleanEnv).some((k) => k.toUpperCase().includes('PENGUIN')),
    false,
  )

  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    [scriptPath, '--self-test'],
    {
      env: cleanEnv,
      windowsHide: true,
      timeout: 20_000,
    },
  )

  assert.equal(stderr, '')
  const summary = JSON.parse(stdout)
  assert.equal(summary.ok, true)
  assert.equal(summary.penguinDependency, false)
  assert.equal(summary.hookFiltersSupported, true)
  assert.equal(summary.stream.totalEvents, 11)
  assert.equal(summary.stream.finalCursor, 11)
  assert.equal(summary.stream.monotonic, true)
  assert.equal(summary.stream.remainingAfterCursor, 0)
  assert.equal(summary.inbound.total, 11)
  assert.equal(summary.inbound.dispatched, 4)
  assert.equal(summary.inbound.dispatchedBySample, 3)
  assert.equal(summary.inbound.dispatchedByMention, 1)
  assert.equal(summary.inbound.dropped, 7)
  assert.equal(summary.outbound.evaluated, 4)
  assert.equal(summary.outbound.droppedDrafts, 1)
  assert.equal(summary.outbound.sent, 3)
  assert.equal(summary.outbound.redactedCount, 3)
  assert.equal(summary.sendChecked.deliveredCount, 3)
  assert.equal(summary.sendChecked.driftGuardStatus, 'blocked_target_changed')
  assert.equal(summary.deliveredMessages.length, 3)
  for (const msg of summary.deliveredMessages) {
    assert.ok(msg.text.includes('[REDACTED_IP]'))
    assert.doesNotMatch(msg.text, /\b10\.42\.0\./)
    assert.doesNotMatch(msg.text, /\b192\.168\.10\./)
    assert.equal(msg.markdown, true)
  }
})
