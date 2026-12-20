import test from 'node:test'
import assert from 'node:assert/strict'
import { InteractionGuard } from '../src/runtime.mjs'

const SCOPE_A = 'a'.repeat(64)
const SCOPE_B = 'b'.repeat(64)

test('interactionId idempotency replays cached result with ZERO re-execution', async () => {
  let executions = 0
  const guard = new InteractionGuard()
  guard.registerView({
    viewId: 'apr-1',
    scopeKey: SCOPE_A,
    allowedOperators: ['alice', 'bob'],
  })

  const first = await guard.submit(
    {
      interactionId: 'ix-100',
      viewId: 'apr-1',
      viewVersion: 1,
      operatorId: 'alice',
      scopeKey: SCOPE_A,
      action: 'approve',
    },
    async () => {
      executions += 1
      return { approved: true, ticket: 'T-1' }
    },
  )
  assert.equal(first.status, 'accepted')
  assert.equal(first.duplicate, false)
  assert.equal(first.viewVersion, 2)
  assert.equal(first.resolvedStatus, 'approved')
  assert.deepEqual(first.result, { approved: true, ticket: 'T-1' })
  assert.equal(executions, 1)

  // Replay exact same interactionId
  const replay = await guard.submit(
    {
      interactionId: 'ix-100',
      viewId: 'apr-1',
      viewVersion: 1,
      operatorId: 'alice',
      scopeKey: SCOPE_A,
      action: 'approve',
    },
    async () => {
      executions += 1
      return { approved: false }
    },
  )
  assert.equal(replay.status, 'duplicate')
  assert.equal(replay.duplicate, true)
  assert.equal(replay.ok, true)
  assert.deepEqual(replay.cachedResult, { approved: true, ticket: 'T-1' })
  assert.equal(executions, 1)

  // Different operator attempting to hijack the same interactionId is blocked
  const hijack = await guard.submit({
    interactionId: 'ix-100',
    viewId: 'apr-1',
    viewVersion: 1,
    operatorId: 'bob',
    scopeKey: SCOPE_A,
    action: 'approve',
  })
  assert.equal(hijack.status, 'unauthorized')
  assert.equal(executions, 1)
})

test('2-user concurrent approval race settles deterministically with already_resolved for the second user', async () => {
  let executions = 0
  const guard = new InteractionGuard()
  guard.registerView({
    viewId: 'apr-race',
    scopeKey: SCOPE_A,
    allowedOperators: ['alice', 'bob'],
  })

  const [resAlice, resBob] = await Promise.all([
    guard.submit(
      {
        interactionId: 'ix-alice',
        viewId: 'apr-race',
        viewVersion: 1,
        operatorId: 'alice',
        scopeKey: SCOPE_A,
        action: 'button.confirm',
      },
      async () => {
        await new Promise((r) => setTimeout(r, 25))
        executions += 1
        return { decidedBy: 'alice' }
      },
    ),
    guard.submit(
      {
        interactionId: 'ix-bob',
        viewId: 'apr-race',
        viewVersion: 1,
        operatorId: 'bob',
        scopeKey: SCOPE_A,
        action: 'button.reject',
      },
      async () => {
        executions += 1
        return { decidedBy: 'bob' }
      },
    ),
  ])

  assert.equal(executions, 1)
  assert.equal(resAlice.status, 'accepted')
  assert.equal(resAlice.resolvedStatus, 'approved')
  assert.equal(resBob.status, 'already_resolved')
  assert.equal(resBob.ok, false)
  assert.equal(resBob.resolvedStatus, 'approved')
  assert.equal(resBob.resolvedBy, 'alice')
  assert.equal(resBob.currentVersion, 2)
  assert.match(resBob.reason, /alice/)
})

