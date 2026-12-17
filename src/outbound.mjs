import { digest, requireThat } from './event.mjs'
import { validateMedia } from './media.mjs'

function validate({ text, markdown }, limits) {
  requireThat(
    typeof text === 'string' &&
      text.trim().length > 0 &&
      text.length <= limits.maxChars &&
      (markdown === undefined || (markdown === true && limits.markdown)),
    'invalid_output',
  )
}

// Reserve before invoking the platform. No automatic retry on a timeout.
// Application-level persistence of a Task is the responsibility of the host.
export function outbound(now) {
  const recent = new Map()
  function sweep() {
    for (const [key, until] of recent) if (until <= now()) recent.delete(key)
  }
  function take(key) {
    requireThat(
      typeof key === 'string' && /^[a-f0-9]{64}$/.test(key),
      'invalid_idempotency_key',
    )
    sweep()
    requireThat(!recent.has(key), 'duplicate_output')
    requireThat(recent.size < 4096, 'output_capacity')
    recent.set(key, now() + 300000)
  }
  return {
    sweep,
    async reply(permit, { eventId, text, markdown, idempotencyKey }) {
      const { limits, send } = permit
      requireThat(
        typeof send === 'function' &&
          !permit.busy &&
          permit.count < limits.maxMessages,
        'no_reply_permit',
      )
      validate({ text, markdown }, limits)
      const manual = idempotencyKey === undefined
      requireThat(
        manual ? !permit.count : limits.maxMessages > 1,
        'invalid_reply',
      )
      const key = manual ? digest(['reply', eventId]) : idempotencyKey
      take(key)
      // Manual replies finish this event, even on a multi-reply adapter.
      permit.busy = true
      permit.count++
      if (manual || permit.count >= limits.maxMessages) permit.send = undefined
      try {
        await send(text, { markdown: markdown === true, idempotencyKey: key })
        return { replied: eventId }
      } catch {
        permit.send = undefined
        throw Error('reply_unconfirmed')
      } finally {
        permit.busy = false
      }
    },
    async send(
      row,
      dispatch,
      { text, scopeId, idempotencyKey, markdown, on, media, ...rest },
    ) {
      requireThat(
        row.key === scopeId && row.on === on && !Object.keys(rest).length,
        'scope_mismatch',
      )
      requireThat(
        row.output?.scope && row.actions.includes('send'),
        'send_not_enabled',
      )
      if (media !== undefined) {
        requireThat(
          media &&
            text === undefined &&
            markdown === undefined &&
            row.output.scope.media?.kinds?.includes(media.kind),
          'media_not_enabled',
        )
        validateMedia(media)
      } else validate({ text, markdown }, row.output.scope)
      take(idempotencyKey)
      try {
        await dispatch(row, {
          ...(media ? { media } : { text, markdown: markdown === true }),
          idempotencyKey,
        })
        return { sent: idempotencyKey, scopeId }
      } catch (error) {
        if (
          [
            'send_denied',
            'media_not_enabled',
            'upload_failed',
            'send_rate_limited',
            'permission_unavailable',
            'permission_api_denied',
            'relationship_missing',
            'permission_changed',
            'permission_rate_limited',
            'target_unknown',
          ].includes(error?.message)
        )
          throw Error(error.message)
        throw Error('send_unconfirmed')
      }
    },
  }
}
