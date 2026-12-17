import { digest, id, channelKey, requireThat } from './event.mjs'
import { Inbox } from './inbox.mjs'
import { operatorServer } from './server.mjs'

// No catalog of raw openids or credential copies.
export const qqPeer = (appId, kind, openid) =>
  digest(['qq', appId, kind, openid])

function resources(appId, channels) {
  const bot = 'qq-' + digest(['qq', id(appId)]).slice(0, 24)
  requireThat(
    Array.isArray(channels) && channels.length > 0 && channels.length <= 64,
    'invalid_channels',
  )
  const rows = channels.map(({ name, kind, peer }) => {
    requireThat(
      typeof peer === 'string' && /^[a-f0-9]{64}$/.test(peer),
      'invalid_peer',
    )
    const channel = { platform: 'qq', bot, kind, peer, topic: null }
    const key = channelKey(channel)
    const match = kind === 'group' ? 'mention' : 'message'
    return {
      on: 'qq/' + id(name),
      channel,
      key,
      events: [match],
      actions: [],
      receive: match,
    }
  })
  for (const k of ['on', 'key'])
    requireThat(
      new Set(rows.map((row) => row[k])).size === rows.length,
      'duplicate_channel',
    )
  return rows
}

// Only the host can feed normalized gateway events. No HTTP path to accept().
export function qqReceiver(token, { appId, channels }) {
  const rows = resources(appId, channels)
  let inbox = new Inbox()
  let connection = 'idle'
  let gaps = 0
  let rejected = 0
  let queued = 0
  const target = (on) => {
    const row = rows.find((x) => x.on === on)
    requireThat(row, 'unknown_channel')
    return row
  }
  function selected({ on, match }) {
    const row = target(on)
    requireThat(row.receive === match, 'outside_scope')
    return row.channel
  }
  const service = operatorServer(token, {
    sweep: () => inbox.sweep(),
    watch: (params, emit) => inbox.watch(selected(params), params.match, emit),
    run(action, p = {}) {
      switch (action) {
        case 'status':
          return { mode: 'qq-read-only', connection, gaps, rejected, queued }
        case 'ls':
          requireThat(p.eventId === undefined, 'read_only')
          if (p.on === undefined)
            return [{ bot: rows[0].channel.bot, platform: 'qq' }]
          if (p.on === rows[0].channel.bot) return rows
          return target(p.on)
        case 'subscriptions.create':
          return inbox.subscribe({ ...p, channel: selected(p) })
        case 'inbox.pull':
          return inbox.pull(p.subscription, p.consumer)
        case 'inbox.ack':
          return inbox.ack(p.subscription, p.consumer, p.deliveryId)
        default:
          throw Error('read_only')
      }
    },
  })
  return {
    server: service,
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
        inbox = new Inbox()
        service.emit('gap')
      }
      connection = next
    },
    accept(event) {
      if (connection !== 'ready') return
      try {
        // The transport normalizes only C2C and GROUP_AT_MESSAGE_CREATE.
        const kind = event.kind === 'c2c' ? 'private' : event.kind
        if (event.kind !== 'c2c' && event.kind !== 'group') return
        const peer = qqPeer(appId, kind, event.openid)
        const row = rows.find(
          (x) => x.channel.kind === kind && x.channel.peer === peer,
        )
        if (!row) return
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
        const result = inbox.receive(
          {
            channel: row.channel,
            messageId: digest([row.key, messageId]),
            sender: digest([row.key, senderOpenid]),
            mentioned: kind === 'group',
            self: false,
            text: content,
          },
          kind === 'group' ? 'mention' : 'all',
        )
        if (result.status === 'queued') queued++
      } catch {
        rejected++
      }
    },
  }
}
