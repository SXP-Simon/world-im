import test from 'node:test'
import assert from 'node:assert/strict'
import {
  manifests,
  listManifests,
  validateManifest,
  getSetupGuide,
  getCapabilityCatalog,
  getPromptExamples,
  declaredActions,
  protocol,
  negotiate,
  DIAGNOSTIC_STAGES,
  STAGE_LABELS,
  redactSecrets,
  buildDiagnostic,
  diagnoseBotSetup,
} from '../src/runtime.mjs'

const HAS_CHINESE = /[\u4e00-\u9fff]/

test('every built-in manifest carries a complete, frozen, plain-Chinese setupGuide and getSetupGuide resolves aliases', () => {
  const all = listManifests()
  assert.equal(all.length, 6)

  for (const m of all) {
    assert.equal(validateManifest(m), m)
    const guide = m.setupGuide
    assert.ok(guide, `${m.platform} missing setupGuide`)
    assert.equal(Object.isFrozen(guide), true)
    assert.equal(getSetupGuide(m.platform), guide)

    assert.match(guide.displayName, HAS_CHINESE)
    assert.match(guide.tagline, HAS_CHINESE)
    assert.match(guide.friendlyHint, HAS_CHINESE)
    assert.equal(typeof guide.helpUrl, 'string')
    assert.ok(guide.helpUrl.startsWith('https://'))
    assert.match(guide.helpLabel, HAS_CHINESE)
    assert.equal(typeof guide.supportsQrScan, 'boolean')

    assert.equal(guide.quickstartSteps.length, 3, `${m.platform} should have 3 quickstart steps`)
    for (const step of guide.quickstartSteps) {
      assert.match(step, HAS_CHINESE)
    }

    assert.ok(guide.fields.length >= 1, `${m.platform} should declare at least one field`)
    for (const field of guide.fields) {
      assert.ok(field.key.trim().length > 0)
      assert.match(field.label, HAS_CHINESE)
      assert.ok(field.placeholder.trim().length > 0)
      assert.match(field.hint, HAS_CHINESE)
      assert.equal(typeof field.required, 'boolean')
      assert.equal(typeof field.secret, 'boolean')
    }

    assert.ok(guide.checklist.length >= 2)
    for (const item of guide.checklist) {
      assert.ok(item.id.trim().length > 0)
      assert.match(item.title, HAS_CHINESE)
      assert.match(item.detail, HAS_CHINESE)
    }

    assert.ok(guide.troubleshooting.length >= 2)
    for (const item of guide.troubleshooting) {
      assert.match(item.symptom, HAS_CHINESE)
      assert.match(item.cause, HAS_CHINESE)
      assert.match(item.fix, HAS_CHINESE)
    }

    assert.ok(guide.capabilitiesSummary.length >= 2)
    for (const cap of guide.capabilitiesSummary) {
      assert.match(cap, HAS_CHINESE)
    }
  }

  // QQ explicitly supports QR scan; others default to false
  assert.equal(getSetupGuide('qq').supportsQrScan, true)
  assert.equal(getSetupGuide('QQ'), manifests.qq.setupGuide)
  assert.equal(getSetupGuide('lark'), manifests['lark-cli'].setupGuide)
  assert.equal(getSetupGuide('board-readonly'), manifests.board.setupGuide)
  assert.equal(getSetupGuide('boardcli'), manifests.board.setupGuide)
  assert.equal(getSetupGuide('feishu', 'cli:lark'), manifests['lark-cli'].setupGuide)
  assert.equal(getSetupGuide('unknown-platform'), undefined)
})

