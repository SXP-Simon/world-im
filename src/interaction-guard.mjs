import { requireThat } from './event.mjs'

const TEXT_COMMAND_RE =
  /^\s*\/(approve|confirm|reject|deny|cancel)(?:\s+([A-Za-z0-9_.:-]{1,128}))?(?:\s+(?:v|--version\s+)([1-9][0-9]*))?\s*$/i

const ACTION_STATUS_MAP = Object.freeze({
  approve: 'approved',
  confirm: 'approved',
  'button.confirm': 'approved',
  'button.approve': 'approved',
  reject: 'rejected',
  deny: 'rejected',
  'button.reject': 'rejected',
  'button.deny': 'rejected',
  cancel: 'cancelled',
  'button.cancel': 'cancelled',
})

function normalizeStatus(action, explicitStatus) {
  if (typeof explicitStatus === 'string' && explicitStatus.length > 0)
    return explicitStatus
  const key = String(action ?? '').toLowerCase()
  return ACTION_STATUS_MAP[key] ?? 'resolved'
}

function requireNonEmptyString(value, code) {
  requireThat(typeof value === 'string' && value.trim().length > 0, code)
  return value.trim()
}

/**
 * AstrBot-inspired Interaction Idempotency & View Version Guard.
 * Enforces:
 *  - interactionId idempotency (exact replay returns cachedResult with zero re-execution)
 *  - (viewId, viewVersion) optimistic concurrency (stale_view / already_resolved)
 *  - (operatorId, scopeKey) ownership & authorization (unauthorized)
 *  - unified state machine for structured interaction.created clicks AND text fallback commands
 */
export class InteractionGuard {
  #views = new Map()
  #interactions = new Map()
  #now
  #maxViews
  #maxInteractions

  constructor({
    now = Date.now,
    maxViews = 4096,
    maxInteractions = 8192,
  } = {}) {
    this.#now = now
    this.#maxViews = maxViews
    this.#maxInteractions = maxInteractions
  }

  static parseTextCommand(text, defaults = {}) {
    if (typeof text !== 'string') return null
    const match = TEXT_COMMAND_RE.exec(text)
    if (!match) return null
    const rawVerb = match[1].toLowerCase()
    const parsedViewId = match[2] ?? defaults.viewId
    const parsedVersion =
      match[3] !== undefined ? Number(match[3]) : defaults.viewVersion
    if (!parsedViewId) return null
    return {
      action: rawVerb,
      viewId: parsedViewId,
      ...(parsedVersion !== undefined ? { viewVersion: parsedVersion } : {}),
    }
  }

