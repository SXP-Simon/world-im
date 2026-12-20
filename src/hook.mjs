import { parseArgs } from 'node:util'
import { id, requireThat } from './event.mjs'
import { explainRouting, SAMPLE_SCENARIOS } from './explain.mjs'
import { getManifest } from './manifests.mjs'
import { consumerPresets } from './compatibility.mjs'

const commonHelp = [
  'world binding ls --accounts | --account <alias>  (list rules or preview eligible groups)',
  'world binding set <name> --scope <alias> --agent <id> --selection <hash> [--on mention] [--back origin|none] [--if-version <n>]',
  'world binding set <name> (--pause|--resume) <scope-id> --if-version <n>',
  'world binding ls [--scope <path>] [--session <id>] [--messages|--status|--current]',
  'world binding set <name> --scope <path> [--scope-id <key>] --session <id> [--on mention|message|none] [--back origin|scope|none] [--emit final|each|none] [--split message|line] [--markdown] [--observe] [--share-context] [--if-version <n>]',
  'world binding set <name> --session <id> --if-version <n>  (change only the session)',
  'world binding rm <name> --if-version <n>',
].join('\n')
export const bindingHelp = [
  commonHelp,
  'world binding explain [--sample group-message|mention|rich-parts|interaction|board] [--platform <name>] [--consumer penguin-im|penguin-im-rich|board-audit] [--json]  (side-effect-free dry-run)',
  'world binding health  (local administrator only)',
].join('\n')
export const hookHelp = [
  commonHelp.replaceAll('world binding ', 'world hook '),
  'Compatibility helpers (create a session and update one binding):',
  'world hook rotate <name> --if-version <n>',
  'world hook rotate --current [--event <id>]',
].join('\n')

const syntax = {
  health: [],
  ls: [
    'scope',
    'session',
    'messages',
    'current',
    'status',
    'accounts',
    'account',
  ],
  set: [
    'agent',
    'selection',
    'pause',
    'resume',
    'scope',
    'scope-id',
    'session',
    'on',
    'back',
    'emit',
    'split',
    'markdown',
    'observe',
    'share-context',
    'if-version',
  ],
  rm: ['if-version'],
  rotate: ['current', 'event', 'if-version'],
}

export function version(raw) {
  if (raw === undefined) return
  requireThat(
    /^[1-9][0-9]*$/.test(raw) && Number.isSafeInteger(Number(raw)),
    'invalid_version',
  )
  return Number(raw)
}

