import { digest, id, channelKey, requireThat } from './event.mjs'
import { capacity } from './recent.mjs'
import { receiver } from './receiver.mjs'
import { qqAccess } from './qq-access.mjs'

// Commands must be direct. Suppress a copied code in prose, quotations and
// decoded attachment text without turning the copied fragment into an action.
function reserved(text) {
  return (
    typeof text === 'string' &&
    (/^\s*\/(?:pair|confirm)(?:\s|$)/i.test(text) ||
      /\/(?:pair|confirm)\s+[a-f0-9]{24}/i.test(text))
  )
}

function guardedReader(read) {
  if (typeof read !== 'function') return
  return async () => {
    const parts = await read()
    requireThat(
      Array.isArray(parts) && !parts.some(reserved),
      'media_unavailable',
    )
    return parts
  }
}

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
      autoSession = false,
    }) => {
      // An account rule must never claim a private or legacy-owned chat.
      requireThat(
        typeof autoSession === 'boolean' &&
          (!autoSession || (kind === 'group' && exclusive === true)),
        'invalid_auto_session',
      )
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
        ...(autoSession ? { autoSession } : {}),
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
  function source(event) {
    if (event.kind !== 'c2c' && event.kind !== 'group') return
    const kind = event.kind === 'group' ? 'group' : 'private'
    const peer = qqPeer(appId, kind, event.openid)
    return rows.find((x) => x.channel.kind === kind && x.channel.peer === peer)
  }
  const access = qqAccess(rows, channels, source, now)
  const base = receiver(token, {
    permissions: access.permissions,
    dispatch: access.dispatch,
    mode: access.dispatch
      ? 'qq-proactive'
      : enabled
        ? 'qq-origin-reply'
        : 'qq-read-only',
    now,
    rows,
    validateSubscription(row, p) {
      if (
        row.channel.kind === 'group' &&
        (row.reply?.subscription === p.subscription ||
          row.media?.subscription === p.subscription)
      )
        requireThat(p.match === 'mention', 'reply_requires_mention')
    },
  })
  return {
    ...base,
    state(next) {
      base.state(next)
      access.state(next)
    },
    access: access.access,
    permission: access.permission,
    receivesGroup(openid, mentioned = false) {
      const row = source({ kind: 'group', openid })
      return Boolean(row && (access.receive(row) || mentioned === true))
    },
    owns: (event) => source(event)?.exclusive === true,
    accept(event, send, read) {
      base.accept(() => {
        const kind = event.kind === 'c2c' ? 'private' : event.kind
        const row = source(event)
        if (!row) return
        const full = kind === 'group' && event.full === true
        const mentioned = kind === 'group' && (!full || event.mentioned === true)
        if (full && !access.receive(row) && !mentioned) return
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
        access.remember(row, event.openid)
        const media =
          row.media && (kind === 'private' || mentioned) && event.media?.length
            ? event.media
            : undefined
        const sender = digest([row.key, senderOpenid])
        const original =
          event.original === true &&
          !event.media?.length &&
          (kind === 'private' || mentioned)
        // Reserved credential-bearing commands never become normal chat, even
        // if malformed, quoted or sent to a bot with no compatible Worker.
        let control
        if (reserved(content)) {
          if (!row.exclusive) return
          const cmd = /^\/(pair|confirm) ([a-f0-9]{24})$/.exec(content.trim())
          if (!original || !cmd || (kind !== 'private' && cmd[1] === 'confirm'))
            return
          control = {
            op: cmd[1],
            proof: digest(['world.control.v1', cmd[1], cmd[2]]),
          }
        }
        return {
          row,
          full,
          send: kind === 'private' || mentioned ? send : undefined,
          read: guardedReader(read),
          event: {
            messageId: digest([row.key, messageId]),
            sender,
            original,
            canRotate: original && controllers.get(row.key).has(sender),
            mentioned,
            self: false,
            text: control ? '' : content,
            ...(control ? { control } : {}),
            ...(media ? { media } : {}),
          },
        }
      })
    },
  }
}
