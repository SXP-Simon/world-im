import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  formatStandaloneSummary,
  runStandaloneHarnessDemo,
} from '../examples/standalone-harness.mjs'

const execFileAsync = promisify(execFile)
const scriptPath = fileURLToPath(
  new URL('../examples/standalone-harness.mjs', import.meta.url),
)

function assertStandaloneSummary(summary) {
  assert.equal(summary.serverStarted, true)
  assert.ok(Number.isInteger(summary.port) && summary.port > 0)
  assert.equal(summary.protocolVersion, 1)
  assert.ok(
    summary.manifestsDiscovered >= 6,
    `expected manifestsDiscovered >= 6, got ${summary.manifestsDiscovered}`,
  )
  assert.equal(summary.compatibility.consumer, 'plain-script-harness')
  assert.equal(summary.compatibility.discordThreadStatus, 'compatible')
  assert.equal(summary.compatibility.boardResourceStatus, 'incompatible')
  assert.equal(summary.subscription.consumer, 'plain-script-harness')
  assert.equal(summary.subscription.subscription, 'ops-mention')
  assert.equal(summary.explainVerified, true)
  assert.equal(summary.explain.sideEffectsFree, true)
  assert.equal(summary.explain.ordinaryDecision, 'skipped')
  assert.equal(summary.explain.ordinaryCode, 'not_mentioned')
  assert.equal(summary.explain.mentionDecision, 'matched')
  assert.equal(summary.explain.mentionCode, 'matched')
  assert.equal(typeof summary.pulledEventId, 'string')
  assert.ok(summary.pulledEventId.length > 0)
  assert.equal(summary.pulledPayload.mentioned, true)
  assert.equal(summary.pulledPayload.partsCount, 2)
  assert.ok(summary.pulledPayload.originActions.includes('reply'))
  assert.ok(summary.pulledPayload.originActions.includes('reaction.add'))
  assert.equal(summary.deliveredState, 'delivered')
  assert.equal(summary.driftBlockedState, 'blocked_target_changed')
  assert.equal(summary.driftBlockedCode, 'scope_key_changed')
  assert.equal(summary.extensionAction.applied, 'reaction.add')
  assert.equal(summary.extensionAction.value, 'OK')
  assert.equal(summary.extensionAction.recordedCount, 1)
  assert.equal(summary.ackedEmpty, true)
  assert.equal(summary.penguinDependency, false)
}

test('runStandaloneHarnessDemo() drives world-im end-to-end with zero Penguin dependency', async () => {
  const summary = await runStandaloneHarnessDemo()
  assertStandaloneSummary(summary)

  const readable = formatStandaloneSummary(summary)
  assert.match(readable, /零 Penguin 依赖/)
  assert.match(readable, /delivered/)
  assert.match(readable, /blocked_target_changed/)
  assert.match(readable, /reaction\.add/)
})

test('node examples/standalone-harness.mjs --json runs as a real child process with zero Penguin env vars', async () => {
  // Construct a clean environment with zero PENGUIN_* variables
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
    [scriptPath, '--json'],
    {
      env: cleanEnv,
      windowsHide: true,
      timeout: 15_000,
    },
  )

  assert.equal(stderr, '')
  const summary = JSON.parse(stdout)
  assertStandaloneSummary(summary)
})

test('node examples/standalone-harness.mjs outputs readable Chinese summary without --json', async () => {
  const cleanEnv = {}
  for (const key of ['SystemRoot', 'PATH', 'Path', 'COMSPEC', 'TEMP', 'TMP']) {
    if (process.env[key] !== undefined) cleanEnv[key] = process.env[key]
  }

  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    [scriptPath],
    {
      env: cleanEnv,
      windowsHide: true,
      timeout: 15_000,
    },
  )

  assert.equal(stderr, '')
  assert.match(stdout, /world-im · 独立跨 Harness 运行示例/)
  assert.match(stdout, /plain-script-harness/)
  assert.match(stdout, /reaction\.add/)
  assert.match(stdout, /ack 后队列为空=true/)
})
