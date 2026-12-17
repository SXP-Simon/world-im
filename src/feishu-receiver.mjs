import { channelKey, digest, id, requireThat } from './event.mjs'
import { capacity } from './recent.mjs'
import { receiver } from './receiver.mjs'
import { threadHistory } from './feishu-history.mjs'

// A local allowance per Task, independent of remote permissions and quotas.
const limits = { maxMessages: 4, maxChars: 1500, markdown: true }

function catalog({ appId, tenantKey, alias = 'fs', channels }) {
  const bot = 'fs-' + digest(['feishu', id(appId), id(tenantKey)]).slice(0, 24)
  requireThat(
    Array.isArray(channels) && channels.length > 0 && channels.length <= 64,
    'invalid_channels',
  )
  const routes = new Map(),
    names = new Map(),
    parents = new Map()
  const rows = channels.map((c) => {
    const {
      chatId,
      name,
      threadId,
      thread,
      reply,
      reactions,
      send = false,
      autoSession = false,
      history = false,
      controllers = [],
      kind = 'group',
    } = c
    const group = kind === 'group'
    const receive = c.receive ?? (group ? 'mention' : 'all')
    requireThat(
      typeof history === 'boolean' &&
        (!history || (group && threadId && receive === 'all')),
      'invalid_history',
    )
    requireThat(
      typeof autoSession === 'boolean' &&
        (!autoSession || (group && receive !== 'none')),
      'invalid_auto_session',
    )
    requireThat(
      (group || kind === 'private') &&
        (group ? ['all', 'mention', 'none'] : ['all']).includes(receive),
      'invalid_receive',
    )
    requireThat(
      typeof send === 'boolean' &&
        (!send || (group && !threadId)) &&
        (receive !== 'none' || (send && !reply && !c.recent)),
      'invalid_send',
    )
    requireThat(
      (thread === undefined) === (threadId === undefined) &&
        (!threadId || group),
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
    const peer = digest([bot, kind, id(chatId)])
    requireThat(
      (!names.has(name) || names.get(name) === peer) &&
        (!parents.has(chatId) || parents.get(chatId) === name),
      'ambiguous_group',
    )
    names.set(name, peer)
    parents.set(chatId, name)
    const channel = { platform: 'feishu', bot, kind, peer, topic: null }
    let on = id(alias) + '/' + id(name)
    if (threadId !== undefined) {
      channel.segments = ['thread', digest([peer, id(threadId)])]
      on += '/thread/' + id(thread)
    }
    const key = channelKey(channel)
    routes.set(key, { chatId, threadId, controllers: new Set(controllers) })
    const match = group ? 'mention' : 'message'
    let extension
    if (reactions !== undefined) {
      const choices = reactions?.choices
      requireThat(
        receive !== 'none' &&
          Array.isArray(choices) &&
          choices.length > 0 &&
          choices.length <= 32 &&
          choices.every(
            (v) => typeof v === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(v),
          ) &&
          new Set(choices).size === choices.length,
        'invalid_reactions',
      )
      extension = {
        name: 'reaction.add',
        choices: [...choices],
        match,
        subscription: id(reactions.subscription),
        consumer: id(reactions.consumer),
      }
    }
    const events =
      receive === 'none'
        ? []
        : group && receive === 'all'
          ? ['mention', 'message']
          : [match]
    return {
      on,
      channel,
      key,
      events,
      receive,
      ...(autoSession ? { autoSession } : {}),
      recent: capacity(c.recent),
      ...(threadId
        ? {
            history: {
              enabled: history,
              source: 'platform',
              max: 50,
              formats: ['text'],
            },
          }
        : {}),
      actions: [
        ...(reply ? ['reply'] : []),
        ...(send ? ['send'] : []),
        ...(extension ? [extension.name] : []),
      ],
      ...(extension ? { extensions: [extension] } : {}),
      output: {
        ...(reply ? { origin: { ...limits, on: [match], ttlMs: 60000 } } : {}),
        ...(send ? { scope: { ...limits } } : {}),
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
  return { rows, routes }
}

// Authority comes from SDK metadata. Stringifying a mention, forwarding or
// quoting a command must never confer the sender's control rights.
function body(event, self) {
  const { text } = JSON.parse(event.content)
  const mentions = event.mentions ?? []
  requireThat(
    typeof text === 'string' && text.length <= 8000 && Array.isArray(mentions),
    'invalid_text',
  )
  const mine = mentions.filter(
    (m) =>
      m.openId === self &&
      typeof m.key === 'string' &&
      /^@_user_[0-9]+$/.test(m.key),
  )
  const tokens = text.trim().split(/\s+/u)
  const mentioned = mine.some((m) => tokens.includes(m.key))
  const direct =
    mentioned &&
    mentions.length === 1 &&
    tokens[0] === mine[0].key &&
    tokens.lastIndexOf(tokens[0]) === 0
  const clean = direct
    ? text.trimStart().slice(tokens[0].length).trimStart()
    : text
  return { text: clean, mentioned, direct }
}

export function feishuReceiver(token, config, now = Date.now) {
  const { rows, routes } = catalog(config)
  const { appId, tenantKey } = config
  let client
  const base = receiver(token, {
    rows,
    mode: 'feishu',
    now,
    readHistory(row, limit) {
      return threadHistory(client, routes.get(row.key), row.key, limit)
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
    dispatch(row, part) {
      return client.send({ ...part, chatId: routes.get(row.key).chatId })
    },
  })
  function source(e) {
    return rows.find((row) => {
      const { chatId, threadId } = routes.get(row.key)
      return (
        chatId === e.chatId && threadId === e.threadId && row.events.length > 0
      )
    })
  }
  return {
    ...base,
    // Claim only configured inbound scopes. A send-only chat has no input.
    owns: (e) => !!source(e),
    state(next, transport) {
      if (next === 'ready') {
        id(transport?.selfOpenId)
        requireThat(typeof transport.send === 'function', 'invalid_transport')
        client = transport
      } else if (next === 'idle') client = undefined
      base.state(next)
    },
    accept(e) {
      base.accept(() => {
        const row = source(e)
        if (
          !row ||
          e.appId !== appId ||
          e.tenantKey !== tenantKey ||
          e.messageType !== 'text' ||
          e.senderType !== 'user' ||
          e.senderId === client.selfOpenId
        )
          return
        const group = row.channel.kind === 'group'
        if (e.chatType !== (group ? 'group' : 'p2p')) return
        // A reply without a thread id cannot be attributed to a configured
        // child. Never deliver it to the parent in its place.
        if (
          !e.threadId &&
          (e.rootId || e.parentId) &&
          Array.from(routes.values()).some(
            (r) => r.chatId === e.chatId && r.threadId,
          )
        )
          return
        const { text, mentioned, direct } = body(e, client.selfOpenId)
        if (row.receive === 'mention' && !mentioned) return
        const sender = digest([row.key, id(e.senderId)])
        const original =
          !e.rootId && !e.parentId && (group ? direct : !e.mentions?.length)
        const route = routes.get(row.key)
        const messageId = id(e.messageId)
        const owner = client
        const action = row.extensions?.[0]
        const extra =
          action && (!group || mentioned)
            ? {
                subscription: action.subscription,
                consumer: action.consumer,
                calls: new Map([
                  [
                    action.name,
                    (reaction) => {
                      requireThat(owner === client, 'receiver_changed')
                      return owner.send({ messageId, reaction })
                    },
                  ],
                ]),
              }
            : undefined
        return {
          row,
          extra,
          full: group && !mentioned,
          event: {
            messageId: digest([row.key, messageId]),
            text,
            mentioned,
            sender,
            self: false,
            original,
            canRotate: original && route.controllers.has(sender),
          },
          ...(!group || mentioned
            ? {
                send: (text, options) => {
                  requireThat(owner === client, 'receiver_changed')
                  return owner.send({
                    ...options,
                    text,
                    messageId,
                    thread: route.threadId !== undefined,
                  })
                },
              }
            : {}),
        }
      })
    },
  }
}
