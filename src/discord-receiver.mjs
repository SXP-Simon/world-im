import { channelKey, digest, id, messageChain, requireThat } from './event.mjs'
import { capacity } from './recent.mjs'
import { receiver } from './receiver.mjs'

// Local allowance per Task, honoring Discord's 2000-character message limit.
const limits = { maxMessages: 4, maxChars: 2000, markdown: true }
const INTERACTION_ACK_WINDOW_MS = 3000

function snowflake(value) {
  requireThat(
    typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value),
    'invalid_snowflake',
  )
  return value
}

function catalog({
  applicationId,
  guildId,
  alias = 'dc',
  messageContentIntent = false,
  channels,
}) {
  const appId = snowflake(String(applicationId))
  const pinnedGuild = guildId !== undefined ? snowflake(String(guildId)) : undefined
  requireThat(typeof messageContentIntent === 'boolean', 'invalid_intent')
  const bot =
    'dc-' +
    digest(['discord', appId, ...(pinnedGuild ? [pinnedGuild] : [])]).slice(
      0,
      24,
    )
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
      channelId: rawChannelId,
      kind = 'group',
      threadId: rawThreadId,
      thread,
      reply,
      interactionReply,
      reactions,
      send = false,
      autoSession = false,
      history = false,
      controllers = [],
    } = c
    const group = kind === 'group'
    requireThat(group || kind === 'private', 'invalid_kind')
    const channelId = snowflake(String(rawChannelId))
    const receive = c.receive ?? (group ? 'mention' : 'all')
    const interactions = c.interactions ?? receive !== 'none'
    requireThat(typeof interactions === 'boolean', 'invalid_interactions')
    requireThat(
      (group ? ['all', 'mention', 'none'] : ['all', 'none']).includes(receive),
      'invalid_receive',
    )
    requireThat(
      typeof history === 'boolean' && (!history || receive === 'all'),
      'invalid_history',
    )
    requireThat(
      typeof autoSession === 'boolean' &&
        (!autoSession || (group && receive !== 'none')),
      'invalid_auto_session',
    )
    requireThat(
      typeof send === 'boolean' &&
        (receive !== 'none' || (send && !reply && !c.recent && !interactions)),
      'invalid_send',
    )
    requireThat(
      (thread === undefined) === (rawThreadId === undefined) &&
        (!rawThreadId || group),
      'invalid_thread',
    )
    const threadId =
      rawThreadId !== undefined ? snowflake(String(rawThreadId)) : undefined
    requireThat(
      Array.isArray(controllers) &&
        controllers.length <= 64 &&
        controllers.every(
          (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x),
        ),
      'invalid_controllers',
    )
    const peer = digest([bot, kind, channelId])
    const parentKey = kind + ':' + channelId
    requireThat(
      (!names.has(name) || names.get(name) === peer) &&
        (!parents.has(parentKey) || parents.get(parentKey) === name),
      'ambiguous_group',
    )
    names.set(name, peer)
    parents.set(parentKey, name)
    const channel = { platform: 'discord', bot, kind, peer, topic: null }
    let on = id(alias) + '/' + id(name)
    if (threadId !== undefined) {
      channel.segments = ['thread', digest([peer, threadId])]
      on += '/thread/' + id(thread)
    }
    const key = channelKey(channel)
    routes.set(key, {
      channelId,
      threadId,
      kind,
      interactions,
      controllers: new Set(controllers),
      interactionReply: interactionReply
        ? {
            subscription: id(interactionReply.subscription),
            consumer: id(interactionReply.consumer),
          }
        : undefined,
    })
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
            (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v),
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
    const events = [
      ...(receive === 'none'
        ? []
        : group && receive === 'all'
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
      capabilities: {
        messageContentIntent,
        contentVisibility:
          group && !messageContentIntent && receive === 'all'
            ? 'mentions_only_without_intent'
            : 'full',
        interactionAckWindowMs: INTERACTION_ACK_WINDOW_MS,
        interactionsEnabled: interactions,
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
        ...(reply || interactionReply ? ['reply'] : []),
        ...(send ? ['send'] : []),
        ...(extension ? [extension.name] : []),
      ],
      ...(extension ? { extensions: [extension] } : {}),
      output: {
        ...(reply || interactionReply
          ? { origin: { ...limits, on: replyOn, ttlMs: 60000 } }
          : {}),
        ...(send ? { scope: { ...limits } } : {}),
      },
      ...(reply || interactionReply
        ? {
            reply: {
              subscription: id((reply ?? interactionReply).subscription),
              consumer: id((reply ?? interactionReply).consumer),
            },
          }
        : {}),
    }
  })
  return { rows, routes, pinnedGuild, messageContentIntent }
}

