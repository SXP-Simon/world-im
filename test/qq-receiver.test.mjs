import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { qqPeer, qqReceiver } from '../src/qq-receiver.mjs'
import { digest, channelKey } from '../src/event.mjs'

const token = 'd'.repeat(48)
test('QQ advertises independent input and output policies even in full groups', async (t) => {
  const { call } = await start(t, [
    { ...channels[0], receive: 'all', reply: spec },
    channels[1],
  ])
  const group = await call('ls', { on: spec.on })
  assert.deepEqual(group.events, ['mention', 'message'])
  assert.deepEqual(group.output, {
    origin: {
      on: ['mention'],
      maxMessages: 1,
      maxChars: 1500,
      ttlMs: 60000,
      markdown: false,
    },
  })
  assert.deepEqual(
    (await call('ls', { scopeId: group.key })).output,
    group.output,
  )
  assert.deepEqual((await call('ls', { on: 'qq/private' })).output, {})
})
test('CLI resolves media only for an outstanding receipt', async (t) => {
  const { host, call } = await start(t, [{ ...channels[0], media: spec }])
  host.state('ready')
  await call('subscriptions.create', spec)
  host.accept({ ...event, media: ['voice'] }, undefined, async () => [
    '示例转写',
  ])
  const d = await call('inbox.pull', spec)
  const read = async () => {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
        'call',
        'media.read',
        '--event',
        d.event.eventId,
        '--subscription',
        spec.subscription,
        '--consumer',
        spec.consumer,
        '--delivery',
        d.deliveryId,
        '--json',
      ],
      {
        windowsHide: true,
        env: {
          ...process.env,
          WORLD_TOKEN: token,
          WORLD_PORT: String(host.server.address().port),
        },
      },
    )
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk
    })
    const [code] = await once(child, 'close')
    return { code, output }
  }
  const result = await read()
  assert.equal(result.code, 0)
  assert.deepEqual(JSON.parse(result.output).parts, ['示例转写'])
  await call('inbox.ack', { ...spec, deliveryId: d.deliveryId })
  assert.deepEqual(await read(), { code: 1, output: '' })
})
test('media stays out of delivery and is checked again after asynchronous resolution', async (t) => {
  const { host, call } = await start(t, [{ ...channels[0], media: spec }])
  host.state('ready')
  const other = { ...spec, subscription: 'observer' }
  for (const s of [spec, other]) await call('subscriptions.create', s)
  let reads = 0,
    release
  const ready = new Promise((r) => {
    release = r
  })
  host.accept(
    { ...event, media: ['image', 'voice', 'file'] },
    undefined,
    async () => {
      reads++
      if (reads === 2) await ready
      return ['private bytes']
    },
  )
  const request = async ({ subscription, consumer }) => {
    const d = await call('inbox.pull', { subscription, consumer })
    assert.deepEqual(d.event.media, ['image', 'voice', 'file'])
    assert.doesNotMatch(JSON.stringify(d), /private bytes/)
    return {
      subscription,
      consumer,
      deliveryId: d.deliveryId,
      eventId: d.event.eventId,
    }
  }
  const p = await request(spec)
  for (const invalid of [
    await request(other),
    { ...p, url: 'untrusted' },
    { ...p, deliveryId: 'wrong' },
  ])
    await assert.rejects(call('media.read', invalid))
  assert.equal(reads, 0)
  assert.deepEqual((await call('media.read', p)).parts, ['private bytes'])
  const slow = call('media.read', p)
  while (reads < 2) await new Promise((r) => setImmediate(r))
  await assert.rejects(call('media.read', p), /media_busy/)
  await call('inbox.ack', p)
  release()
  await assert.rejects(slow, /no_media_access/)
  await assert.rejects(call('media.read', p), /no_media_access/)
})
test('mention-only groups still get structured mentions in full delivery mode', async (t) => {
  const { host, call } = await start(t, [channels[0]])
  host.state('ready')
  await call('subscriptions.create', spec)
  assert.equal(host.receivesGroup('same-peer'), false)
  assert.equal(host.receivesGroup('same-peer', true), true)
  assert.equal(host.receivesGroup('other', true), false)
  for (const mentioned of [false, undefined, 'true']) {
    host.accept({ ...event, full: true, mentioned, content: '@bot' })
    assert.equal(await call('inbox.pull', spec), null)
  }
  host.accept({ ...event, full: true, mentioned: true })
  host.accept(event)
  const packet = await call('inbox.pull', spec)
  assert.equal(packet.event.mentioned, true)
  await call('inbox.ack', { ...spec, deliveryId: packet.deliveryId })
  assert.equal(await call('inbox.pull', spec), null)
  assert.equal((await call('status')).queued, 1)
})
test('full visibility is per group, independent of reply, and requires observed evidence', async (t) => {
  const { host, call } = await start(t, [
    { ...channels[0], receive: 'all', reply: spec },
    { ...channels[0], name: 'second', peer: qqPeer(appId, 'group', 'another') },
  ])
  const all = { ...spec, subscription: 'observe', match: 'message' }
  assert.equal(host.receivesGroup('same-peer'), true)
  assert.equal(host.receivesGroup('another'), false)
  await assert.rejects(
    call('subscriptions.create', { ...all, on: 'qq/second' }),
    /outside_scope/,
  )
  await assert.rejects(
    call('subscriptions.create', { ...spec, match: 'message' }),
    /reply_requires_mention/,
  )
  for (const sub of [all, spec]) await call('subscriptions.create', sub)
  const seen = async () => (await call('ls', { on: spec.on })).fullEventObserved
  host.state('ready')
  assert.equal(await seen(), false)
  const sent = []
  host.accept(
    { ...event, full: true, mentioned: false, content: '@bot' },
    async (t) => sent.push(t),
  )
  assert.equal(await seen(), true)
  const a = await call('inbox.pull', all)
  assert.equal(a.event.mentioned, false)
  assert.equal(await call('inbox.pull', spec), null)
  await assert.rejects(
    call('reply', {
      consumer: all.consumer,
      subscription: all.subscription,
      eventId: a.event.eventId,
      deliveryId: a.deliveryId,
      text: 'no',
    }),
  )
  await call('inbox.ack', { ...all, deliveryId: a.deliveryId })
  host.accept(event, async (t) => sent.push(t))
  const b = await call('inbox.pull', spec)
  assert.equal(b.event.eventId, a.event.eventId)
  assert.equal(await call('inbox.pull', all), null)
  assert.deepEqual(sent, [])
  host.state('idle')
  assert.equal(await seen(), false)
})
test('live CLI uses stdin and a specific outstanding receipt, never a bare event', async (t) => {
  const { host, call } = await start(t, [{ ...channels[0], reply: spec }])
  host.state('ready')
  await call('subscriptions.create', spec)
  const sent = []
  host.accept(event, async (text) => sent.push(text))
  const d = await call('inbox.pull', spec)
  const run = async (flags) => {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
        'call',
        'reply',
        '--event',
        d.event.eventId,
        '--subscription',
        spec.subscription,
        '--consumer',
        spec.consumer,
        '--delivery',
        d.deliveryId,
        ...flags,
      ],
      {
        windowsHide: true,
        env: {
          ...process.env,
          WORLD_TOKEN: token,
          WORLD_PORT: String(host.server.address().port),
        },
      },
    )
    child.stdin.end('测试\r\n')
    return (await once(child, 'close'))[0]
  }
  assert.notEqual(await run(['--dry-run', '--live']), 0)
  assert.notEqual(await run(['--live', '--delivery', d.deliveryId]), 0)
  assert.notEqual(await run(['--live', '--event=' + d.event.eventId]), 0)
  assert.notEqual(await run([]), 0)
  assert.deepEqual(sent, [])
  assert.equal(await run(['--live']), 0)
  assert.deepEqual(sent, ['测试'])
})
const appId = '12345'
const channels = ['group', 'private'].map((kind) => ({
  name: kind,
  kind,
  peer: qqPeer(appId, kind, 'same-peer'),
}))
const spec = {
  subscription: 'group',
  consumer: 'agent',
  match: 'mention',
  on: 'qq/group',
}
const event = {
  kind: 'group',
  openid: 'same-peer',
  senderOpenid: 'same-peer',
  messageId: 'long+/='.repeat(100),
  content: 'hello',
}

