import test from 'node:test'
import assert from 'node:assert/strict'
import {
  manifests,
  getManifest,
  listManifests,
  validateManifest,
  declaredActions,
  declaredMatchFilters,
  protocol,
  negotiate,
  qqReceiver,
  qqPeer,
  feishuReceiver,
  telegramReceiver,
  discordReceiver,
  cliAdapter,
  larkCliAdapter,
} from '../src/runtime.mjs'
import { Simulator } from '../src/simulator.mjs'

const TOKEN = 'a'.repeat(40)

test('all built-in platform manifests validate cleanly, are frozen, and board-readonly declares zero writes', () => {
  const all = listManifests()
  assert.deepEqual(
    all.map((m) => m.platform).sort(),
    ['board', 'discord', 'feishu', 'lark-cli', 'qq', 'telegram'],
  )
  for (const m of all) {
    assert.equal(validateManifest(m), m)
    assert.equal(Object.isFrozen(m), true)
    assert.equal(getManifest(m.platform), m)
  }
  assert.equal(getManifest('lark'), manifests['lark-cli'])
  assert.equal(getManifest('board-readonly'), manifests.board)
  assert.equal(getManifest('boardcli'), manifests.board)

  // Read-only board adapter must declare ZERO write actions
  assert.equal(manifests.board.readOnly, true)
  assert.deepEqual(manifests.board.requiredActions, [])
  assert.deepEqual(manifests.board.optionalActions, [])
  assert.deepEqual(manifests.board.platformSpecificActions, [])
  assert.deepEqual(declaredActions(manifests.board), [])

  // Read-only manifest declaring any write action must be rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.board,
        optionalActions: ['reply'],
      }),
    /readonly_manifest_cannot_declare_writes/,
  )
})

test('protocol preserves major=1, all 15 existing features, and appends all 5 Round 3 features', () => {
  assert.equal(protocol.major, 1)
  const legacyFeatures = [
    'scopes',
    'inbox.lease',
    'inbox.controls',
    'origin.reply',
    'accounts.autoSession',
    'qq.receiver',
    'qq.permissions',
    'qq.media',
    'feishu.receiver',
    'hub',
    'telegram.receiver',
    'discord.receiver',
    'cli.adapter',
    'interactions',
    'message.chain',
  ]
  const round3Features = [
    'manifests',
    'compatibility',
    'explain',
    'interaction.guard',
    'delivery.checked',
  ]
  for (const f of [...legacyFeatures, ...round3Features]) {
    assert.ok(protocol.features.includes(f), `missing feature: ${f}`)
  }
  assert.equal(
    negotiate({ major: 1, required: [...legacyFeatures, ...round3Features] }),
    protocol,
  )
})

function assertRowsConsistentWithManifest(rows, manifest) {
  const allowedFilters = new Set(declaredMatchFilters(manifest))
  const allowedActions = new Set(declaredActions(manifest))
  const observedFilters = new Set()
  const observedActions = new Set()
  const observedKinds = new Set()

  for (const row of rows) {
    assert.deepEqual(row.manifest, manifest)
    observedKinds.add(row.channel.kind)
    const resSpec = manifest.supportedResources.find(
      (r) => r.kind === row.channel.kind,
    )
    assert.ok(
      resSpec,
      `${manifest.adapter}: undeclared resource kind ${row.channel.kind}`,
    )
    const depth = row.channel.segments?.length ?? 0
    assert.ok(
      depth <= resSpec.maxDepth,
      `${manifest.adapter}: depth ${depth} exceeds maxDepth ${resSpec.maxDepth}`,
    )
    if (depth > 0 && resSpec.segmentKinds) {
      assert.ok(
        resSpec.segmentKinds.includes(row.channel.segments[0]),
        `${manifest.adapter}: undeclared segment kind ${row.channel.segments[0]}`,
      )
    }
    for (const evFilter of row.events) {
      assert.ok(
        allowedFilters.has(evFilter),
        `${manifest.adapter}: ls exposed undeclared event filter "${evFilter}"`,
      )
      observedFilters.add(evFilter)
    }
    for (const action of row.actions) {
      assert.ok(
        allowedActions.has(action),
        `${manifest.adapter}: ls exposed undeclared action "${action}"`,
      )
      observedActions.add(action)
    }
    for (const ext of row.extensions ?? []) {
      assert.ok(
        allowedActions.has(ext.name),
        `${manifest.adapter}: ls exposed undeclared extension "${ext.name}"`,
      )
      assert.ok(
        row.actions.includes(ext.name),
        `${manifest.adapter}: extension "${ext.name}" missing from row.actions`,
      )
    }
  }
  return { observedFilters, observedActions, observedKinds }
}

