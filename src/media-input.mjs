import { open, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { maxMediaBytes, validateMedia } from './media.mjs'
import { requireThat } from './event.mjs'

async function bytes(path) {
  let file
  try {
    if (
      !path ||
      /^(?:[\\/]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(path) ||
      !(await stat(path)).isFile()
    )
      throw Error()
    file = await open(path, 'r')
    const s = await file.stat()
    if (!s.isFile() || !s.size || s.size > maxMediaBytes) throw Error()
    const buf = Buffer.alloc(s.size + 1)
    let pos = 0
    while (pos < buf.length) {
      const { bytesRead } = await file.read(buf, pos, buf.length - pos, pos)
      if (!bytesRead) break
      pos += bytesRead
    }
    if (pos !== s.size) throw Error()
    return buf.subarray(0, pos)
  } catch {
    throw Error('media_read_failed')
  } finally {
    await file?.close()
  }
}

// Decode only an explicit --voice WAV. --file always transmits the original.
// The optional encoder runs on the sender, never on the operator service.
async function wavToSilk(bytes) {
  const codec = await import('silk-wasm').catch(() => {
    throw Error('voice_encoder_unavailable')
  })
  try {
    const { fmt, chunkInfo } = codec.getWavFileInfo(bytes)
    const data = chunkInfo.find((c) => c.chunkId === 'data')
    requireThat(
      fmt.formatCode === 1 &&
        fmt.numberOfChannels === 1 &&
        fmt.bitsPerSample === 16 &&
        [8000, 12000, 16000, 24000, 32000, 44100, 48000].includes(
          fmt.sampleRate,
        ) &&
        data &&
        data.dataLength > 0 &&
        data.dataLength % 2 === 0 &&
        data.dataOffset + data.dataLength <= bytes.length,
      'invalid_voice',
    )
    const pcm = bytes.subarray(
      data.dataOffset,
      data.dataOffset + data.dataLength,
    )
    const encoded = await codec.encode(pcm, fmt.sampleRate)
    requireThat(
      encoded.duration > 0 &&
        Math.abs(encoded.duration - (500 * pcm.length) / fmt.sampleRate) < 50,
      'invalid_voice',
    )
    return Buffer.from(encoded.data)
  } catch {
    throw Error('invalid_voice')
  }
}

export async function mediaInput(options, { on, scopeId, idempotencyKey }) {
  const kinds = ['image', 'voice', 'file'].filter((k) =>
    Object.hasOwn(options, k),
  )
  if (!kinds.length) return
  requireThat(
    kinds.length === 1 &&
      options.live &&
      !options.markdown &&
      on &&
      scopeId &&
      idempotencyKey,
    'invalid_media_send',
  )
  const kind = kinds[0],
    path = options[kind]
  let name = basename(path)
  let data = await bytes(path)
  if (kind === 'voice' && /\.wav$/i.test(name)) {
    data = await wavToSilk(data)
    name = name.slice(0, -4) + '.silk'
  }
  validateMedia({ kind, name, data })
  return {
    data,
    header: Buffer.from(
      JSON.stringify({ on, scopeId, idempotencyKey, kind, name }),
    ).toString('base64url'),
  }
}
