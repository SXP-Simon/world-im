import { available, register, perform } from './extensions.mjs'
import { outbound } from './outbound.mjs'
import { scopes } from './scopes.mjs'
import { digest, id, requireThat } from './event.mjs'
import { Inbox } from './inbox.mjs'
import { Recent, wantsMessages } from './recent.mjs'
import { platformReader } from './history.mjs'
import { operatorServer } from './server.mjs'
import { getManifest } from './manifests.mjs'

// Adapters decide which upstream events are visible and hold the actual
// platform handles. Only this local runtime can issue and consume receipts.
export function receiver(
  token,
  {
    rows,
    mode,
    validateSubscription,
    dispatch,
    readHistory,
    permissions,
    now = Date.now,
  },
) {
  const enabled = rows.some((row) => row.reply)
  const output = outbound(now)
  let inbox = new Inbox({ now })
  const recent = new Recent(now)
  const permits = new Map()
  const readers = new Map()
  const extras = new Map()
  const tables = [readers, permits, extras]
  const observed = new Set()
  const describe = (row) => {
    const manifest = getManifest(row.channel?.platform, mode)
    const baseRow =
      row.receive === 'all'
        ? { ...row, fullEventObserved: observed.has(row.key) }
        : row
    return manifest ? { ...baseRow, manifest } : baseRow
  }
  function sweep() {
    output.sweep()
    inbox.sweep()
    recent.sweep()
    for (const table of tables)
      for (const [key, entry] of table)
        if (entry.until <= now()) table.delete(key)
  }
  function replyPermit(packet) {
    if (!packet || connection !== 'ready') return
    const permit = permits.get(packet.event.eventId)
    if (
      permit?.send &&
      !permit.busy &&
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
    markdown,
    idempotencyKey,
    ...extra
  }) {
    requireThat(enabled, 'read_only')
    requireThat(connection === 'ready', 'not_ready')
    requireThat(
      !Object.keys(extra).length &&
        typeof text === 'string' &&
        text.trim().length > 0 &&
        text.length <= 8000,
      'invalid_reply',
    )
    sweep()
    const next = inbox.pull(subscription, consumer)
    const permit = replyPermit(next)
    requireThat(
      permit &&
        next?.deliveryId === deliveryId &&
        next.event.eventId === eventId &&
        text.length <= permit.limits.maxChars,
      'no_reply_permit',
    )
    return output.reply(permit, { eventId, text, markdown, idempotencyKey })
  }
  let connection = 'idle'
  let epoch = 0
  const history = platformReader(readHistory, () =>
    connection === 'ready' ? epoch : undefined,
  )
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
  const runtime = {
    sweep,
    watch: ({ on, match }, emit) => {
      const row = target(on)
      const filter =
        match ??
        (row.receive === 'mention'
          ? 'mention'
          : row.receive === 'none'
            ? row.events[0]
            : 'message')
      return inbox.watch(selected({ on, match: filter }), filter, emit)
    },
    run(action, p = {}) {
      switch (action) {
        case 'status':
          return {
            mode,
            connection,
            gaps,
            rejected,
            queued,
          }
        case 'extensions.call':
          requireThat(connection === 'ready', 'not_ready')
          return perform(
            extras.get(p.eventId),
            inbox.pull(p.subscription, p.consumer),
            now,
            p,
          )
        case 'permissions': {
          requireThat(
            typeof permissions === 'function',
            'permission_unavailable',
          )
          requireThat(connection === 'ready', 'not_ready')
          const { on, scopeId, ...other } = p
          const row = target(on)
          requireThat(
            row.key === scopeId && !Object.keys(other).length,
            'scope_mismatch',
          )
          const started = epoch
          return Promise.resolve(permissions(row)).then((snapshot) => {
            requireThat(started === epoch, 'not_ready')
            return { on, scopeId, permissions: snapshot }
          })
        }
        case 'send':
          requireThat(typeof dispatch === 'function', 'read_only')
          requireThat(connection === 'ready', 'not_ready')
          return output.send(target(p.on), dispatch, p)
        case 'reply':
          return reply(p)
        case 'media.read':
          return readMedia(p)
        case 'ls':
          if (wantsMessages(p)) {
            const row = target(p.on)
            return p.source === 'platform'
              ? history(row, p)
              : recent.list(row, p)
          }
          if (p.scopeId !== undefined) {
            requireThat(p.eventId === undefined, 'scope_only')
            return tree.list(p.on, p.scopeId)
          }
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
            if (connection === 'ready')
              actions.push(...available(extras.get(eventId), heads, now))
            return { on: row.on, eventId, actions }
          }
          if (p.on === rows[0].channel.bot) return rows.map(describe)
          return tree.list(p.on)
        case 'subscriptions.create': {
          const row = target(p.on)
          validateSubscription?.(row, p)
          return inbox.subscribe({ ...p, channel: selected(p) })
        }
        case 'subscriptions.release': {
          const done = inbox.release(p)
          for (const table of tables)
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
          for (const table of tables)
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
  }
  const service = operatorServer(token, runtime)
  return {
    server: service,
    runtime,
    routes: rows.map(({ on, key, channel }) => ({ on, key, bot: channel.bot })),
    ownsSubscription: (name) => inbox.hasSubscription(name),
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
        for (const table of tables) table.clear()
        observed.clear()
        service.emit('gap')
      }
      epoch++
      connection = next
    },
    accept(normalize) {
      if (connection !== 'ready') return
      try {
        const input = normalize()
        if (!input) return
        const { row, event, full, send, read } = input
        requireThat(
          target(row.on) === row && row.events.length,
          'outside_scope',
        )
        if (full && row.receive === 'all') observed.add(row.key)
        const result = inbox.receive(
          { ...event, channel: row.channel },
          row.receive === 'mention' ? 'mention' : 'all',
          (e) => recent.record(e, row.recent),
        )
        if (result.status === 'queued') {
          queued++
          if (input.extra && !extras.has(result.eventId))
            extras.set(result.eventId, register(row, input.extra, now))
          if (
            row.media &&
            event.media &&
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
            row.output?.origin &&
            typeof send === 'function' &&
            !permits.has(result.eventId)
          ) {
            permits.set(result.eventId, {
              ...row.reply,
              limits: row.output.origin,
              count: 0,
              send,
              until: now() + row.output.origin.ttlMs,
            })
          }
        }
      } catch {
        rejected++
      }
    },
  }
}
