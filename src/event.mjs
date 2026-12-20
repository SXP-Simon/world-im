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

const RESOURCE_KINDS = ['resource', 'video', 'post', 'board']
const MEDIA_KINDS = ['image', 'voice', 'file', 'unsupported']
const CHAIN_TYPES = ['text', 'mention', 'image', 'voice', 'file', 'quote']

// The adapter supplies stable descendant IDs. Paths and display names never
// participate in identity. Preserve the v1 five-tuple for existing channels.
export function address(raw) {
  requireThat(raw && typeof raw === 'object', 'invalid_address')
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

// Non-chat addressable resources (videos, posts, boards, generic resources)
// share the same opaque descendant segment model without conflating with chats.
export function resourceAddress(raw) {
  requireThat(raw && typeof raw === 'object', 'invalid_address')
  const { platform, bot, kind, peer, topic = null, segments } = raw
  id(platform)
  requireThat(!('thread' in raw || 'thread_id' in raw), 'use_scope_segments')
  requireThat(topic === null, 'invalid_topic')
  requireThat(RESOURCE_KINDS.includes(kind), 'invalid_kind')
  const base = { platform, bot: id(bot), kind, peer: id(peer), topic: null }
  if (segments === undefined) return base
  requireThat(
    Array.isArray(segments) && segments.length > 0 && segments.length <= 32,
    'invalid_segments',
  )
  return { ...base, segments: Array.from(segments, id) }
}

function anyAddress(raw) {
  return RESOURCE_KINDS.includes(raw?.kind) ? resourceAddress(raw) : address(raw)
}

export function channelKey(raw) {
  const a = anyAddress(raw)
  return digest([
    a.platform,
    a.bot,
    a.kind,
    a.peer,
    a.topic,
    ...(a.segments ?? []),
  ])
}

export function messageChain(parts) {
  requireThat(
    Array.isArray(parts) && parts.length > 0 && parts.length <= 64,
    'invalid_parts',
  )
  let totalText = 0
  return parts.map((part) => {
    requireThat(
      part && typeof part === 'object' && CHAIN_TYPES.includes(part.type),
      'invalid_part',
    )
    switch (part.type) {
      case 'text': {
        requireThat(
          typeof part.text === 'string' && part.text.length <= 8000,
          'invalid_part',
        )
        totalText += part.text.length
        requireThat(totalText <= 16000, 'invalid_part')
        return { type: 'text', text: part.text }
      }
      case 'mention': {
        const target = id(part.target ?? part.id)
        if (part.name !== undefined)
          requireThat(
            typeof part.name === 'string' && part.name.length <= 128,
            'invalid_part',
          )
        return {
          type: 'mention',
          target,
          ...(part.name !== undefined ? { name: part.name } : {}),
        }
      }
      case 'image':
      case 'voice':
      case 'file': {
        const out = { type: part.type }
        if (part.ref !== undefined) out.ref = id(part.ref)
        if (part.name !== undefined) {
          requireThat(
            typeof part.name === 'string' &&
              part.name.length > 0 &&
              part.name.length <= 255,
            'invalid_part',
          )
          out.name = part.name
        }
        if (part.mime !== undefined) {
          requireThat(
            typeof part.mime === 'string' &&
              /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,63}$/i.test(
                part.mime,
              ),
            'invalid_part',
          )
          out.mime = part.mime
        }
        if (part.size !== undefined) {
          requireThat(
            Number.isSafeInteger(part.size) && part.size >= 0,
            'invalid_part',
          )
          out.size = part.size
        }
        if (part.durationMs !== undefined) {
          requireThat(
            part.type === 'voice' &&
              Number.isSafeInteger(part.durationMs) &&
              part.durationMs >= 0,
            'invalid_part',
          )
          out.durationMs = part.durationMs
        }
        return out
      }
      case 'quote': {
        const out = { type: 'quote', messageId: id(part.messageId) }
        if (part.sender !== undefined) out.sender = id(part.sender)
        if (part.text !== undefined) {
          requireThat(
            typeof part.text === 'string' && part.text.length <= 4000,
            'invalid_part',
          )
          out.text = part.text
        }
        return out
      }
    }
  })
}

// An adapter delivers trusted metadata separately from untrusted message text.
// A second arrival may add mention evidence without creating another message.
export function message(raw) {
  const channel = anyAddress(raw.channel)
  const key = channelKey(channel)
  const messageId = id(raw.messageId)
  if (raw.media !== undefined)
    requireThat(
      Array.isArray(raw.media) &&
        raw.media.length > 0 &&
        raw.media.length <= 4 &&
        raw.media.every((k) => MEDIA_KINDS.includes(k)),
      'invalid_media',
    )
  const parts = raw.parts !== undefined ? messageChain(raw.parts) : undefined
  for (const field of ['self', 'mentioned']) {
    requireThat(typeof raw[field] === 'boolean', 'missing_evidence')
  }
  requireThat(
    typeof raw.text === 'string' && raw.text.length <= 8000,
    'invalid_text',
  )
  return {
    version: channel.segments || RESOURCE_KINDS.includes(channel.kind) ? 2 : 1,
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
    ...(parts ? { parts } : {}),
  }
}

// Non-text structured user interaction (button click, menu selection, card
// action, resource reaction). Requires no message text.
export function interaction(raw) {
  requireThat(raw && typeof raw === 'object', 'invalid_interaction')
  const channel = anyAddress(raw.channel)
  const key = channelKey(channel)
  const interactionId = id(raw.interactionId)
  const sender = id(raw.sender)
  requireThat(
    typeof raw.action === 'string' &&
      /^[A-Za-z0-9_.:-]{1,128}$/.test(raw.action),
    'invalid_action',
  )
  let value
  if (raw.value !== undefined) {
    if (typeof raw.value === 'string') {
      requireThat(raw.value.length <= 1024, 'invalid_value')
      value = raw.value
    } else if (typeof raw.value === 'number') {
      requireThat(Number.isFinite(raw.value), 'invalid_value')
      value = raw.value
    } else if (typeof raw.value === 'boolean') {
      value = raw.value
    } else if (Array.isArray(raw.value)) {
      requireThat(
        raw.value.length <= 32 &&
          raw.value.every((v) => typeof v === 'string' && v.length <= 256),
        'invalid_value',
      )
      value = [...raw.value]
    } else {
      throw new Error('invalid_value')
    }
  }
  const targetMessageId =
    raw.targetMessageId !== undefined ? id(raw.targetMessageId) : undefined
  return {
    version: 2,
    type: 'interaction.created',
    channel,
    key,
    eventId: digest(['interaction.created', key, interactionId]),
    interactionId,
    sender,
    action: raw.action,
    ...(value !== undefined ? { value } : {}),
    ...(targetMessageId !== undefined ? { targetMessageId } : {}),
    ...(raw.original === true
      ? {
          original: true,
          ...(raw.canRotate !== undefined
            ? { canRotate: raw.canRotate === true }
            : {}),
        }
      : {}),
  }
}