export function hookRequest([op, ...args]) {
  requireThat(Object.hasOwn(syntax, op), 'unknown_hook_operation')
  const flags = [
    'accounts',
    'json',
    'observe',
    'share-context',
    'current',
    'messages',
    'status',
    'markdown',
  ]
  const options = Object.fromEntries(
    [...syntax[op], 'json'].map((key) => [
      key,
      { type: flags.includes(key) ? 'boolean' : 'string' },
    ]),
  )
  const {
    positionals,
    values: v,
    tokens,
  } = parseArgs({
    args,
    options,
    tokens: true,
    allowPositionals: true,
  })
  const keys = tokens.filter((t) => t.kind === 'option').map((t) => t.name)
  requireThat(new Set(keys).size === keys.length, 'duplicate_option')
  const request = { op }
  const only = (...allowed) =>
    requireThat(
      keys.every((k) => k === 'json' || allowed.includes(k)),
      'unexpected_option',
    )
  const result = () => ({ request, json: !!v.json })
  if (op === 'health') {
    requireThat(!positionals.length, 'invalid_arguments')
    request.op = 'binding.health'
  } else if (op === 'ls') {
    if (v.accounts || v.account !== undefined) {
      requireThat(!positionals.length, 'invalid_arguments')
      only(v.accounts ? 'accounts' : 'account')
      request.op = 'account.ls'
      if (!v.accounts) request.account = id(v.account)
      return result()
    }
    requireThat(
      positionals.length === 0 &&
        !(v.current && (v.messages || v.scope !== undefined)) &&
        !(v.status && (v.messages || v.current)),
      'invalid_arguments',
    )
    if (v.scope !== undefined) request.scope = v.scope
    if (v.session !== undefined) request.session = id(v.session)
    if (v.messages) request.messages = true
    if (v.status) request.status = true
    if (v.current) request.current = true
  } else if (op === 'rotate' && v.current) {
    requireThat(
      !positionals.length && v['if-version'] === undefined,
      'current_only',
    )
    request.current = true
    if (v.event !== undefined) request.event = id(v.event)
  } else {
    requireThat(
      positionals.length === 1 && v.event === undefined,
      'invalid_arguments',
    )
    request.name = id(positionals[0])
    const n = version(v['if-version'])
    if (n !== undefined) request.version = n
    if (op === 'set') {
      if (v.pause !== undefined || v.resume !== undefined) {
        const action = v.pause !== undefined ? 'pause' : 'resume'
        only(action, 'if-version')
        requireThat(n !== undefined, 'version_required')
        requireThat(/^[a-f0-9]{64}$/.test(v[action]), 'invalid_scope_id')
        request.op = 'account.' + action
        request.key = v[action]
        return result()
      }
      if (v.agent !== undefined || v.selection !== undefined) {
        only('scope', 'agent', 'selection', 'on', 'back', 'if-version')
        requireThat(v.on === undefined || v.on === 'mention', 'invalid_on')
        requireThat(
          v.back === undefined || ['origin', 'none'].includes(v.back),
          'invalid_back',
        )
        requireThat(/^[a-f0-9]{64}$/.test(v.selection), 'selection_required')
        request.op = 'account.set'
        request.account = id(v.scope)
        request.agent = id(v.agent)
        request.selection = v.selection
        if (v.back !== undefined) request.back = v.back
        return result()
      }
      requireThat(v.session, 'session_required')
      request.session = id(v.session)
      if (v.scope === undefined) {
        requireThat(n !== undefined, 'version_required')
        requireThat(
          keys.every((k) => ['session', 'if-version', 'json'].includes(k)),
          'session_change_only',
        )
        return result()
      }
      requireThat(v.scope, 'scope_required')
      // Keep both parts together so an old host that only accepts paths
      // must reject the request rather than ignore a new constraint.
      const key = v['scope-id']
      requireThat(
        key === undefined || /^[a-f0-9]{64}$/.test(key),
        'invalid_scope_id',
      )
      request.scope = key === undefined ? v.scope : { on: v.scope, key }
      for (const [flag, values] of Object.entries({
        on: ['mention', 'message', 'none'],
        back: ['origin', 'none', 'scope'],
        emit: ['each', 'final', 'none'],
        split: ['message', 'line'],
      })) {
        if (v[flag] === undefined) continue
        requireThat(values.includes(v[flag]), 'invalid_' + flag)
        request[flag] = v[flag]
      }
      if (v.markdown) request.markdown = true
      if (v.observe) request.observe = true
      if (v['share-context']) request.shareContext = true
    } else requireThat(n !== undefined, 'version_required')
  }
  return result()
}

// A host credential is deliberately independent of the platform runtime.
// A session-scoped child needs no platform credential or project config.
export async function invokeHost(request, env = process.env) {
  const { WORLD_HOOK_TOKEN: token, WORLD_HOOK_PORT: port } = env
  requireThat(token && port, 'hook_host_not_configured')
  requireThat(
    /^[A-Za-z0-9_-]{32,128}$/.test(token) &&
      /^[1-9][0-9]{0,4}$/.test(port) &&
      Number(port) <= 65535,
    'invalid_hook_host',
  )
  requireThat(token !== env.WORLD_TOKEN, 'separate_service_tokens')
  const owner =
    request.op.startsWith('identity.') ||
    request.op.startsWith('artifact.') ||
    request.op === 'binding.health'
  if (owner)
    requireThat(
      env.WORLD_AGENT_PROFILE === undefined &&
        env.WORLD_AGENT_TOKEN === undefined,
      'owner_only',
    )
  let response
  try {
    // Older hosts silently ignore unknown fields. Fail before mutating a
    // binding, especially when a caller explicitly disables output.
    const extended =
      (request.op === 'ls' && request.status === true) ||
      (request.op === 'set' &&
        (typeof request.scope !== 'string' ||
          request.on === 'none' ||
          request.back === 'scope' ||
          ['emit', 'split', 'markdown'].some((k) => Object.hasOwn(request, k))))
    const path = owner
      ? '/v4/hook'
      : request.op.startsWith('account.')
        ? '/v3/hook'
        : extended
          ? '/v2/hook'
          : '/v1/hook'
    response = await fetch('http://127.0.0.1:' + port + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(30000),
      redirect: 'error',
    })
  } catch {
    throw Error('hook_host_unavailable')
  }
  const body = await response.json()
  requireThat(
    response.ok,
    /^[a-z_]{1,48}$/.test(body?.error) ? body.error : 'hook_request_failed',
  )
  requireThat(body && Object.hasOwn(body, 'result'), 'invalid_host_response')
  return body.result
}

