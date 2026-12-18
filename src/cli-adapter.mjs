import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import { createInterface } from 'node:readline'
import {
  channelKey,
  digest,
  id,
  messageChain,
  requireThat,
} from './event.mjs'
import { capacity } from './recent.mjs'
import { receiver } from './receiver.mjs'
import { operatorServer } from './server.mjs'

const MAX_STDOUT_BYTES = 2 * 1024 * 1024
const LIMITS = { maxMessages: 4, maxChars: 4000, markdown: true }

function validateArg(arg) {
  requireThat(
    typeof arg === 'string' && !arg.includes('\0') && arg.length <= 16384,
    'invalid_cli_arg',
  )
  return arg
}

function validateArgs(args) {
  requireThat(Array.isArray(args) && args.length <= 128, 'invalid_cli_args')
  return args.map(validateArg)
}

function runCliProcess(
  spawnImpl,
  command,
  args,
  { env, timeoutMs = 15000 } = {},
) {
  return new Promise((resolve, reject) => {
    const argv = validateArgs(args)
    let child
    try {
      child = spawnImpl(command, argv, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
      })
    } catch {
      reject(new Error('cli_failed'))
      return
    }
    let settled = false
    const chunks = []
    let bytes = 0
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {}
      reject(new Error('cli_timeout'))
    }, timeoutMs)
    timer.unref?.()

    child.stdout.on('data', (chunk) => {
      if (settled) return
      bytes += chunk.length
      if (bytes > MAX_STDOUT_BYTES) {
        settled = true
        clearTimeout(timer)
        try {
          child.kill()
        } catch {}
        reject(new Error('cli_output_too_large'))
        return
      }
      chunks.push(chunk)
    })
    // Drain stderr without leaking raw credentials/tokens into errors
    child.stderr.resume()

    child.once('error', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error('cli_failed'))
    })
    child.once('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        reject(new Error('cli_failed'))
        return
      }
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
  })
}

