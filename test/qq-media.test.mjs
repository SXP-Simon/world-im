import assert from 'node:assert/strict'
import test from 'node:test'
import { qqPeer, qqReceiver } from '../src/qq-receiver.mjs'
import { digest } from '../src/event.mjs'
const file = { kind: 'file', name: '消息.txt', data: Buffer.from('hello') }
const voice = {
  kind: 'voice',
  name: 'q.silk',
  data: Buffer.from('\x02#!SILK_V3\x01\x00a'),
}
const image = {
  kind: 'image',
  name: 'q.jpg',
  data: Buffer.from('ffd8ffdb', 'hex'),
}
function setup(settings = {}) {
  const appId = '42',
    peer = qqPeer(appId, 'group', 'secret')
  const host = qqReceiver('x'.repeat(42), {
    appId,
    channels: [
      {
        name: 'room',
        peer,
        kind: 'group',
        send: true,
        sendMedia: true,
        targetOpenid: 'secret',
        ...settings,
      },
    ],
  })
  const calls = []
  const client = {
    async permissions() {
      calls.push('get')
      return { allow: true }
    },
    async prepareMedia(kind, id, media, current) {
      assert.equal(kind, 'group')
      assert.equal(id, 'secret')
      assert.ok(current())
      calls.push(media.kind)
      return async (live) => {
        assert.ok(live())
        calls.push('post')
      }
    },
    async sendProactive() {
      assert.fail('no text fallback')
    },
  }
  host.state('ready')
  host.access(client)
  const on = 'qq/room',
    ls = () => host.runtime.run('ls', { on })
  const send = (media, request = 'x', extra = {}) =>
    host.runtime.run('send', {
      on,
      scopeId: ls().key,
      media,
      idempotencyKey: digest([request]),
      ...extra,
    })
  return { client, host, calls, ls, send }
}
test('three media types each require two checks, one upload and one commit', async () => {
  const { send, calls, ls } = setup()
  assert.deepEqual(ls().output.scope.media.kinds, ['image', 'voice', 'file'])
  for (const media of [image, voice, file]) {
    await send(media, media.kind)
    await assert.rejects(send(file, media.kind), /duplicate_output/)
    assert.deepEqual(calls.splice(0), ['get', media.kind, 'get', 'post'])
  }
})
test('no media through text-only destinations or forged inputs', async () => {
  assert.throws(() => setup({ send: false }), /invalid_send_media/)
  await assert.rejects(
    setup({ sendMedia: false }).send(file),
    /media_not_enabled/,
  )
  const { send, calls } = setup()
  for (const media of [
    { ...image, data: file.data },
    { ...voice, data: voice.data.subarray(0, -1) },
    { ...file, name: '../file' },
    { ...file, data: 'file_info' },
    { ...file, data: Buffer.alloc(0) },
  ]) {
    await assert.rejects(send(media), /invalid_/)
  }
  await assert.rejects(
    send(file, 'x', { text: 'caption' }),
    /media_not_enabled/,
  )
  assert.deepEqual(calls, [])
})
test('no delivery after a gateway change, lost client, failed registration or second check denial', async () => {
  for (const mode of ['revoke', 'disconnect', 'closed', 'denied', 'failed']) {
    const { send, calls, client, host } = setup()
    let live = true
    client.prepareMedia = async () => {
      calls.push('upload')
      if (mode === 'revoke')
        for (const allow of [false, true])
          host.permission({
            kind: 'group',
            openid: 'secret',
            timestamp: 1,
            allow,
          })
      if (mode === 'disconnect') host.state('interrupted')
      if (mode === 'closed') live = false
      if (mode === 'denied') client.permissions = async () => ({ allow: false })
      if (mode === 'failed') throw Error('upload_failed')
      return async () => calls.push('post')
    }
    await assert.rejects(
      send({ ...file, live: () => live }),
      mode === 'failed' ? /upload_failed/ : /send_denied/,
    )
    assert.deepEqual(calls, ['get', 'upload'])
  }
})