async function readStdinText(stdin = process.stdin) {
  if (stdin.isTTY) return ''
  const chunks = []
  let size = 0
  for await (const chunk of stdin) {
    size += chunk.length
    requireThat(size <= 65536, 'payload_too_large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '').trim()
}

function formatExplainHuman(result) {
  const { eventSummary: ev, matches, actions } = result
  const lines = [
    `World 路由与能力预演（零副作用 · sideEffects=false）`,
    `事件：${ev.type} v${ev.version} · 资源类型=${ev.kind}${ev.segments ? ' · 路径段=' + ev.segments.join('/') : ''}${ev.mentioned ? ' · @提及' : ''}${ev.hasParts ? ` · parts(${ev.partsCount})` : ''}`,
    '--- 绑定匹配 ---',
    ...(matches.length
      ? matches.map(
          (m) =>
            `[${m.decision}] ${m.bindingName}${m.sessionId ? ` (${m.sessionId})` : ''}: ${m.reason}`,
        )
      : ['（无绑定规则）']),
    '--- 本次可用动作 ---',
    ...actions.map(
      (a) =>
        `[${a.available ? '可用' : '不可用'}] ${a.name}${a.ttlMs !== undefined ? ` (TTL ${a.ttlMs}ms)` : ''}: ${a.reason}`,
    ),
  ]
  return lines.join('\n')
}

export async function bindingExplainCLI(args, stdin = process.stdin) {
  const { positionals, values: v, tokens } = parseArgs({
    args,
    options: {
      sample: { type: 'string' },
      platform: { type: 'string' },
      consumer: { type: 'string' },
      json: { type: 'boolean' },
    },
    tokens: true,
    allowPositionals: true,
  })
  const keys = tokens.filter((t) => t.kind === 'option').map((t) => t.name)
  requireThat(new Set(keys).size === keys.length, 'duplicate_option')
  requireThat(positionals.length === 0, 'invalid_arguments')

  let payload
  if (v.sample !== undefined) {
    const sample = SAMPLE_SCENARIOS[v.sample]
    requireThat(sample, 'unknown_sample')
    payload = structuredClone(sample)
  } else {
    const rawText = await readStdinText(stdin)
    requireThat(rawText.length > 0, 'explain_input_required')
    const parsed = JSON.parse(rawText)
    requireThat(parsed && typeof parsed === 'object', 'invalid_explain_input')
    payload = parsed.event ? parsed : { event: parsed, bindings: [] }
  }

  if (v.platform !== undefined) {
    const manifest = getManifest(v.platform)
    requireThat(manifest, 'unknown_platform_manifest')
    payload.platformManifest = manifest
  } else if (typeof payload.platform === 'string' && !payload.platformManifest) {
    const manifest = getManifest(payload.platform)
    requireThat(manifest, 'unknown_platform_manifest')
    payload.platformManifest = manifest
  }

  if (v.consumer !== undefined) {
    const preset = consumerPresets[v.consumer]
    requireThat(preset, 'unknown_consumer_preset')
    payload.consumerManifest = preset
  } else if (typeof payload.consumer === 'string' && !payload.consumerManifest) {
    const preset = consumerPresets[payload.consumer]
    if (preset) payload.consumerManifest = preset
  }

  const result = explainRouting(payload)
  if (v.json) console.log(JSON.stringify(result))
  else console.log(formatExplainHuman(result))
  return result
}

export async function hookCLI(args, group = 'hook') {
  if (!args.length || (args.length === 1 && args[0] === '--help')) {
    console.log(group === 'binding' ? bindingHelp : hookHelp)
    return
  }
  if (group === 'binding' && args[0] === 'explain') {
    return bindingExplainCLI(args.slice(1))
  }
  // Session creation belongs to the host. Keep the composite operation
  // behind the existing compatibility and event-scoped tool entry point.
  if (group === 'binding')
    requireThat(
      ['ls', 'set', 'rm', 'health', 'explain'].includes(args[0]),
      'unknown_binding_operation',
    )
  else requireThat(args[0] !== 'health', 'unknown_hook_operation')
  const { request, json } = hookRequest(args)
  console.log(JSON.stringify(await invokeHost(request), null, json ? 0 : 2))
}