function buildCatalog({ platform, botId, alias, command, schema, channels }) {
  const plat = id(platform)
  const rootAlias = id(alias ?? plat)
  const bot = plat + '-' + digest(['cli-adapter', plat, id(botId)]).slice(0, 24)
  requireThat(
    Array.isArray(channels) && channels.length > 0 && channels.length <= 64,
    'invalid_channels',
  )
  const routes = new Map()
  const names = new Map()
  const parents = new Map()
  const cliMeta = {
    adapter: plat,
    command: basename(command),
    ...(schema ? { schema: structuredClone(schema) } : {}),
  }

  const rows = channels.map((c) => {
    const {
      name,
      peerId,
      kind = 'group',
      threadId,
      thread,
      reply,
      send = false,
      history = false,
      interactions = false,
      confirmWrite = false,
      autoSession = false,
      controllers = [],
      extensions: channelExtensions = [],
    } = c
    requireThat(
      typeof peerId === 'string' &&
        peerId.length > 0 &&
        peerId.length <= 256 &&
        !peerId.includes('\0'),
      'invalid_peer',
    )
    const isGroup = kind === 'group'
    const isPrivate = kind === 'private'
    const isResource = ['resource', 'video', 'post', 'board'].includes(kind)
    requireThat(isGroup || isPrivate || isResource, 'invalid_kind')
    const receive = c.receive ?? (isGroup ? 'mention' : 'all')
    requireThat(
      (isGroup ? ['all', 'mention', 'none'] : ['all', 'none']).includes(receive),
      'invalid_receive',
    )
    requireThat(typeof interactions === 'boolean', 'invalid_interactions')
    requireThat(typeof confirmWrite === 'boolean', 'invalid_confirm_write')
    requireThat(
      typeof history === 'boolean' && (!history || receive === 'all'),
      'invalid_history',
    )
    requireThat(
      typeof autoSession === 'boolean' &&
        (!autoSession || (isGroup && receive !== 'none')),
      'invalid_auto_session',
    )
    requireThat(
      typeof send === 'boolean' &&
        (receive !== 'none' || (send && !reply && !c.recent && !interactions)),
      'invalid_send',
    )
    requireThat(
      (thread === undefined) === (threadId === undefined),
      'invalid_thread',
    )
    requireThat(
      Array.isArray(controllers) &&
        controllers.length <= 64 &&
        controllers.every(
          (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x),
        ),
      'invalid_controllers',
    )

    const peer = digest([bot, kind, peerId])
    const parentKey = kind + ':' + peerId
    requireThat(
      (!names.has(name) || names.get(name) === peer) &&
        (!parents.has(parentKey) || parents.get(parentKey) === name),
      'ambiguous_group',
    )
    names.set(name, peer)
    parents.set(parentKey, name)

    const channel = { platform: plat, bot, kind, peer, topic: null }
    let on = rootAlias + '/' + id(name)
    let normalizedThreadId
    if (threadId !== undefined) {
      normalizedThreadId = id(String(threadId))
      channel.segments = ['thread', digest([peer, normalizedThreadId])]
      on += '/thread/' + id(thread)
    }
    const key = channelKey(channel)
    const match = isGroup ? 'mention' : 'message'

    const parsedExtensions = []
    requireThat(
      Array.isArray(channelExtensions) && channelExtensions.length <= 16,
      'invalid_extensions',
    )
    for (const ext of channelExtensions) {
      const choices = ext?.choices
      requireThat(
        receive !== 'none' &&
          typeof ext.name === 'string' &&
          /^[a-z][a-z0-9_]{0,30}\.[a-z][a-z0-9_]{0,30}$/.test(ext.name) &&
          Array.isArray(choices) &&
          choices.length > 0 &&
          choices.length <= 32 &&
          choices.every((v) => typeof v === 'string' && id(v) === v) &&
          new Set(choices).size === choices.length,
        'invalid_extension',
      )
      parsedExtensions.push({
        name: ext.name,
        choices: [...choices],
        match: ext.match ?? match,
        subscription: id(ext.subscription),
        consumer: id(ext.consumer),
        ...(ext.confirmWrite === true ? { confirmWrite: true } : {}),
      })
    }

    routes.set(key, {
      on,
      key,
      kind,
      peerId,
      threadId: normalizedThreadId,
      confirmWrite,
      interactions,
      controllers: new Set(controllers),
      extensions: parsedExtensions,
    })

    const events = [
      ...(receive === 'none'
        ? []
        : isGroup && receive === 'all'
          ? ['mention', 'message']
          : [match]),
      ...(interactions ? ['interaction'] : []),
    ]
    const replyOn = [match, ...(interactions ? ['interaction'] : [])]

    return {
      on,
      channel,
      key,
      events,
      receive,
      cli: {
        ...cliMeta,
        confirmWrite,
      },
      ...(autoSession ? { autoSession } : {}),
      recent: capacity(c.recent),
      ...(history
        ? {
            history: {
              enabled: true,
              source: 'platform',
              max: 50,
              formats: ['text'],
            },
          }
        : {}),
      actions: [
        ...(reply ? ['reply'] : []),
        ...(send ? ['send'] : []),
        ...parsedExtensions.map((e) => e.name),
      ],
      ...(parsedExtensions.length ? { extensions: parsedExtensions } : {}),
      output: {
        ...(reply ? { origin: { ...LIMITS, on: replyOn, ttlMs: 60000 } } : {}),
        ...(send ? { scope: { ...LIMITS } } : {}),
      },
      ...(reply
        ? {
            reply: {
              subscription: id(reply.subscription),
              consumer: id(reply.consumer),
            },
          }
        : {}),
    }
  })

  return { rows, routes, cliMeta }
}

