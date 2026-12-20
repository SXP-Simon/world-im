import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_HOOK_FILTER_TIMEOUT_MS,
  evaluateInboundHooks,
  evaluateOutboundHooks,
  matchesHookFilterScope,
  negotiate,
  protocol,
  runHookFilterCommand,
  sanitizeHookFilterEnv,
} from '../src/runtime.mjs'

// Helper to run an inline ESM/CJS Node hook script cleanly without temporary files.
function nodeHook(code) {
  return {
    command: process.execPath,
    args: ['-e', code],
  }
}

test('world-im/runtime exports hook filters and advertises hook.filters protocol feature', () => {
  assert.equal(DEFAULT_HOOK_FILTER_TIMEOUT_MS, 5000)
  assert.ok(protocol.features.includes('hook.filters'))
  assert.equal(
    negotiate({ major: 1, required: ['hook.filters', 'delivery.checked'] }),
    protocol,
  )
})

test('sanitizeHookFilterEnv strips all sensitive env keys and preserves safe variables', () => {
  // Construct synthetic test values via join() so no literal credentials appear in source.
  const syntheticVal = ['syn', 'thetic', 'val', '001'].join('_')
  const syntheticPem = ['FAKE', 'PEM', 'BODY', 'LINE'].join('-')
  const baseEnv = {
    PATH: '/usr/bin',
    NODE_ENV: 'test',
    WORLD_SAFE_LABEL: 'demo',
    WORLD_TOKEN: syntheticVal,
    QQ_APP_SECRET: syntheticVal,
    OPENAI_API_KEY: syntheticVal,
    DB_PASSWORD: syntheticVal,
    LEGACY_PASSWD: syntheticVal,
    SESSION_COOKIE: syntheticVal,
    GITHUB_AUTH: syntheticVal,
    CLOUD_CREDENTIAL: syntheticVal,
    SIGNING_PEM: syntheticPem,
    custom_lowercase_secret: syntheticVal,
    nullish_ignored: undefined,
  }

  const sanitized = sanitizeHookFilterEnv(baseEnv)
  assert.equal(sanitized.PATH, '/usr/bin')
  assert.equal(sanitized.NODE_ENV, 'test')
  assert.equal(sanitized.WORLD_SAFE_LABEL, 'demo')

  for (const forbidden of [
    'WORLD_TOKEN',
    'QQ_APP_SECRET',
    'OPENAI_API_KEY',
    'DB_PASSWORD',
    'LEGACY_PASSWD',
    'SESSION_COOKIE',
    'GITHUB_AUTH',
    'CLOUD_CREDENTIAL',
    'SIGNING_PEM',
    'custom_lowercase_secret',
  ]) {
    assert.equal(
      Object.hasOwn(sanitized, forbidden),
      false,
      `expected ${forbidden} to be stripped`,
    )
  }

  // Original input must remain untouched
  assert.equal(baseEnv.WORLD_TOKEN, syntheticVal)
})

test('matchesHookFilterScope supports exact, *, and prefix/* matching with strict boundary checks', () => {
  const scope = 'qq/1906706705/group/889900'
  assert.equal(matchesHookFilterScope('*', scope), true)
  assert.equal(matchesHookFilterScope(scope, scope), true)
  assert.equal(matchesHookFilterScope('qq/*', scope), true)
  assert.equal(matchesHookFilterScope('qq/1906706705/*', scope), true)
  assert.equal(matchesHookFilterScope('qq/1906706705/group/*', scope), true)
  assert.equal(
    matchesHookFilterScope(
      'telegram/bot1/*',
      'telegram/bot1/group/100/topic/42',
    ),
    true,
  )

  // Boundary & negative cases
  assert.equal(matchesHookFilterScope('qq/190670670/*', scope), false)
  assert.equal(matchesHookFilterScope('qq/1906706705/*', 'qq/1906706705'), false)
  assert.equal(matchesHookFilterScope('qq/1906706705/*', 'qq/1906706705/'), false)
  assert.equal(matchesHookFilterScope('discord/*', scope), false)
  assert.equal(matchesHookFilterScope('', scope), false)
  assert.equal(matchesHookFilterScope('*', ''), false)
  assert.equal(matchesHookFilterScope(null, scope), false)
})

