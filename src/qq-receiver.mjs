import { scopes } from './scopes.mjs'
import { digest, id, channelKey, requireThat } from './event.mjs'
import { Inbox } from './inbox.mjs'
import { Recent, capacity, wantsMessages } from './recent.mjs'
import { operatorServer } from './server.mjs'

// Local policy of this adapter, not a promise about QQ's account quota.
const origin = Object.freeze({
  maxMessages: 1,
  maxChars: 1500,
  ttlMs: 60000,
  markdown: false,
})

// No catalog of raw openids or credential copies.
export const qqPeer = (appId, kind, openid) =>
  digest(['qq', appId, kind, openid])

function resources(appId, channels, alias) {
  const bot = 'qq-' + digest(['qq', id(appId)]).slice(0, 24)
  requireThat(
    Array.isArray(channels) && channels.length > 0 && channels.length <= 64,
    'invalid_channels',
  )
  const rows = channels.map(
    ({
      name,
      kind,
      peer,
      reply,
      receive,
      media,
      recent,
      exclusive = reply !== undefined,
    }) => {
      requireThat(
        typeof exclusive === 'boolean' && (exclusive || reply === undefined),
        'invalid_exclusive',
      )
      requireThat(
        receive === undefined ||
          (kind === 'group' && ['all', 'mention'].includes(receive)),
        'invalid_receive',
      )
      requireThat(
        typeof peer === 'string' && /^[a-f0-9]{64}$/.test(peer),
        'invalid_peer',
      )
      const channel = { platform: 'qq', bot, kind, peer, topic: null }
      const key = channelKey(channel)
      const match = kind === 'group' ? 'mention' : 'message'
      return {
        on: id(alias) + '/' + id(name),
        recent: capacity(recent),
        exclusive,
        channel,
        key,
        events: receive === 'all' ? ['mention', 'message'] : [match],
        output:
          reply === undefined ? {} : { origin: { ...origin, on: [match] } },
        actions: [
          ...(reply === undefined ? [] : ['reply']),
          ...(media === undefined ? [] : ['media.read']),
        ],
        ...(media === undefined
          ? {}
          : {
              media: {
                subscription: id(media.subscription),
                consumer: id(media.consumer),
              },
            }),
        ...(reply === undefined
          ? {}
          : {
              reply: {
                subscription: id(reply.subscription),
                consumer: id(reply.consumer),
              },
            }),
        receive: receive ?? match,
      }
    },
  )
  for (const k of ['on', 'key'])
    requireThat(
      new Set(rows.map((row) => row[k])).size === rows.length,
      'duplicate_channel',
    )
  return rows
}

