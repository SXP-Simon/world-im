import { randomUUID } from 'node:crypto'
import {
  channelKey,
  digest,
  id,
  interaction,
  message,
  requireThat,
} from './event.mjs'

// Single process, one trusted local operator. Retain only admitted deliveries,
// in memory until acknowledgement or expiry. Dedupe markers contain no text.
export class Inbox {
  #subscriptions = new Map()
  #seen = new Map()
  #epoch = randomUUID()
  #positions = new Map()
  #first = new Map()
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

  subscribe({
    subscription,
    consumer,
    channel,
    match,
    checkpoint = false,
    lease,
    controls = false,
  }) {
    this.sweep()
    if (lease !== undefined) id(lease)
    requireThat(
      controls === false || (controls === true && lease !== undefined),
      'control_lease_required',
    )
    requireThat(
      match === 'message' || match === 'mention' || match === 'interaction',
      'invalid_match',
    )
    const spec = {
      subscription: id(subscription),
      consumer: id(consumer),
      key: channelKey(channel),
      match,
      ...(controls ? { controls } : {}),
    }
    const old = this.#subscriptions.get(subscription)
    if (old)
      requireThat(
        JSON.stringify(spec) === JSON.stringify(old.spec) && old.lease === lease,
        'subscription_conflict',
      )
    else {
      requireThat(this.#subscriptions.size < 64, 'subscription_limit')
      this.#subscriptions.set(subscription, { spec, pending: new Map(), lease })
    }
    if (lease !== undefined)
      this.#subscriptions.get(subscription).expires = this.#now() + 60000
    return {
      ...spec,
      ...(lease === undefined ? {} : { lease }),
      ...(checkpoint === true ? { cursor: this.#cursor(spec.key) } : {}),
    }
  }

  // Only short-lived worker subscriptions opt in. Existing operator-created
  // subscriptions cannot be claimed, refreshed or released through a lease.
  release({ subscription, consumer, key, lease }) {
    this.sweep()
    const row = this.#subscriptions.get(id(subscription))
    requireThat(
      row &&
        row.spec.consumer === consumer &&
        row.spec.key === key &&
        row.lease === id(lease),
      'no_access',
    )
    this.#subscriptions.delete(subscription)
    return { released: subscription }
  }

  #cursor(key) {
    return { epoch: this.#epoch, seq: this.#positions.get(key) ?? 0 }
  }

  sweep() {
    const now = this.#now()
    for (const [key, until] of this.#seen)
      if (until <= now) this.#seen.delete(key)
    for (const [key, entry] of this.#first)
      if (entry.until <= now) this.#first.delete(key)
    for (const [name, { pending, expires }] of this.#subscriptions) {
      if (expires !== undefined && expires <= now) {
        this.#subscriptions.delete(name)
        continue
      }
      for (const [key, item] of pending)
        if (item.until <= now) pending.delete(key)
    }
  }

  // Live taps use the same matching and dedup as queues, but own no cursor.
  // A Symbol keeps the ephemeral registration unreachable via pull/ack.
  watch(channel, match, emit) {
    requireThat(
      match === 'message' || match === 'mention' || match === 'interaction',
      'invalid_match',
    )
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
    const isInteraction = raw?.type === 'interaction.created'
    const event = isInteraction ? interaction(raw) : message(raw)
    if (!isInteraction && event.self) return { status: 'self' }
    if (isInteraction) {
      if (scope === 'none') return { status: 'outside_scope' }
    } else if (scope !== 'all' && !(scope === 'mention' && event.mentioned))
      return { status: 'outside_scope' }
    // Proofs are delivery metadata only. Never publish them to live taps,
    // unleased queues, normal reads, or a recent-message cache.
    const proof = raw.control
    if (!proof && !isInteraction) admitted?.(event)
    const targets = []
    for (const { spec, pending, emit } of this.#subscriptions.values()) {
      if (
        spec.key !== event.key ||
        (proof && !spec.controls) ||
        (isInteraction
          ? spec.match !== 'interaction'
          : spec.match === 'interaction' ||
            (spec.match === 'mention' && !event.mentioned))
      )
        continue
      const { consumer, subscription } = spec
      const deliveryId = digest([consumer, subscription, event.eventId])
      if (this.#seen.has(deliveryId)) continue
      targets.push({
        pending,
        emit,
        packet: { consumer, subscription, deliveryId, event },
        proof,
      })
    }
    requireThat(this.#seen.size + targets.length <= 4096, 'capacity')
    const until = this.#now() + this.#ttl
    // A second subscription or stronger mention evidence for the same event
    // does not make the underlying message newer than a later Hook.
    let first = this.#first.get(event.eventId)
    if (!first) {
      // A visible input can arrive before the first subscription. Keep its
      // digest and position only, so a replay cannot cross a new Hook's cut.
      requireThat(this.#first.size < 4096, 'capacity')
      this.#positions.set(event.key, (this.#positions.get(event.key) ?? 0) + 1)
      first = { cursor: this.#cursor(event.key), until }
      this.#first.set(event.eventId, first)
    }
    if (!targets.length) return { status: 'no_new_delivery' }
    for (const { pending, packet, emit, proof } of targets) {
      this.#seen.set(packet.deliveryId, until)
      if (!emit)
        pending.set(packet.deliveryId, {
          packet,
          until,
          cursor: first.cursor,
          proof,
        })
    }
    for (const { emit } of targets) if (emit) emit(structuredClone(event))
    return { status: 'queued', count: targets.length, eventId: event.eventId }
  }

  hasSubscription(name) {
    this.sweep()
    return typeof name === 'string' && this.#subscriptions.has(name)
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
    for (const { packet, cursor, proof } of this.#queue(
      subscription,
      consumer,
    ).values()) {
      packets.push(
        structuredClone({
          ...packet,
          cursor,
          ...(proof ? { control: proof } : {}),
        }),
      )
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