test('inbound 30% probability hook dispatches all mentions and ~30% of ordinary messages', async () => {
  // Deterministic hash-based 30% sampler matching the v2 contract (mention => always dispatch).
  const samplerScript = `
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => {
      const ctx = JSON.parse(data);
      if (ctx.mentioned) {
        process.stdout.write(JSON.stringify({ action: 'dispatch', reason: 'mentioned' }));
        return;
      }
      const seq = Number(ctx.seq ?? 0);
      // Deterministic 30% bucket (0,1,2 out of 0..9)
      const hit = (seq % 10) < 3;
      process.stdout.write(JSON.stringify(
        hit
          ? { action: 'dispatch', reason: 'sampled_30pct' }
          : { action: 'drop', reason: 'skipped_70pct' }
      ));
    });
  `
  const rules = [
    {
      id: 'chat-30pct',
      scope: 'qq/1906706705/*',
      ...nodeHook(samplerScript),
    },
  ]

  // Mention always dispatches even when seq % 10 >= 3
  const mentionRes = await evaluateInboundHooks(rules, {
    bindingName: 'ops-group',
    scopeKey: 'qq/1906706705/group/1001',
    mentioned: true,
    seq: 9,
    text: '@bot 请看一下状态',
  })
  assert.equal(mentionRes.action, 'dispatch')
  assert.equal(mentionRes.executedRules, 1)

  // 10 ordinary messages -> exactly 3 dispatched (30%) and 7 dropped (70%)
  let dispatched = 0
  let dropped = 0
  for (let seq = 0; seq < 10; seq++) {
    const res = await evaluateInboundHooks(rules, {
      bindingName: 'ops-group',
      scopeKey: 'qq/1906706705/group/1001',
      mentioned: false,
      seq,
      text: `普通闲聊 #${seq}`,
    })
    if (res.action === 'dispatch') dispatched += 1
    else if (res.action === 'drop') dropped += 1
  }
  assert.equal(dispatched, 3)
  assert.equal(dropped, 7)
})

test('outbound IP redaction hook rewrites private IPv4 addresses via textOverride', async () => {
  const ipRedactScript = `
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => {
      const ctx = JSON.parse(data);
      const ipRe = /\\b(?:10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}|192\\.168\\.\\d{1,3}\\.\\d{1,3}|172\\.(?:1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3})\\b/g;
      const redacted = String(ctx.text || '').replace(ipRe, '[REDACTED_IP]');
      process.stdout.write(JSON.stringify({
        action: 'send',
        textOverride: redacted,
        markdown: true,
      }));
    });
  `

  const res = await evaluateOutboundHooks(
    [
      {
        id: 'redact-private-ip',
        scope: 'discord/bot1/*',
        ...nodeHook(ipRedactScript),
      },
    ],
    {
      bindingName: 'ops-room',
      scopeKey: 'discord/bot1/group/ops',
      source: 'inbound_reply',
      text: '已重启节点 10.24.8.12 与网关 192.168.1.50（公网域名保持不变）。',
      markdown: false,
    },
  )

  assert.equal(res.action, 'send')
  assert.equal(
    res.text,
    '已重启节点 [REDACTED_IP] 与网关 [REDACTED_IP]（公网域名保持不变）。',
  )
  assert.equal(res.textOverride, res.text)
  assert.equal(res.markdown, true)
  assert.equal(res.executedRules, 1)
})

test('outbound draft suppression hook drops internal draft replies', async () => {
  const draftGuardScript = `
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => {
      const ctx = JSON.parse(data);
      if (/\\[DRAFT\\]|INTERNAL_ONLY/i.test(ctx.text || '')) {
        process.stdout.write(JSON.stringify({ action: 'drop', reason: 'draft_suppressed' }));
        return;
      }
      process.stdout.write(JSON.stringify({ action: 'send' }));
    });
  `

  const blocked = await evaluateOutboundHooks(
    [{ id: 'draft-guard', scope: '*', ...nodeHook(draftGuardScript) }],
    {
      bindingName: 'team',
      scopeKey: 'telegram/bot1/group/42',
      source: 'desktop_sync',
      text: '[DRAFT] 待确认的内部排查笔记',
    },
  )
  assert.equal(blocked.action, 'drop')
  assert.equal(blocked.reason, 'draft_suppressed')
  assert.equal(blocked.matchedRule, 'draft-guard')

  const allowed = await evaluateOutboundHooks(
    [{ id: 'draft-guard', scope: '*', ...nodeHook(draftGuardScript) }],
    {
      bindingName: 'team',
      scopeKey: 'telegram/bot1/group/42',
      source: 'inbound_reply',
      text: '发布窗口已确认。',
    },
  )
  assert.equal(allowed.action, 'send')
  assert.equal(allowed.text, '发布窗口已确认。')
})

