import { spawn } from 'node:child_process'
import { requireThat } from './event.mjs'

export const DEFAULT_HOOK_FILTER_TIMEOUT_MS = 5000
export const MAX_HOOK_FILTER_STDOUT_BYTES = 256 * 1024
const MAX_HOOK_FILTER_STDERR_BYTES = 16 * 1024

export const SECRET_ENV_KEY_PATTERN =
  /TOKEN|SECRET|KEY|PASSWORD|PASSWD|COOKIE|AUTH|CREDENTIAL|PEM/i

export const HOOK_FILTER_DIRECTIONS = Object.freeze(['inbound', 'outbound'])
export const INBOUND_HOOK_ACTIONS = Object.freeze([
  'drop',
  'defer',
  'dispatch',
])
export const OUTBOUND_HOOK_ACTIONS = Object.freeze(['drop', 'send'])

/**
 * Strips any environment variable whose name matches sensitive credential patterns
 * so external hook filter scripts never inherit platform tokens, secrets, or PEM keys.
 */
export function sanitizeHookFilterEnv(baseEnv = process.env) {
  const safe = {}
  if (!baseEnv || typeof baseEnv !== 'object') return safe
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined || value === null) continue
    if (SECRET_ENV_KEY_PATTERN.test(key)) continue
    safe[key] = String(value)
  }
  return safe
}

/**
 * Matches a hook filter scope pattern against a canonical scopeKey.
 * Supports:
 * - global wildcard: `*`
 * - prefix wildcard: `prefix/*` (matches any child path under `prefix/`)
 * - exact scopeKey match
 */
export function matchesHookFilterScope(pattern, scopeKey) {
  if (typeof pattern !== 'string' || typeof scopeKey !== 'string') return false
  const p = pattern.trim()
  const s = scopeKey.trim()
  if (!p || !s) return false
  if (p === '*') return true
  if (p === s) return true
  if (p.endsWith('/*')) {
    const prefix = p.slice(0, -1) // retains trailing '/'
    return s.startsWith(prefix) && s.length > prefix.length
  }
  return false
}

function resolveEffectiveOnError(direction, onError) {
  // Outbound hooks are strictly fail-closed so unredacted/draft replies never leak.
  if (direction === 'outbound') return 'drop'
  // Inbound hooks default to fail-closed 'drop', with explicit opt-in 'dispatch'.
  return onError === 'dispatch' ? 'dispatch' : 'drop'
}

function buildFailureResult({
  direction,
  effectiveOnError,
  error,
  reason,
  timedOut = false,
  exitCode,
  signal,
  stderr,
  durationMs,
}) {
  return {
    ok: false,
    direction,
    action: effectiveOnError,
    error,
    timedOut,
    fallbackApplied: true,
    reason,
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(signal !== undefined && signal !== null ? { signal } : {}),
    ...(stderr ? { stderr } : {}),
    durationMs,
  }
}

function parseHookOutput(rawStdout, direction, effectiveOnError, durationMs) {
  const trimmed = rawStdout.replace(/^\uFEFF/, '').trim()
  if (!trimmed) {
    return buildFailureResult({
      direction,
      effectiveOnError,
      error: 'hook_filter_invalid_json',
      reason: 'Hook filter produced empty stdout',
      durationMs,
    })
  }

  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return buildFailureResult({
      direction,
      effectiveOnError,
      error: 'hook_filter_invalid_json',
      reason: 'Hook filter stdout is not valid JSON',
      durationMs,
    })
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return buildFailureResult({
      direction,
      effectiveOnError,
      error: 'hook_filter_invalid_json',
      reason: 'Hook filter stdout JSON must be an object',
      durationMs,
    })
  }

  const action = parsed.action
  const reason =
    typeof parsed.reason === 'string' && parsed.reason.trim().length > 0
      ? parsed.reason.trim()
      : undefined

  if (direction === 'inbound') {
    if (!INBOUND_HOOK_ACTIONS.includes(action)) {
      return buildFailureResult({
        direction,
        effectiveOnError,
        error: 'hook_filter_invalid_action',
        reason: `Unsupported inbound hook action: ${String(action)}`,
        durationMs,
      })
    }
    if (action === 'drop') {
      return {
        ok: true,
        direction,
        action: 'drop',
        ...(reason !== undefined ? { reason } : {}),
        durationMs,
      }
    }
    if (action === 'defer') {
      const delayMs =
        typeof parsed.delayMs === 'number' &&
        Number.isFinite(parsed.delayMs) &&
        parsed.delayMs > 0
          ? Math.floor(parsed.delayMs)
          : 3000
      return {
        ok: true,
        direction,
        action: 'defer',
        delayMs,
        ...(reason !== undefined ? { reason } : {}),
        durationMs,
      }
    }
    return {
      ok: true,
      direction,
      action: 'dispatch',
      ...(typeof parsed.textOverride === 'string'
        ? { textOverride: parsed.textOverride }
        : {}),
      ...(reason !== undefined ? { reason } : {}),
      durationMs,
    }
  }

  // direction === 'outbound'
  if (!OUTBOUND_HOOK_ACTIONS.includes(action)) {
    return buildFailureResult({
      direction,
      effectiveOnError,
      error: 'hook_filter_invalid_action',
      reason: `Unsupported outbound hook action: ${String(action)}`,
      durationMs,
    })
  }
  if (action === 'drop') {
    return {
      ok: true,
      direction,
      action: 'drop',
      ...(reason !== undefined ? { reason } : {}),
      durationMs,
    }
  }
  return {
    ok: true,
    direction,
    action: 'send',
    ...(typeof parsed.textOverride === 'string'
      ? { textOverride: parsed.textOverride }
      : {}),
    ...(typeof parsed.markdown === 'boolean'
      ? { markdown: parsed.markdown }
      : {}),
    ...(reason !== undefined ? { reason } : {}),
    durationMs,
  }
}