// Reusable adapter wrapping an official external CLI (NDJSON event stream +
// structured subcommands) into World's standard ls / watch / call interface.
export function cliAdapter(token, config, now = Date.now) {
  requireThat(config && typeof config === 'object', 'invalid_config')
  const {
    command,
    baseArgs = [],
    env,
    timeoutMs = 15000,
    watchArgs,
    parseEvent,
    buildReplyArgs,
    buildSendArgs,
    buildHistoryArgs,
    parseHistory,
    discoverArgs,
    parseDiscover,
    extensionHandlers = {},
    onConfirmWrite,
    spawnImpl = spawn,
  } = config
  validateArg(command)
  requireThat(command.length > 0, 'invalid_command')
  const leadingArgs = validateArgs(baseArgs)
  requireThat(
    Number.isSafeInteger(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 120000,
    'invalid_timeout',
  )

  const { rows, routes, cliMeta } = buildCatalog(config)
  let activeChild = null
  let activeReadline = null
  let stopping = false
  let lastExit = null

  async function requireWriteConfirmation(route, details) {
    if (!route.confirmWrite && !details.forceConfirm) return
    requireThat(
      typeof onConfirmWrite === 'function',
      'write_confirmation_required',
    )
    const ok = await onConfirmWrite({
      action: details.action,
      on: route.on,
      scopeId: route.key,
      ...(details.value !== undefined ? { value: details.value } : {}),
      ...(details.summary !== undefined ? { summary: details.summary } : {}),
    })
    requireThat(ok === true, 'write_confirmation_denied')
  }

  const base = receiver(token, {
    rows,
    mode: 'cli:' + id(config.platform),
    now,
    async readHistory(row, limit) {
      requireThat(
        typeof buildHistoryArgs === 'function' &&
          typeof parseHistory === 'function',
        'history_unsupported',
      )
      const route = routes.get(row.key)
      const args = validateArgs(buildHistoryArgs({ route, limit }))
      const stdout = await runCliProcess(
        spawnImpl,
        command,
        [...leadingArgs, ...args],
        { env, timeoutMs },
      )
      return parseHistory(stdout, { route, scopeId: row.key, limit })
    },
    validateSubscription(row, p) {
      for (const action of row.extensions ?? [])
        if (action.subscription === p.subscription)
          requireThat(
            action.match === p.match && action.consumer === p.consumer,
            'action_filter_required',
          )
      if (row.reply?.subscription === p.subscription)
        requireThat(
          row.output.origin.on.includes(p.match),
          'reply_filter_required',
        )
    },
    async dispatch(row, part) {
      requireThat(typeof buildSendArgs === 'function', 'read_only')
      const route = routes.get(row.key)
      const args = validateArgs(
        buildSendArgs({
          route,
          text: part.text,
          markdown: part.markdown === true,
          idempotencyKey: part.idempotencyKey,
        }),
      )
      await runCliProcess(spawnImpl, command, [...leadingArgs, ...args], {
        env,
        timeoutMs,
      })
    },
  })

  function findRow(parsed) {
    return (
      rows.find((row) => {
        const route = routes.get(row.key)
        if (parsed.kind && route.kind !== parsed.kind) return false
        if (route.peerId !== parsed.peerId) return false
        if (route.threadId !== parsed.threadId) return false
        if (parsed.type === 'interaction.created') return route.interactions
        return row.receive !== 'none'
      }) ?? null
    )
  }

  function buildAcceptPayload(parsed) {
    if (!parsed || typeof parsed !== 'object') return
    const row = findRow(parsed)
    if (!row) return
    const route = routes.get(row.key)
    const isGroup = route.kind === 'group'

    if (parsed.type === 'interaction.created') {
      const interactionId = id(String(parsed.interactionId))
      const sender = digest([row.key, id(String(parsed.senderId))])
      const rawTargetMsg = parsed.targetMessageId
        ? String(parsed.targetMessageId)
        : undefined
      return {
        row,
        event: {
          type: 'interaction.created',
          interactionId: digest([row.key, interactionId]),
          sender,
          action: parsed.action,
          ...(parsed.value !== undefined ? { value: parsed.value } : {}),
          ...(rawTargetMsg
            ? { targetMessageId: digest([row.key, id(rawTargetMsg)]) }
            : {}),
          original: parsed.original !== false,
          canRotate:
            parsed.original !== false && route.controllers.has(sender),
        },
        ...(typeof buildReplyArgs === 'function'
          ? {
              send: async (replyText, options = {}) => {
                const rArgs = validateArgs(
                  buildReplyArgs({
                    route,
                    messageId: rawTargetMsg ?? interactionId,
                    text: replyText,
                    markdown: options.markdown === true,
                    idempotencyKey: options.idempotencyKey,
                  }),
                )
                await runCliProcess(
                  spawnImpl,
                  command,
                  [...leadingArgs, ...rArgs],
                  { env, timeoutMs },
                )
              },
            }
          : {}),
      }
    }

    const rawMsgId = id(String(parsed.messageId))
    const rawSenderId = id(String(parsed.senderId))
    if (parsed.self === true) return
    const mentioned = parsed.mentioned === true
    if (row.receive === 'mention' && !mentioned) return
    const sender = digest([row.key, rawSenderId])
    const original = parsed.original === true
    const parts =
      parsed.parts !== undefined ? messageChain(parsed.parts) : undefined

    let extra
    if (route.extensions.length && (!isGroup || mentioned)) {
      const calls = new Map()
      for (const ext of route.extensions) {
        const builder = extensionHandlers[ext.name]
        if (typeof builder !== 'function') continue
        calls.set(ext.name, async (value) => {
          const eArgs = validateArgs(
            builder({ route, messageId: rawMsgId, value }),
          )
          await runCliProcess(spawnImpl, command, [...leadingArgs, ...eArgs], {
            env,
            timeoutMs,
          })
        })
      }
      if (calls.size > 0) {
        const primary = route.extensions[0]
        extra = {
          subscription: primary.subscription,
          consumer: primary.consumer,
          calls,
        }
      }
    }

    return {
      row,
      extra,
      full: isGroup && !mentioned,
      event: {
        messageId: digest([row.key, rawMsgId]),
        text: parsed.text,
        mentioned,
        sender,
        self: false,
        original,
        canRotate: original && route.controllers.has(sender),
        ...(parsed.media ? { media: parsed.media } : {}),
        ...(parts ? { parts } : {}),
      },
      ...(typeof buildReplyArgs === 'function' && (!isGroup || mentioned)
        ? {
            send: async (replyText, options = {}) => {
              const rArgs = validateArgs(
                buildReplyArgs({
                  route,
                  messageId: rawMsgId,
                  text: replyText,
                  markdown: options.markdown === true,
                  idempotencyKey: options.idempotencyKey,
                }),
              )
              await runCliProcess(
                spawnImpl,
                command,
                [...leadingArgs, ...rArgs],
                { env, timeoutMs },
              )
            },
          }
        : {}),
    }
  }

  function acceptNormalized(parsed) {
    base.accept(() => buildAcceptPayload(parsed))
  }

  function dryRunCall(action, p) {
    if (action === 'send') {
      const row = rows.find((r) => r.on === p.on)
      requireThat(row, 'unknown_channel')
      requireThat(p.scopeId === row.key, 'scope_mismatch')
      requireThat(
        row.actions.includes('send') && typeof buildSendArgs === 'function',
        'send_not_enabled',
      )
      requireThat(
        typeof p.text === 'string' &&
          p.text.trim().length > 0 &&
          p.text.length <= row.output.scope.maxChars,
        'invalid_output',
      )
      const route = routes.get(row.key)
      const args = validateArgs(
        buildSendArgs({
          route,
          text: p.text,
          markdown: p.markdown === true,
          idempotencyKey: p.idempotencyKey ?? 'dry_run',
        }),
      )
      return {
        dryRun: true,
        action: 'send',
        on: row.on,
        scopeId: row.key,
        command: cliMeta.command,
        argCount: leadingArgs.length + args.length,
        confirmWriteRequired: route.confirmWrite,
      }
    }
    if (action === 'reply') {
      const row = rows.find((r) => r.on === p.on)
      requireThat(row, 'unknown_channel')
      requireThat(
        row.actions.includes('reply') && typeof buildReplyArgs === 'function',
        'read_only',
      )
      requireThat(
        typeof p.text === 'string' &&
          p.text.trim().length > 0 &&
          p.text.length <= row.output.origin.maxChars,
        'invalid_reply',
      )
      const route = routes.get(row.key)
      const args = validateArgs(
        buildReplyArgs({
          route,
          messageId: 'dry_run_msg',
          text: p.text,
          markdown: p.markdown === true,
          idempotencyKey: 'dry_run',
        }),
      )
      return {
        dryRun: true,
        action: 'reply',
        on: row.on,
        scopeId: row.key,
        command: cliMeta.command,
        argCount: leadingArgs.length + args.length,
        confirmWriteRequired: route.confirmWrite,
      }
    }
    if (action === 'extensions.call') {
      const row = rows.find((r) => r.on === p.on)
      requireThat(row, 'unknown_channel')
      requireThat(p.scopeId === row.key, 'scope_mismatch')
      const ext = (row.extensions ?? []).find((x) => x.name === p.name)
      requireThat(ext, 'no_action_permit')
      requireThat(ext.choices.includes(p.value), 'invalid_choice')
      const builder = extensionHandlers[ext.name]
      requireThat(typeof builder === 'function', 'no_action_permit')
      const route = routes.get(row.key)
      const args = validateArgs(
        builder({ route, messageId: 'dry_run_msg', value: p.value }),
      )
      return {
        dryRun: true,
        action: ext.name,
        on: row.on,
        scopeId: row.key,
        value: p.value,
        command: cliMeta.command,
        argCount: leadingArgs.length + args.length,
        confirmWriteRequired: route.confirmWrite || ext.confirmWrite === true,
      }
    }
    throw new Error('invalid_dry_run')
  }

  const runtime = {
    sweep: base.runtime.sweep,
    watch: base.runtime.watch,
    run(action, p = {}) {
      if (
        p?.dryRun === true &&
        ['send', 'reply', 'extensions.call'].includes(action)
      )
        return dryRunCall(action, p)
      if (action === 'send') {
        const row = rows.find((r) => r.on === p.on)
        const route = row ? routes.get(row.key) : null
        if (route?.confirmWrite) {
          return (async () => {
            await requireWriteConfirmation(route, {
              action: 'send',
              summary: typeof p.text === 'string' ? p.text.slice(0, 120) : '',
            })
            return base.runtime.run(action, p)
          })()
        }
      }
      if (action === 'extensions.call') {
        const row = rows.find((r) => r.on === p.on)
        const route = row ? routes.get(row.key) : null
        const ext = row?.extensions?.find((e) => e.name === p.name)
        if (route && (route.confirmWrite || ext?.confirmWrite)) {
          return (async () => {
            await requireWriteConfirmation(route, {
              action: p.name,
              value: p.value,
              forceConfirm: ext?.confirmWrite === true,
            })
            return base.runtime.run(action, p)
          })()
        }
      }
      if (action === 'reply') {
        const row = rows.find(
          (r) =>
            r.reply?.subscription === p.subscription &&
            r.reply?.consumer === p.consumer,
        )
        const route = row ? routes.get(row.key) : null
        if (route?.confirmWrite) {
          return (async () => {
            await requireWriteConfirmation(route, {
              action: 'reply',
              summary: typeof p.text === 'string' ? p.text.slice(0, 120) : '',
            })
            return base.runtime.run(action, p)
          })()
        }
      }
      const out = base.runtime.run(action, p)
      if (action === 'status') {
        return {
          ...out,
          command: cliMeta.command,
          streaming: activeChild !== null,
          ...(lastExit ? { lastExit } : {}),
        }
      }
      return out
    },
  }

  const service = operatorServer(token, runtime)
  base.server.on('gap', () => service.emit('gap'))

  async function stop() {
    stopping = true
    const child = activeChild
    const rl = activeReadline
    activeChild = null
    activeReadline = null
    if (rl) {
      try {
        rl.close()
      } catch {}
    }
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          clearTimeout(killTimer)
          resolve()
        }
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {}
          finish()
        }, 2000)
        killTimer.unref?.()
        child.once('close', finish)
        try {
          child.kill()
        } catch {
          finish()
        }
      })
    }
    base.state('idle')
  }

  service.once('world-stop', () => {
    base.server.emit('world-stop')
    void stop()
  })

  async function start() {
    requireThat(!activeChild, 'already_running')
    const rawWatchArgs =
      typeof watchArgs === 'function' ? watchArgs(config) : watchArgs
    requireThat(
      Array.isArray(rawWatchArgs) && typeof parseEvent === 'function',
      'watch_unsupported',
    )
    const args = validateArgs(rawWatchArgs)
    stopping = false
    lastExit = null
    base.state('connecting')

    const child = spawnImpl(command, [...leadingArgs, ...args], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env ? { ...process.env, ...env } : process.env,
      windowsHide: true,
    })
    activeChild = child
    child.stderr.resume()

    await new Promise((resolve, reject) => {
      const onError = () => {
        activeChild = null
        base.state('interrupted')
        reject(new Error('cli_failed'))
      }
      child.once('error', onError)
      child.once('spawn', () => {
        child.off('error', onError)
        resolve()
      })
    })

    base.state('ready')
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    activeReadline = rl
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      base.accept(() => {
        const frame = JSON.parse(trimmed)
        const parsed = parseEvent(frame)
        if (!parsed) return
        return buildAcceptPayload(parsed)
      })
    })

    child.once('close', (code, signal) => {
      try {
        rl.close()
      } catch {}
      if (activeChild === child) {
        activeChild = null
        activeReadline = null
      }
      if (!stopping) {
        lastExit = { code, signal }
        // Unexpected exit is NEVER a silent EOF: emit a stream gap immediately.
        base.state('interrupted')
      }
    })

    return { pid: child.pid }
  }

  async function discover() {
    requireThat(
      Array.isArray(discoverArgs) && typeof parseDiscover === 'function',
      'discover_unsupported',
    )
    const stdout = await runCliProcess(
      spawnImpl,
      command,
      [...leadingArgs, ...validateArgs(discoverArgs)],
      { env, timeoutMs },
    )
    const rawItems = parseDiscover(stdout)
    requireThat(Array.isArray(rawItems), 'invalid_discover_result')
    return rawItems.map((item) => {
      const kind = item.kind ?? 'group'
      const matched = rows.find((r) => {
        const route = routes.get(r.key)
        return route.peerId === item.peerId && route.kind === kind
      })
      return {
        name: id(item.name),
        kind,
        configured: Boolean(matched),
        ...(matched ? { on: matched.on, key: matched.key } : {}),
        events: matched
          ? matched.events
          : kind === 'group'
            ? ['mention']
            : ['message'],
        actions: matched ? matched.actions : [],
        cli: cliMeta,
      }
    })
  }

  return {
    server: service,
    runtime,
    routes: base.routes,
    ownsSubscription: base.ownsSubscription,
    owns: (frame) => {
      if (typeof parseEvent !== 'function') return false
      try {
        const parsed = parseEvent(frame)
        return Boolean(parsed && findRow(parsed))
      } catch {
        return false
      }
    },
    state: base.state,
    accept(frame) {
      if (typeof parseEvent === 'function') {
        try {
          acceptNormalized(parseEvent(frame))
        } catch {
          base.accept(() => {
            throw new Error('invalid_frame')
          })
        }
      } else {
        acceptNormalized(frame)
      }
    },
    start,
    stop,
    discover,
    call: (action, params) => runtime.run(action, params),
  }
}

