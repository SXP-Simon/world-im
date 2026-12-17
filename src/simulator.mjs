import { channelKey, requireThat } from './event.mjs'
import { replay } from './replay.mjs'
import { Inbox } from './inbox.mjs'

// Synthetic accounts only. Values are explicit policy examples, not platform defaults.
export const examples = [
  ['qq1/dev', 'qq', 'qq1', 'group', 'same', null, 'all', 'denied'],
  ['qq1/me', 'qq', 'qq1', 'private', 'same', null, 'all', 'unknown'],
  ['qq1/ops', 'qq', 'qq1', 'group', 'ops', null, 'mention', 'unknown'],
  [
    'lark1/team',
    'lark',
    'lark1',
    'group',
    'oc_team',
    null,
    'mention',
    'unknown',
  ],
  ['lark1/me', 'lark', 'lark1', 'private', 'oc_dm', null, 'all', 'unknown'],
  [
    'dc1/team',
    'discord',
    'dc1',
    'group',
    '900000000000000001',
    null,
    'mention',
    'unknown',
  ],
  [
    'dc1/me',
    'discord',
    'dc1',
    'private',
    '900000000000000002',
    null,
    'all',
    'unknown',
  ],
  [
    'tg1/team/topic/42',
    'telegram',
    'tg1',
    'group',
    '-7',
    '42',
    'all',
    'allowed',
  ],
  [
    'tg1/team/topic/43',
    'telegram',
    'tg1',
    'group',
    '-7',
    '43',
    'all',
    'denied',
  ],
].map(([alias, platform, bot, kind, peer, topic, receive, send]) => {
  const channel = { platform, bot, kind, peer, topic }
  return { alias, channel, key: channelKey(channel), receive, send }
})

export class Simulator {
  #box
  #origins = new Map()
  #now
  constructor(now = Date.now) {
    this.#box = new Inbox({ now })
    this.#now = now
  }
  sweep() {
    this.#box.sweep()
    for (const [eventId, entry] of this.#origins) {
      if (entry.until <= this.#now()) this.#origins.delete(eventId)
    }
  }
  watch({ on, match }, emit) {
    const row = examples.find((x) => x.alias === on)
    requireThat(row, 'unknown_channel')
    requireThat(row.receive === 'all' || match === 'mention', 'outside_scope')
    return this.#box.watch(row.channel, match, emit)
  }
  run(action, params = {}) {
    this.sweep()
    const { on, subscription, consumer, match, eventId } = params
    const target = () => {
      const row = examples.find((x) => x.alias === on)
      requireThat(row, 'unknown_channel')
      return row
    }
    switch (action) {
      case 'status':
        return { mode: 'simulation', connection: 'offline' }
      case 'ls': {
        if (eventId !== undefined) {
          requireThat(on === undefined, 'origin_only')
          const origin = this.#origins.get(eventId)
          requireThat(origin, 'unknown_or_expired_event')
          return {
            on: origin.alias,
            eventId,
            ...this.run('capabilities', { on: origin.alias, eventId }),
          }
        }
        if (on === undefined) return this.run('bots.list')
        if (examples.some((x) => x.channel.bot === on))
          return this.run('channels.list', { bot: on })
        const { receive } = target()
        return {
          on,
          events: receive === 'all' ? ['message', 'mention'] : ['mention'],
          actions: ['reply', 'send'],
          dryRunOnly: true,
          ...this.run('capabilities', { on }),
        }
      }
      case 'bots.list':
        return [
          ...new Map(
            examples.map(({ channel: { bot, platform } }) => [
              bot,
              { bot, platform },
            ]),
          ).values(),
        ]
      case 'channels.list':
        return structuredClone(
          examples.filter(
            (x) => params.bot === undefined || x.channel.bot === params.bot,
          ),
        )
      case 'capabilities': {
        const { key, receive, send } = target()
        return {
          key,
          receive,
          send,
          reply: !eventId
            ? 'event_required'
            : this.#origins.get(eventId)?.key === key
              ? 'allowed'
              : 'no_matching_event',
          history: 'unsupported',
        }
      }
      case 'subscriptions.create':
        return this.#box.subscribe({
          subscription,
          consumer,
          match,
          channel: target().channel,
        })
      case 'inbox.pull':
        return this.#box.pull(subscription, consumer)
      case 'inbox.ack':
        return this.#box.ack(subscription, consumer, params.deliveryId)
      case 'demo.replay':
        return this.run('demo.inject', {
          on,
          ...replay(target().channel, params.frame),
        })
      case 'demo.inject': {
        const { channel, key, receive, alias } = target()
        const result = this.#box.receive({ ...params, channel }, receive)
        if (result.eventId && !this.#origins.has(result.eventId)) {
          this.#origins.set(result.eventId, {
            key,
            alias,
            until: this.#now() + 60_000,
          })
        }
        return result
      }
      case 'reply': {
        requireThat(params.dryRun === true, 'simulation_only')
        requireThat(on === undefined, 'origin_only')
        const origin = this.#origins.get(eventId)
        requireThat(origin, 'unknown_or_expired_event')
        return { action: 'would_reply', on: origin.alias, eventId }
      }
      case 'send': {
        requireThat(params.dryRun === true, 'simulation_only')
        const { send } = target()
        return {
          action: send === 'allowed' ? 'would_send' : 'blocked',
          on,
          permission: send,
        }
      }
      default:
        throw Error('unknown_action')
    }
  }
}
