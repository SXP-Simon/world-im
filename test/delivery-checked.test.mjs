import test from 'node:test'
import assert from 'node:assert/strict'
import {
  sendChecked,
  DeliveryTracker,
  DELIVERY_STATES,
} from '../src/runtime.mjs'

const ACC_1 = 'acc_fp_111111'
const ACC_2 = 'acc_fp_222222'
const SCOPE_1 = '1'.repeat(64)
const SCOPE_2 = '2'.repeat(64)

test('sendChecked allows displayName-only rename while blocking accountFingerprint or scopeKey drift before calling sendFn', async () => {
  let calls = 0
  const sendFn = async (ctx) => {
    calls += 1
    return { messageId: 'm_out_' + calls, mode: ctx.mode }
  }

  // 1) Display name renamed from "研发群" -> "研发群(已改名)" with same accountFingerprint + scopeKey -> DELIVERED
  const ok = await sendChecked(
    {
      expectedAccountFingerprint: ACC_1,
      expectedScopeKey: SCOPE_1,
      expectedDisplayName: '研发群',
      replyExpiresAtMs: 10000,
    },
    {
      accountFingerprint: ACC_1,
      scopeKey: SCOPE_1,
      displayName: '研发群(已改名)',
    },
    sendFn,
    () => 5000,
  )
  assert.equal(ok.status, 'delivered')
  assert.equal(ok.ok, true)
  assert.equal(ok.called, true)
  assert.equal(ok.displayNameChanged, true)
  assert.equal(calls, 1)

  // 2) Account switched -> blocked_target_changed BEFORE calling sendFn
  const accSwitched = await sendChecked(
    {
      expectedAccountFingerprint: ACC_1,
      expectedScopeKey: SCOPE_1,
      replyExpiresAtMs: 10000,
    },
    {
      accountFingerprint: ACC_2,
      scopeKey: SCOPE_1,
      displayName: '研发群',
    },
    sendFn,
    () => 5000,
  )
  assert.equal(accSwitched.status, 'blocked_target_changed')
  assert.equal(accSwitched.code, 'account_fingerprint_changed')
  assert.equal(accSwitched.called, false)
  assert.equal(calls, 1)

  // 3) Alias repointed to another group/topic (scopeKey changed) -> blocked_target_changed BEFORE calling sendFn
  const scopeDrifted = await sendChecked(
    {
      expectedAccountFingerprint: ACC_1,
      expectedScopeKey: SCOPE_1,
      replyExpiresAtMs: 10000,
    },
    {
      accountFingerprint: ACC_1,
      scopeKey: SCOPE_2,
      displayName: '研发群',
    },
    sendFn,
    () => 5000,
  )
  assert.equal(scopeDrifted.status, 'blocked_target_changed')
  assert.equal(scopeDrifted.code, 'scope_key_changed')
  assert.equal(scopeDrifted.called, false)
  assert.equal(calls, 1)
})

test('sendChecked blocks expired reply TTL and never silently downgrades unless explicitly permitted', async () => {
  let calls = 0
  const sendFn = async (ctx) => {
    calls += 1
    return ctx
  }

  // Expired TTL with default allowProactiveFallback=false -> reply_expired
  const expired = await sendChecked(
    {
      expectedAccountFingerprint: ACC_1,
      expectedScopeKey: SCOPE_1,
      replyExpiresAtMs: 5000,
    },
    {
      accountFingerprint: ACC_1,
      scopeKey: SCOPE_1,
      proactiveAuthorized: true,
    },
    sendFn,
    () => 6000,
  )
  assert.equal(expired.status, 'reply_expired')
  assert.equal(expired.called, false)
  assert.equal(calls, 0)

  // Explicit allowProactiveFallback=true, but scope proactiveAuthorized=false -> still reply_expired
  const deniedFallback = await sendChecked(
    {
      expectedAccountFingerprint: ACC_1,
      expectedScopeKey: SCOPE_1,
      replyExpiresAtMs: 5000,
      allowProactiveFallback: true,
    },
    {
      accountFingerprint: ACC_1,
      scopeKey: SCOPE_1,
      proactiveAuthorized: false,
    },
    sendFn,
    () => 6000,
  )
  assert.equal(deniedFallback.status, 'reply_expired')
  assert.equal(deniedFallback.called, false)
  assert.equal(calls, 0)

  // Explicit allowProactiveFallback=true AND proactiveAuthorized=true -> delivered via proactive_fallback
  const allowedFallback = await sendChecked(
    {
      expectedAccountFingerprint: ACC_1,
      expectedScopeKey: SCOPE_1,
      replyExpiresAtMs: 5000,
      allowProactiveFallback: true,
    },
    {
      accountFingerprint: ACC_1,
      scopeKey: SCOPE_1,
      proactiveAuthorized: true,
    },
    sendFn,
    () => 6000,
  )
  assert.equal(allowedFallback.status, 'delivered')
  assert.equal(allowedFallback.deliveryMode, 'proactive_fallback')
  assert.equal(allowedFallback.fallbackUsed, true)
  assert.equal(calls, 1)
})