test('fail-closed timeout, crash, invalid JSON, and invalid action drop safely', async () => {
  // 1. Timeout -> fail-closed drop
  const timeoutRes = await runHookFilterCommand({
    ...nodeHook('setTimeout(() => { process.stdout.write(JSON.stringify({ action: "send" })); }, 3000);'),
    direction: 'outbound',
    timeoutMs: 200,
    payload: { text: 'should not leak on timeout' },
  })
  assert.equal(timeoutRes.ok, false)
  assert.equal(timeoutRes.action, 'drop')
  assert.equal(timeoutRes.timedOut, true)
  assert.equal(timeoutRes.error, 'hook_filter_timeout')

  // 2. Crash (exit 1) on outbound MUST stay fail-closed drop even if caller asks for 'send'
  const outboundCrash = await runHookFilterCommand({
    ...nodeHook('process.stderr.write("boom"); process.exit(1);'),
    direction: 'outbound',
    onError: 'send',
    payload: { text: 'secret internal text' },
  })
  assert.equal(outboundCrash.ok, false)
  assert.equal(outboundCrash.action, 'drop')
  assert.equal(outboundCrash.error, 'hook_filter_nonzero_exit')
  assert.equal(outboundCrash.exitCode, 1)

  // 3. Crash on inbound defaults to drop, but honors explicit onError: 'dispatch'
  const inboundCrashDefault = await runHookFilterCommand({
    ...nodeHook('process.exit(2);'),
    direction: 'inbound',
    payload: { text: 'hello' },
  })
  assert.equal(inboundCrashDefault.ok, false)
  assert.equal(inboundCrashDefault.action, 'drop')

  const inboundCrashAllow = await runHookFilterCommand({
    ...nodeHook('process.exit(2);'),
    direction: 'inbound',
    onError: 'dispatch',
    payload: { text: 'hello' },
  })
  assert.equal(inboundCrashAllow.ok, false)
  assert.equal(inboundCrashAllow.action, 'dispatch')

  // 4. Invalid JSON stdout -> fail-closed drop
  const invalidJsonRes = await runHookFilterCommand({
    ...nodeHook('process.stdout.write("not-json-at-all");'),
    direction: 'outbound',
    payload: { text: 'hello' },
  })
  assert.equal(invalidJsonRes.ok, false)
  assert.equal(invalidJsonRes.action, 'drop')
  assert.equal(invalidJsonRes.error, 'hook_filter_invalid_json')

  // 5. Cross-direction invalid action (outbound returning 'defer') -> fail-closed drop
  const wrongActionRes = await runHookFilterCommand({
    ...nodeHook('process.stdout.write(JSON.stringify({ action: "defer", delayMs: 1000 }));'),
    direction: 'outbound',
    payload: { text: 'hello' },
  })
  assert.equal(wrongActionRes.ok, false)
  assert.equal(wrongActionRes.action, 'drop')
  assert.equal(wrongActionRes.error, 'hook_filter_invalid_action')
})

test('child hook filter process receives zero secret env vars', async () => {
  const syntheticSecret = ['fake', 'secret', '987654'].join('_')
  const syntheticPem = ['FAKE', 'PRIVATE', 'BLOCK'].join('-')
  const inspectEnvScript = `
    const envKeys = Object.keys(process.env);
    const leaked = envKeys.filter((k) => /TOKEN|SECRET|KEY|PASSWORD|PASSWD|COOKIE|AUTH|CREDENTIAL|PEM/i.test(k));
    process.stdout.write(JSON.stringify({
      action: leaked.length === 0 ? 'dispatch' : 'drop',
      textOverride: JSON.stringify({
        leaked,
        safePresent: process.env.SAFE_HOOK_MARKER === 'visible',
      }),
    }));
  `

  const res = await runHookFilterCommand({
    ...nodeHook(inspectEnvScript),
    direction: 'inbound',
    payload: { text: 'check env' },
    env: {
      ...process.env,
      SAFE_HOOK_MARKER: 'visible',
      BOT_TOKEN: syntheticSecret,
      APP_SECRET: syntheticSecret,
      API_KEY: syntheticSecret,
      ADMIN_PASSWORD: syntheticSecret,
      SESSION_COOKIE: syntheticSecret,
      GITHUB_AUTH_HEADER: syntheticSecret,
      SERVICE_CREDENTIAL: syntheticSecret,
      APP_PEM: syntheticPem,
    },
  })

  assert.equal(res.ok, true)
  assert.equal(res.action, 'dispatch')
  const observed = JSON.parse(res.textOverride)
  assert.deepEqual(observed.leaked, [])
  assert.equal(observed.safePresent, true)
})