test('validateManifest validates setupGuide strictly when present and stays backward compatible when omitted', () => {
  const { setupGuide: _omitted, ...legacyManifest } = manifests.qq
  assert.equal(validateManifest(legacyManifest), legacyManifest)

  // Empty displayName rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.qq,
        setupGuide: { ...manifests.qq.setupGuide, displayName: '   ' },
      }),
    /invalid_manifest_setup_guide_display_name/,
  )

  // Invalid field descriptor rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.qq,
        setupGuide: {
          ...manifests.qq.setupGuide,
          fields: [{ key: 'appId', label: 'AppID', placeholder: '', hint: 'h', required: true }],
        },
      }),
    /invalid_manifest_setup_guide_field/,
  )

  // Non-boolean secret flag rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.qq,
        setupGuide: {
          ...manifests.qq.setupGuide,
          fields: [
            {
              key: 'appSecret',
              label: '密钥',
              placeholder: '粘贴',
              hint: '提示',
              required: true,
              secret: 'yes',
            },
          ],
        },
      }),
    /invalid_manifest_setup_guide_field/,
  )

  // Empty troubleshooting list rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.qq,
        setupGuide: { ...manifests.qq.setupGuide, troubleshooting: [] },
      }),
    /invalid_manifest_setup_guide_troubleshooting/,
  )

  // Troubleshooting item missing fix rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.qq,
        setupGuide: {
          ...manifests.qq.setupGuide,
          troubleshooting: [{ symptom: '无响应', cause: '未开启事件', fix: '' }],
        },
      }),
    /invalid_manifest_setup_guide_troubleshooting_item/,
  )

  // Backward compatibility: setupGuide without capabilityCatalog / promptExamples still passes
  const {
    capabilityCatalog: _catOmitted,
    promptExamples: _exOmitted,
    ...legacyGuide
  } = manifests.qq.setupGuide
  assert.equal(
    validateManifest({ ...manifests.qq, setupGuide: legacyGuide }).platform,
    'qq',
  )

  // Missing declared action in capabilityCatalog rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.qq,
        setupGuide: {
          ...manifests.qq.setupGuide,
          capabilityCatalog: manifests.qq.setupGuide.capabilityCatalog.filter(
            (item) => item.key !== 'qq.group.state',
          ),
        },
      }),
    /missing_manifest_capability_catalog_action/,
  )

  // Missing optional action in capabilityCatalog rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.feishu,
        setupGuide: {
          ...manifests.feishu.setupGuide,
          capabilityCatalog: manifests.feishu.setupGuide.capabilityCatalog.filter(
            (item) => item.key !== 'history',
          ),
        },
      }),
    /missing_manifest_capability_catalog_action/,
  )

  // Invalid capabilityCatalog category rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.telegram,
        setupGuide: {
          ...manifests.telegram.setupGuide,
          capabilityCatalog: [
            ...manifests.telegram.setupGuide.capabilityCatalog.slice(0, -1),
            {
              key: 'local_history',
              label: '本机记录',
              category: 'invalid-cat',
              description: '说明',
            },
          ],
        },
      }),
    /invalid_manifest_setup_guide_capability_catalog_item/,
  )

  // Empty unlockSteps array rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.board,
        setupGuide: {
          ...manifests.board.setupGuide,
          capabilityCatalog: [
            {
              key: 'receive',
              label: '观察看板',
              category: 'core',
              description: '只读观察',
              unlockSteps: [],
            },
          ],
        },
      }),
    /invalid_manifest_setup_guide_capability_catalog_item/,
  )

  // Duplicate capability key rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.board,
        setupGuide: {
          ...manifests.board.setupGuide,
          capabilityCatalog: [
            manifests.board.setupGuide.capabilityCatalog[0],
            manifests.board.setupGuide.capabilityCatalog[0],
          ],
        },
      }),
    /invalid_manifest_setup_guide_capability_catalog_item/,
  )

  // Invalid promptExamples category rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.qq,
        setupGuide: {
          ...manifests.qq.setupGuide,
          promptExamples: [
            {
              id: 'bad-1',
              title: '标题',
              subtitle: '副标题',
              prompt: '提示词',
              category: 'unknown-category',
            },
          ],
        },
      }),
    /invalid_manifest_setup_guide_prompt_example_item/,
  )

  // Duplicate promptExamples id rejected
  assert.throws(
    () =>
      validateManifest({
        ...manifests.qq,
        setupGuide: {
          ...manifests.qq.setupGuide,
          promptExamples: [
            manifests.qq.setupGuide.promptExamples[0],
            manifests.qq.setupGuide.promptExamples[0],
          ],
        },
      }),
    /invalid_manifest_setup_guide_prompt_example_item/,
  )
})

