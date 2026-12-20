import { channelKey, digest, id, messageChain, requireThat } from './event.mjs'
import { capacity } from './recent.mjs'
import { receiver } from './receiver.mjs'

// Local allowance per Task, independent of Telegram's remote rate limits.
const limits = { maxMessages: 4, maxChars: 4096, markdown: true }

function tgNumericId(value, allowNegative = false) {
  if (typeof value === 'number') {
    requireThat(
      Number.isSafeInteger(value) && (allowNegative ? value !== 0 : value > 0),
      'invalid_telegram_id',
    )
    return String(value)
  }
  requireThat(
    typeof value === 'string' &&
      (allowNegative
        ? /^-?[1-9][0-9]{0,19}$/.test(value)
        : /^[1-9][0-9]{0,19}$/.test(value)),
    'invalid_telegram_id',
  )
  return value
}

function catalog({ botId, alias = 'tg', channels }) {
  const normalizedBotId = tgNumericId(botId, false)
  const bot = 'tg-' + digest(['telegram', normalizedBotId]).slice(0, 24)
  requireThat(
    Array.isArray(channels) && channels.length > 0 && channels.length <= 64,
    'invalid_channels',
  )
  const routes = new Map()
  const names = new Map()
  const parents = new Map()
  const rows = channels.map((c) => {
    const {
      name,
      chatId: rawChatId,
      kind = 'group',
      topicId: rawTopicId,
      topic,
      reply,
      send = false,
      autoSession = false,
      controllers = [],
    } = c
    const group = kind === 'group'
    requireThat(group || kind === 'private', 'invalid_kind')
    const chatId = tgNumericId(rawChatId, group)
    const receive = c.receive ?? (group ? 'mention' : 'all')
    requireThat(
      (group ? ['all', 'mention', 'none'] : ['all', 'none']).includes(receive),
      'invalid_receive',
    )
    requireThat(
      typeof autoSession === 'boolean' &&
        (!autoSession || (group && receive !== 'none')),
      'invalid_auto_session',
    )
    requireThat(
      typeof send === 'boolean' &&
        (receive !== 'none' || (send && !reply && !c.recent)),
      'invalid_send',
    )
    requireThat(
      (topic === undefined) === (rawTopicId === undefined),
      'invalid_topic',
    )
    const topicId =
      rawTopicId !== undefined ? tgNumericId(rawTopicId, false) : undefined
    requireThat(
      Array.isArray(controllers) &&
        controllers.length <= 64 &&
        controllers.every(
          (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x),
        ),
      'invalid_controllers',
    )
    const peer = digest([bot, kind, chatId])
    const parentKey = kind + ':' + chatId
    requireThat(
      (!names.has(name) || names.get(name) === peer) &&
        (!parents.has(parentKey) || parents.get(parentKey) === name),
      'ambiguous_group',
    )
    names.set(name, peer)
    parents.set(parentKey, name)
    const channel = { platform: 'telegram', bot, kind, peer, topic: null }
    let on = id(alias) + '/' + id(name)
    if (topicId !== undefined) {
      channel.segments = ['topic', digest([peer, topicId])]
      on += '/topic/' + id(topic)
    }
    const key = channelKey(channel)
    routes.set(key, {
      chatId,
      kind,
      topicId,
      controllers: new Set(controllers),
    })
    const match = group ? 'mention' : 'message'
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
      actions: [...(reply ? ['reply'] : []), ...(send ? ['send'] : [])],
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

function unwrap(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (
    raw.chat === undefined &&
    raw.chatId === undefined &&
    raw.message &&
    typeof raw.message === 'object'
  )
    return raw.message
  return raw
}

function extractAddress(raw) {
  const m = unwrap(raw)
  if (!m) return null
  const rawChatId = m.chatId ?? m.chat?.id
  const chatType = m.chatType ?? m.chat?.type
  if (rawChatId === undefined || rawChatId === null) return null
  let kind
  if (chatType === 'private') kind = 'private'
  else if (chatType === 'group' || chatType === 'supergroup') kind = 'group'
  else return null
  const rawTopicId = m.message_thread_id ?? m.messageThreadId ?? m.topicId
  try {
    return {
      m,
      kind,
      chatId: tgNumericId(rawChatId, kind === 'group'),
      topicId:
        rawTopicId !== undefined && rawTopicId !== null
          ? tgNumericId(rawTopicId, false)
          : undefined,
    }
  } catch {
    return null
  }
}

// Structured mention detection using Telegram message entities (mention,
// text_mention, bot_command@bot) and reply-to-bot. Never infer from raw text.
function parseBody(m, client) {
  const text = m.text ?? m.caption
  requireThat(typeof text === 'string' && text.length <= 8000, 'invalid_text')
  const entities = m.entities ?? m.caption_entities ?? []
  requireThat(Array.isArray(entities), 'invalid_entities')
  const selfUser = client.selfUsername
    ? '@' + client.selfUsername.toLowerCase()
    : undefined
  const mentionEntities = []
  const mine = []
  for (const entity of entities) {
    if (!entity || typeof entity !== 'object') continue
    const { type, offset, length } = entity
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length <= 0 ||
      offset + length > text.length
    )
      continue
    const span = text.slice(offset, offset + length)
    if (type === 'mention') {
      mentionEntities.push(entity)
      if (selfUser && span.toLowerCase() === selfUser)
        mine.push({ kind: 'mention', offset, length, span })
    } else if (type === 'text_mention') {
      mentionEntities.push(entity)
      if (
        entity.user?.id !== undefined &&
        String(entity.user.id) === client.selfId
      )
        mine.push({ kind: 'text_mention', offset, length, span })
    } else if (type === 'bot_command' && selfUser) {
      if (span.toLowerCase().endsWith(selfUser)) {
        mentionEntities.push(entity)
        mine.push({ kind: 'bot_command', offset, length, span })
      }
    }
  }
  const rawReply = m.reply_to_message ?? m.replyTo
  // In Telegram forum topics, messages may carry a synthetic reply_to_message
  // pointing at the topic creation service message; ignore that for reply checks.
  const realReply =
    rawReply && !rawReply.forum_topic_created ? rawReply : undefined
  const replySender = realReply?.from?.id ?? realReply?.senderId
  const replyToBot =
    replySender !== undefined && String(replySender) === client.selfId
  const mentioned = mine.length > 0 || replyToBot
  const forwarded = Boolean(
    m.forward_origin || m.forward_from || m.forward_date || m.forwardOrigin,
  )
  let direct = false
  let clean = text
  if (
    !realReply &&
    !forwarded &&
    mine.length === 1 &&
    mentionEntities.length === 1 &&
    mine[0].offset === 0
  ) {
    const hit = mine[0]
    if (hit.kind === 'bot_command') {
      const cmdOnly = hit.span.slice(0, hit.span.length - selfUser.length)
      clean = cmdOnly + text.slice(hit.length)
      direct = true
    } else if (
      text.length === hit.length ||
      /\s/u.test(text[hit.length])
    ) {
      clean = text.slice(hit.length).trimStart()
      direct = true
    }
  }
  return {
    text: clean,
    mentioned,
    direct,
    realReply,
    forwarded,
  }
}

export function telegramReceiver(token, config, now = Date.now) {
  const { rows, routes } = catalog(config)
  let client
  const base = receiver(token, {
    rows,
    mode: 'telegram',
    now,
    validateSubscription(row, p) {
      if (row.reply?.subscription === p.subscription)
        requireThat(
          row.output.origin.on.includes(p.match),
          'reply_filter_required',
        )
    },
    dispatch(row, part) {
      const route = routes.get(row.key)
      return client.send({
        chatId: route.chatId,
        text: part.text,
        ...(route.topicId !== undefined ? { threadId: route.topicId } : {}),
        ...(part.markdown ? { parseMode: 'MarkdownV2' } : {}),
      })
    },
  })
  function source(e) {
    const parsed = extractAddress(e)
    if (!parsed) return null
    const row = rows.find((r) => {
      const route = routes.get(r.key)
      return (
        route.kind === parsed.kind &&
        route.chatId === parsed.chatId &&
        route.topicId === parsed.topicId &&
        r.events.length > 0
      )
    })
    return row ? { row, parsed } : null
  }
  return {
    ...base,
    owns: (e) => Boolean(source(e)),
    state(next, transport) {
      if (next === 'ready') {
        requireThat(
          transport && typeof transport.send === 'function',
          'invalid_transport',
        )
        const selfId = tgNumericId(transport.selfId, false)
        let selfUsername
        if (transport.selfUsername !== undefined) {
          requireThat(
            typeof transport.selfUsername === 'string' &&
              /^[A-Za-z0-9_]{3,64}$/.test(transport.selfUsername),
            'invalid_transport',
          )
          selfUsername = transport.selfUsername
        }
        client = {
          send: transport.send,
          selfId,
          ...(selfUsername ? { selfUsername } : {}),
        }
      } else if (next === 'idle') client = undefined
      base.state(next)
    },
    accept(e) {
      base.accept(() => {
        const hit = source(e)
        if (!hit) return
        const {
          row,
          parsed: { m },
        } = hit
        const isBot = m.isBot ?? m.from?.is_bot
        if (isBot === true) return
        const rawSender = m.senderId ?? m.from?.id
        const rawMsgId = m.messageId ?? m.message_id
        if (rawSender === undefined || rawMsgId === undefined) return
        const senderId = tgNumericId(rawSender, false)
        const messageId = tgNumericId(rawMsgId, false)
        if (senderId === client.selfId) return
        const group = row.channel.kind === 'group'
        const { text, mentioned, direct, realReply, forwarded } = parseBody(
          m,
          client,
        )
        if (row.receive === 'mention' && !mentioned) return
        const route = routes.get(row.key)
        const sender = digest([row.key, senderId])
        const original = !realReply && !forwarded && (group ? direct : true)
        const owner = client
        const parts = m.parts !== undefined ? messageChain(m.parts) : undefined
        return {
          row,
          full: group && !mentioned,
          event: {
            messageId: digest([row.key, messageId]),
            text,
            mentioned,
            sender,
            self: false,
            original,
            canRotate: original && route.controllers.has(sender),
            ...(parts ? { parts } : {}),
          },
          ...(!group || mentioned
            ? {
                send: (replyText, options = {}) => {
                  requireThat(owner === client, 'receiver_changed')
                  return owner.send({
                    chatId: route.chatId,
                    text: replyText,
                    replyToMessageId: messageId,
                    ...(route.topicId !== undefined
                      ? { threadId: route.topicId }
                      : {}),
                    ...(options.markdown ? { parseMode: 'MarkdownV2' } : {}),
                  })
                },
              }
            : {}),
        }
      })
    },
  }
}