function parseLarkText(content, mentions, selfOpenId) {
  const { text } = JSON.parse(content)
  requireThat(typeof text === 'string' && text.length <= 8000, 'invalid_text')
  const list = mentions ?? []
  requireThat(Array.isArray(list), 'invalid_mentions')
  const mine = list.filter(
    (m) =>
      (m.id?.open_id ?? m.openId) === selfOpenId &&
      typeof m.key === 'string' &&
      /^@_user_[0-9]+$/.test(m.key),
  )
  const tokens = text.trim().split(/\s+/u)
  const mentioned = mine.some((m) => tokens.includes(m.key))
  const direct =
    mentioned &&
    list.length === 1 &&
    tokens[0] === mine[0].key &&
    tokens.lastIndexOf(tokens[0]) === 0
  const clean = direct
    ? text.trimStart().slice(tokens[0].length).trimStart()
    : text
  return { text: clean, mentioned, direct }
}

// Official Lark/Feishu CLI (`lark-cli`) adapter built on cliAdapter.
export function larkCliAdapter(token, config, now = Date.now) {
  requireThat(config && typeof config === 'object', 'invalid_config')
  const {
    appId,
    tenantKey,
    selfOpenId,
    alias = 'lark',
    command = 'lark-cli',
    baseArgs = [],
    env,
    timeoutMs,
    onConfirmWrite,
    channels,
    extensions: customExtensions = {},
    spawnImpl,
  } = config
  id(appId)
  id(tenantKey)
  id(selfOpenId)

  const mappedChannels = (channels ?? []).map((c) => {
    const extList = []
    if (c.reactions) {
      extList.push({
        name: 'reaction.add',
        choices: c.reactions.choices,
        subscription: c.reactions.subscription,
        consumer: c.reactions.consumer,
        confirmWrite: c.reactions.confirmWrite === true,
      })
    }
    if (Array.isArray(c.extensions)) extList.push(...c.extensions)
    return {
      ...c,
      peerId: c.chatId,
      extensions: extList,
    }
  })

  const schema = {
    watch: ['event', 'consume', '--format', 'ndjson'],
    discover: ['im', 'chats', 'list', '--format', 'json'],
    reply: ['im', 'messages', 'reply'],
    send: ['im', 'messages', 'send'],
    history: ['im', 'messages', 'list'],
    extensions: ['reaction.add', ...Object.keys(customExtensions)],
  }

  return cliAdapter(
    token,
    {
      platform: 'lark',
      botId: digest([appId, tenantKey]).slice(0, 32),
      alias,
      command,
      baseArgs,
      env,
      timeoutMs,
      onConfirmWrite,
      spawnImpl,
      schema,
      channels: mappedChannels,
      discoverArgs: ['im', 'chats', 'list', '--format', 'json'],
      parseDiscover(stdout) {
        const data = JSON.parse(stdout)
        const items = Array.isArray(data) ? data : (data?.items ?? [])
        return items.map((item) => ({
          name: item.name ?? item.chat_id,
          peerId: item.chat_id,
          kind: item.chat_type === 'p2p' ? 'private' : 'group',
        }))
      },
      watchArgs: ['event', 'consume', '--format', 'ndjson'],
      parseEvent(frame) {
        if (!frame || typeof frame !== 'object') return null
        const header = frame.header
        const ev = frame.event
        if (!header || !ev) return null
        if (header.app_id !== appId || header.tenant_key !== tenantKey)
          return null
        if (header.event_type === 'card.action.trigger') {
          const chatId = ev.context?.open_chat_id ?? ev.chat_id
          const senderId = ev.operator?.open_id
          const action = ev.action?.tag ?? ev.action?.name
          const interactionId = header.event_id ?? ev.token
          if (!chatId || !senderId || !action || !interactionId) return null
          return {
            type: 'interaction.created',
            peerId: chatId,
            threadId: ev.context?.thread_id,
            interactionId,
            senderId,
            action,
            value: ev.action?.value,
            targetMessageId: ev.context?.open_message_id,
            original: true,
          }
        }
        if (header.event_type !== 'im.message.receive_v1') return null
        const sender = ev.sender
        const m = ev.message
        if (
          sender?.sender_type !== 'user' ||
          m?.message_type !== 'text' ||
          !['p2p', 'group'].includes(m.chat_type)
        )
          return null
        const senderId = sender.sender_id?.open_id
        if (!senderId || senderId === selfOpenId) return null
        const kind = m.chat_type === 'p2p' ? 'private' : 'group'
        const { text, mentioned, direct } = parseLarkText(
          m.content,
          m.mentions,
          selfOpenId,
        )
        const original =
          !m.root_id &&
          !m.parent_id &&
          (kind === 'group' ? direct : !(m.mentions?.length > 0))
        return {
          type: 'message.created',
          kind,
          peerId: m.chat_id,
          threadId: m.thread_id,
          messageId: m.message_id,
          senderId,
          self: senderId === selfOpenId,
          mentioned,
          text,
          original,
        }
      },
      buildReplyArgs({ messageId, text, markdown, idempotencyKey }) {
        return [
          'im',
          'messages',
          'reply',
          '--message-id',
          messageId,
          '--text',
          text,
          ...(markdown ? ['--markdown'] : []),
          ...(idempotencyKey ? ['--uuid', idempotencyKey] : []),
        ]
      },
      buildSendArgs({ route, text, markdown, idempotencyKey }) {
        return [
          'im',
          'messages',
          'send',
          '--chat-id',
          route.peerId,
          '--text',
          text,
          ...(markdown ? ['--markdown'] : []),
          ...(idempotencyKey ? ['--uuid', idempotencyKey] : []),
        ]
      },
      buildHistoryArgs({ route, limit }) {
        return [
          'im',
          'messages',
          'list',
          '--container-id',
          route.threadId ?? route.peerId,
          '--container-type',
          route.threadId ? 'thread' : 'chat',
          '--limit',
          String(limit),
          '--format',
          'json',
        ]
      },
      parseHistory(stdout, { route, scopeId, limit }) {
        const data = JSON.parse(stdout)
        const items = data?.items
        requireThat(
          Array.isArray(items) &&
            items.length <= limit &&
            typeof data.has_more === 'boolean',
          'history_unavailable',
        )
        const messages = []
        for (const item of items) {
          requireThat(
            item?.chat_id === route.peerId &&
              (route.threadId === undefined ||
                item?.thread_id === route.threadId),
            'history_scope_unconfirmed',
          )
          if (item.deleted === true || item.msg_type !== 'text') continue
          const { text } = JSON.parse(item.body?.content ?? '{}')
          if (typeof text !== 'string' || !text.trim()) continue
          const at = Number(item.create_time)
          requireThat(
            Number.isSafeInteger(at) && at >= 0,
            'history_unavailable',
          )
          messages.push({
            ref: digest(['history', scopeId, id(item.message_id)]),
            at,
            text,
          })
        }
        return {
          scopeId,
          messages: messages.reverse(),
          hasMore: data.has_more,
          omitted: items.length - messages.length,
        }
      },
      extensionHandlers: {
        'reaction.add': ({ messageId, value }) => [
          'im',
          'reactions',
          'add',
          '--message-id',
          messageId,
          '--emoji',
          value,
        ],
        ...customExtensions,
      },
    },
    now,
  )
}
