import { requireThat } from './event.mjs'

// Read one adapter page without delivering it to any inbox, recent window
// or reply path. Project only opaque references and text, never SDK fields.
export function platformReader(read, connection) {
  const pending = new Set()
  return async (row, { scopeId, limit = 20 }) => {
    requireThat(row.key === scopeId, 'scope_mismatch')
    requireThat(
      row.history && typeof read === 'function',
      'history_unsupported',
    )
    requireThat(row.history.enabled === true, 'history_not_enabled')
    const epoch = connection()
    requireThat(epoch !== undefined, 'not_ready')
    requireThat(!pending.has(scopeId), 'history_busy')
    pending.add(scopeId)
    try {
      const page = await read(row, limit)
      requireThat(connection() === epoch, 'history_unavailable')
      requireThat(page?.scopeId === scopeId, 'history_scope_unconfirmed')
      const { messages, hasMore, omitted } = page
      requireThat(
        typeof hasMore === 'boolean' &&
          Number.isSafeInteger(omitted) &&
          omitted >= 0 &&
          Array.isArray(messages) &&
          messages.length + omitted <= limit,
        'history_unavailable',
      )
      return {
        on: row.on,
        scopeId,
        source: 'platform',
        coverage: 'latest_page',
        complete: false,
        hasMore,
        omitted,
        messages: messages.map(({ ref, at, text }) => {
          requireThat(
            typeof ref === 'string' &&
              /^[a-f0-9]{64}$/.test(ref) &&
              Number.isSafeInteger(at) &&
              at >= 0 &&
              typeof text === 'string' &&
              text.length > 0 &&
              text.length <= 16384,
            'history_unavailable',
          )
          return { ref, at, text }
        }),
      }
    } catch (error) {
      if (
        [
          'history_denied',
          'history_scope_unconfirmed',
          'history_unsupported',
        ].includes(error?.message)
      )
        throw Error(error.message)
      throw Error('history_unavailable')
    } finally {
      pending.delete(scopeId)
    }
  }
}