test('sendChecked records uncertain on ambiguous network/timeout error and DeliveryTracker refuses automatic retry', async () => {
  let now = 1000
  let sendCalls = 0
  const tracker = new DeliveryTracker({ now: () => now })

  const created = tracker.create({
    deliveryId: 'dlv-timeout-1',
    taskId: 'task-1',
    expectedAccountFingerprint: ACC_1,
    expectedScopeKey: SCOPE_1,
    displayName: '发布群',
    replyExpiresAtMs: 60000,
  })
  assert.equal(created.status, 'waiting')

  // Foreground wait times out while background task continues running
  now = 12000
  const deferred = tracker.defer('dlv-timeout-1')
  assert.equal(deferred.status, 'running_deferred')
  assert.equal(deferred.foregroundTimedOut, true)
  assert.equal(deferred.taskState, 'running')

  // Background task finishes and attempts send, which times out ambiguously
  now = 25000
  const uncertain = await tracker.deliver(
    'dlv-timeout-1',
    { accountFingerprint: ACC_1, scopeKey: SCOPE_1, displayName: '发布群' },
    async () => {
      sendCalls += 1
      throw new Error('ETIMEDOUT')
    },
  )
  assert.equal(uncertain.status, 'uncertain')
  assert.equal(uncertain.called, true)
  assert.equal(uncertain.autoRetryAllowed, false)
  assert.equal(sendCalls, 1)

  // Subsequent automatic retry attempt MUST be refused without calling sendFn again!
  now = 26000
  const refusedRetry = await tracker.deliver(
    'dlv-timeout-1',
    { accountFingerprint: ACC_1, scopeKey: SCOPE_1, displayName: '发布群' },
    async () => {
      sendCalls += 1
      return { ok: true }
    },
  )
  assert.equal(refusedRetry.status, 'uncertain')
  assert.equal(refusedRetry.code, 'uncertain_locked')
  assert.equal(refusedRetry.called, false)
  assert.equal(sendCalls, 1)
})

test('DeliveryTracker covers all 6 states and lists records with Chinese labels', async () => {
  assert.deepEqual(DELIVERY_STATES, [
    'waiting',
    'running_deferred',
    'delivered',
    'reply_expired',
    'blocked_target_changed',
    'uncertain',
  ])

  let now = 1000
  const tracker = new DeliveryTracker({ now: () => now })

  // 1. waiting
  tracker.create({
    deliveryId: 'd-waiting',
    expectedAccountFingerprint: ACC_1,
    expectedScopeKey: SCOPE_1,
    replyExpiresAtMs: 60000,
  })

  // 2. running_deferred
  now += 100
  tracker.create({
    deliveryId: 'd-deferred',
    expectedAccountFingerprint: ACC_1,
    expectedScopeKey: SCOPE_1,
    replyExpiresAtMs: 60000,
  })
  tracker.defer('d-deferred')

  // 3. delivered (and idempotent re-deliver skips sendFn)
  now += 100
  tracker.create({
    deliveryId: 'd-delivered',
    expectedAccountFingerprint: ACC_1,
    expectedScopeKey: SCOPE_1,
    replyExpiresAtMs: 60000,
  })
  let deliveredCalls = 0
  const d3 = await tracker.deliver(
    'd-delivered',
    { accountFingerprint: ACC_1, scopeKey: SCOPE_1 },
    async () => {
      deliveredCalls += 1
      return { sent: true }
    },
  )
  assert.equal(d3.status, 'delivered')
  const d3Again = await tracker.deliver(
    'd-delivered',
    { accountFingerprint: ACC_1, scopeKey: SCOPE_1 },
    async () => {
      deliveredCalls += 1
    },
  )
  assert.equal(d3Again.code, 'already_delivered')
  assert.equal(deliveredCalls, 1)

  // 4. reply_expired
  now += 100
  tracker.create({
    deliveryId: 'd-expired',
    expectedAccountFingerprint: ACC_1,
    expectedScopeKey: SCOPE_1,
    replyExpiresAtMs: now - 1,
  })
  const d4 = await tracker.deliver(
    'd-expired',
    { accountFingerprint: ACC_1, scopeKey: SCOPE_1 },
    async () => assert.fail('must not send when expired'),
  )
  assert.equal(d4.status, 'reply_expired')

  // 5. blocked_target_changed
  now += 100
  tracker.create({
    deliveryId: 'd-blocked',
    expectedAccountFingerprint: ACC_1,
    expectedScopeKey: SCOPE_1,
    replyExpiresAtMs: now + 60000,
  })
  const d5 = await tracker.deliver(
    'd-blocked',
    { accountFingerprint: ACC_2, scopeKey: SCOPE_1 },
    async () => assert.fail('must not send when account changed'),
  )
  assert.equal(d5.status, 'blocked_target_changed')

  // 6. uncertain
  now += 100
  tracker.create({
    deliveryId: 'd-uncertain',
    expectedAccountFingerprint: ACC_1,
    expectedScopeKey: SCOPE_1,
    replyExpiresAtMs: now + 60000,
  })
  const d6 = await tracker.deliver(
    'd-uncertain',
    { accountFingerprint: ACC_1, scopeKey: SCOPE_1 },
    async () => {
      throw new Error('ECONNRESET')
    },
  )
  assert.equal(d6.status, 'uncertain')

  const all = tracker.list()
  assert.equal(all.length, 6)
  assert.deepEqual(
    all.map((r) => r.status).sort(),
    [...DELIVERY_STATES].sort(),
  )
  for (const item of all) {
    assert.ok(typeof item.statusLabel === 'string' && item.statusLabel.length > 0)
  }
  assert.equal(tracker.list({ status: 'uncertain' }).length, 1)
})
