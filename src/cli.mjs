#!/usr/bin/env node
import { extensionName, extensionRequest } from './extensions.mjs'
import { demo } from './demo.mjs'
import { parseArgs } from 'node:util'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { createInterface } from 'node:readline'
import { server } from './server.mjs'
import { digest, id, requireThat } from './event.mjs'
import { hookCLI, bindingHelp } from './hook.mjs'
import { identityCLI, identityHelp } from './identity.mjs'
import { artifactCLI, artifactHelp } from './artifact.mjs'
import { currentCLI } from './current.mjs'
import { wantsMessages } from './recent.mjs'
import { mediaInput } from './media-input.mjs'
import { protocol } from './protocol.mjs'

// Named operands and flags, independent of the transport.
const syntax = {
  protocol: ['', ''],
  status: ['', ''],
  ls: ['on?', 'event messages limit since scope-id source permissions'],
  watch: ['on', 'event once'],
  'bots.list': ['', ''],
  'channels.list': ['', 'bot'],
  capabilities: ['on', 'event'],
  'subscriptions.create': ['subscription', 'on event consumer'],
  'inbox.pull': ['subscription', 'consumer'],
  'inbox.ack': ['subscription deliveryId', 'consumer'],
  'media.read': ['', 'consumer subscription delivery event'],
  'demo.replay': ['on', ''],
  'demo.inject': ['on', 'id sender text mention self'],
  reply: ['', 'event dry-run live subscription consumer delivery'],
  send: ['on', 'dry-run live scope-id request-id markdown image voice file'],
  'extensions.call': [
    'on',
    'live event delivery subscription consumer scope-id value',
  ],
}
const flags = new Set([
  'mention',
  'self',
  'dry-run',
  'live',
  'markdown',
  'json',
  'once',
  'messages',
  'permissions',
])
const words = (s) => s.split(' ').filter(Boolean)
const { WORLD_TOKEN: token, WORLD_PORT: portText = '17473' } = process.env
const port = Number(portText)
async function cli(argv) {
  if (argv[0] === 'artifact') return artifactCLI(argv.slice(1))
  if (argv[0] === 'identity') return identityCLI(argv.slice(1))
  if (argv[0] === 'binding') return hookCLI(argv.slice(1), 'binding')
  if (argv[0] === 'hook') return hookCLI(argv.slice(1))
  if (argv.includes('--current')) return currentCLI(argv)
  if (!argv.length || argv[0] === '--help') {
    console.log('World · ls / watch / call / binding / identity / artifact')
    console.log(bindingHelp)
    console.log(identityHelp)
    console.log(artifactHelp)
    console.log(
      'world call send <scope> --live --scope-id <key> --request-id <id> [--image <path> | --voice <path> | --file <path>]',
    )
    console.log(
      'world ls <scope> --permissions --scope-id <key>  ·  refresh platform permissions',
    )
    console.log(
      'Existing world hook commands remain available. See world hook --help.',
    )
    console.log(
      'Task-only (opt in): world ls --current --event <id> · world call reply --current --live --event <id>',
    )
    console.log(
      'World IM · check world status before use\nworld demo [--json]  ·  offline, no token required\nworld serve  ·  standalone simulation only, requires WORLD_TOKEN\nworld call reply --event <id> --dry-run\nworld call send <address> --dry-run',
    )
    console.log(
      'world call <adapter.action> <scope> --live --scope-id <key> --event <id> --subscription <name> --consumer <name> --delivery <id> --value <choice>',
    )
    for (const [k, [args, opts]] of Object.entries(syntax)) {
      if (k === 'extensions.call') continue
      console.log(
        [
          'world',
          k.replace('.', ' '),
          args,
          ...words(opts).map(
            (x) => '--' + x + (flags.has(x) ? '' : ' <value>'),
          ),
          '[--json]',
        ]
          .filter(Boolean)
          .join(' '),
      )
    }
    return
  }
  if (
    argv[0] === 'demo' &&
    (argv.length === 1 || (argv.length === 2 && argv[1] === '--json'))
  ) {
    const result = demo()
    if (argv.length === 2) console.log(JSON.stringify(result))
    else
      console.log(
        [
          'World IM · 离线模拟，不连接真实账号',
          '同 ID 私聊  ' + result.privateChat,
          '普通群消息  ' + result.ordinary,
          '群里点名    ' +
            result.mentioned +
            ' → ' +
            result.packet.subscription,
          '重复点名    ' + result.repeated,
          '回复原消息  ' + result.reply.action + ' → ' + result.reply.on,
          '主动发言    ' +
            result.send.action +
            ' (' +
            result.send.permission +
            ')',
          '确认后待读  ' + (result.afterAck === null ? '0' : '1'),
        ].join('\n'),
      )
    return
  }
  requireThat(
    Number.isInteger(port) && port >= 0 && port <= 65535,
    'invalid_port',
  )
  requireThat(token && /^[A-Za-z0-9_-]{32,128}$/.test(token), 'set_world_token')
  let head = argv.shift()
  let extension
  const call = head === 'call'
  if (call) {
    head = argv.shift()
    if (!['reply', 'send', 'media.read'].includes(head)) {
      requireThat(extensionName(head), 'unknown_action')
      extension = head
      head = 'extensions.call'
    }
  }
  if (head === 'serve') {
    requireThat(!argv.length, 'invalid_arguments')
    const s = server(token)
    s.listen(port, '127.0.0.1')
    await once(s, 'listening')
    console.log(JSON.stringify({ simulated: true, port: s.address().port }))
    return
  }
  const op = Object.hasOwn(syntax, head) ? head : head + '.' + argv.shift()
  requireThat(
    Object.hasOwn(syntax, op) && (op !== 'extensions.call' || extension),
    'unknown_command',
  )
  const [args, opts] = syntax[op]
  // Also accept the compact form `ls scope --messages 20`.
  if (op === 'ls') {
    const i = argv.indexOf('--messages')
    if (i >= 0 && /^[0-9]+$/.test(argv[i + 1])) {
      requireThat(
        !argv.some((x) => x === '--limit' || x.startsWith('--limit=')),
        'duplicate_limit',
      )
      argv.splice(i + 1, 0, '--limit')
    }
  }
  const options = Object.fromEntries(
    [...words(opts), 'json'].map((k) => [
      k,
      { type: flags.has(k) ? 'boolean' : 'string' },
    ]),
  )
  const {
    positionals,
    values: v,
    tokens,
  } = parseArgs({
    args: argv,
    options,
    tokens: true,
    allowPositionals: true,
  })
  // A second receipt, destination or request id must never override the
  // original one. Match the strict handling used by hook and --current.
  const keys = tokens.filter((t) => t.kind === 'option').map((t) => t.name)
  requireThat(new Set(keys).size === keys.length, 'duplicate_option')
  requireThat(
    positionals.length === words(args).length ||
      (op === 'ls' && positionals.length === 0),
    'invalid_arguments',
  )
  let params = Object.fromEntries(
    words(args).map((k, i) => [k.replace(/\?$/, ''), positionals[i]]),
  )
  Object.assign(params, {
    on: v.on ?? params.on,
    bot: v.bot,
    consumer: v.consumer,
    eventId: ['subscriptions.create', 'watch'].includes(op)
      ? undefined
      : v.event,
    match:
      op === 'watch'
        ? v.event
        : op === 'subscriptions.create'
          ? v.event
          : undefined,
    sender: v.sender,
    messageId: v.id,
    text: v.text,
    mentioned: !!v.mention,
    self: !!v.self,
    dryRun: !!v['dry-run'],
  })
  if (op === 'ls') {
    params.scopeId = v['scope-id']
    params.source = v.source
    requireThat(
      v.messages || (!Object.hasOwn(v, 'limit') && !Object.hasOwn(v, 'since')),
      'messages_required',
    )
    if (v.messages) {
      requireThat(params.on && v.event === undefined, 'messages_scope_required')
      if (v.limit !== undefined)
        requireThat(/^[1-9][0-9]{0,2}$/.test(v.limit), 'invalid_limit')
      Object.assign(params, {
        messages: true,
        limit: v.limit === undefined ? undefined : Number(v.limit),
        since: v.since,
      })
    }
    wantsMessages(params)
    if (v.permissions) {
      requireThat(
        params.on &&
          typeof params.scopeId === 'string' &&
          /^[a-f0-9]{64}$/.test(params.scopeId) &&
          !v.messages &&
          v.event === undefined &&
          v.source === undefined,
        'invalid_permission_query',
      )
      params = { on: params.on, scopeId: params.scopeId }
    }
  }
  if (op === 'protocol') params = { major: protocol.major, required: ['scopes'] }
  if (op === 'media.read') {
    requireThat(
      v.consumer && v.subscription && v.delivery && v.event,
      'missing_media_receipt',
    )
    Object.assign(params, {
      subscription: v.subscription,
      deliveryId: v.delivery,
      self: undefined,
      mentioned: undefined,
      dryRun: undefined,
    })
  }
  if (extension) {
    params = extensionRequest(extension, { ...v, on: params.on })
  } else if (op === 'send' && v.live) {
    requireThat(
      call &&
        !v['dry-run'] &&
        typeof v['scope-id'] === 'string' &&
        /^[a-f0-9]{64}$/.test(v['scope-id']) &&
        v['request-id'],
      'invalid_live_send',
    )
    params.scopeId = v['scope-id']
    params.idempotencyKey = digest([
      'world call send',
      params.scopeId,
      id(v['request-id']),
    ])
    if (v.markdown) params.markdown = true
  } else if (op === 'send') {
    requireThat(
      !v.markdown &&
        v['scope-id'] === undefined &&
        v['request-id'] === undefined,
      'live_required',
    )
  } else if (v.live) {
    requireThat(
      !v['dry-run'] && v.subscription && v.consumer && v.delivery && v.event,
      'invalid_live_reply',
    )
  }
  const upload = op === 'send' ? await mediaInput(v, params) : undefined
  if (op === 'demo.replay' || (v.live && !extension && !upload)) {
    requireThat(!process.stdin.isTTY, 'pipe_one_fixture')
    const parts = []
    let size = 0
    for await (const chunk of process.stdin) {
      size += chunk.length
      requireThat(size <= 48000, 'payload_too_large')
      parts.push(chunk)
    }
    const input = Buffer.concat(parts)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
    if (v.live) {
      Object.assign(params, {
        subscription: v.subscription,
        deliveryId: v.delivery,
        text: input.replace(/\r?\n$/, ''),
        self: undefined,
        mentioned: undefined,
        dryRun: undefined,
      })
    } else params.frame = JSON.parse(input)
  }
  const controller = new AbortController()
  const deadline = setTimeout(
    () => controller.abort(),
    upload
      ? 150000
      : op === 'media.read' ||
          params.source === 'platform' ||
          v.permissions ||
          (op === 'send' && v.live)
        ? 30000
        : 5000,
  ).unref()
  const response = await fetch(
    'http://127.0.0.1:' + port + (upload ? '/v1/media' : '/v1'),
    {
      method: 'POST',
      headers: {
        'content-type': upload
          ? 'application/octet-stream'
          : 'application/json',
        ...(upload ? { 'x-world-media': upload.header } : {}),
        authorization: 'Bearer ' + token,
      },
      body:
        upload?.data ??
        JSON.stringify({
          action: v.permissions ? 'permissions' : op,
          params,
        }),
      signal: controller.signal,
      redirect: 'error',
    },
  )
  if (op === 'watch' && response.ok) {
    clearTimeout(deadline)
    requireThat(
      response.headers.get('content-type') === 'application/x-ndjson',
      'invalid_stream',
    )
    const input = Readable.fromWeb(response.body)
    const lines = createInterface({ input })
    console.error(
      JSON.stringify({
        watching: params.on,
        event: params.match ?? 'visible',
        simulated: response.headers.get('x-world-simulated') !== 'false',
      }),
    )
    try {
      for await (const line of lines) {
        const frame = JSON.parse(line)
        if (
          !process.stdout.write(
            JSON.stringify(v.json ? frame.data : frame) + '\n',
          )
        )
          await once(process.stdout, 'drain')
        if (v.once) return
      }
    } catch (error) {
      if (error instanceof SyntaxError) throw Error('invalid_stream')
      throw Error('watch_disconnected')
    } finally {
      input.destroy()
    }
    throw Error('watch_disconnected')
  }
  const result = await response.json()
  clearTimeout(deadline)
  requireThat(response.ok, result.error || 'service_error')
  if (op === 'protocol')
    requireThat(
      result.data?.major === protocol.major &&
        Array.isArray(result.data.features) &&
        result.data.features.includes('scopes') &&
        typeof result.simulated === 'boolean' &&
        result.data.simulated === result.simulated,
      'invalid_world_protocol',
    )
  if (v.permissions)
    requireThat(
      result.simulated === false &&
        result.data?.scopeId === params.scopeId &&
        result.data?.on === params.on &&
        ['allowed', 'denied', 'unknown'].includes(
          result.data?.permissions?.proactive,
        ),
      'permission_unconfirmed',
    )
  if (
    params.messages &&
    (params.scopeId !== undefined || params.source !== undefined)
  )
    requireThat(
      result.data?.source === (params.source ?? 'local') &&
        result.data?.on === params.on &&
        (params.scopeId === undefined ||
          result.data?.scopeId === params.scopeId) &&
        result.data?.complete === false &&
        Array.isArray(result.data?.messages) &&
        result.data.messages.length <= (params.limit ?? 20),
      'history_unconfirmed',
    )
  if (extension)
    requireThat(
      result.simulated === false &&
        result.data?.applied === extension &&
        result.data?.scopeId === params.scopeId &&
        result.data?.eventId === params.eventId,
      'action_unconfirmed',
    )
  if (op === 'send' && v.live)
    requireThat(
      result.simulated === false &&
        result.data?.sent === params.idempotencyKey &&
        result.data?.scopeId === params.scopeId,
      'send_unconfirmed',
    )
  console.log(
    JSON.stringify(v.json ? result.data : result, null, v.json ? 0 : 2),
  )
}
cli(process.argv.slice(2)).catch((err) => {
  const code =
    err.code === 'EADDRINUSE'
      ? 'port_in_use'
      : err.cause?.code === 'ECONNREFUSED'
        ? 'receiver_unavailable'
        : /^[a-z_]+$/.test(err.message)
          ? err.message
          : 'invalid_request'
  console.error(JSON.stringify({ error: code }))
  process.exitCode = 1
})
