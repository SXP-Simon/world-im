import { channelKey, requireThat } from './event.mjs'
import { scopes } from './scopes.mjs'
import { replay } from './replay.mjs'
import { Inbox } from './inbox.mjs'
import { Recent, wantsMessages } from './recent.mjs'
import { getManifest } from './manifests.mjs'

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
  [
    'lark1/team/thread/42',
    'lark',
    'lark1',
    'group',
    'oc_team',
    null,
    'all',
    'unknown',
    ['thread', '42'],
  ],
  [
    'lark1/team/thread/43',
    'lark',
    'lark1',
    'group',
    'oc_team',
    null,
    'mention',
    'unknown',
    ['thread', '43'],
  ],
  ['weixin1', 'weixin', 'weixin1', 'private', 'fixed', null, 'all', 'unknown'],
].map(([alias, platform, bot, kind, peer, topic, receive, send, segments]) => {
  const channel = {
    platform,
    bot,
    kind,
    peer,
    topic,
    ...(segments ? { segments } : {}),
  }
  return {
    alias,
    on: alias,
    channel,
    key: channelKey(channel),
    receive,
    send,
    recent: 32,
  }
})

export class Simulator {
  #tree = scopes(examples, ({ on, receive, channel, recent }) => {
    const manifest = getManifest(channel.platform)
    return {
      recent,
      events:
        channel.kind === 'private'
          ? ['message']
          : receive === 'all'
            ? ['message', 'mention']
            : ['mention'],
      actions: ['reply', 'send'],
      dryRunOnly: true,
      ...(manifest ? { manifest } : {}),
      ...this.run('capabilities', { on }),
    }
  })
  #box
  #recent
  #origins = new Map()
  #now
  constructor(now = Date.now) {
    this.#box = new Inbox({ now })
    this.#recent = new Recent(now)
    this.#now = now
  }
  sweep() {
    this.#box.sweep()
    this.#recent.sweep()
    for (const [eventId, entry] of this.#origins) {
      if (entry.until <= this.#now()) this.#origins.delete(eventId)
    }
  }
  watch({ on, match }, emit) {
    const row = this.#tree.resolve(on)
    const filter = match ?? (row.receive === 'mention' ? 'mention' : 'message')
    requireThat(this.#tree.list(on).events.includes(filter), 'outside_scope')
    return this.#box.watch(row.channel, filter, emit)
  }
  run(action, params = {}) {
    this.sweep()
    const { on, subscription, consumer, match, eventId } = params
    const target = () => this.#tree.resolve(on)
    switch (action) {
      case 'status':
        return { mode: 'simulation', connection: 'offline' }
      case 'ls': {
        if (wantsMessages(params)) return this.#recent.list(target(), params)
        if (params.scopeId !== undefined) {
          requireThat(eventId === undefined, 'scope_only')
          return this.#tree.list(on, params.scopeId)
        }
        if (eventId !== undefined) {
          const origin = this.#origins.get(eventId)
          requireThat(origin, 'unknown_or_expired_event')
          requireThat(
            on === undefined || target().key === origin.key,
            'origin_only',
          )
          return {
            on: origin.alias,
            eventId,
            ...this.run('capabilities', { on: origin.alias, eventId }),
          }
        }
        return this.#tree.list(on)
      }
      case 'bots.list':
        return this.#tree.list()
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
        requireThat(
          this.#tree.list(on).events?.includes(match),
          'outside_scope',
        )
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
        const { channel, key, receive, alias, recent } = target()
        const result = this.#box.receive(
          { ...params, channel, original: false },
          receive,
          (e) => this.#recent.record(e, recent),
        )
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
