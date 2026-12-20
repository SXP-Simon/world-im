import { id, requireThat } from './event.mjs'

// Offline identities are pinned outside the frame. A production listener must
// supply its own authenticated account context and verify the webhook first.
const fixtures = {
  lark1: { app: 'cli_demo', tenant: 'tenant_demo', self: 'ou_bot' },
  dc1: { guild: '800000000000000001', self: '700000000000000001' },
}

function lark({ header, event, schema }, account) {
  requireThat(
    schema === '2.0' && header?.event_type === 'im.message.receive_v1',
    'unsupported_frame',
  )
  requireThat(
    header.app_id === account.app && header.tenant_key === account.tenant,
    'wrong_account',
  )
  const { sender, message: m } = event
  requireThat(
    sender?.sender_type === 'user' &&
      m?.message_type === 'text' &&
      ['p2p', 'group'].includes(m.chat_type),
    'unsupported_frame',
  )
  const actor = id(sender.sender_id?.open_id)
  requireThat(
    typeof m.content === 'string' && Array.isArray(m.mentions ?? []),
    'invalid_content',
  )
  const { text } = JSON.parse(m.content)
  requireThat(typeof text === 'string', 'invalid_content')
  return {
    kind: m.chat_type === 'p2p' ? 'private' : 'group',
    peer: id(m.chat_id),
    ...(m.thread_id ? { segments: ['thread', id(m.thread_id)] } : {}),
    sender: actor,
    messageId: id(m.message_id),
    self: actor === account.self,
    mentioned: (m.mentions ?? []).some((x) => x?.id?.open_id === account.self),
    text,
  }
}

function snowflake(value) {
  requireThat(
    typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value),
    'invalid_snowflake',
  )
  return value
}

function discord({ t, d }, account) {
  requireThat(
    t === 'MESSAGE_CREATE' &&
      d?.type === 0 &&
      !d.webhook_id &&
      d.author?.bot !== true &&
      d.author?.system !== true,
    'unsupported_frame',
  )
  const dm = d.guild_id === undefined
  requireThat(dm || d.guild_id === account.guild, 'wrong_guild')
  requireThat(
    Array.isArray(d.mentions) && typeof d.content === 'string',
    'invalid_content',
  )
  const actor = snowflake(d.author.id)
  return {
    kind: dm ? 'private' : 'group',
    peer: snowflake(d.channel_id),
    sender: actor,
    messageId: snowflake(d.id),
    self: actor === account.self,
    mentioned: d.mentions.some((x) => x?.id === account.self),
    text: d.content,
  }
}

function qq({ t, d }, { self }) {
  const dm = t === 'C2C_MESSAGE_CREATE',
    mentioned = t === 'GROUP_AT_MESSAGE_CREATE'
  requireThat(
    dm || mentioned || t === 'GROUP_MESSAGE_CREATE',
    'unsupported_frame',
  )
  const sender = id(dm ? d?.author?.user_openid : d?.author?.member_openid)
  return {
    kind: dm ? 'private' : 'group',
    peer: dm ? sender : d.group_openid,
    sender,
    messageId: id(d.id),
    self: sender === self,
    mentioned:
      mentioned ||
      (!dm &&
        Array.isArray(d.mentions) &&
        d.mentions.some(
          (x) => x?.is_you === true && typeof x.id === 'string' && x.id.trim(),
        )),
    text: d.content,
  }
}

function telegram({ message: m }) {
  requireThat(
    m?.chat?.type === 'supergroup' &&
      m.is_topic_message === true &&
      m.from?.is_bot === false,
    'unsupported_frame',
  )
  const number = (n, negative = false) => {
    requireThat(
      Number.isSafeInteger(n) && (negative ? n < 0 : n > 0),
      'invalid_numeric_id',
    )
    return String(n)
  }
  return {
    kind: 'group',
    peer: number(m.chat.id, true),
    topic: number(m.message_thread_id),
    sender: number(m.from.id),
    messageId: number(m.message_id),
    self: false,
    mentioned: false,
    text: m.text,
  }
}
const decoders = new Map([
  ['lark', lark],
  ['discord', discord],
  ['qq', qq],
  ['telegram', telegram],
])
export function decodeFrame({ platform, bot }, frame) {
  const decoder = decoders.get(platform)
  requireThat(decoder, 'unknown_adapter')
  const account = Object.hasOwn(fixtures, bot) ? fixtures[bot] : { self: bot }
  if (platform === 'lark' || platform === 'discord')
    requireThat(Object.hasOwn(fixtures, bot), 'unknown_account')
  return decoder(frame, account)
}