async function start(t, scope = channels, now) {
  const host = qqReceiver(token, { appId, channels: scope }, now)
  host.server.listen(0, '127.0.0.1')
  await once(host.server, 'listening')
  t.after(() => {
    host.server.close()
    host.server.closeAllConnections()
  })
  const call = async (action, params = {}) => {
    const r = await fetch(
      'http://127.0.0.1:' + host.server.address().port + '/v1',
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action, params }),
      },
    )
    const obj = await r.json()
    if (!r.ok) throw Error(obj.error)
    assert.equal(obj.simulated, false)
    return obj.data
  }
  return { host, call }
}
test('recent messages need opt-in and respect scope, count, expiry, disconnect and evidence boundaries', async (t) => {
  let now = 5
  const { host, call } = await start(
    t,
    [{ ...channels[0], recent: 2 }, channels[1]],
    () => now,
  )
  const ls = (on = 'qq/group', flags = {}) =>
    call('ls', { on, messages: true, ...flags })
  host.state('ready')
  await assert.rejects(ls('qq/private'), /recent_disabled/)
  host.accept({ ...event, full: true, mentioned: false })
  assert.deepEqual((await ls()).messages, [])
  for (const id of ['a', 'b', 'c', 'c']) {
    host.accept({ ...event, messageId: id, content: id, original: true })
    now += 600
  }
  const view = await ls()
  assert.equal(view.coverage, 'mention')
  assert.equal(view.complete, false)
  assert.deepEqual(
    view.messages.map((x) => x.text),
    ['b', 'c'],
  )
  assert.deepEqual(Object.keys(view.messages[0]).sort(), [
    'at',
    'eventId',
    'mentioned',
    'sender',
    'text',
  ])
  assert.equal((await ls(undefined, { limit: 1 })).messages[0].text, 'c')
  assert.equal((await ls(undefined, { since: '1s' })).messages.length, 0)
  now += 3600000
  assert.deepEqual((await ls()).messages, [])
  host.accept(event)
  assert.equal((await ls()).messages.length, 1)
  host.state('idle')
  assert.deepEqual((await ls()).messages, [])
})
test('trusted original inputs use per-scope sender grants; preview cannot spend the head', async (t) => {
  const key = channelKey({
    platform: 'qq',
    bot: 'qq-' + digest(['qq', appId]).slice(0, 24),
    kind: 'group',
    peer: channels[0].peer,
  })
  const sender = digest([key, event.senderOpenid])
  const { host, call } = await start(t, [
    { ...channels[0], controllers: [sender], reply: spec },
    channels[1],
  ])
  host.state('ready')
  await call('subscriptions.create', spec)
  assert.ok(!JSON.stringify(await call('ls', { on: spec.on })).includes(sender))
  const dm = { ...spec, on: 'qq/private', match: 'message', subscription: 'dm' }
  await call('subscriptions.create', dm)
  for (const [i, extra] of [
    {},
    { original: true, senderOpenid: 'another' },
    { original: true },
    { kind: 'c2c', original: true },
  ].entries()) {
    host.accept(
      { ...event, content: '/new', messageId: String(i), ...extra },
      async () => assert.fail(),
    )
  }
  const entries = await call('inbox.pending', spec)
  assert.deepEqual(
    entries.map((d) => d.event.canRotate),
    [undefined, false, true],
  )
  assert.equal((await call('inbox.pull', dm)).event.canRotate, false)
  assert.deepEqual(
    entries.map((p) => p.replyAvailable),
    [true, false, false],
  )
  assert.deepEqual(
    {
      ...(await call('inbox.pull', spec)),
      replyAvailable: true,
      cursor: entries[0].cursor,
    },
    entries[0],
  )
  await assert.rejects(
    call('inbox.pending', { ...spec, consumer: 'other' }),
    /no_access/,
  )
  const tail = entries.at(-1)
  await assert.rejects(
    call('reply', {
      subscription: spec.subscription,
      consumer: spec.consumer,
      eventId: tail.event.eventId,
      deliveryId: tail.deliveryId,
      text: 'no',
    }),
    /no_reply_permit/,
  )
  host.state('idle')
  await assert.rejects(call('inbox.pending', spec), /no_access/)
})

