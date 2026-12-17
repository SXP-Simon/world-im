import { createHash } from 'node:crypto'

export function requireThat(condition, code) {
  if (!condition) throw new Error(code)
}

export function id(value) {
  requireThat(
    typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value),
    'invalid_id',
  )
  return value
}

export function digest(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function address({ platform, bot, kind, peer, topic = null }) {
  requireThat(
    ['qq', 'telegram', 'lark', 'discord'].includes(platform),
    'invalid_platform',
  )
  requireThat(['private', 'group'].includes(kind), 'invalid_kind')
  if (topic !== null) {
    requireThat(platform === 'telegram' && kind === 'group', 'invalid_topic')
    id(topic)
  }
  return { platform, bot: id(bot), kind, peer: id(peer), topic }
}

export function channelKey(raw) {
  const a = address(raw)
  return digest([a.platform, a.bot, a.kind, a.peer, a.topic])
}

// An adapter delivers trusted metadata separately from untrusted message text.
// A second arrival may add mention evidence without creating another message.
export function message(raw) {
  const channel = address(raw.channel)
  const key = channelKey(channel)
  const messageId = id(raw.messageId)
  if (raw.media !== undefined)
    requireThat(
      Array.isArray(raw.media) &&
        raw.media.length > 0 &&
        raw.media.length <= 4 &&
        raw.media.every((k) =>
          ['image', 'voice', 'file', 'unsupported'].includes(k),
        ),
      'invalid_media',
    )
  for (const field of ['self', 'mentioned']) {
    requireThat(typeof raw[field] === 'boolean', 'missing_evidence')
  }
  requireThat(
    typeof raw.text === 'string' && raw.text.length <= 8000,
    'invalid_text',
  )
  return {
    version: 1,
    type: 'message.created',
    channel,
    key,
    eventId: digest(['message.created', key, messageId]),
    messageId,
    sender: id(raw.sender),
    self: raw.self,
    mentioned: raw.mentioned,
    text: raw.text,
    ...(raw.media ? { media: [...raw.media] } : {}),
  }
}