/**
 * Spawns an external hook filter command with stdin/stdout JSON contract,
 * sanitized secret-free environment, strict timeout enforcement, and fail-closed defaults.
 */
export async function runHookFilterCommand({
  command,
  args = [],
  payload = {},
  timeoutMs = DEFAULT_HOOK_FILTER_TIMEOUT_MS,
  direction,
  onError,
  env,
  cwd,
} = {}) {
  requireThat(
    HOOK_FILTER_DIRECTIONS.includes(direction),
    'invalid_hook_filter_direction',
  )

  const effectiveOnError = resolveEffectiveOnError(direction, onError)
  const effectiveTimeoutMs =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.floor(timeoutMs)
      : DEFAULT_HOOK_FILTER_TIMEOUT_MS

  if (typeof command !== 'string' || command.trim().length === 0) {
    return buildFailureResult({
      direction,
      effectiveOnError,
      error: 'hook_filter_invalid_command',
      reason: 'Hook filter command must be a non-empty string',
      durationMs: 0,
    })
  }

  const safeArgs = Array.isArray(args) ? args.map((a) => String(a)) : []
  const safeEnv = sanitizeHookFilterEnv(env ?? process.env)
  const stdinObject =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? { ...payload, direction }
      : { direction }
  const stdinJson = JSON.stringify(stdinObject)
  const startedAt = Date.now()

  return new Promise((resolvePromise) => {
    let settled = false
    let timedOut = false
    let outputOverflow = false
    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutChunks = []
    const stderrChunks = []

    let child
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(result)
    }

    const terminateChild = () => {
      if (!child) return
      try {
        if (process.platform === 'win32') child.kill()
        else child.kill('SIGKILL')
      } catch {
        // Ignore already-exited child process
      }
      try {
        child.stdin?.destroy()
        child.stdout?.destroy()
        child.stderr?.destroy()
      } catch {
        // Ignore stream cleanup errors
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      terminateChild()
      finish(
        buildFailureResult({
          direction,
          effectiveOnError,
          error: 'hook_filter_timeout',
          reason: `Hook filter timed out after ${effectiveTimeoutMs}ms`,
          timedOut: true,
          durationMs: Date.now() - startedAt,
        }),
      )
    }, effectiveTimeoutMs)

    try {
      child = spawn(command, safeArgs, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: safeEnv,
        ...(cwd ? { cwd } : {}),
        windowsHide: true,
      })
    } catch (err) {
      finish(
        buildFailureResult({
          direction,
          effectiveOnError,
          error: 'hook_filter_spawn_error',
          reason: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        }),
      )
      return
    }

    child.on('error', (err) => {
      finish(
        buildFailureResult({
          direction,
          effectiveOnError,
          error: 'hook_filter_spawn_error',
          reason: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        }),
      )
    })

    child.stdout?.on('data', (chunk) => {
      if (settled || outputOverflow) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      stdoutBytes += buf.length
      if (stdoutBytes > MAX_HOOK_FILTER_STDOUT_BYTES) {
        outputOverflow = true
        terminateChild()
        finish(
          buildFailureResult({
            direction,
            effectiveOnError,
            error: 'hook_filter_output_too_large',
            reason: `Hook filter stdout exceeded ${MAX_HOOK_FILTER_STDOUT_BYTES} bytes`,
            durationMs: Date.now() - startedAt,
          }),
        )
        return
      }
      stdoutChunks.push(buf)
    })

    child.stderr?.on('data', (chunk) => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (stderrBytes >= MAX_HOOK_FILTER_STDERR_BYTES) return
      const remaining = MAX_HOOK_FILTER_STDERR_BYTES - stderrBytes
      const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf
      stderrBytes += slice.length
      stderrChunks.push(slice)
    })

    child.on('close', (code, signal) => {
      if (settled) return
      const durationMs = Date.now() - startedAt
      if (timedOut) {
        finish(
          buildFailureResult({
            direction,
            effectiveOnError,
            error: 'hook_filter_timeout',
            reason: `Hook filter timed out after ${effectiveTimeoutMs}ms`,
            timedOut: true,
            durationMs,
          }),
        )
        return
      }
      if (outputOverflow) {
        finish(
          buildFailureResult({
            direction,
            effectiveOnError,
            error: 'hook_filter_output_too_large',
            reason: `Hook filter stdout exceeded ${MAX_HOOK_FILTER_STDOUT_BYTES} bytes`,
            durationMs,
          }),
        )
        return
      }
      const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim()
      if (code !== 0 || signal !== null) {
        finish(
          buildFailureResult({
            direction,
            effectiveOnError,
            error: 'hook_filter_nonzero_exit',
            reason:
              stderrText ||
              `Hook filter exited with code ${String(code)}${signal ? ` (signal ${signal})` : ''}`,
            exitCode: code,
            signal,
            stderr: stderrText || undefined,
            durationMs,
          }),
        )
        return
      }
      const stdoutText = Buffer.concat(stdoutChunks).toString('utf8')
      finish(
        parseHookOutput(stdoutText, direction, effectiveOnError, durationMs),
      )
    })

    if (child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE when child exits without consuming stdin
      })
      try {
        child.stdin.end(stdinJson, 'utf8')
      } catch {
        // Ignore synchronous write failure on already-closed stdin
      }
    }
  })
}

