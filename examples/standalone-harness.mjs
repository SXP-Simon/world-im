#!/usr/bin/env node
// Standalone cross-harness demo for `world-im`.
// Demonstrates how ANY external Harness or plain script drives `world-im`
// completely independently of Penguin, with ZERO external dependencies:
//   1. Ephemeral standalone HTTP runtime (`127.0.0.1`, port `0`, random token)
//   2. Platform manifest & resource discovery (`ls`) + compatibility check
//   3. Non-Penguin consumer subscription (`subscriptions.create`)
//   4. Zero-side-effect routing dry-run (`explainRouting`)
//   5. Inbound event pull (`inbox.pull`), guarded `sendChecked` reply
//      (happy-path `delivered` + target-drift `blocked_target_changed`),
//      manifest-backed extension call (`reaction.add`), and `inbox.ack`
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import {
  checkCompatibility,
  declaredActions,
  discordReceiver,
  explainRouting,
  getManifest,
  listManifests,
  protocol,
  sendChecked,
} from '../src/runtime.mjs'

// A plain, non-Penguin consumer manifest declared by an external script/harness.
const STANDALONE_CONSUMER_MANIFEST = Object.freeze({
  consumer: 'plain-script-harness',
  supportsInteractions: true,
  supportsParts: true,
  accepts: [
    {
      kind: 'group',
      segments: ['thread', '*'],
      eventType: 'message.created',
      versions: [2],
      fields: ['text', 'mentioned', 'sender', 'media', 'parts'],
    },
    {
      kind: 'group',
      segments: ['thread', '*'],
      eventType: 'interaction.created',
      versions: [2],
      fields: ['interactionId', 'action', 'value', 'sender', 'targetMessageId'],
    },
  ],
})

const CONSUMER = 'plain-script-harness'
const SUBSCRIPTION = 'ops-mention'
const SCOPE_ON = 'dc1/ops/thread/release'
const APP_ID = '900000000000000101'
const GUILD_ID = '800000000000000101'
const CHANNEL_ID = '600000000000000101'
const THREAD_ID = '600000000000000142'
const BOT_SELF_ID = '700000000000000101'

/**
 * Runs the complete standalone `world-im` harness workflow end-to-end against
 * an ephemeral loopback HTTP server and returns a structured JSON-safe summary.
 */