test('wildcard -> prefix -> exact -> binding-specific chaining preserves order and short-circuits on drop/defer', async () => {
  const appendTag = (tag) =>
    nodeHook(`
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (c) => (data += c));
      process.stdin.on('end', () => {
        const ctx = JSON.parse(data);
        process.stdout.write(JSON.stringify({
          action: ctx.direction === 'outbound' ? 'send' : 'dispatch',
          textOverride: (ctx.text || '') + '|${tag}',
        }));
      });
    `)

  // Deliberately supply rules out of order to verify deterministic tier sorting
  const mixedInboundRules = [
    {
      id: 'binding-rule',
      bindingName: 'ops-binding',
      scope: 'qq/1906706705/group/42',
      ...appendTag('binding'),
    },
    {
      id: 'exact-rule',
      scope: 'qq/1906706705/group/42',
      ...appendTag('exact'),
    },
    {
      id: 'prefix-rule',
      scope: 'qq/1906706705/*',
      ...appendTag('prefix'),
    },
    {
      id: 'global-wildcard',
      scope: '*',
      ...appendTag('global'),
    },
    {
      id: 'unrelated-binding',
      bindingName: 'other-binding',
      scope: 'qq/1906706705/group/42',
      ...appendTag('should-not-run'),
    },
    {
      id: 'disabled-rule',
      enabled: false,
      scope: '*',
      ...appendTag('disabled'),
    },
  ]

  const chained = await evaluateInboundHooks(mixedInboundRules, {
    bindingName: 'ops-binding',
    scopeKey: 'qq/1906706705/group/42',
    text: 'start',
  })

  assert.equal(chained.action, 'dispatch')
  assert.equal(chained.text, 'start|global|prefix|exact|binding')
  assert.equal(chained.textOverride, 'start|global|prefix|exact|binding')
  assert.equal(chained.matchedRules, 4)
  assert.equal(chained.executedRules, 4)
  assert.deepEqual(
    chained.trace.map((t) => t.ruleId),
    ['global-wildcard', 'prefix-rule', 'exact-rule', 'binding-rule'],
  )

  // Short-circuit on defer in wildcard layer prevents binding-specific rule from executing
  const deferShortCircuit = await evaluateInboundHooks(
    [
      {
        id: 'binding-after-defer',
        bindingName: 'ops-binding',
        ...appendTag('never-reached'),
      },
      {
        id: 'debounce-wildcard',
        scope: 'qq/*',
        ...nodeHook(
          'process.stdout.write(JSON.stringify({ action: "defer", delayMs: 2500, reason: "batch_window" }));',
        ),
      },
    ],
    {
      bindingName: 'ops-binding',
      scopeKey: 'qq/1906706705/group/42',
      text: '半句话1',
    },
  )

  assert.equal(deferShortCircuit.action, 'defer')
  assert.equal(deferShortCircuit.delayMs, 2500)
  assert.equal(deferShortCircuit.matchedRule, 'debounce-wildcard')
  assert.equal(deferShortCircuit.matchedRules, 2)
  assert.equal(deferShortCircuit.executedRules, 1)

  // Short-circuit on outbound drop in wildcard layer prevents binding-specific send rule from executing
  const outboundShortCircuit = await evaluateOutboundHooks(
    [
      {
        id: 'binding-send',
        bindingName: 'ops-binding',
        ...appendTag('never-reached'),
      },
      {
        id: 'global-drop',
        scope: '*',
        ...nodeHook(
          'process.stdout.write(JSON.stringify({ action: "drop", reason: "policy_block" }));',
        ),
      },
    ],
    {
      bindingName: 'ops-binding',
      scopeKey: 'qq/1906706705/group/42',
      text: 'blocked reply',
    },
  )

  assert.equal(outboundShortCircuit.action, 'drop')
  assert.equal(outboundShortCircuit.reason, 'policy_block')
  assert.equal(outboundShortCircuit.matchedRule, 'global-drop')
  assert.equal(outboundShortCircuit.matchedRules, 2)
  assert.equal(outboundShortCircuit.executedRules, 1)
})