test('exclusive collection claims only the selected peer and grants no reply authority', async (t) => {
  const group = { ...channels[0], exclusive: true }
  const { host, call } = await start(t, [group, channels[1]])
  assert.equal(host.owns(event), true)
  assert.equal(host.owns({ ...event, kind: 'c2c' }), false)
  assert.equal(host.owns({ ...event, openid: 'other' }), false)
  assert.equal((await call('ls', { on: spec.on })).exclusive, true)
  assert.deepEqual((await call('ls', { on: spec.on })).actions, [])
  host.state('ready')
  await call('subscriptions.create', spec)
  host.accept(event, async () => assert.fail('reply'))
  const [pending] = await call('inbox.pending', spec)
  assert.equal(pending.replyAvailable, false)
  assert.equal(pending.event.text, 'hello')
  await assert.rejects(
    call('reply', {
      ...spec,
      deliveryId: pending.deliveryId,
      eventId: pending.event.eventId,
      text: 'no',
    }),
    /read_only/,
  )
  for (const exclusive of [false, 'true']) {
    assert.throws(
      () =>
        qqReceiver(token, {
          appId,
          channels: [{ ...group, reply: spec, exclusive }],
        }),
      /invalid_exclusive/,
    )
  }
})

test('exclusive replies bind queue head, subscription, actor and original callback', async (t) => {
  let clock = 0
  const { host, call } = await start(
    t,
    [{ ...channels[0], reply: spec }, channels[1]],
    () => clock,
  )
  host.state('ready')
  assert.equal(host.owns(event), true)
  assert.equal(host.owns({ ...event, kind: 'c2c' }), false)
  const other = { ...spec, subscription: 'other' }
  for (const p of [spec, other]) await call('subscriptions.create', p)
  const sent = []
  const accept = (messageId, send) => host.accept({ ...event, messageId }, send)
  const request = async (p) => {
    const d = await call('inbox.pull', p)
    return {
      subscription: p.subscription,
      consumer: p.consumer,
      deliveryId: d.deliveryId,
      eventId: d.event.eventId,
      text: 'ok',
    }
  }
  accept('a', async (text) => sent.push('a' + text))
  accept('b', async () => {
    throw Error('private diagnostic')
  })
  const a = await request(spec)
  const available = () => call('ls', { on: spec.on, eventId: a.eventId })
  assert.deepEqual(await available(), {
    on: spec.on,
    eventId: a.eventId,
    actions: ['reply'],
  })
  await assert.rejects(
    call('ls', { on: 'qq/private', eventId: a.eventId }),
    /unknown_or_expired_event/,
  )
  const canReply = async (p) =>
    (await call('inbox.pending', p))[0].replyAvailable
  assert.equal(await canReply(spec), true)
  assert.equal(await canReply(other), false)
  for (const bad of [
    await request(other),
    { ...a, openid: 'elsewhere' },
    { ...a, eventId: 'wrong' },
  ])
    await assert.rejects(call('reply', bad))
  const race = await Promise.allSettled([call('reply', a), call('reply', a)])
  assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1)
  assert.deepEqual(sent, ['aok'])
  assert.deepEqual((await available()).actions, [])
  assert.equal(await canReply(spec), false)
  await call('subscriptions.create', { ...spec, subscription: 'newcomer' })
  accept('a', async () => sent.push('replayed'))
  assert.equal(await canReply(spec), false)
  await assert.rejects(call('reply', a), /no_reply_permit/)
  await call('inbox.ack', a)
  const b = await request(spec)
  assert.equal(await canReply(spec), true)
  await assert.rejects(call('reply', b), /reply_unconfirmed/)
  assert.equal(await canReply(spec), false)
  await assert.rejects(call('reply', b), /no_reply_permit/)
  await call('inbox.ack', b)
  accept('c', async () => sent.push('late'))
  const c = await request(spec)
  clock = 60000
  await assert.rejects(call('reply', c), /no_reply_permit/)
  assert.deepEqual(sent, ['aok'])
})
test('real listener has no injection, download, send or expansion of group scope', async (t) => {
  const { call } = await start(t)
  for (const action of [
    'demo.replay',
    'demo.inject',
    'send',
    'reply',
    'accept',
    'state',
  ])
    await assert.rejects(call(action, { ...event, dryRun: true }), /read_only/)
  await assert.rejects(
    call('subscriptions.create', { ...spec, match: 'message' }),
    /outside_scope/,
  )
  await assert.rejects(
    call('subscriptions.create', { ...spec, on: 'qq/unknown' }),
    /unknown_channel/,
  )
  assert.throws(
    () => qqReceiver(token, { appId, channels: [] }),
    /invalid_channels/,
  )
  assert.throws(
    () => qqReceiver(token, { appId, channels: [...channels, channels[0]] }),
    /duplicate_channel/,
  )
  assert.deepEqual((await call('ls', { on: spec.on })).actions, [])
})
test('typed scopes, long opaque ids, interruption, retry, and purge at unbind', async (t) => {
  const { host, call } = await start(t)
  const dm = { ...spec, subscription: 'dm', on: 'qq/private', match: 'message' }
  for (const p of [spec, dm]) await call('subscriptions.create', p)
  const pull = (p = spec) => call('inbox.pull', p)
  host.accept(event)
  host.state('ready')
  host.accept({ ...event, openid: 'not-listed' })
  host.accept({ ...event, senderOpenid: undefined })
  assert.equal(await pull(), null)
  host.accept({ ...event, kind: 'c2c', content: 'private' })
  assert.equal(await pull(), null)
  host.accept({ ...event, attachments: [{ url: 'secret' }], quoted: 'secret' })
  const a = await pull(),
    b = await pull(dm)
  assert.notEqual(a.event.sender, b.event.sender)
  assert.notEqual(a.event.key, b.event.key)
  assert.equal(b.event.text, 'private')
  assert.equal(a.event.mentioned, true)
  assert.doesNotMatch(JSON.stringify(a), /secret|same-peer|long|private/)
  await call('inbox.ack', { ...spec, deliveryId: a.deliveryId })
  host.state('interrupted')
  host.state('interrupted')
  host.accept({ ...event, messageId: 'lost' })
  host.state('ready')
  host.accept(event)
  assert.equal(await pull(), null)
  assert.deepEqual(await call('status'), {
    mode: 'qq-read-only',
    connection: 'ready',
    gaps: 1,
    rejected: 1,
    queued: 2,
  })
  host.state('idle')
  await assert.rejects(pull(dm), /no_access/)
})