test('all 6 manifests expose complete capabilityCatalog covering 100% of declared actions and valid promptExamples', () => {
  const VALID_CAP_CATEGORIES = new Set(['core', 'optional', 'platform'])
  const VALID_PROMPT_CATEGORIES = new Set([
    'history',
    'reopen',
    'share',
    'capabilities',
    'send',
  ])

  const all = listManifests()
  assert.equal(all.length, 6)

  for (const m of all) {
    const catalog = getCapabilityCatalog(m.platform)
    const examples = getPromptExamples(m.platform)

    assert.equal(catalog, m.setupGuide.capabilityCatalog)
    assert.equal(examples, m.setupGuide.promptExamples)
    assert.equal(Object.isFrozen(catalog), true)
    assert.equal(Object.isFrozen(examples), true)

    const catalogKeys = new Set()
    for (const item of catalog) {
      assert.equal(Object.isFrozen(item), true)
      assert.ok(item.key.trim().length > 0)
      assert.equal(catalogKeys.has(item.key), false, `${m.platform} duplicate key ${item.key}`)
      catalogKeys.add(item.key)
      assert.match(item.label, HAS_CHINESE, `${m.platform}.${item.key} label needs Chinese`)
      assert.ok(
        VALID_CAP_CATEGORIES.has(item.category),
        `${m.platform}.${item.key} invalid category ${item.category}`,
      )
      assert.match(
        item.description,
        HAS_CHINESE,
        `${m.platform}.${item.key} description needs Chinese`,
      )
      if (item.unlockSteps !== undefined) {
        assert.ok(Array.isArray(item.unlockSteps) && item.unlockSteps.length > 0)
        for (const step of item.unlockSteps) {
          assert.match(step, HAS_CHINESE)
        }
      }
    }

    // Complete picture: receive + local_history + 100% of declared actions
    assert.ok(catalogKeys.has('receive'), `${m.platform} missing receive in capabilityCatalog`)
    assert.ok(
      catalogKeys.has('local_history'),
      `${m.platform} missing local_history in capabilityCatalog`,
    )
    for (const action of declaredActions(m)) {
      assert.ok(
        catalogKeys.has(action),
        `${m.platform} missing declared action ${action} in capabilityCatalog`,
      )
      const entry = catalog.find((item) => item.key === action)
      assert.ok(
        Array.isArray(entry.unlockSteps) && entry.unlockSteps.length > 0,
        `${m.platform}.${action} should provide concrete unlockSteps`,
      )
    }

    // 4-5 promptExamples with valid categories and plain-Chinese copy
    assert.ok(
      examples.length >= 4 && examples.length <= 5,
      `${m.platform} should have 4-5 promptExamples, got ${examples.length}`,
    )
    const seenIds = new Set()
    for (const ex of examples) {
      assert.equal(Object.isFrozen(ex), true)
      assert.ok(ex.id.trim().length > 0)
      assert.equal(seenIds.has(ex.id), false, `${m.platform} duplicate example id ${ex.id}`)
      seenIds.add(ex.id)
      assert.match(ex.title, HAS_CHINESE)
      assert.match(ex.subtitle, HAS_CHINESE)
      assert.match(ex.prompt, HAS_CHINESE)
      assert.ok(
        VALID_PROMPT_CATEGORIES.has(ex.category),
        `${m.platform}.${ex.id} invalid category ${ex.category}`,
      )
    }
  }

  // Board stays strictly read-only in its prompt examples (no send prompts)
  assert.equal(
    getPromptExamples('board').some((ex) => ex.category === 'send'),
    false,
  )

  // Aliases and mode resolution for getCapabilityCatalog & getPromptExamples
  assert.equal(getCapabilityCatalog('QQ'), manifests.qq.setupGuide.capabilityCatalog)
  assert.equal(getCapabilityCatalog('lark'), manifests['lark-cli'].setupGuide.capabilityCatalog)
  assert.equal(
    getCapabilityCatalog('feishu', 'cli:lark'),
    manifests['lark-cli'].setupGuide.capabilityCatalog,
  )
  assert.equal(
    getCapabilityCatalog('board-readonly'),
    manifests.board.setupGuide.capabilityCatalog,
  )
  assert.equal(getCapabilityCatalog('boardcli'), manifests.board.setupGuide.capabilityCatalog)
  assert.equal(getCapabilityCatalog('unknown-platform'), undefined)

  assert.equal(getPromptExamples('QQ'), manifests.qq.setupGuide.promptExamples)
  assert.equal(getPromptExamples('lark'), manifests['lark-cli'].setupGuide.promptExamples)
  assert.equal(
    getPromptExamples('feishu', 'cli:lark'),
    manifests['lark-cli'].setupGuide.promptExamples,
  )
  assert.equal(
    getPromptExamples('board-readonly'),
    manifests.board.setupGuide.promptExamples,
  )
  assert.equal(getPromptExamples('boardcli'), manifests.board.setupGuide.promptExamples)
  assert.equal(getPromptExamples('unknown-platform'), undefined)
})

