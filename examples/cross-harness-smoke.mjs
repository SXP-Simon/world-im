// Standalone cross-harness smoke test: one World hub server (Telegram +
// Discord + official CLI adapter) simultaneously serving BOTH:
//   1. A plain standalone script (ls / watch / call)
//   2. A subscription-based Harness consumer (subscriptions / inbox / reply / ack)
// Zero Penguin dependency.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { digest } from '../src/event.mjs'
import {
  discordReceiver,
  hub,
  larkCliAdapter,
  telegramReceiver,
} from '../src/runtime.mjs'

const fixturePath = fileURLToPath(
  new URL('./mock-lark-cli.mjs', import.meta.url),
)

async function readFirstNdjsonLine(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  while (!buf.includes('\n')) {
    const { done, value } = await reader.read()
    assert.equal(done, false, 'watch stream closed before emitting event')
    buf += decoder.decode(value, { stream: true })
  }
  await reader.cancel()
  return JSON.parse(buf.slice(0, buf.indexOf('\n')))
}

export async function runCrossHarnessSmoke() {
  const token = 'x'.repeat(40)
  const dir = mkdtempSync(join(tmpdir(), 'world-cross-harness-'))
  const logFile = join(dir, 'lark-cli.ndjson')
  const eventsFile = join(dir, 'lark-events.json')

  writeFileSync(
    eventsFile,
    JSON.stringify([
      {
        schema: '2.0',
        header: {
          event_id: 'ev_smoke_1',
          event_type: 'im.message.receive_v1',
          app_id: 'cli_smoke',
          tenant_key: 'tenant_smoke',
        },
        event: {
          sender: { sender_type: 'user', sender_id: { open_id: 'ou_dev' } },
          message: {
            message_id: 'om_smoke_1',
            chat_id: 'oc_team',
            thread_id: 'omt_42',
            chat_type: 'group',
            message_type: 'text',
            content: JSON.stringify({ text: '@_user_1 check staging' }),
            mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' } }],
          },
        },
      },
    ]),
  )

  const tgSent = []
  const dcSent = []
  const dcDeferred = []

  const tg = telegramReceiver(token, {
    botId: '700001',
    alias: 'tg1',
    channels: [
      {
        name: 'alice',
        kind: 'private',
        chatId: '90001',
        topicId: '77',
        topic: 'notes',
        recent: 5,
        reply: { subscription: 'harness_tg', consumer: 'harness' },
        send: true,
      },
    ],
  })

  const dc = discordReceiver(token, {
    applicationId: '900000000000000001',
    guildId: '800000000000000001',
    alias: 'dc1',
    messageContentIntent: true,
    channels: [
      {
        name: 'general',
        channelId: '600000000000000001',
        threadId: '600000000000000042',
        thread: 'dev',
        receive: 'all',
        recent: 5,
        history: true,
        reply: { subscription: 'harness_dc_ix', consumer: 'harness' },
      },
    ],
  })

  const larkCli = larkCliAdapter(token, {
    appId: 'cli_smoke',
    tenantKey: 'tenant_smoke',
    selfOpenId: 'ou_bot',
    alias: 'lark1',
    command: process.execPath,
    baseArgs: [fixturePath],
    env: {
      MOCK_LARK_LOG: logFile,
      MOCK_LARK_EVENTS_FILE: eventsFile,
      MOCK_LARK_STREAM_MODE: 'steady',
    },
    channels: [
      {
        name: 'team',
        chatId: 'oc_team',
        threadId: 'omt_42',
        thread: '42',
        receive: 'all',
        recent: 5,
        reply: { subscription: 'harness_lark', consumer: 'harness' },
        history: true,
      },
    ],
  })

  const srv = hub(token, [tg, dc, larkCli])
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const url = 'http://127.0.0.1:' + srv.address().port + '/v1'

  const post = (action, params = {}) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({ action, params }),
    })

  const call = async (action, params = {}) => {
    const res = await post(action, params)
    const json = await res.json()
    if (!res.ok || json.error) throw new Error(json.error || 'http_' + res.status)
    return json.data
  }

  try {
    tg.state('ready', {
      selfId: '700001',
      selfUsername: 'WorldSmokeBot',
      send: async (part) => tgSent.push(part),
    })
    dc.state('ready', {
      selfId: '700000000000000001',
      send: async (part) => dcSent.push(part),
      deferInteraction: async (id, tok) => dcDeferred.push({ id, tok }),
      history: async () => [
        {
          id: '100',
          channel_id: '600000000000000042',
          author: { id: '2001', bot: false },
          content: 'earlier discord note',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    })

    // --- Consumer 2 (Harness): negotiate protocol & create subscriptions ---
    const proto = await call('protocol', {
      major: 1,
      required: [
        'scopes',
        'hub',
        'telegram.receiver',
        'discord.receiver',
        'cli.adapter',
        'interactions',
        'message.chain',
      ],
    })
    assert.equal(proto.major, 1)

    const tgSub = {
      subscription: 'harness_tg',
      consumer: 'harness',
      on: 'tg1/alice/topic/notes',
      match: 'message',
    }
    const dcIxSub = {
      subscription: 'harness_dc_ix',
      consumer: 'harness',
      on: 'dc1/general/thread/dev',
      match: 'interaction',
    }
    const larkSub = {
      subscription: 'harness_lark',
      consumer: 'harness',
      on: 'lark1/team/thread/42',
      match: 'mention',
    }
    await call('subscriptions.create', tgSub)
    await call('subscriptions.create', dcIxSub)
    await call('subscriptions.create', larkSub)

    // --- Consumer 1 (Plain standalone script): ls + live HTTP watch ---
    const roots = await call('ls')
    assert.deepEqual(
      roots.map((r) => r.on),
      ['tg1', 'dc1', 'lark1'],
    )

    const tgWatchRes = await post('watch', {
      on: 'tg1/alice/topic/notes',
      match: 'message',
    })
    const dcWatchRes = await post('watch', {
      on: 'dc1/general/thread/dev',
      match: 'interaction',
    })
    const larkWatchRes = await post('watch', {
      on: 'lark1/team/thread/42',
      match: 'mention',
    })
    const tgWatchLine = readFirstNdjsonLine(tgWatchRes)
    const dcWatchLine = readFirstNdjsonLine(dcWatchRes)
    const larkWatchLine = readFirstNdjsonLine(larkWatchRes)

    // Trigger real events across all 3 adapters simultaneously
    await larkCli.start()
    tg.accept({
      message_id: 501,
      chat: { id: 90001, type: 'private' },
      message_thread_id: 77,
      from: { id: 90001, is_bot: false },
      text: 'remember milk',
    })
    dc.accept({
      t: 'INTERACTION_CREATE',
      d: {
        id: '77001',
        type: 3,
        token: 'ephemeral_tok',
        guild_id: '800000000000000001',
        channel_id: '600000000000000042',
        channel: { parent_id: '600000000000000001' },
        member: { user: { id: '3001', bot: false } },
        message: { id: '76001' },
        data: { custom_id: 'deploy.go', values: ['canary'] },
      },
    })

    // Consumer 1 receives live events on all 3 watch streams
    const [tgWatched, dcWatched, larkWatched] = await Promise.all([
      tgWatchLine,
      dcWatchLine,
      larkWatchLine,
    ])
    assert.equal(tgWatched.data.text, 'remember milk')
    assert.equal(dcWatched.data.type, 'interaction.created')
    assert.equal(dcWatched.data.action, 'deploy.go')
    assert.equal(larkWatched.data.text, 'check staging')

    // Consumer 1 executes standalone call send + platform history without subscriptions
    const tgRow = await call('ls', { on: 'tg1/alice/topic/notes' })
    await call('send', {
      on: 'tg1/alice/topic/notes',
      scopeId: tgRow.key,
      idempotencyKey: digest(['smoke-tg-send']),
      text: 'script ping',
    })
    const dcRow = await call('ls', { on: 'dc1/general/thread/dev' })
    const dcHist = await call('ls', {
      on: 'dc1/general/thread/dev',
      scopeId: dcRow.key,
      messages: true,
      source: 'platform',
      limit: 5,
    })
    assert.equal(dcHist.messages[0].text, 'earlier discord note')

    // --- Consumer 2 (Harness): independently pulls, replies, and acks all 3 ---
    const tgPkt = await call('inbox.pull', tgSub)
    assert.equal(tgPkt.event.text, 'remember milk')
    await call('reply', {
      subscription: tgSub.subscription,
      consumer: tgSub.consumer,
      eventId: tgPkt.event.eventId,
      deliveryId: tgPkt.deliveryId,
      text: 'Noted!',
    })
    await call('inbox.ack', { ...tgSub, deliveryId: tgPkt.deliveryId })
    assert.equal(await call('inbox.pull', tgSub), null)

    const dcPkt = await call('inbox.pull', dcIxSub)
    assert.equal(dcPkt.event.action, 'deploy.go')
    await call('reply', {
      subscription: dcIxSub.subscription,
      consumer: dcIxSub.consumer,
      eventId: dcPkt.event.eventId,
      deliveryId: dcPkt.deliveryId,
      text: 'Canary started',
    })
    await call('inbox.ack', { ...dcIxSub, deliveryId: dcPkt.deliveryId })
    assert.equal(await call('inbox.pull', dcIxSub), null)

    const larkPkt = await call('inbox.pull', larkSub)
    assert.equal(larkPkt.event.text, 'check staging')
    await call('reply', {
      subscription: larkSub.subscription,
      consumer: larkSub.consumer,
      eventId: larkPkt.event.eventId,
      deliveryId: larkPkt.deliveryId,
      text: 'Staging is green',
    })
    await call('inbox.ack', { ...larkSub, deliveryId: larkPkt.deliveryId })
    assert.equal(await call('inbox.pull', larkSub), null)

    const cliLog = readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).argv)

    return {
      adapters: (await call('status')).adapters.map((a) => a.mode),
      tgSent,
      dcSent,
      dcDeferred,
      larkCliReplyLogged: cliLog.some((a) => a[0] === 'im' && a[2] === 'reply'),
    }
  } finally {
    await larkCli.stop()
    srv.emit('world-stop')
    srv.close()
    srv.closeAllConnections()
    rmSync(dir, { recursive: true, force: true })
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = await runCrossHarnessSmoke()
  console.log(JSON.stringify(result, null, 2))
}
