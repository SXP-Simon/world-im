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

// The adapter supplies stable descendant IDs. Paths and display names never
// participate in identity. Preserve the v1 five-tuple for existing channels.
export function address(raw) {
  const { platform, bot, kind, peer, topic = null, segments } = raw
  id(platform)
  requireThat(!('thread' in raw || 'thread_id' in raw), 'use_scope_segments')
  requireThat(['private', 'group'].includes(kind), 'invalid_kind')
  if (topic !== null) {
    requireThat(
      platform === 'telegram' && kind === 'group' && segments === undefined,
      'invalid_topic',
    )
    id(topic)
  }
  const base = { platform, bot: id(bot), kind, peer: id(peer), topic }
  if (segments === undefined) return base
  requireThat(
    Array.isArray(segments) && segments.length > 0 && segments.length <= 32,
    'invalid_segments',
  )
  return { ...base, segments: Array.from(segments, id) }
}

export function channelKey(raw) {
  const a = address(raw)
  return digest([
    a.platform,
    a.bot,
    a.kind,
    a.peer,
    a.topic,
    ...(a.segments ?? []),
  ])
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
    version: channel.segments ? 2 : 1,
    type: 'message.created',
    channel,
    key,
    eventId: digest(['message.created', key, messageId]),
    messageId,
    sender: id(raw.sender),
    self: raw.self,
    mentioned: raw.mentioned,
    text: raw.text,
    ...(raw.original === true
      ? { original: true, canRotate: raw.canRotate === true }
      : {}),
    ...(raw.media ? { media: [...raw.media] } : {}),
  }
}