export async function runStandaloneHarnessDemo() {
  // (a) Start an ephemeral standalone world-im HTTP runtime (127.0.0.1:0, random token)
  const token = randomBytes(24).toString('hex')
  const sentReplies = []
  const recordedReactions = []

  const receiver = discordReceiver(token, {
    applicationId: APP_ID,
    guildId: GUILD_ID,
    alias: 'dc1',
    messageContentIntent: true,
    channels: [
      {
        name: 'ops',
        channelId: CHANNEL_ID,
        threadId: THREAD_ID,
        thread: 'release',
        receive: 'all',
        recent: 16,
        reply: { subscription: SUBSCRIPTION, consumer: CONSUMER },
        reactions: {
          choices: ['OK', 'THUMBSUP'],
          subscription: SUBSCRIPTION,
          consumer: CONSUMER,
        },
      },
    ],
  })

  const srv = receiver.server
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const port = srv.address().port
  const baseUrl = `http://127.0.0.1:${port}/v1`

  const callHttp = async (action, params = {}) => {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action, params }),
    })
    const body = await response.json()
    if (!response.ok || body.error) {
      throw new Error(body.error || `http_${response.status}`)
    }
    return body.data
  }

  try {
    // Bring the standalone receiver online with local transport callbacks
    receiver.state('ready', {
      selfId: BOT_SELF_ID,
      send: async (payload) => {
        sentReplies.push(payload)
        return { messageId: `reply_${sentReplies.length}` }
      },
      addReaction: async (channelId, messageId, reaction) => {
        recordedReactions.push({ channelId, messageId, reaction })
      },
    })

    const proto = await callHttp('protocol', {
      major: protocol.major,
      required: ['scopes', 'discord.receiver', 'message.chain'],
    })
    assert.equal(proto.major, protocol.major)

    const status = await callHttp('status')
    assert.equal(status.connection, 'ready')

    // (b) Discover platform manifests & resources (`ls`) and check compatibility
    const allManifests = listManifests()
    const discordManifest = getManifest('discord')
    const boardManifest = getManifest('board')
    assert.ok(allManifests.length >= 6, 'expected at least 6 built-in manifests')
    assert.ok(discordManifest, 'discord manifest must exist')
    assert.ok(boardManifest, 'board manifest must exist')

    const rootScopes = await callHttp('ls')
    const scopeRow = await callHttp('ls', { on: SCOPE_ON })
    assert.equal(scopeRow.on, SCOPE_ON)
    assert.equal(scopeRow.manifest.platform, 'discord')
    assert.ok(declaredActions(discordManifest).includes('reaction.add'))

    const compatOk = checkCompatibility(
      discordManifest,
      STANDALONE_CONSUMER_MANIFEST,
      {
        kind: 'group',
        segments: ['thread', 'release'],
        eventType: 'message.created',
        version: 2,
        match: 'mention',
        fields: ['text', 'mentioned', 'sender', 'parts'],
        actions: ['reply', 'reaction.add'],
      },
    )
    assert.equal(compatOk.status, 'compatible')

    const compatBoardRejected = checkCompatibility(
      boardManifest,
      STANDALONE_CONSUMER_MANIFEST,
      {
        kind: 'board',
        eventType: 'message.created',
        version: 2,
      },
    )
    assert.equal(compatBoardRejected.status, 'incompatible')

    // (c) Create a subscription for a non-Penguin consumer
    const subSpec = {
      subscription: SUBSCRIPTION,
      consumer: CONSUMER,
      on: SCOPE_ON,
      match: 'mention',
    }
    const createdSub = await callHttp('subscriptions.create', subSpec)
    assert.equal(createdSub.subscription, SUBSCRIPTION)
    assert.equal(createdSub.consumer, CONSUMER)

    // (d) Run zero-side-effect `explainRouting` on ordinary + mention messages
    const bindings = [
      {
        bindingName: SUBSCRIPTION,
        sessionId: 'standalone-worker-1',
        scope: SCOPE_ON,
        scopeKey: scopeRow.key,
        match: 'mention',
        consumerManifest: STANDALONE_CONSUMER_MANIFEST,
      },
    ]

    const ordinaryExplain = explainRouting({
      platformManifest: discordManifest,
      consumerManifest: STANDALONE_CONSUMER_MANIFEST,
      scope: {
        on: SCOPE_ON,
        key: scopeRow.key,
        kind: 'group',
        segments: ['thread', 'release'],
        receive: 'all',
        actions: ['reply', 'reaction.add'],
      },
      event: {
        type: 'message.created',
        version: 2,
        channel: scopeRow.channel,
        messageId: 'dry-ordinary-1',
        sender: 'alice',
        self: false,
        mentioned: false,
        text: '普通群聊同步：构建已排队',
      },
      bindings,
      permissions: { proactive: 'denied' },
    })

    const mentionExplain = explainRouting({
      platformManifest: discordManifest,
      consumerManifest: STANDALONE_CONSUMER_MANIFEST,
      scope: {
        on: SCOPE_ON,
        key: scopeRow.key,
        kind: 'group',
        segments: ['thread', 'release'],
        receive: 'all',
        actions: ['reply', 'reaction.add'],
      },
      event: {
        type: 'message.created',
        version: 2,
        channel: scopeRow.channel,
        messageId: 'dry-mention-1',
        sender: 'alice',
        self: false,
        mentioned: true,
        text: '请核对发布窗口并回执',
        parts: [
          { type: 'mention', target: 'bot' },
          { type: 'text', text: '请核对发布窗口并回执' },
        ],
      },
      bindings,
      permissions: { proactive: 'denied' },
    })

    assert.equal(ordinaryExplain.sideEffects, false)
    assert.equal(ordinaryExplain.matches[0].decision, 'skipped')
    assert.equal(ordinaryExplain.matches[0].code, 'not_mentioned')
    assert.equal(
      ordinaryExplain.actions.find((a) => a.name === 'reply')?.available,
      false,
    )

    assert.equal(mentionExplain.sideEffects, false)
    assert.equal(mentionExplain.matches[0].decision, 'matched')
    assert.equal(mentionExplain.matches[0].code, 'matched')
    assert.equal(
      mentionExplain.actions.find((a) => a.name === 'reply')?.available,
      true,
    )
    assert.equal(
      mentionExplain.actions.find((a) => a.name === 'reaction.add')?.available,
      true,
    )

    // Confirm zero side effects: inbox must still be empty after `explainRouting`
    const beforeInject = await callHttp('inbox.pull', {
      subscription: SUBSCRIPTION,
      consumer: CONSUMER,
    })
    assert.equal(beforeInject, null)

    // (e) Inject inbound event, pull, verify payload & origin, guarded sendChecked,
    //     invoke manifest-backed extension (`reaction.add`), and ack
    receiver.accept({
      t: 'MESSAGE_CREATE',
      d: {
        id: '990000000000000501',
        guild_id: GUILD_ID,
        channel_id: THREAD_ID,
        channel: { parent_id: CHANNEL_ID },
        author: { id: '300000000000000001', bot: false },
        content: `<@${BOT_SELF_ID}> 发布前检查通过了吗？`,
        mentions: [{ id: BOT_SELF_ID }],
        parts: [
          { type: 'mention', target: 'bot' },
          { type: 'text', text: '发布前检查通过了吗？' },
        ],
      },
    })

    const packet = await callHttp('inbox.pull', {
      subscription: SUBSCRIPTION,
      consumer: CONSUMER,
    })
    assert.ok(packet, 'expected queued mention packet in inbox')
    assert.equal(packet.subscription, SUBSCRIPTION)
    assert.equal(packet.consumer, CONSUMER)
    assert.equal(packet.event.key, scopeRow.key)
    assert.equal(packet.event.mentioned, true)
    assert.equal(packet.event.text, '发布前检查通过了吗？')
    assert.equal(packet.event.parts.length, 2)

    // Verify event-scoped origin capabilities via HTTP `ls`
    const originCaps = await callHttp('ls', {
      on: SCOPE_ON,
      eventId: packet.event.eventId,
    })
    assert.equal(originCaps.on, SCOPE_ON)
    assert.equal(originCaps.eventId, packet.event.eventId)
    assert.ok(originCaps.actions.includes('reply'))
    assert.ok(originCaps.actions.includes('reaction.add'))

    // Guarded `sendChecked` — happy path (allows displayName-only rename)
    const accountFingerprint = scopeRow.channel.bot
    const expectedTarget = {
      expectedAccountFingerprint: accountFingerprint,
      expectedScopeKey: scopeRow.key,
      expectedDisplayName: 'ops / release',
      replyExpiresAtMs: Date.now() + 60_000,
    }
    const deliveredOutcome = await sendChecked(
      expectedTarget,
      {
        accountFingerprint,
        scopeKey: scopeRow.key,
        displayName: 'ops / release-v2',
      },
      async () =>
        callHttp('reply', {
          subscription: SUBSCRIPTION,
          consumer: CONSUMER,
          deliveryId: packet.deliveryId,
          eventId: packet.event.eventId,
          text: '检查已全部通过，可以开始灰度发布。',
        }),
    )
    assert.equal(deliveredOutcome.status, 'delivered')
    assert.equal(deliveredOutcome.ok, true)
    assert.equal(deliveredOutcome.called, true)
    assert.equal(sentReplies.length, 1)
    assert.equal(sentReplies[0].replyToMessageId, '990000000000000501')

    // Guarded `sendChecked` — target-drift protection (`blocked_target_changed`)
    let driftedSendCalled = false
    const driftOutcome = await sendChecked(
      expectedTarget,
      {
        accountFingerprint,
        scopeKey: '0'.repeat(64),
        displayName: 'other-group',
      },
      async () => {
        driftedSendCalled = true
        return { shouldNeverRun: true }
      },
    )
    assert.equal(driftOutcome.status, 'blocked_target_changed')
    assert.equal(driftOutcome.ok, false)
    assert.equal(driftOutcome.called, false)
    assert.equal(driftedSendCalled, false)

    // Manifest-backed extension action (`reaction.add`) via HTTP `/v1`
    const extResult = await callHttp('extensions.call', {
      name: 'reaction.add',
      on: SCOPE_ON,
      scopeId: scopeRow.key,
      eventId: packet.event.eventId,
      deliveryId: packet.deliveryId,
      subscription: SUBSCRIPTION,
      consumer: CONSUMER,
      value: 'OK',
    })
    assert.equal(extResult.applied, 'reaction.add')
    assert.equal(extResult.scopeId, scopeRow.key)
    assert.equal(extResult.eventId, packet.event.eventId)
    assert.equal(recordedReactions.length, 1)
    assert.equal(recordedReactions[0].reaction, 'OK')

    // Acknowledge delivery and verify inbox is drained
    await callHttp('inbox.ack', {
      subscription: SUBSCRIPTION,
      consumer: CONSUMER,
      deliveryId: packet.deliveryId,
    })
    const afterAck = await callHttp('inbox.pull', {
      subscription: SUBSCRIPTION,
      consumer: CONSUMER,
    })
    assert.equal(afterAck, null)

    return {
      serverStarted: true,
      port,
      protocolVersion: proto.major,
      manifestsDiscovered: allManifests.length,
      platforms: allManifests.map((m) => m.platform),
      discoveredScopes: rootScopes.map((s) => s.on),
      compatibility: {
        consumer: CONSUMER,
        discordThreadStatus: compatOk.status,
        boardResourceStatus: compatBoardRejected.status,
      },
      subscription: createdSub,
      explainVerified: true,
      explain: {
        sideEffectsFree:
          ordinaryExplain.sideEffects === false &&
          mentionExplain.sideEffects === false &&
          beforeInject === null,
        ordinaryDecision: ordinaryExplain.matches[0].decision,
        ordinaryCode: ordinaryExplain.matches[0].code,
        mentionDecision: mentionExplain.matches[0].decision,
        mentionCode: mentionExplain.matches[0].code,
      },
      pulledEventId: packet.event.eventId,
      pulledPayload: {
        text: packet.event.text,
        mentioned: packet.event.mentioned,
        partsCount: packet.event.parts.length,
        scopeKey: packet.event.key,
        originActions: originCaps.actions,
      },
      deliveredState: deliveredOutcome.status,
      driftBlockedState: driftOutcome.status,
      driftBlockedCode: driftOutcome.code,
      extensionAction: {
        applied: extResult.applied,
        value: 'OK',
        scopeId: extResult.scopeId,
        eventId: extResult.eventId,
        recordedCount: recordedReactions.length,
      },
      ackedEmpty: afterAck === null,
      penguinDependency: false,
    }
  } finally {
    // (f) Cleanly shut down the ephemeral HTTP runtime
    srv.emit('world-stop')
    srv.close()
    srv.closeAllConnections()
  }
}

