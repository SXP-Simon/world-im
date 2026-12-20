import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { mediaInput } from '../src/media-input.mjs'

test('WAV is converted only with explicit voice, raw file bytes stay untouched', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'world-voice-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'tone.wav')
  const pcm = Buffer.alloc(32000)
  for (let i = 0; i < 16000; i++)
    pcm.writeInt16LE(
      Math.round(2000 * Math.sin((2 * Math.PI * 440 * i) / 16000)),
      i * 2,
    )
  const header = Buffer.from(
    '52494646247d000057415645666d74201000000001000100803e0000007d00000200100064617461007d0000',
    'hex',
  )
  const wav = Buffer.concat([header, pcm])
  await writeFile(path, wav)
  const input = (kind) =>
    mediaInput(
      { [kind]: path, live: true },
      {
        on: 'qq/room',
        scopeId: 'a'.repeat(64),
        idempotencyKey: 'b'.repeat(64),
      },
    )
  assert.deepEqual((await input('file')).data, wav)
  const codec = await import('silk-wasm').catch(() => null)
  if (!codec) {
    await assert.rejects(input('voice'), /voice_encoder_unavailable/)
    return
  }
  const result = await input('voice')
  assert.equal(
    JSON.parse(Buffer.from(result.header, 'base64url')).name,
    'tone.silk',
  )
  assert.ok(codec.isSilk(result.data))
  const decoded = await codec.decode(result.data, 16000)
  assert.equal(codec.getDuration(result.data), 1000)
  assert.equal(decoded.data.byteLength, pcm.byteLength)
  assert.ok(decoded.data.some((x) => x !== 0))
  await writeFile(path, wav.subarray(0, 82))
  await assert.rejects(input('voice'), /invalid_voice/)
})
