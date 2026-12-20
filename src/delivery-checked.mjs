import { requireThat } from './event.mjs'

export const DELIVERY_STATES = Object.freeze([
  'waiting',
  'running_deferred',
  'delivered',
  'reply_expired',
  'blocked_target_changed',
  'uncertain',
])

export const DELIVERY_STATE_LABELS = Object.freeze({
  waiting: '等待中',
  running_deferred: '后台运行·延迟投递',
  delivered: '已送达',
  reply_expired: '回复已过期',
  blocked_target_changed: '目标变更已拦截',
  uncertain: '结果待确认',
})

function resolveNow(now) {
  if (typeof now === 'function') return now()
  if (typeof now === 'number' && Number.isFinite(now)) return now
  return Date.now()
}

function normalizeCheckArgs(first, second) {
  requireThat(first && typeof first === 'object', 'invalid_expected_target')
  requireThat(second && typeof second === 'object', 'invalid_live_target')
  // Support canonical (expected, liveTarget) and gracefully detect swapped (liveTarget, expected)
  const firstIsExpected =
    'expectedAccountFingerprint' in first || 'expectedScopeKey' in first
  const secondIsExpected =
    'expectedAccountFingerprint' in second || 'expectedScopeKey' in second
  if (!firstIsExpected && secondIsExpected) {
    return { expected: second, liveTarget: first }
  }
  return { expected: first, liveTarget: second }
}

/**
 * dsh-im-inspired pre-send identity & TTL verification wrapper.
 * Verifies accountFingerprint, stable scopeKey (allowing displayName-only renames),
 * and original-event reply TTL BEFORE invoking sendFn.
 * Records 'uncertain' on ambiguous send failures and NEVER auto-retries.
 */