test('protocol preserves major=1, reaches at least 24 features, and advertises capability.catalog and prompt.examples', () => {
  assert.equal(protocol.major, 1)
  assert.ok(
    protocol.features.length >= 24,
    `expected at least 24 protocol features, got ${protocol.features.length}`,
  )
  assert.ok(protocol.features.includes('setup.guide'))
  assert.ok(protocol.features.includes('diagnostics'))
  assert.ok(protocol.features.includes('capability.catalog'))
  assert.ok(protocol.features.includes('prompt.examples'))
  assert.equal(
    negotiate({
      major: 1,
      required: [
        'manifests',
        'delivery.checked',
        'setup.guide',
        'diagnostics',
        'capability.catalog',
        'prompt.examples',
      ],
    }),
    protocol,
  )
})

test('DIAGNOSTIC_STAGES and STAGE_LABELS match contract and are frozen', () => {
  assert.equal(Object.isFrozen(DIAGNOSTIC_STAGES), true)
  assert.equal(Object.isFrozen(STAGE_LABELS), true)
  assert.deepEqual(DIAGNOSTIC_STAGES, [
    'credential.verify',
    'permission.check',
    'connection.start',
    'message.receive',
    'message.send',
  ])
  assert.deepEqual(STAGE_LABELS, {
    'credential.verify': '验证机器人密钥',
    'permission.check': '检查平台权限',
    'connection.start': '连接平台服务',
    'message.receive': '接收群聊/私聊消息',
    'message.send': '发送回复消息',
  })
})

