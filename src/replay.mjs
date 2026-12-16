import { address, channelKey, id, requireThat } from './event.mjs'

// Tiny fixture decoders. No network, credentials or public webhook.
// Actor and address come from the envelope, never from text or a CLI alias.
export function replay(on, raw) {
  const expected = address(on)
  function finish(actual, fields) {
    requireThat(channelKey(actual) === channelKey(expected), 'source_mismatch')
    return fields
  }
  if (expected.platform === 'qq') {
    const { t, d } = raw
    const dm = t === 'C2C_MESSAGE_CREATE'
    const mentioned = t === 'GROUP_AT_MESSAGE_CREATE'
    requireThat(
      dm || mentioned || t === 'GROUP_MESSAGE_CREATE',
      'unsupported_frame',
    )
    const sender = id(dm ? d?.author?.user_openid : d?.author?.member_openid)
    return finish(
      {
        platform: 'qq',
        bot: expected.bot,
        kind: dm ? 'private' : 'group',
        peer: dm ? sender : d.group_openid,
      },
      {
        sender,
        messageId: id(d.id),
        self: sender === expected.bot,
        mentioned,
        text: d.content,
      },
    )
  }
  const m = raw.message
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
  return finish(
    {
      platform: 'telegram',
      bot: expected.bot,
      kind: 'group',
      peer: number(m.chat.id, true),
      topic: number(m.message_thread_id),
    },
    {
      sender: number(m.from.id),
      messageId: number(m.message_id),
      self: false,
      mentioned: false,
      text: m.text,
    },
  )
}