async function discordHistory(client, route, scopeId, limit) {
  requireThat(typeof client?.history === 'function', 'history_unsupported')
  const targetId = route.threadId ?? route.channelId
  const raw = await client.history(targetId, limit)
  const items = Array.isArray(raw) ? raw : raw?.items
  requireThat(
    Array.isArray(items) && items.length <= limit,
    'history_unavailable',
  )
  const hasMore = Array.isArray(raw)
    ? items.length === limit
    : Boolean(raw.has_more ?? raw.hasMore ?? false)
  const messages = []
  for (const item of items) {
    const itemChannel = item?.channel_id ?? item?.channelId
    requireThat(String(itemChannel) === targetId, 'history_scope_unconfirmed')
    if (item.author?.bot === true || item.author?.system === true) continue
    if (typeof item.content !== 'string' || !item.content.trim()) continue
    const rawAt =
      typeof item.at === 'number'
        ? item.at
        : typeof item.createdTimestamp === 'number'
          ? item.createdTimestamp
          : typeof item.timestamp === 'string'
            ? Date.parse(item.timestamp)
            : NaN
    requireThat(
      Number.isSafeInteger(rawAt) && rawAt >= 0,
      'history_unavailable',
    )
    messages.push({
      ref: digest(['history', scopeId, snowflake(String(item.id))]),
      at: rawAt,
      text: item.content,
    })
  }
  // Discord returns newest first; present chronological order like Recent.
  return {
    scopeId,
    messages: messages.reverse(),
    hasMore,
    omitted: items.length - messages.length,
  }
}

function isInteractionFrame(raw) {
  if (!raw || typeof raw !== 'object') return false
  if (raw.t === 'INTERACTION_CREATE') return true
  if (raw.type === 'interaction' || raw.type === 'interaction.created')
    return true
  if (raw.interactionType === 3 || raw.type === 3) return true
  return false
}

function classifyMedia(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return undefined
  const kinds = []
  for (const a of attachments.slice(0, 4)) {
    const mime = String(a?.content_type ?? a?.mime ?? '').toLowerCase()
    if (mime.startsWith('image/')) kinds.push('image')
    else if (mime.startsWith('audio/')) kinds.push('voice')
    else kinds.push('file')
  }
  return kinds
}