export async function sendChecked(
  expectedInput,
  liveTargetInput,
  sendFn,
  now = Date.now,
) {
  const { expected, liveTarget } = normalizeCheckArgs(
    expectedInput,
    liveTargetInput,
  )
  requireThat(typeof sendFn === 'function', 'invalid_send_fn')

  const currentNow = resolveNow(now)
  const expectedAccountFingerprint =
    expected.expectedAccountFingerprint ?? expected.accountFingerprint
  const expectedScopeKey = expected.expectedScopeKey ?? expected.scopeKey
  const replyExpiresAtMs = expected.replyExpiresAtMs
  const allowProactiveFallback = expected.allowProactiveFallback === true

  const liveAccountFingerprint = liveTarget.accountFingerprint
  const liveScopeKey = liveTarget.scopeKey
  const liveDisplayName = liveTarget.displayName ?? liveTarget.chatLabel
  const expectedDisplayName =
    expected.expectedDisplayName ?? expected.displayName ?? expected.chatLabel

  // 1. Account fingerprint check — never send through a switched bot account
  if (
    typeof expectedAccountFingerprint !== 'string' ||
    expectedAccountFingerprint.length === 0 ||
    typeof liveAccountFingerprint !== 'string' ||
    liveAccountFingerprint !== expectedAccountFingerprint
  ) {
    return {
      status: 'blocked_target_changed',
      statusLabel: DELIVERY_STATE_LABELS.blocked_target_changed,
      ok: false,
      called: false,
      retryable: false,
      code: 'account_fingerprint_changed',
      reason:
        '发送前复核失败：机器人账号指纹已变更，已拦截本次投递以防错发至其他账号',
      expected: {
        accountFingerprint: expectedAccountFingerprint,
        scopeKey: expectedScopeKey,
      },
      actual: {
        accountFingerprint: liveAccountFingerprint,
        scopeKey: liveScopeKey,
      },
    }
  }

  // 2. Stable scopeKey check — renaming displayName alone is allowed; scope drift is blocked
  if (
    typeof expectedScopeKey !== 'string' ||
    expectedScopeKey.length === 0 ||
    typeof liveScopeKey !== 'string' ||
    liveScopeKey !== expectedScopeKey
  ) {
    return {
      status: 'blocked_target_changed',
      statusLabel: DELIVERY_STATE_LABELS.blocked_target_changed,
      ok: false,
      called: false,
      retryable: false,
      code: 'scope_key_changed',
      reason:
        '发送前复核失败：目标作用域标识（scopeKey）已漂移至其他群聊或话题，已拦截发送',
      expected: {
        accountFingerprint: expectedAccountFingerprint,
        scopeKey: expectedScopeKey,
      },
      actual: {
        accountFingerprint: liveAccountFingerprint,
        scopeKey: liveScopeKey,
      },
    }
  }

  const displayNameChanged =
    expectedDisplayName !== undefined &&
    liveDisplayName !== undefined &&
    expectedDisplayName !== liveDisplayName

  // 3. Original-event reply TTL check — never silently downgrade to proactive send
  let deliveryMode = 'reply'
  let fallbackUsed = false
  if (replyExpiresAtMs !== undefined && replyExpiresAtMs <= currentNow) {
    const fallbackPermitted =
      allowProactiveFallback && liveTarget.proactiveAuthorized !== false
    if (!fallbackPermitted) {
      return {
        status: 'reply_expired',
        statusLabel: DELIVERY_STATE_LABELS.reply_expired,
        ok: false,
        called: false,
        retryable: false,
        code: 'reply_ttl_expired',
        reason: allowProactiveFallback
          ? '原消息回复已过期，且目标作用域未授权主动发言，已阻止降级发送'
          : '原消息回复有效窗口已过期，未获显式主动发言授权前禁止静默降级发送',
        expiredAtMs: replyExpiresAtMs,
        checkedAtMs: currentNow,
      }
    }
    deliveryMode = 'proactive_fallback'
    fallbackUsed = true
  }

  // 4. Invoke sendFn ONCE — on any ambiguous failure record 'uncertain' and refuse auto-retry
  try {
    const result = await sendFn({
      mode: deliveryMode,
      accountFingerprint: liveAccountFingerprint,
      scopeKey: liveScopeKey,
      ...(liveDisplayName !== undefined
        ? { displayName: liveDisplayName }
        : {}),
      displayNameChanged,
      fallbackUsed,
    })
    return {
      status: 'delivered',
      statusLabel: DELIVERY_STATE_LABELS.delivered,
      ok: true,
      called: true,
      retryable: false,
      code: fallbackUsed ? 'delivered_proactive_fallback' : 'delivered',
      deliveryMode,
      fallbackUsed,
      displayNameChanged,
      reason: fallbackUsed
        ? '原回复已过期，经显式授权已通过主动发言送达'
        : displayNameChanged
          ? '账号与稳定作用域复核通过（仅显示名变更），消息已成功送达'
          : '发送前目标复核通过，消息已成功送达',
      result,
    }
  } catch (error) {
    return {
      status: 'uncertain',
      statusLabel: DELIVERY_STATE_LABELS.uncertain,
      ok: false,
      called: true,
      retryable: false,
      autoRetryAllowed: false,
      code: 'delivery_uncertain',
      deliveryMode,
      reason:
        '发送过程出现网络异常或超时，无法确认平台是否已送达，已标记为结果待确认（uncertain）并禁止自动重试',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Decouples foreground wait timeout, background running task, and final delivery state.
 */
export class DeliveryTracker {
  #records = new Map()
  #now
  #maxRecords

  constructor({ now = Date.now, maxRecords = 1024 } = {}) {
    this.#now = now
    this.#maxRecords = maxRecords
  }

  create({
    deliveryId,
    taskId,
    expectedAccountFingerprint,
    expectedScopeKey,
    displayName,
    foregroundTimeoutMs = 10000,
    replyExpiresAtMs,
    allowProactiveFallback = false,
  }) {
    requireThat(
      typeof deliveryId === 'string' && deliveryId.trim().length > 0,
      'invalid_delivery_id',
    )
    requireThat(!this.#records.has(deliveryId), 'duplicate_delivery_id')
    if (this.#records.size >= this.#maxRecords) {
      const oldest = this.#records.keys().next().value
      if (oldest !== undefined) this.#records.delete(oldest)
    }
    const at = this.#now()
    const record = {
      deliveryId,
      taskId: taskId ?? null,
      status: 'waiting',
      statusLabel: DELIVERY_STATE_LABELS.waiting,
      taskState: 'running',
      foregroundTimedOut: false,
      foregroundTimeoutMs,
      expectedAccountFingerprint,
      expectedScopeKey,
      displayName: displayName ?? null,
      replyExpiresAtMs,
      allowProactiveFallback: allowProactiveFallback === true,
      attempts: 0,
      createdAtMs: at,
      updatedAtMs: at,
      reason: '等待前台响应与投递',
      history: [{ status: 'waiting', at, reason: '等待前台响应与投递' }],
    }
    this.#records.set(deliveryId, record)
    return structuredClone(record)
  }

  // Transition from foreground wait to deferred background delivery when wait times out.
  defer(deliveryId, reason = '前台等待超时，后台任务继续运行，完成后将延迟投递') {
    const record = this.#records.get(deliveryId)
    requireThat(record, 'delivery_not_found')
    requireThat(
      record.status === 'waiting',
      'invalid_delivery_transition',
    )
    const at = this.#now()
    record.status = 'running_deferred'
    record.statusLabel = DELIVERY_STATE_LABELS.running_deferred
    record.foregroundTimedOut = true
    record.taskState = 'running'
    record.updatedAtMs = at
    record.reason = reason
    record.history.push({ status: 'running_deferred', at, reason })
    return structuredClone(record)
  }

  markDeferred(deliveryId, reason) {
    return this.defer(deliveryId, reason)
  }

  async deliver(deliveryId, liveTarget, sendFn, overrides = {}) {
    const record = this.#records.get(deliveryId)
    requireThat(record, 'delivery_not_found')

    // Never auto-retry an uncertain delivery!
    if (record.status === 'uncertain') {
      return {
        status: 'uncertain',
        statusLabel: DELIVERY_STATE_LABELS.uncertain,
        ok: false,
        called: false,
        retryable: false,
        autoRetryAllowed: false,
        code: 'uncertain_locked',
        reason:
          '该投递上次结果为待确认（uncertain），系统已锁定并拒绝自动重试，请人工核实后再决定',
        record: structuredClone(record),
      }
    }

    if (record.status === 'delivered') {
      return {
        status: 'delivered',
        statusLabel: DELIVERY_STATE_LABELS.delivered,
        ok: true,
        called: false,
        retryable: false,
        code: 'already_delivered',
        reason: '该投递已确认送达，跳过重复发送',
        record: structuredClone(record),
      }
    }

    const expected = {
      expectedAccountFingerprint: record.expectedAccountFingerprint,
      expectedScopeKey: record.expectedScopeKey,
      expectedDisplayName: record.displayName ?? undefined,
      replyExpiresAtMs:
        overrides.replyExpiresAtMs ?? record.replyExpiresAtMs,
      allowProactiveFallback:
        overrides.allowProactiveFallback ?? record.allowProactiveFallback,
    }

    const outcome = await sendChecked(expected, liveTarget, sendFn, this.#now)
    const at = this.#now()
    if (outcome.called) record.attempts += 1
    record.status = outcome.status
    record.statusLabel = DELIVERY_STATE_LABELS[outcome.status]
    record.taskState = 'completed'
    record.updatedAtMs = at
    record.reason = outcome.reason
    if (liveTarget?.displayName ?? liveTarget?.chatLabel) {
      record.displayName = liveTarget.displayName ?? liveTarget.chatLabel
    }
    record.history.push({
      status: outcome.status,
      at,
      code: outcome.code,
      reason: outcome.reason,
    })

    return {
      ...outcome,
      record: structuredClone(record),
    }
  }

  get(deliveryId) {
    const record = this.#records.get(deliveryId)
    return record ? structuredClone(record) : null
  }

  list({ limit = 50, status } = {}) {
    let items = [...this.#records.values()]
    if (status) items = items.filter((r) => r.status === status)
    items.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    return items.slice(0, limit).map((r) => structuredClone(r))
  }
}