function rulePattern(rule) {
  const raw = rule.scopePattern ?? rule.scope ?? rule.pattern
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null
}

function classifyRuleOrder(rule, index) {
  const pattern = rulePattern(rule)
  const isBindingSpecific =
    rule.bindingSpecific === true ||
    (typeof rule.bindingName === 'string' &&
      rule.bindingName.trim().length > 0) ||
    pattern === null

  if (isBindingSpecific) {
    return { tier: 3, prefixLength: 0, index, isBindingSpecific: true, pattern }
  }
  if (pattern === '*') {
    return { tier: 0, prefixLength: 0, index, isBindingSpecific: false, pattern }
  }
  if (pattern.endsWith('/*')) {
    return {
      tier: 1,
      prefixLength: pattern.length,
      index,
      isBindingSpecific: false,
      pattern,
    }
  }
  return {
    tier: 2,
    prefixLength: pattern.length,
    index,
    isBindingSpecific: false,
    pattern,
  }
}

function selectOrderedRules(rules, ctx, direction) {
  if (!Array.isArray(rules) || rules.length === 0) return []
  const scopeKey = typeof ctx?.scopeKey === 'string' ? ctx.scopeKey : ''
  const bindingName =
    typeof ctx?.bindingName === 'string' ? ctx.bindingName : undefined

  const matched = []
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]
    if (!rule || typeof rule !== 'object') continue
    if (rule.enabled === false) continue
    if (rule.direction !== undefined && rule.direction !== direction) continue
    if (
      typeof rule.bindingName === 'string' &&
      rule.bindingName.trim().length > 0 &&
      rule.bindingName !== bindingName
    ) {
      continue
    }
    const pattern = rulePattern(rule)
    if (pattern !== null && !matchesHookFilterScope(pattern, scopeKey)) {
      continue
    }
    matched.push({ rule, order: classifyRuleOrder(rule, i) })
  }

  matched.sort((a, b) => {
    if (a.order.tier !== b.order.tier) return a.order.tier - b.order.tier
    if (a.order.prefixLength !== b.order.prefixLength) {
      return a.order.prefixLength - b.order.prefixLength
    }
    return a.order.index - b.order.index
  })

  return matched
}

function ruleLabel(rule, idx) {
  return rule.id ?? rule.name ?? `rule_${idx + 1}`
}

/**
 * Evaluates inbound hook filter rules in deterministic order:
 * global `*` -> `prefix/*` -> exact `scopeKey` -> binding-specific rules.
 * Short-circuits immediately on `drop` or `defer`, and chains `textOverride` on `dispatch`.
 */