export function discordReceiver(token, config, now = Date.now) {
  const { rows, routes, pinnedGuild, messageContentIntent } = catalog(config)
  let client
  let missingContent = 0
  let deferredInteractions = 0

  const base = receiver(token, {
    rows,
    mode: 'discord',
    now,
    readHistory(row, limit) {
      return discordHistory(client, routes.get(row.key), row.key, limit)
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
      const route = routes.get(row.key)
      return client.send({
        channelId: route.channelId,
        text: part.text,
        ...(route.threadId !== undefined ? { threadId: route.threadId } : {}),
      })
    },
  })

  const runtime = {
    sweep: base.runtime.sweep,
    watch: base.runtime.watch,
    run(action, p = {}) {
      const out = base.runtime.run(action, p)
      if (action === 'status') {
        return {
          ...out,
          messageContentIntent,
          missingContent,
          deferredInteractions,
          deferredInteractionSupported:
            typeof client?.deferInteraction === 'function',
        }
      }
      return out
    },
  }

  function resolveRow(d, forInteraction = false) {
    if (!d || typeof d !== 'object') return null
    const guild = d.guild_id ?? d.guildId
    const isDm = guild === undefined || guild === null
    if (!isDm && pinnedGuild !== undefined && String(guild) !== pinnedGuild)
      return null
    const kind = isDm ? 'private' : 'group'
    const rawChan = d.channel_id ?? d.channelId
    const rawThread = d.thread_id ?? d.threadId
    const parentId = d.channel?.parent_id ?? d.parentId
    if (rawChan === undefined || rawChan === null) return null
    const chanStr = String(rawChan)
    const threadStr =
      rawThread !== undefined && rawThread !== null ? String(rawThread) : undefined
    const parentStr =
      parentId !== undefined && parentId !== null ? String(parentId) : undefined
    return (
      rows.find((row) => {
        const route = routes.get(row.key)
        if (route.kind !== kind) return false
        if (forInteraction ? !route.interactions : row.receive === 'none')
          return false
        if (route.threadId !== undefined) {
          if (threadStr !== undefined)
            return route.channelId === chanStr && route.threadId === threadStr
          // Discord Gateway delivers thread frames with channel_id === threadId
          return (
            chanStr === route.threadId &&
            (parentStr === undefined || parentStr === route.channelId)
          )
        }
        return threadStr === undefined && route.channelId === chanStr
      }) ?? null
    )
  }

  return {
    ...base,
    runtime,
    owns(e) {
      const ix = isInteractionFrame(e)
      const d = e?.t ? e.d : e
      return Boolean(resolveRow(d, ix))
    },
    state(next, transport) {
      if (next === 'ready') {
        requireThat(
          transport && typeof transport.send === 'function',
          'invalid_transport',
        )
        const selfId = snowflake(String(transport.selfId))
        client = {
          selfId,
          send: transport.send,
          ...(typeof transport.deferInteraction === 'function'
            ? { deferInteraction: transport.deferInteraction }
            : {}),
          ...(typeof transport.history === 'function'
            ? { history: transport.history }
            : {}),
          ...(typeof transport.addReaction === 'function'
            ? { addReaction: transport.addReaction }
            : {}),
        }
      } else if (next === 'idle') {
        client = undefined
        missingContent = 0
        deferredInteractions = 0
      }
      base.state(next)
    },
    accept(e) {
      base.accept(() => {
        if (!e || typeof e !== 'object') return
        const owner = client
        if (isInteractionFrame(e)) {
          const d = e.t === 'INTERACTION_CREATE' ? e.d : e
          const row = resolveRow(d, true)
          if (!row) return
          const actorObj = d.member?.user ?? d.user
          if (actorObj?.bot === true || actorObj?.system === true) return
          const rawSender = actorObj?.id ?? d.senderId
          const rawId = d.id ?? d.interactionId
          if (rawSender === undefined || rawId === undefined) return
          const senderId = snowflake(String(rawSender))
          if (senderId === owner.selfId) return
          const interactionId = snowflake(String(rawId))
          const action = d.data?.custom_id ?? d.customId ?? d.action
          requireThat(typeof action === 'string' && action.length > 0, 'invalid_action')
          const value = d.data?.values ?? d.value
          const rawTargetMsg = d.message?.id ?? d.targetMessageId
          const targetMessageId =
            rawTargetMsg !== undefined
              ? digest([row.key, snowflake(String(rawTargetMsg))])
              : undefined
          // Honor Discord's 3-second interaction acknowledgment window early,
          // without exposing the ephemeral interaction token to consumers.
          if (
            typeof owner.deferInteraction === 'function' &&
            typeof d.token === 'string' &&
            d.token.length > 0
          ) {
            deferredInteractions++
            Promise.resolve(owner.deferInteraction(interactionId, d.token)).catch(
              () => {},
            )
          }
          const route = routes.get(row.key)
          const sender = digest([row.key, senderId])
          return {
            row,
            event: {
              type: 'interaction.created',
              interactionId: digest([row.key, interactionId]),
              sender,
              action,
              ...(value !== undefined ? { value } : {}),
              ...(targetMessageId ? { targetMessageId } : {}),
              original: true,
              canRotate: route.controllers.has(sender),
            },
            send: (replyText) => {
              requireThat(owner === client, 'receiver_changed')
              return owner.send({
                channelId: route.channelId,
                text: replyText,
                ...(rawTargetMsg !== undefined
                  ? { replyToMessageId: snowflake(String(rawTargetMsg)) }
                  : {}),
                ...(route.threadId !== undefined
                  ? { threadId: route.threadId }
                  : {}),
              })
            },
          }
        }

        // Standard MESSAGE_CREATE flow
        const d = e.t === 'MESSAGE_CREATE' ? e.d : e
        if (
          !d ||
          d.webhook_id ||
          d.author?.bot === true ||
          d.author?.system === true ||
          (d.type !== undefined && d.type !== 0 && d.type !== 19)
        )
          return
        const row = resolveRow(d, false)
        if (!row) return
        const rawSender = d.author?.id ?? d.senderId
        const rawMsgId = d.id ?? d.messageId
        if (rawSender === undefined || rawMsgId === undefined) return
        const senderId = snowflake(String(rawSender))
        if (senderId === owner.selfId) return
        const messageId = snowflake(String(rawMsgId))
        const content = d.content
        requireThat(
          typeof content === 'string' && content.length <= 8000,
          'invalid_text',
        )
        const mentions = d.mentions ?? []
        requireThat(Array.isArray(mentions), 'invalid_mentions')
        const refMsg = d.referenced_message ?? d.replyTo
        const refAuthor = refMsg?.author?.id ?? refMsg?.senderId
        const replyToBot =
          refAuthor !== undefined && String(refAuthor) === owner.selfId
        const explicitMention = mentions.some(
          (m) => m && String(m.id) === owner.selfId,
        )
        const mentioned = explicitMention || replyToBot
        const group = row.channel.kind === 'group'
        const media = classifyMedia(d.attachments)

        // Distinguish missing MESSAGE_CONTENT intent from genuine empty text.
        if (
          group &&
          !mentioned &&
          !messageContentIntent &&
          content === '' &&
          !media
        ) {
          missingContent++
          return
        }
        if (row.receive === 'mention' && !mentioned) return

        let direct = false
        let clean = content
        if (!refMsg && explicitMention && mentions.length === 1) {
          const prefix = new RegExp(`^<@!?${owner.selfId}>(?:\\s+|$)`)
          if (prefix.test(content)) {
            clean = content.replace(prefix, '')
            direct = true
          }
        }
        const route = routes.get(row.key)
        const sender = digest([row.key, senderId])
        const original = !refMsg && (group ? direct : mentions.length === 0)
        const parts = d.parts !== undefined ? messageChain(d.parts) : undefined
        const action = row.extensions?.[0]
        const targetChannelId = route.threadId ?? route.channelId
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
                      if (typeof owner.addReaction === 'function')
                        return owner.addReaction(
                          targetChannelId,
                          messageId,
                          reaction,
                        )
                      return owner.send({
                        channelId: targetChannelId,
                        messageId,
                        reaction,
                      })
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
            text: clean,
            mentioned,
            sender,
            self: false,
            original,
            canRotate: original && route.controllers.has(sender),
            ...(media ? { media } : {}),
            ...(parts ? { parts } : {}),
          },
          ...(!group || mentioned
            ? {
                send: (replyText) => {
                  requireThat(owner === client, 'receiver_changed')
                  return owner.send({
                    channelId: route.channelId,
                    text: replyText,
                    replyToMessageId: messageId,
                    ...(route.threadId !== undefined
                      ? { threadId: route.threadId }
                      : {}),
                  })
                },
              }
            : {}),
        }
      })
    },
  }
}
