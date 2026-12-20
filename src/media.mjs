import { requireThat } from './event.mjs'

// Bound the entire message before any registration. No URLs, paths, QQ
// file handles or content-type guesses are accepted from the operator.
export const maxMediaBytes = 20_000_000
export function validateMedia({ kind, name, data }) {
  requireThat(
    typeof name === 'string' &&
      !!name.trim() &&
      name !== '.' &&
      name !== '..' &&
      Buffer.byteLength(name) <= 180 &&
      !/[\\/:\x00-\x1f\x7f]/.test(name),
    'invalid_media_name',
  )
  requireThat(
    Buffer.isBuffer(data) && data.length > 0 && data.length <= maxMediaBytes,
    'invalid_media_size',
  )
  if (kind === 'file') return
  if (kind === 'image') {
    const png =
      /\.png$/i.test(name) &&
      data.length >= 33 &&
      data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      data.toString('latin1', 12, 16) === 'IHDR'
    const jpeg =
      /\.jpe?g$/i.test(name) &&
      data.length >= 4 &&
      data.subarray(0, 3).toString('hex') === 'ffd8ff'
    requireThat(png || jpeg, 'invalid_image')
    return
  }
  requireThat(kind === 'voice' && /\.silk$/i.test(name), 'invalid_voice')
  let offset = data[0] === 2 ? 1 : 0
  requireThat(
    data.toString('latin1', offset, offset + 9) === '#!SILK_V3',
    'invalid_voice',
  )
  offset += 9
  let frames = 0
  while (offset < data.length) {
    requireThat(offset + 2 <= data.length, 'invalid_voice')
    const n = data.readInt16LE(offset)
    offset += 2
    if (n === -1 && offset === data.length) break
    requireThat(n > 0 && offset + n <= data.length, 'invalid_voice')
    offset += n
    frames++
  }
  requireThat(frames > 0, 'invalid_voice')
}