export function formatStandaloneSummary(summary) {
  return [
    'world-im · 独立跨 Harness 运行示例（零 Penguin 依赖 / 零外部依赖）',
    `1. 本地 HTTP 运行时已启动：127.0.0.1:${summary.port}（协议 v${summary.protocolVersion}）`,
    `2. 已发现平台清单：${summary.manifestsDiscovered} 个（${summary.platforms.join(', ')}）`,
    `3. 兼容性校验：Discord 话题=${summary.compatibility.discordThreadStatus}，只读看板=${summary.compatibility.boardResourceStatus}`,
    `4. 已创建非 Penguin 订阅：consumer=${summary.subscription.consumer}，subscription=${summary.subscription.subscription}`,
    `5. 零副作用 explain：普通群消息=${summary.explain.ordinaryDecision}(${summary.explain.ordinaryCode})，@点名=${summary.explain.mentionDecision}(${summary.explain.mentionCode})`,
    `6. 入站拉取与护栏回复：eventId=${summary.pulledEventId.slice(0, 12)}…，正常投递=${summary.deliveredState}，目标漂移=${summary.driftBlockedState}`,
    `7. 清单扩展动作与确认：${summary.extensionAction.applied}(${summary.extensionAction.value}) 已执行，ack 后队列为空=${summary.ackedEmpty}`,
    `8. Penguin 依赖：${summary.penguinDependency ? '有' : '无 (false)'}`,
  ].join('\n')
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2)
  const asJson = args.includes('--json')
  const summary = await runStandaloneHarnessDemo()
  console.log(
    asJson ? JSON.stringify(summary, null, 2) : formatStandaloneSummary(summary),
  )
}