// Only the host can feed normalized gateway events. No HTTP path to accept().
export function qqReceiver(
  token,
  { appId, channels, alias = 'qq' },
  now = Date.now,
) {
  const rows = resources(appId, channels, alias)
  // Operators grant control to sender fingerprints within one specific scope.
  // This list is never exposed in ls, watch or the public resource description.
  const controllers = new Map(
    rows.map((row, i) => {
      const ids = channels[i].controllers ?? []
      requireThat(
        Array.isArray(ids) &&
          ids.length <= 64 &&
          ids.every((s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)),
        'invalid_controllers',
      )
      return [row.key, new Set(ids)]
    }),
  )
  const enabled = rows.some((row) => row.reply)
  let inbox = new Inbox({ now })
  const recent = new Recent(now)
  const permits = new Map()
  const readers = new Map()
  const observed = new Set()
  const describe = (row) =>
    row.receive === 'all'
      ? { ...row, fullEventObserved: observed.has(row.key) }
      : row
  function sweep() {
    inbox.sweep()
    recent.sweep()
    for (const [key, entry] of readers)
      if (entry.until <= now()) readers.delete(key)
    for (const [key, entry] of permits)
      if (entry.until <= now()) permits.delete(key)
  }
  function source(event) {
    if (event.kind !== 'c2c' && event.kind !== 'group') return
    const kind = event.kind === 'group' ? 'group' : 'private'
    const peer = qqPeer(appId, kind, event.openid)
    return rows.find((x) => x.channel.kind === kind && x.channel.peer === peer)
  }
  function replyPermit(packet) {
    if (!packet || connection !== 'ready') return
    const permit = permits.get(packet.event.eventId)
    if (
      permit?.send &&
      permit.subscription === packet.subscription &&
      permit.consumer === packet.consumer &&
      permit.until > now()
    )
      return permit
  }
  async function reply({
    subscription,
    consumer,
    deliveryId,
    eventId,
    text,
    ...extra
  }) {
    requireThat(enabled, 'read_only')
    requireThat(connection === 'ready', 'not_ready')
    requireThat(
      !Object.keys(extra).length &&
        typeof text === 'string' &&
        text.trim().length > 0 &&
        text.length <= origin.maxChars,
      'invalid_reply',
    )
    sweep()
    const next = inbox.pull(subscription, consumer)
    const permit = replyPermit(next)
    requireThat(
      permit &&
        next?.deliveryId === deliveryId &&
        next.event.eventId === eventId,
      'no_reply_permit',
    )
    // A timeout can occur after QQ accepted the message. Never retry a send.
    // Retain the spent marker until acknowledgement/expiry. A second copy
    // delivered to a newly added observer cannot revive the old callback.
    const send = permit.send
    permit.send = undefined
    try {
      await send(text)
    } catch {
      throw Error('reply_unconfirmed')
    }
    return { replied: eventId }
  }
  let connection = 'idle'
  async function readMedia({
    subscription,
    consumer,
    eventId,
    deliveryId,
    ...extra
  }) {
    sweep()
    const reader = readers.get(eventId)
    const valid = () => {
      requireThat(
        connection === 'ready' &&
          reader &&
          readers.get(eventId) === reader &&
          reader.until > now() &&
          reader.subscription === subscription &&
          reader.consumer === consumer &&
          !Object.keys(extra).length,
        'no_media_access',
      )
      const head = inbox.pull(subscription, consumer)
      requireThat(
        head?.deliveryId === deliveryId && head.event.eventId === eventId,
        'no_media_access',
      )
    }
    valid()
    requireThat(!reader.busy, 'media_busy')
    reader.busy = true
    try {
      let parts
      try {
        parts = await reader.read()
      } catch {
        throw Error('media_unavailable')
      }
      valid()
      return { eventId, deliveryId, parts }
    } finally {
      reader.busy = false
    }
  }
  let gaps = 0
  let rejected = 0
  let queued = 0
  const tree = scopes(rows, describe)
  const target = tree.resolve
  function selected({ on, match }) {
    const row = target(on)
    requireThat(row.events.includes(match), 'outside_scope')
    return row.channel
  }
  const service = operatorServer(token, {
    sweep,
    watch: ({ on, match }, emit) => {
      const row = target(on)
      const filter =
        match ?? (row.receive === 'mention' ? 'mention' : 'message')
      return inbox.watch(selected({ on, match: filter }), filter, emit)
    },
    run(action, p = {}) {
      switch (action) {
        case 'status':
          return {
            mode: enabled ? 'qq-origin-reply' : 'qq-read-only',
            connection,
            gaps,
            rejected,
            queued,
          }
        case 'reply':
          return reply(p)
        case 'media.read':
          return readMedia(p)
        case 'ls':
          if (p.scopeId !== undefined) {
            requireThat(
              !wantsMessages(p) && p.eventId === undefined,
              'scope_only',
            )
            return tree.list(p.on, p.scopeId)
          }
          if (wantsMessages(p)) return recent.list(target(p.on), p)
          if (p.eventId !== undefined) {
            const row = target(p.on)
            const eventId = id(p.eventId)
            const heads = inbox.eventHeads(row.key, eventId)
            const reader = readers.get(eventId)
            const actions = []
            if (heads.some(replyPermit)) actions.push('reply')
            if (
              connection === 'ready' &&
              reader &&
              !reader.busy &&
              reader.until > now() &&
              heads.some(
                (h) =>
                  h.subscription === reader.subscription &&
                  h.consumer === reader.consumer,
              )
            )
              actions.push('media.read')
            return { on: row.on, eventId, actions }
          }
          if (p.on === rows[0].channel.bot) return rows.map(describe)
          return tree.list(p.on)
        case 'subscriptions.create': {
          const row = target(p.on)
          if (
            row.channel.kind === 'group' &&
            (row.reply?.subscription === p.subscription ||
              row.media?.subscription === p.subscription)
          )
            requireThat(p.match === 'mention', 'reply_requires_mention')
          return inbox.subscribe({ ...p, channel: selected(p) })
        }
        case 'subscriptions.release': {
          const done = inbox.release(p)
          for (const table of [readers, permits])
            for (const [eventId, entry] of table)
              if (
                entry.subscription === p.subscription &&
                entry.consumer === p.consumer
              )
                table.delete(eventId)
          return done
        }
        case 'inbox.pull':
          return inbox.pull(p.subscription, p.consumer)
        case 'inbox.pending':
          return inbox.pending(p.subscription, p.consumer).map((packet, i) => ({
            ...packet,
            replyAvailable: i === 0 && !!replyPermit(packet),
          }))
        case 'inbox.ack': {
          const done = inbox.ack(p.subscription, p.consumer, p.deliveryId)
          for (const table of [readers, permits])
            for (const [key, v] of table)
              if (
                v.subscription === p.subscription &&
                v.consumer === p.consumer &&
                digest([v.consumer, v.subscription, key]) === p.deliveryId
              )
                table.delete(key)
          return done
        }
        default:
          throw Error('read_only')
      }
    },
  })
  return {
    server: service,
    receivesGroup(openid, mentioned = false) {
      const row = source({ kind: 'group', openid })
      return Boolean(row && (row.receive === 'all' || mentioned === true))
    },
    owns: (event) => source(event)?.exclusive === true,
    state(next) {
      requireThat(
        ['connecting', 'ready', 'interrupted', 'idle'].includes(next),
        'invalid_state',
      )
      if (next === 'interrupted' && connection !== next) {
        gaps++
        service.emit('gap')
      }
      if (next === 'idle') {
        inbox = new Inbox({ now })
        recent.clear()
        permits.clear()
        readers.clear()
        observed.clear()
        service.emit('gap')
      }
      connection = next
    },
    accept(event, send, read) {
      if (connection !== 'ready') return
      try {
        const kind = event.kind === 'c2c' ? 'private' : event.kind
        const row = source(event)
        if (!row) return
        const full = kind === 'group' && event.full === true
        const mentioned =
          kind === 'group' && (!full || event.mentioned === true)
        if (full && row.receive !== 'all' && !mentioned) return
        const { messageId, senderOpenid, content } = event
        for (const field of [event.openid, messageId, senderOpenid])
          requireThat(
            typeof field === 'string' &&
              field.length > 0 &&
              field.length <= 1024,
            'invalid_field',
          )
        requireThat(
          kind === 'group' || senderOpenid === event.openid,
          'invalid_sender',
        )
        if (full && row.receive === 'all') observed.add(row.key)
        const media =
          row.media && (kind === 'private' || mentioned) && event.media?.length
            ? event.media
            : undefined
        const sender = digest([row.key, senderOpenid])
        const original =
          event.original === true && (kind === 'private' || mentioned)
        const result = inbox.receive(
          {
            channel: row.channel,
            messageId: digest([row.key, messageId]),
            sender,
            original,
            canRotate: original && controllers.get(row.key).has(sender),
            mentioned,
            self: false,
            text: content,
            ...(media ? { media } : {}),
          },
          kind === 'group' ? row.receive : 'all',
          (e) => recent.record(e, row.recent),
        )
        if (result.status === 'queued') {
          queued++
          if (
            media &&
            typeof read === 'function' &&
            !readers.has(result.eventId)
          )
            readers.set(result.eventId, {
              ...row.media,
              read,
              until: now() + 60000,
            })
          if (
            row.reply &&
            (kind === 'private' || mentioned) &&
            typeof send === 'function' &&
            !permits.has(result.eventId)
          ) {
            permits.set(result.eventId, {
              ...row.reply,
              send,
              until: now() + origin.ttlMs,
            })
          }
        }
      } catch {
        rejected++
      }
    },
  }
}
