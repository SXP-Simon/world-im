import { id, requireThat } from './event.mjs'

// An adapter can add a small enumerated action without exposing arbitrary
// methods, platform IDs or an SDK parameter bag to the CLI.
export const extensionName = (name) =>
  typeof name === 'string' &&
  /^[a-z][a-z0-9_]{0,30}\.[a-z][a-z0-9_]{0,30}$/.test(name)
export function extensionRequest(name, args) {
  const { on, event, delivery, subscription, consumer, value, live } = args
  requireThat(
    extensionName(name) &&
      live === true &&
      typeof on === 'string' &&
      on.length > 0,
    'invalid_extension',
  )
  return {
    name,
    on,
    scopeId: id(args['scope-id']),
    eventId: id(event),
    deliveryId: id(delivery),
    subscription: id(subscription),
    consumer: id(consumer),
    value: id(value),
  }
}

export function register(row, extra, now) {
  const calls = new Map()
  for (const { name, choices } of row.extensions ?? []) {
    requireThat(
      extensionName(name) &&
        row.actions.includes(name) &&
        Array.isArray(choices) &&
        choices.length > 0 &&
        choices.length <= 32,
      'invalid_extension',
    )
    const apply = extra.calls.get(name)
    if (typeof apply === 'function')
      calls.set(name, { choices: choices.map(id), apply })
  }
  return {
    row,
    consumer: id(extra.consumer),
    subscription: id(extra.subscription),
    until: now() + 60000,
    calls,
  }
}

export function available(grant, heads, now) {
  if (
    !grant ||
    grant.until <= now() ||
    !heads.some(
      (h) =>
        h.consumer === grant.consumer && h.subscription === grant.subscription,
    )
  )
    return []
  return [...grant.calls.keys()]
}

export async function perform(
  grant,
  head,
  now,
  {
    name,
    on,
    scopeId,
    eventId,
    deliveryId,
    subscription,
    consumer,
    value,
    ...other
  },
) {
  requireThat(
    !Object.keys(other).length &&
      head &&
      head.event.key === scopeId &&
      head.deliveryId === deliveryId &&
      head.event.eventId === eventId &&
      head.subscription === subscription &&
      head.consumer === consumer &&
      grant?.row.on === on &&
      grant?.row.key === scopeId &&
      available(grant, [head], now).includes(name),
    'no_action_permit',
  )
  const { choices, apply } = grant.calls.get(name)
  requireThat(choices.includes(value), 'invalid_choice')
  grant.calls.delete(name)
  try {
    await apply(value)
  } catch {
    throw Error('action_unconfirmed')
  }
  return { applied: name, scopeId, eventId }
}
