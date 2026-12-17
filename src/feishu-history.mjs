import { digest, id, requireThat } from './event.mjs'

// Only an explicitly authorized, exact thread. A parent chat query could
// surface replies from siblings that the operator did not authorize.
export async function threadHistory(
  client,
  { chatId, threadId },
  scopeId,
  limit,
) {
  requireThat(
    threadId && typeof client.history === 'function',
    'history_unsupported',
  )
  const data = await client.history(threadId, limit)
  requireThat(
    Array.isArray(data?.items) &&
      data.items.length <= limit &&
      typeof data.has_more === 'boolean',
    'history_unavailable',
  )
  const messages = []
  for (const item of data.items) {
    requireThat(
      item?.chat_id === chatId && item?.thread_id === threadId,
      'history_scope_unconfirmed',
    )
    if (item.deleted === true || item.msg_type !== 'text') continue
    requireThat(
      item.deleted === false &&
        typeof item.create_time === 'string' &&
        /^[0-9]{1,16}$/.test(item.create_time) &&
        typeof item.body?.content === 'string',
      'history_unavailable',
    )
    const { text } = JSON.parse(item.body.content)
    requireThat(typeof text === 'string', 'history_unavailable')
    if (!text.trim()) continue
    messages.push({
      ref: digest(['history', scopeId, id(item.message_id)]),
      at: Number(item.create_time),
      text,
    })
  }
  // SDK requests newest first. Return chronological order like Recent.
  return {
    scopeId,
    messages: messages.reverse(),
    hasMore: data.has_more,
    omitted: data.items.length - messages.length,
  }
}