  registerView({
    viewId,
    scopeKey,
    allowedOperators,
    initialVersion = 1,
    status = 'pending',
    expiresAtMs,
    metadata,
  }) {
    const id = requireNonEmptyString(viewId, 'invalid_view_id')
    const scope = requireNonEmptyString(scopeKey, 'invalid_scope_key')
    requireThat(
      Number.isSafeInteger(initialVersion) && initialVersion >= 1,
      'invalid_view_version',
    )
    requireThat(!this.#views.has(id), 'duplicate_view_id')
    if (this.#views.size >= this.#maxViews) {
      const oldest = this.#views.keys().next().value
      if (oldest !== undefined) this.#views.delete(oldest)
    }
    let operators = null
    if (allowedOperators !== undefined && allowedOperators !== null) {
      const arr = Array.isArray(allowedOperators)
        ? allowedOperators
        : [...allowedOperators]
      operators = new Set(arr.map((x) => requireNonEmptyString(x, 'invalid_operator')))
    }
    const view = {
      viewId: id,
      scopeKey: scope,
      allowedOperators: operators,
      viewVersion: initialVersion,
      status,
      resolved: status !== 'pending',
      resolvedBy: null,
      resolvedAtMs: null,
      resolvedAction: null,
      createdAtMs: this.#now(),
      ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
      ...(metadata !== undefined ? { metadata: structuredClone(metadata) } : {}),
      inFlight: null,
    }
    this.#views.set(id, view)
    return this.getView(id)
  }

  updateView(viewId, { metadata, expiresAtMs } = {}) {
    const view = this.#views.get(viewId)
    requireThat(view, 'view_not_found')
    requireThat(!view.resolved, 'already_resolved')
    view.viewVersion += 1
    if (metadata !== undefined) view.metadata = structuredClone(metadata)
    if (expiresAtMs !== undefined) view.expiresAtMs = expiresAtMs
    return this.getView(viewId)
  }

  getView(viewId) {
    const view = this.#views.get(viewId)
    if (!view) return null
    return {
      viewId: view.viewId,
      scopeKey: view.scopeKey,
      allowedOperators: view.allowedOperators
        ? [...view.allowedOperators]
        : null,
      viewVersion: view.viewVersion,
      status: view.status,
      resolved: view.resolved,
      resolvedBy: view.resolvedBy,
      resolvedAtMs: view.resolvedAtMs,
      resolvedAction: view.resolvedAction,
      createdAtMs: view.createdAtMs,
      ...(view.expiresAtMs !== undefined ? { expiresAtMs: view.expiresAtMs } : {}),
      ...(view.metadata !== undefined
        ? { metadata: structuredClone(view.metadata) }
        : {}),
    }
  }

  async submit(request, executeFn) {
    requireThat(request && typeof request === 'object', 'invalid_interaction_request')
    const source = request.source ?? (request.text !== undefined ? 'text_fallback' : 'interaction')
    let viewId = request.viewId
    let action = request.action
    let viewVersion = request.viewVersion

    if (source === 'text_fallback' && typeof request.text === 'string') {
      const parsed = InteractionGuard.parseTextCommand(request.text, {
        viewId,
        viewVersion,
      })
      if (!parsed) {
        return {
          status: 'invalid_command',
          ok: false,
          source,
          reason: '无法识别的文本回退审批指令（支持 /approve、/confirm、/reject、/cancel）',
        }
      }
      action = parsed.action
      viewId = parsed.viewId
      if (parsed.viewVersion !== undefined) viewVersion = parsed.viewVersion
    }

    const interactionId = requireNonEmptyString(
      request.interactionId,
      'invalid_interaction_id',
    )
    const normalizedViewId = requireNonEmptyString(viewId, 'invalid_view_id')
    const operatorId = requireNonEmptyString(
      request.operatorId,
      'invalid_operator_id',
    )
    const scopeKey = requireNonEmptyString(request.scopeKey, 'invalid_scope_key')
    const normalizedAction = requireNonEmptyString(action, 'invalid_action')
    const terminal = request.terminal !== false

    // Serialize concurrent attempts on the same view so Promise.all races
    // produce deterministic accepted / duplicate / already_resolved results.
    const existingView = this.#views.get(normalizedViewId)
    if (existingView?.inFlight) {
      await existingView.inFlight.catch(() => {})
    }

    // 1. Idempotency check by interactionId
    const cached = this.#interactions.get(interactionId)
    if (cached) {
      if (
        cached.operatorId !== operatorId ||
        cached.scopeKey !== scopeKey ||
        cached.viewId !== normalizedViewId
      ) {
        return {
          status: 'unauthorized',
          ok: false,
          interactionId,
          viewId: normalizedViewId,
          source,
          reason: '交互编号已被其他操作者或作用域占用，拒绝越权复用',
        }
      }
      return {
        status: 'duplicate',
        ok: true,
        duplicate: true,
        interactionId,
        viewId: normalizedViewId,
        viewVersion: cached.viewVersion,
        resolvedStatus: cached.status,
        source,
        cachedResult: structuredClone(cached.result),
        reason: '重复交互请求已幂等拦截，直接返回首次执行结果，未重复执行',
      }
    }

    // 2. View lookup
    const view = this.#views.get(normalizedViewId)
    if (!view) {
      return {
        status: 'not_found',
        ok: false,
        interactionId,
        viewId: normalizedViewId,
        source,
        reason: `目标交互视图 "${normalizedViewId}" 不存在`,
      }
    }

    // 3. Scope & operator ownership validation
    if (view.scopeKey !== scopeKey) {
      return {
        status: 'unauthorized',
        ok: false,
        interactionId,
        viewId: normalizedViewId,
        source,
        reason: '操作来源作用域与交互视图所属作用域不匹配，已拒绝越权提交',
      }
    }
    if (view.allowedOperators && !view.allowedOperators.has(operatorId)) {
      return {
        status: 'unauthorized',
        ok: false,
        interactionId,
        viewId: normalizedViewId,
        source,
        reason: `操作者 "${operatorId}" 不在允许处理的授权名单中，已拒绝提交`,
      }
    }

    // 4. Expiry check
    if (view.expiresAtMs !== undefined && view.expiresAtMs <= this.#now()) {
      return {
        status: 'expired',
        ok: false,
        interactionId,
        viewId: normalizedViewId,
        currentVersion: view.viewVersion,
        source,
        reason: '该交互视图已过有效期，请重新发起审批或交互卡片',
      }
    }

    // 5. Already resolved check (takes precedence over stale_view for concurrent 2nd user)
    if (view.resolved) {
      return {
        status: 'already_resolved',
        ok: false,
        interactionId,
        viewId: normalizedViewId,
        currentVersion: view.viewVersion,
        resolvedStatus: view.status,
        resolvedBy: view.resolvedBy,
        resolvedAtMs: view.resolvedAtMs,
        source,
        reason: `该视图已由 ${view.resolvedBy} 处理完成（当前状态：${view.status}），无法重复处理`,
      }
    }

    // 6. Optimistic concurrency check on viewVersion
    if (viewVersion !== undefined) {
      if (
        !Number.isSafeInteger(viewVersion) ||
        viewVersion !== view.viewVersion
      ) {
        return {
          status: 'stale_view',
          ok: false,
          interactionId,
          viewId: normalizedViewId,
          submittedVersion: viewVersion,
          currentVersion: view.viewVersion,
          currentStatus: view.status,
          source,
          reason: `交互视图版本已过期（提交版本 v${viewVersion}，当前最新版本 v${view.viewVersion}），请刷新页面后再操作`,
        }
      }
    }

    // 7. Execute inside per-view in-flight lock
    let releaseLock
    view.inFlight = new Promise((resolve) => {
      releaseLock = resolve
    })

    try {
      const nextStatus = terminal
        ? normalizeStatus(normalizedAction, request.resolveStatus)
        : view.status
      const nextVersion = view.viewVersion + 1
      const result =
        typeof executeFn === 'function'
          ? await executeFn({
              interactionId,
              viewId: normalizedViewId,
              viewVersion: view.viewVersion,
              nextVersion,
              operatorId,
              scopeKey,
              action: normalizedAction,
              value: request.value,
              source,
              nextStatus,
            })
          : {
              ok: true,
              action: normalizedAction,
              status: nextStatus,
              operatorId,
              source,
            }

      view.viewVersion = nextVersion
      if (terminal) {
        view.resolved = true
        view.status = nextStatus
        view.resolvedBy = operatorId
        view.resolvedAtMs = this.#now()
        view.resolvedAction = normalizedAction
      }

      if (this.#interactions.size >= this.#maxInteractions) {
        const oldestKey = this.#interactions.keys().next().value
        if (oldestKey !== undefined) this.#interactions.delete(oldestKey)
      }
      this.#interactions.set(interactionId, {
        operatorId,
        scopeKey,
        viewId: normalizedViewId,
        viewVersion: view.viewVersion,
        status: view.status,
        result: structuredClone(result),
      })

      return {
        status: 'accepted',
        ok: true,
        duplicate: false,
        interactionId,
        viewId: normalizedViewId,
        viewVersion: view.viewVersion,
        resolvedStatus: view.status,
        resolvedBy: view.resolvedBy,
        source,
        result: structuredClone(result),
        reason: '交互提交已验证并执行成功',
      }
    } finally {
      view.inFlight = null
      releaseLock()
    }
  }
}