test('stale viewVersion is rejected with currentVersion and succeeds after refreshing version', async () => {
  let executions = 0
  const guard = new InteractionGuard()
  guard.registerView({
    viewId: 'apr-stale',
    scopeKey: SCOPE_A,
    allowedOperators: ['alice'],
  })

  // View content updated -> version bumps 1 -> 2 while still pending
  const updated = guard.updateView('apr-stale', {
    metadata: { note: 'amount revised' },
  })
  assert.equal(updated.viewVersion, 2)

  // Caller clicks outdated v1 card
  const stale = await guard.submit(
    {
      interactionId: 'ix-old-click',
      viewId: 'apr-stale',
      viewVersion: 1,
      operatorId: 'alice',
      scopeKey: SCOPE_A,
      action: 'approve',
    },
    async () => {
      executions += 1
    },
  )
  assert.equal(stale.status, 'stale_view')
  assert.equal(stale.ok, false)
  assert.equal(stale.currentVersion, 2)
  assert.equal(executions, 0)

  // Caller refreshes and submits v2
  const fresh = await guard.submit(
    {
      interactionId: 'ix-fresh-click',
      viewId: 'apr-stale',
      viewVersion: 2,
      operatorId: 'alice',
      scopeKey: SCOPE_A,
      action: 'approve',
    },
    async () => {
      executions += 1
      return { ok: true }
    },
  )
  assert.equal(fresh.status, 'accepted')
  assert.equal(fresh.viewVersion, 3)
  assert.equal(executions, 1)
})

test('wrong operator and wrong scopeKey are rejected as unauthorized', async () => {
  let executions = 0
  const guard = new InteractionGuard()
  guard.registerView({
    viewId: 'apr-auth',
    scopeKey: SCOPE_A,
    allowedOperators: ['alice'],
  })

  const wrongOp = await guard.submit(
    {
      interactionId: 'ix-u1',
      viewId: 'apr-auth',
      viewVersion: 1,
      operatorId: 'mallory',
      scopeKey: SCOPE_A,
      action: 'approve',
    },
    () => {
      executions += 1
    },
  )
  assert.equal(wrongOp.status, 'unauthorized')
  assert.equal(executions, 0)

  const wrongScope = await guard.submit(
    {
      interactionId: 'ix-u2',
      viewId: 'apr-auth',
      viewVersion: 1,
      operatorId: 'alice',
      scopeKey: SCOPE_B,
      action: 'approve',
    },
    () => {
      executions += 1
    },
  )
  assert.equal(wrongScope.status, 'unauthorized')
  assert.equal(executions, 0)
})

test('text fallback commands (/confirm, /approve, /reject) enforce the exact same state machine and parity with button clicks', async () => {
  let executions = 0
  const guard = new InteractionGuard()
  guard.registerView({
    viewId: 'apr-text-1',
    scopeKey: SCOPE_A,
    allowedOperators: ['alice', 'bob'],
  })

  // Unauthorized user tries /confirm text command
  const unauthText = await guard.submit(
    {
      interactionId: 'msg-1',
      operatorId: 'eve',
      scopeKey: SCOPE_A,
      source: 'text_fallback',
      text: '/confirm apr-text-1 v1',
    },
    () => {
      executions += 1
    },
  )
  assert.equal(unauthText.status, 'unauthorized')
  assert.equal(executions, 0)

  // Authorized user sends /approve via text fallback
  const okText = await guard.submit(
    {
      interactionId: 'msg-2',
      operatorId: 'alice',
      scopeKey: SCOPE_A,
      source: 'text_fallback',
      text: '/approve apr-text-1 v1',
    },
    async ({ source, action }) => {
      executions += 1
      return { source, action, done: true }
    },
  )
  assert.equal(okText.status, 'accepted')
  assert.equal(okText.source, 'text_fallback')
  assert.equal(okText.resolvedStatus, 'approved')
  assert.equal(okText.viewVersion, 2)
  assert.equal(executions, 1)

  // Duplicate delivery of same text message is idempotent
  const dupText = await guard.submit(
    {
      interactionId: 'msg-2',
      operatorId: 'alice',
      scopeKey: SCOPE_A,
      source: 'text_fallback',
      text: '/approve apr-text-1 v1',
    },
    () => {
      executions += 1
    },
  )
  assert.equal(dupText.status, 'duplicate')
  assert.deepEqual(dupText.cachedResult, {
    source: 'text_fallback',
    action: 'approve',
    done: true,
  })
  assert.equal(executions, 1)

  // Second user clicking the structured button on the same view gets already_resolved!
  const lateButton = await guard.submit(
    {
      interactionId: 'ix-late-btn',
      viewId: 'apr-text-1',
      viewVersion: 1,
      operatorId: 'bob',
      scopeKey: SCOPE_A,
      action: 'button.confirm',
    },
    () => {
      executions += 1
    },
  )
  assert.equal(lateButton.status, 'already_resolved')
  assert.equal(lateButton.resolvedBy, 'alice')
  assert.equal(lateButton.resolvedStatus, 'approved')
  assert.equal(executions, 1)
})
