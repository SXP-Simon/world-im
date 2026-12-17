import { address, channelKey, requireThat } from './event.mjs'
import { decodeFrame } from './adapters.mjs'

// All adapters pass the same envelope check before entering the inbox.
export function replay(on, raw) {
  const expected = address(on)
  const {
    kind,
    peer,
    topic = null,
    segments,
    ...fields
  } = decodeFrame(expected, raw)
  const actual = {
    platform: expected.platform,
    bot: expected.bot,
    kind,
    peer,
    topic,
    segments,
  }
  requireThat(channelKey(actual) === channelKey(expected), 'source_mismatch')
  return fields
}
