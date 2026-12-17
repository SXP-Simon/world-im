import { randomUUID } from 'node:crypto'
import { channelKey, digest, id, message, requireThat } from './event.mjs'

// Single process, one trusted local operator. Retain only admitted deliveries,
// in memory until acknowledgement or expiry. Dedupe markers contain no text.
export class Inbox {
  #subscriptions = new Map()
  #seen = new Map()
  #now
  #ttl
  constructor({ now = Date.now, ttl = 60_000 } = {}) {
    requireThat(
      Number.isSafeInteger(ttl) && ttl > 0 && ttl <= 3600000,
      'invalid_ttl',
    )
    this.#now = now
    this.#ttl = ttl
  }

  subscribe({ subscription, consumer, channel, match }) {
    requireThat(match === 'message' || match === 'mention', 'invalid_match')
    const spec = {
      subscription: id(subscription),
      consumer: id(consumer),
      key: channelKey(channel),
      match,
    }
    const old = this.#subscriptions.get(subscription)
    if (old)
      requireThat(
        JSON.stringify(spec) === JSON.stringify(old.spec),
        'subscription_conflict',
      )
    else {
      requireThat(this.#subscriptions.size < 64, 'subscription_limit')
      this.#subscriptions.set(subscription, { spec, pending: new Map() })
    }
    return { ...spec }
  }

  sweep() {
    const now = this.#now()
    for (const [key, until] of this.#seen)
      if (until <= now) this.#seen.delete(key)
    for (const { pending } of this.#subscriptions.values()) {
      for (const [key, item] of pending)
        if (item.until <= now) pending.delete(key)
    }
  }

  // Live taps use the same matching and dedup as queues, but own no cursor.
  // A Symbol keeps the ephemeral registration unreachable via pull/ack.
  watch(channel, match, emit) {
    requireThat(match === 'message' || match === 'mention', 'invalid_match')
    requireThat(this.#subscriptions.size < 64, 'subscription_limit')
    const handle = Symbol()
    this.#subscriptions.set(handle, {
      spec: {
        key: channelKey(channel),
        subscription: randomUUID(),
        consumer: 'watch',
        match,
      },
      pending: new Map(),
      emit,
    })
    return () => this.#subscriptions.delete(handle)
  }

  receive(raw, scope, admitted) {
    this.sweep()
    const event = message(raw)
    if (event.self) return { status: 'self' }
    if (scope !== 'all' && !(scope === 'mention' && event.mentioned))
      return { status: 'outside_scope' }
    admitted?.(event)
    const targets = []
    for (const { spec, pending, emit } of this.#subscriptions.values()) {
      if (
        spec.key !== event.key ||
        (spec.match === 'mention' && !event.mentioned)
      )
        continue
      const { consumer, subscription } = spec
      const deliveryId = digest([consumer, subscription, event.eventId])
      if (this.#seen.has(deliveryId)) continue
      targets.push({
        pending,
        emit,
        packet: { consumer, subscription, deliveryId, event },
      })
    }
    if (!targets.length) return { status: 'no_new_delivery' }
    requireThat(this.#seen.size + targets.length <= 4096, 'capacity')
    const until = this.#now() + this.#ttl
    for (const { pending, packet, emit } of targets) {
      this.#seen.set(packet.deliveryId, until)
      if (!emit) pending.set(packet.deliveryId, { packet, until })
    }
    for (const { emit } of targets) if (emit) emit(structuredClone(event))
    return { status: 'queued', count: targets.length, eventId: event.eventId }
  }

  #queue(subscription, consumer) {
    this.sweep()
    const entry = this.#subscriptions.get(subscription)
    requireThat(entry && entry.spec.consumer === consumer, 'no_access')
    return entry.pending
  }
  // Resolve an event only within the requested source. Never return content,
  // receipts or control credentials as part of a capability lookup.
  eventHeads(key, eventId) {
    this.sweep()
    let found = false
    const heads = []
    for (const { spec, pending } of this.#subscriptions.values()) {
      if (spec.key !== key) continue
      const item = pending.get(
        digest([spec.consumer, spec.subscription, eventId]),
      )
      if (!item) continue
      found = true
      if (pending.values().next().value === item) heads.push(item.packet)
    }
    requireThat(found, 'unknown_or_expired_event')
    return heads
  }
  pull(subscription, consumer) {
    const first = this.#queue(subscription, consumer).values().next().value
    return first ? structuredClone(first.packet) : null
  }
  // Inspect pending deliveries without consuming the current head. An
  // authenticated control input must not wait behind a running model call.
  pending(subscription, consumer) {
    const packets = []
    for (const { packet } of this.#queue(subscription, consumer).values()) {
      packets.push(structuredClone(packet))
      if (packets.length === 16) break
    }
    return packets
  }
  ack(subscription, consumer, deliveryId) {
    const pending = this.#queue(subscription, consumer)
    requireThat(pending.delete(deliveryId), 'no_pending_delivery')
    return { acknowledged: deliveryId }
  }
}