export async function evaluateInboundHooks(rules, ctx = {}) {
  const ordered = selectOrderedRules(rules, ctx, 'inbound')
  const originalText = ctx?.text
  let currentText = originalText
  const trace = []

  if (ordered.length === 0) {
    return {
      action: 'dispatch',
      ...(currentText !== undefined ? { text: currentText } : {}),
      matchedRules: 0,
      executedRules: 0,
      trace,
    }
  }

  for (let i = 0; i < ordered.length; i++) {
    const { rule, order } = ordered[i]
    const label = ruleLabel(rule, i)
    const res = await runHookFilterCommand({
      command: rule.command,
      args: rule.args,
      payload: {
        ...ctx,
        direction: 'inbound',
        ...(currentText !== undefined ? { text: currentText } : {}),
      },
      timeoutMs: rule.timeoutMs,
      direction: 'inbound',
      onError: rule.onError,
      env: rule.env,
      cwd: rule.cwd,
    })

    trace.push({
      ruleId: label,
      scope: order.pattern,
      bindingSpecific: order.isBindingSpecific,
      action: res.action,
      ok: res.ok,
      ...(res.error ? { error: res.error } : {}),
      ...(res.reason ? { reason: res.reason } : {}),
      ...(res.delayMs !== undefined ? { delayMs: res.delayMs } : {}),
      ...(res.textOverride !== undefined
        ? { textOverride: res.textOverride }
        : {}),
      durationMs: res.durationMs,
    })

    if (res.action === 'drop') {
      return {
        action: 'drop',
        ...(res.reason ? { reason: res.reason } : {}),
        ...(res.error ? { error: res.error } : {}),
        matchedRule: label,
        matchedRules: ordered.length,
        executedRules: trace.length,
        trace,
      }
    }

    if (res.action === 'defer') {
      return {
        action: 'defer',
        delayMs: res.delayMs,
        ...(res.reason ? { reason: res.reason } : {}),
        matchedRule: label,
        matchedRules: ordered.length,
        executedRules: trace.length,
        trace,
      }
    }

    if (res.textOverride !== undefined) {
      currentText = res.textOverride
    }
  }

  return {
    action: 'dispatch',
    ...(currentText !== undefined ? { text: currentText } : {}),
    ...(currentText !== originalText && typeof currentText === 'string'
      ? { textOverride: currentText }
      : {}),
    matchedRules: ordered.length,
    executedRules: trace.length,
    trace,
  }
}

/**
 * Evaluates outbound hook filter rules in deterministic order:
 * global `*` -> `prefix/*` -> exact `scopeKey` -> binding-specific rules.
 * Short-circuits immediately on `drop` (strict fail-closed on errors/timeouts),
 * and chains `textOverride` & `markdown` across `send` stages.
 */
export async function evaluateOutboundHooks(rules, ctx = {}) {
  const ordered = selectOrderedRules(rules, ctx, 'outbound')
  const originalText = ctx?.text
  let currentText = originalText
  let currentMarkdown =
    typeof ctx?.markdown === 'boolean' ? ctx.markdown : undefined
  const trace = []

  if (ordered.length === 0) {
    return {
      action: 'send',
      ...(currentText !== undefined ? { text: currentText } : {}),
      ...(currentMarkdown !== undefined ? { markdown: currentMarkdown } : {}),
      matchedRules: 0,
      executedRules: 0,
      trace,
    }
  }

  for (let i = 0; i < ordered.length; i++) {
    const { rule, order } = ordered[i]
    const label = ruleLabel(rule, i)
    const res = await runHookFilterCommand({
      command: rule.command,
      args: rule.args,
      payload: {
        ...ctx,
        direction: 'outbound',
        ...(currentText !== undefined ? { text: currentText } : {}),
        ...(currentMarkdown !== undefined ? { markdown: currentMarkdown } : {}),
      },
      timeoutMs: rule.timeoutMs,
      direction: 'outbound',
      onError: 'drop',
      env: rule.env,
      cwd: rule.cwd,
    })

    trace.push({
      ruleId: label,
      scope: order.pattern,
      bindingSpecific: order.isBindingSpecific,
      action: res.action,
      ok: res.ok,
      ...(res.error ? { error: res.error } : {}),
      ...(res.reason ? { reason: res.reason } : {}),
      ...(res.textOverride !== undefined
        ? { textOverride: res.textOverride }
        : {}),
      ...(res.markdown !== undefined ? { markdown: res.markdown } : {}),
      durationMs: res.durationMs,
    })

    if (res.action === 'drop') {
      return {
        action: 'drop',
        ...(res.reason ? { reason: res.reason } : {}),
        ...(res.error ? { error: res.error } : {}),
        matchedRule: label,
        matchedRules: ordered.length,
        executedRules: trace.length,
        trace,
      }
    }

    if (res.textOverride !== undefined) {
      currentText = res.textOverride
    }
    if (typeof res.markdown === 'boolean') {
      currentMarkdown = res.markdown
    }
  }

  return {
    action: 'send',
    ...(currentText !== undefined ? { text: currentText } : {}),
    ...(currentText !== originalText && typeof currentText === 'string'
      ? { textOverride: currentText }
      : {}),
    ...(currentMarkdown !== undefined ? { markdown: currentMarkdown } : {}),
    matchedRules: ordered.length,
    executedRules: trace.length,
    trace,
  }
}