test('diagnoseBotSetup reports healthy across all 6 platforms when credentials and receiver are ready', () => {
  const fixedNow = '2026-12-18T12:00:00.000Z'
  const cases = [
    {
      platform: 'qq',
      botId: '102030405',
      credentials: { appId: '102030405', appSecret: 'FakeQQSecret1234567890abcd' },
    },
    {
      platform: 'feishu',
      botId: 'cli_a1b2c3d4e5f6',
      credentials: { appId: 'cli_a1b2c3d4e5f6', appSecret: 'FakeFeishuSecret1234567890xy' },
    },
    {
      platform: 'telegram',
      botId: 'tg_helper',
      credentials: { botToken: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw' },
    },
    {
      platform: 'discord',
      botId: 'dc_helper',
      credentials: {
        appId: '1123456789012345678',
        botToken: 'MTEyMzQ1Njc4OTAxMjM0NTY3OA.GhIjKl.mNoPqRsTuVwXyZ0123456789abcdef',
      },
    },
    {
      platform: 'lark-cli',
      botId: 'cli_lark98765432',
      credentials: { appId: 'cli_lark98765432', appSecret: 'FakeLarkCliSecret9876543210zz' },
    },
    {
      platform: 'board',
      botId: 'board_sprint_42',
      credentials: { boardId: 'board_sprint_42' },
    },
  ]

  for (const c of cases) {
    const diag = diagnoseBotSetup({
      ...c,
      receiverReady: true,
      checklistCompleted: true,
      now: fixedNow,
    })
    assert.equal(diag.ok, true, `${c.platform} should be ok`)
    assert.equal(diag.status, 'healthy', `${c.platform} should be healthy`)
    assert.equal(diag.platform, c.platform)
    assert.equal(diag.checkedAt, fixedNow)
    assert.match(diag.referenceId, /^diag-[a-f0-9]{8}$/)
    assert.equal(diag.steps.length, 5)
    assert.deepEqual(
      diag.steps.map((s) => s.stage),
      DIAGNOSTIC_STAGES,
    )
    assert.ok(diag.steps.every((s) => s.status === 'passed'))
    assert.match(diag.statusLabel, HAS_CHINESE)
    assert.match(diag.copyText, HAS_CHINESE)
  }

  // Saved credentials (hasCredentials=true without inline credentials) also succeeds
  const savedDiag = diagnoseBotSetup({
    platform: 'qq',
    botId: 'qq-main',
    hasCredentials: true,
    receiverReady: true,
    now: fixedNow,
  })
  assert.equal(savedDiag.ok, true)
  assert.equal(savedDiag.status, 'healthy')
  assert.ok(savedDiag.steps.every((s) => s.status === 'passed'))
})

test('diagnoseBotSetup flags missing credentials and malformed appId/token with skipped downstream stages', () => {
  const missing = diagnoseBotSetup({
    platform: 'qq',
    botId: '102030405',
    hasCredentials: false,
    receiverReady: false,
  })
  assert.equal(missing.ok, false)
  assert.equal(missing.status, 'error')
  assert.equal(missing.stage, 'credential.verify')
  assert.equal(missing.stageLabel, '验证机器人密钥')
  assert.ok(missing.fixHint)
  assert.equal(missing.steps[0].status, 'failed')
  assert.deepEqual(
    missing.steps.slice(1).map((s) => s.status),
    ['skipped', 'skipped', 'skipped', 'skipped'],
  )

  const badQqAppId = diagnoseBotSetup({
    platform: 'qq',
    botId: 'not-numeric-id',
    credentials: { appId: 'not-numeric-id', appSecret: 'ValidLookingSecret1234567890' },
  })
  assert.equal(badQqAppId.ok, false)
  assert.equal(badQqAppId.status, 'error')
  assert.equal(badQqAppId.stage, 'credential.verify')
  assert.match(badQqAppId.summary, /AppID/)

  const badFeishuAppId = diagnoseBotSetup({
    platform: 'feishu',
    botId: 'wrong_prefix_12345',
    credentials: { appId: 'wrong_prefix_12345', appSecret: 'ValidFeishuSecret1234567890' },
  })
  assert.equal(badFeishuAppId.ok, false)
  assert.equal(badFeishuAppId.status, 'error')
  assert.match(badFeishuAppId.summary, /cli_/)

  const badTgToken = diagnoseBotSetup({
    platform: 'telegram',
    botId: 'tg1',
    credentials: { botToken: 'malformed-telegram-token' },
  })
  assert.equal(badTgToken.ok, false)
  assert.equal(badTgToken.status, 'error')
  assert.equal(badTgToken.stage, 'credential.verify')

  const badDiscordToken = diagnoseBotSetup({
    platform: 'discord',
    botId: 'dc1',
    credentials: { botToken: 'too-short' },
  })
  assert.equal(badDiscordToken.ok, false)
  assert.equal(badDiscordToken.status, 'error')
  assert.equal(badDiscordToken.stage, 'credential.verify')
})

test('diagnoseBotSetup surfaces unverified permissions warning and pre-start connection warning', () => {
  const unverifiedPerms = diagnoseBotSetup({
    platform: 'feishu',
    botId: 'cli_a1b2c3d4e5f6',
    credentials: { appId: 'cli_a1b2c3d4e5f6', appSecret: 'FakeFeishuSecret1234567890xy' },
    receiverReady: true,
    checklistCompleted: false,
  })
  assert.equal(unverifiedPerms.ok, true)
  assert.equal(unverifiedPerms.status, 'warning')
  assert.equal(unverifiedPerms.stage, 'permission.check')
  assert.equal(unverifiedPerms.stageLabel, '检查平台权限')
  assert.equal(unverifiedPerms.steps[0].status, 'passed')
  assert.equal(unverifiedPerms.steps[1].status, 'warning')
  assert.equal(unverifiedPerms.steps[2].status, 'passed')
  assert.ok(unverifiedPerms.fixHint)

  const notStarted = diagnoseBotSetup({
    platform: 'telegram',
    botId: 'tg1',
    credentials: { botToken: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw' },
    receiverReady: false,
    checklistCompleted: true,
  })
  assert.equal(notStarted.ok, true)
  assert.equal(notStarted.status, 'warning')
  assert.equal(notStarted.stage, 'connection.start')
  assert.equal(notStarted.steps[0].status, 'passed')
  assert.equal(notStarted.steps[1].status, 'passed')
  assert.equal(notStarted.steps[2].status, 'warning')
})

test('redactSecrets, buildDiagnostic, and diagnoseBotSetup strictly scrub fake secrets from copyText and details', () => {
  const fakeSecrets = [
    'QQ_FAKE_SECRET_9876543210abcdef',
    'FS_FAKE_SECRET_1122334455667788',
    '987654321:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw',
    'MTEyMzQ1Njc4OTAxMjM0NTY3OA.GhIjKl.mNoPqRsTuVwXyZ0123456789abcdef',
    'sk-live-secret-token-9988776655',
    'my-short-pwd-42',
  ]

  // Direct redactSecrets verification across all patterns
  const rawLog = [
    `appSecret=${fakeSecrets[0]}`,
    `client_secret: "${fakeSecrets[1]}"`,
    `tg=${fakeSecrets[2]}`,
    `Bot ${fakeSecrets[3]}`,
    `Bearer ${fakeSecrets[4]}`,
    `password=${fakeSecrets[5]}`,
    'safe botId=102030405 cli_a1b2c3d4e5f6 diag-1234abcd',
  ].join('\n')

  const scrubbed = redactSecrets(rawLog)
  for (const s of fakeSecrets) {
    assert.equal(scrubbed.includes(s), false, `secret leaked in redactSecrets: ${s}`)
  }
  assert.ok(scrubbed.includes('[已脱敏]'))
  assert.ok(scrubbed.includes('102030405'))
  assert.ok(scrubbed.includes('cli_a1b2c3d4e5f6'))
  assert.ok(scrubbed.includes('diag-1234abcd'))

  // buildDiagnostic must scrub any secrets accidentally embedded in step detail / fixHint / botId
  const built = buildDiagnostic({
    platform: 'discord',
    botId: `Bot ${fakeSecrets[3]}`,
    steps: [
      {
        stage: 'credential.verify',
        status: 'failed',
        detail: `认证失败：token=${fakeSecrets[2]}，appSecret=${fakeSecrets[0]}`,
        fixHint: `请检查 Bearer ${fakeSecrets[4]} 是否过期`,
      },
    ],
    extraSecrets: fakeSecrets,
  })
  const builtJson = JSON.stringify(built)
  for (const s of fakeSecrets) {
    assert.equal(builtJson.includes(s), false, `secret leaked in buildDiagnostic: ${s}`)
    assert.equal(built.copyText.includes(s), false, `secret leaked in copyText: ${s}`)
  }

  // diagnoseBotSetup must never leak inline credentials on either pass or fail
  const diagPass = diagnoseBotSetup({
    platform: 'telegram',
    botId: 'tg_safe',
    credentials: { botToken: fakeSecrets[2] },
    receiverReady: true,
    checklistCompleted: true,
  })
  assert.equal(JSON.stringify(diagPass).includes(fakeSecrets[2]), false)
  assert.equal(diagPass.copyText.includes(fakeSecrets[2]), false)

  const diagFail = diagnoseBotSetup({
    platform: 'qq',
    botId: '102030405',
    credentials: { appId: 'bad', appSecret: fakeSecrets[0] },
  })
  assert.equal(JSON.stringify(diagFail).includes(fakeSecrets[0]), false)
  assert.equal(diagFail.copyText.includes(fakeSecrets[0]), false)

  const diagShortFail = diagnoseBotSetup({
    platform: 'feishu',
    botId: 'cli_a1b2c3d4e5f6',
    credentials: { appId: 'cli_a1b2c3d4e5f6', appSecret: fakeSecrets[5] },
  })
  assert.equal(JSON.stringify(diagShortFail).includes(fakeSecrets[5]), false)
  assert.equal(diagShortFail.copyText.includes(fakeSecrets[5]), false)
})