test('strict declaration-vs-implementation consistency across all 6 adapters (qq, feishu, telegram, discord, lark-cli, board-readonly)', async () => {
  // 1. QQ Receiver
  const qqHost = qqReceiver(TOKEN, {
    appId: 'app_qq_1',
    alias: 'qq1',
    channels: [
      {
        name: 'dm',
        kind: 'private',
        peer: qqPeer('app_qq_1', 'private', 'user_1'),
        reply: { subscription: 's_dm', consumer: 'c1' },
        media: { subscription: 's_dm', consumer: 'c1' },
        send: true,
        targetOpenid: 'user_1',
      },
      {
        name: 'team',
        kind: 'group',
        peer: qqPeer('app_qq_1', 'group', 'grp_1'),
        receive: 'all',
        reply: { subscription: 's_grp', consumer: 'c1' },
      },
    ],
  })
  qqHost.access({
    permissions: async () => ({ allow: true }),
    sendProactive: async () => {},
  })
  const qqRows = [
    qqHost.runtime.run('ls', { on: 'qq1/dm' }),
    qqHost.runtime.run('ls', { on: 'qq1/team' }),
  ]
  const qqObs = assertRowsConsistentWithManifest(qqRows, manifests.qq)
  assert.deepEqual([...qqObs.observedFilters].sort(), ['mention', 'message'])
  assert.deepEqual(
    [...qqObs.observedActions].sort(),
    ['media.read', 'reply', 'send'],
  )
  assert.deepEqual([...qqObs.observedKinds].sort(), ['group', 'private'])
  assert.equal(typeof qqHost.permission, 'function')

  // 2. Feishu Receiver
  const fsHost = feishuReceiver(TOKEN, {
    appId: 'cli_fs_1',
    tenantKey: 'tn_1',
    alias: 'fs1',
    channels: [
      {
        name: 'dm',
        kind: 'private',
        chatId: 'oc_dm',
        reply: { subscription: 's1', consumer: 'c1' },
      },
      {
        name: 'team',
        kind: 'group',
        chatId: 'oc_team',
        receive: 'all',
        send: true,
        reply: { subscription: 's2', consumer: 'c1' },
        reactions: {
          choices: ['THUMBSUP', 'DONE'],
          subscription: 's2',
          consumer: 'c1',
        },
      },
      {
        name: 'team',
        kind: 'group',
        chatId: 'oc_team',
        thread: 't42',
        threadId: 'omt_42',
        receive: 'all',
        history: true,
      },
    ],
  })
  const fsRows = [
    fsHost.runtime.run('ls', { on: 'fs1/dm' }),
    fsHost.runtime.run('ls', { on: 'fs1/team' }),
    fsHost.runtime.run('ls', { on: 'fs1/team/thread/t42' }),
  ]
  const fsObs = assertRowsConsistentWithManifest(fsRows, manifests.feishu)
  assert.deepEqual([...fsObs.observedFilters].sort(), ['mention', 'message'])
  assert.deepEqual(
    [...fsObs.observedActions].sort(),
    ['reaction.add', 'reply', 'send'],
  )
  assert.equal(fsRows[2].history?.enabled, true)

  // 3. Telegram Receiver
  const tgHost = telegramReceiver(TOKEN, {
    botId: '10001',
    alias: 'tg1',
    channels: [
      {
        name: 'alice',
        kind: 'private',
        chatId: '5001',
        reply: { subscription: 's1', consumer: 'c1' },
        send: true,
      },
      {
        name: 'alice',
        kind: 'private',
        chatId: '5001',
        topic: 'notes',
        topicId: '7',
        send: true,
      },
      {
        name: 'team',
        kind: 'group',
        chatId: '-100123456',
        topic: 'dev',
        topicId: '42',
        receive: 'all',
        reply: { subscription: 's2', consumer: 'c1' },
      },
    ],
  })
  const tgRows = [
    tgHost.runtime.run('ls', { on: 'tg1/alice' }),
    tgHost.runtime.run('ls', { on: 'tg1/alice/topic/notes' }),
    tgHost.runtime.run('ls', { on: 'tg1/team/topic/dev' }),
  ]
  const tgObs = assertRowsConsistentWithManifest(tgRows, manifests.telegram)
  assert.deepEqual([...tgObs.observedFilters].sort(), ['mention', 'message'])
  assert.deepEqual([...tgObs.observedActions].sort(), ['reply', 'send'])

  // 4. Discord Receiver
  const dcHost = discordReceiver(TOKEN, {
    applicationId: '900001',
    guildId: '800001',
    alias: 'dc1',
    messageContentIntent: true,
    channels: [
      {
        name: 'dm',
        kind: 'private',
        channelId: '700001',
        reply: { subscription: 's1', consumer: 'c1' },
      },
      {
        name: 'general',
        kind: 'group',
        channelId: '700002',
        receive: 'all',
        interactions: true,
        send: true,
        history: true,
        reply: { subscription: 's2', consumer: 'c1' },
        reactions: {
          choices: ['thumbsup'],
          subscription: 's2',
          consumer: 'c1',
        },
      },
      {
        name: 'general',
        kind: 'group',
        channelId: '700002',
        thread: 't42',
        threadId: '700042',
        receive: 'all',
        interactions: true,
      },
    ],
  })
  const dcRows = [
    dcHost.runtime.run('ls', { on: 'dc1/dm' }),
    dcHost.runtime.run('ls', { on: 'dc1/general' }),
    dcHost.runtime.run('ls', { on: 'dc1/general/thread/t42' }),
  ]
  const dcObs = assertRowsConsistentWithManifest(dcRows, manifests.discord)
  assert.deepEqual(
    [...dcObs.observedFilters].sort(),
    ['interaction', 'mention', 'message'],
  )
  assert.deepEqual(
    [...dcObs.observedActions].sort(),
    ['reaction.add', 'reply', 'send'],
  )
  assert.equal(dcRows[1].history?.enabled, true)
  assert.equal(dcRows[1].capabilities.interactionAckWindowMs, 3000)

  // 5. lark-cli Adapter
  const larkHost = larkCliAdapter(TOKEN, {
    appId: 'cli_lark_1',
    tenantKey: 'tn_lark_1',
    selfOpenId: 'ou_bot_1',
    alias: 'lark1',
    channels: [
      {
        name: 'dm',
        kind: 'private',
        chatId: 'oc_dm_1',
        reply: { subscription: 's1', consumer: 'c1' },
      },
      {
        name: 'team',
        kind: 'group',
        chatId: 'oc_team_1',
        receive: 'all',
        interactions: true,
        send: true,
        history: true,
        reply: { subscription: 's2', consumer: 'c1' },
        reactions: {
          choices: ['THUMBSUP'],
          subscription: 's2',
          consumer: 'c1',
        },
      },
      {
        name: 'team',
        kind: 'group',
        chatId: 'oc_team_1',
        thread: 't42',
        threadId: 'omt_42',
        receive: 'all',
        interactions: true,
      },
    ],
  })
  const larkRows = [
    larkHost.call('ls', { on: 'lark1/dm' }),
    larkHost.call('ls', { on: 'lark1/team' }),
    larkHost.call('ls', { on: 'lark1/team/thread/t42' }),
  ]
  const larkObs = assertRowsConsistentWithManifest(
    larkRows,
    manifests['lark-cli'],
  )
  assert.deepEqual(
    [...larkObs.observedFilters].sort(),
    ['interaction', 'mention', 'message'],
  )
  assert.deepEqual(
    [...larkObs.observedActions].sort(),
    ['reaction.add', 'reply', 'send'],
  )
  assert.equal(larkRows[1].history?.enabled, true)

  // 6. Read-Only Board Sample Adapter (zero write actions!)
  const boardHost = cliAdapter(TOKEN, {
    platform: 'board',
    botId: 'board_ro_1',
    alias: 'board1',
    command: 'board-cli',
    channels: [
      {
        name: 'sprint',
        kind: 'board',
        peerId: 'board_sprint_42',
        receive: 'all',
      },
    ],
  })
  const boardRow = boardHost.call('ls', { on: 'board1/sprint' })
  const boardObs = assertRowsConsistentWithManifest([boardRow], manifests.board)
  assert.deepEqual([...boardObs.observedFilters], ['message'])
  assert.deepEqual([...boardObs.observedActions], [])
  assert.deepEqual(boardRow.actions, [])
  assert.deepEqual(boardRow.output, {})
  assert.equal(boardRow.manifest.readOnly, true)
  // Attempting any write (send or reply) on the read-only board adapter fails closed
  boardHost.state('ready')
  await assert.rejects(
    async () =>
      boardHost.call('send', {
        on: 'board1/sprint',
        scopeId: boardRow.key,
        text: 'hello',
        idempotencyKey: 'f'.repeat(64),
      }),
    /send_not_enabled/,
  )
  await assert.rejects(
    async () =>
      boardHost.call('reply', {
        subscription: 's1',
        consumer: 'c1',
        deliveryId: 'd'.repeat(64),
        eventId: 'e'.repeat(64),
        text: 'hello',
      }),
    /read_only/,
  )
})

test('Simulator ls surfaces manifest cleanly for known platforms without altering legacy fields', () => {
  const sim = new Simulator()
  const dcRow = sim.run('ls', { on: 'dc1/team' })
  assert.deepEqual(dcRow.manifest, manifests.discord)
  assert.equal(dcRow.dryRunOnly, true)
  const tgRow = sim.run('ls', { on: 'tg1/team/topic/42' })
  assert.deepEqual(tgRow.manifest, manifests.telegram)
  const wxRow = sim.run('ls', { on: 'weixin1' })
  assert.equal(wxRow.manifest, undefined)
})
