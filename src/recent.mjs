import { requireThat } from './event.mjs'

const ttl = 3600000
export function capacity(count = 0) {
  requireThat(
    Number.isSafeInteger(count) && count >= 0 && count <= 100,
    'invalid_recent',
  )
  return count
}

export function wantsMessages(p) {
  requireThat(
    p.messages === undefined || p.messages === true,
    'invalid_messages',
  )
  if (p.messages === true) {
    requireThat(
      p.eventId === undefined && typeof p.on === 'string',
      'messages_scope_required',
    )
    return true
  }
  requireThat(
    p.limit === undefined && p.since === undefined,
    'messages_required',
  )
  return false
}

// A bounded local view, not a reply permit or the platform's archive. It is
// separate from delivery retention and does not register an inbox consumer.
export class Recent {
  #rows = new Map()
  #now
  constructor(now = Date.now) {
    this.#now = now
  }
  clear() {
    this.#rows.clear()
  }
  sweep() {
    const cutoff = this.#now() - ttl
    for (const [key, events] of this.#rows) {
      for (const [id, e] of events) if (e.at <= cutoff) events.delete(id)
      if (!events.size) this.#rows.delete(key)
    }
  }
  record({ key, eventId, sender, mentioned, text }, count) {
    if (!count) return
    const events = this.#rows.get(key) ?? new Map()
    const old = events.get(eventId)
    if (old) {
      old.mentioned ||= mentioned
      return
    }
    events.set(eventId, { eventId, sender, mentioned, text, at: this.#now() })
    if (events.size > count) events.delete(events.keys().next().value)
    this.#rows.set(key, events)
  }
  list({ on, key, receive, recent }, { limit = 20, since }) {
    requireThat(recent > 0, 'recent_disabled')
    requireThat(
      Number.isSafeInteger(limit) && limit > 0 && limit <= 100,
      'invalid_limit',
    )
    let interval = ttl
    if (since !== undefined) {
      const m =
        typeof since === 'string' && /^([1-9][0-9]{0,3})(s|m|h)$/.exec(since)
      requireThat(m, 'invalid_since')
      interval = Number(m[1]) * { s: 1000, m: 60000, h: ttl }[m[2]]
      requireThat(interval <= ttl, 'invalid_since')
    }
    this.sweep()
    const min = this.#now() - interval
    const records = Array.from(this.#rows.get(key)?.values() ?? []).filter(
      (e) => e.at >= min,
    )
    return {
      on,
      source: 'local',
      coverage: receive,
      complete: false,
      capacity: recent,
      retentionMs: ttl,
      messages: structuredClone(records.slice(-limit)),
    }
  }
}