test('QQ challenges never reach chat, observers, recent messages or raw pulls', async (t) => {
  const { host, call } = await start(t, [
    { ...channels[0], recent: 5, exclusive: true },
    { ...channels[1], recent: 5, exclusive: true },
  ])
  host.state('ready')
  const live = []
  const stop = host.runtime.watch(spec, (e) => live.push(e))
  t.after(stop)
  const control = {
    ...spec,
    subscription: 'guard',
    controls: true,
    lease: 'worker',
  }
  const dm = {
    ...control,
    subscription: 'dm',
    on: 'qq/private',
    match: 'message',
  }
  await assert.rejects(
    call('subscriptions.create', { ...spec, controls: true }),
    /control_lease_required/,
  )
  for (const sub of [spec, control, dm]) await call('subscriptions.create', sub)
  const code = 'a'.repeat(24)
  const send = (messageId, content, extra = {}) =>
    host.accept({ ...event, original: true, content, messageId, ...extra })
  send('first', '/pair ' + code)
  send('first', '/pair ' + code)
  send('quoted', '/pair ' + code, { original: false })
  send('copied', '引用 > /PAIR ' + code + '。')
  send('pasted', '上一段\n/confirm ' + code)
  send('copied-dm', '收到 /confirm ' + code, { kind: 'c2c' })
  send('media', '/pair ' + code, { media: ['image'] })
  send('bad', '/PAIR ' + code)
  send('group', '/confirm ' + code)
  send('direct', '/confirm ' + code, { kind: 'c2c' })
  assert.deepEqual(live, [])
  assert.equal(await call('inbox.pull', spec), null)
  for (const [op, sub] of [
    ['pair', control],
    ['confirm', dm],
  ]) {
    const list = await call('inbox.pending', sub)
    assert.equal(list.length, 1)
    assert.equal(list[0].event.text, '')
    assert.equal(JSON.stringify(list).includes(code), false)
    assert.deepEqual(list[0].control, {
      op,
      proof: digest(['world.control.v1', op, code]),
    })
    const pull = await call('inbox.pull', sub)
    assert.equal(pull.control, undefined)
    assert.equal(pull.event.text, '')
    assert.deepEqual(
      (await call('ls', { on: sub.on, messages: true })).messages,
      [],
    )
  }
  send('ok', '/pairing is ordinary chat')
  assert.equal(live[0].text, '/pairing is ordinary chat')
})

test('non-exclusive QQ inputs cannot pair and media text cannot disclose a control code', async (t) => {
  const { host, call } = await start(t, [
    { ...channels[0], media: spec, exclusive: false },
  ])
  host.state('ready')
  const sub = { ...spec, controls: true, lease: 'worker' }
  await call('subscriptions.create', sub)
  const text = '/pair ' + 'a'.repeat(24)
  host.accept({ ...event, original: true, content: text })
  assert.deepEqual(await call('inbox.pending', sub), [])
  host.accept(
    { ...event, messageId: 'voice', media: ['voice'], content: '请转写' },
    undefined,
    async () => ['刚才说 ' + text],
  )
  const d = await call('inbox.pull', sub)
  await assert.rejects(
    call('media.read', {
      subscription: spec.subscription,
      consumer: spec.consumer,
      deliveryId: d.deliveryId,
      eventId: d.event.eventId,
    }),
    /media_unavailable/,
  )
})
