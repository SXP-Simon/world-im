import { createHash } from 'node:crypto'
import { requireThat } from './event.mjs'
import { getManifest, getSetupGuide } from './manifests.mjs'

export const DIAGNOSTIC_STAGES = Object.freeze([
  'credential.verify',
  'permission.check',
  'connection.start',
  'message.receive',
  'message.send',
])

export const STAGE_LABELS = Object.freeze({
  'credential.verify': '验证机器人密钥',
  'permission.check': '检查平台权限',
  'connection.start': '连接平台服务',
  'message.receive': '接收群聊/私聊消息',
  'message.send': '发送回复消息',
})

const STEP_STATUSES = Object.freeze(['passed', 'warning', 'failed', 'skipped'])

const STEP_STATUS_LABELS = Object.freeze({
  passed: '通过',
  warning: '留意',
  failed: '未通过',
  skipped: '跳过',
})

const REDACTED = '[已脱敏]'

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Scrubs secret-like tokens, credentials, and explicit secret values so
 * diagnostic copyText and step details NEVER leak sensitive strings.
 */
export function redactSecrets(text, extraSecrets = []) {
  if (text === null || text === undefined) return ''
  let out = String(text)
  if (!out) return out

  // 1. Scrub any explicit secrets passed by caller (longest first to prevent partial leaks)
  const explicit = Array.isArray(extraSecrets)
    ? [
        ...new Set(
          extraSecrets
            .filter((s) => typeof s === 'string' && s.trim().length >= 4)
            .map((s) => s.trim()),
        ),
      ].sort((a, b) => b.length - a.length)
    : []
  for (const secret of explicit) {
    out = out.replace(new RegExp(escapeRegex(secret), 'g'), REDACTED)
  }

  // 2. Telegram Bot Tokens (e.g. 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw)
  out = out.replace(/\b\d{6,15}:[A-Za-z0-9_-]{16,128}\b/g, REDACTED)

  // 3. Discord Bot Tokens & JWT-like 3-segment dot tokens
  out = out.replace(
    /\b[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{4,24}\.[A-Za-z0-9_-]{16,}\b/g,
    REDACTED,
  )

  // 4. Authorization headers / Bearer / Bot / Basic tokens
  out = out.replace(
    /\b(Bearer|Bot|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
    `$1 ${REDACTED}`,
  )

  // 5. Key-value secret assignments (JSON, query, env, log lines)
  out = out.replace(
    /\b(app_?secret|bot_?token|client_?secret|access_?token|refresh_?token|api_?key|secret|token|password|passwd|pwd|authorization)\b(\s*[:=]\s*)(["']?)([^\s"',;}\]]{3,})\3/gi,
    (_m, key, sep, quote) => `${key}${sep}${quote}${REDACTED}${quote}`,
  )

  // 6. Known token prefixes (OpenAI, GitHub, Slack, generic secret/token prefixes)
  out = out.replace(
    /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|xox[baprs]|pat|sec|tok)[_-][A-Za-z0-9._-]{8,}\b/gi,
    REDACTED,
  )

  // 7. Long high-entropy opaque tokens (>= 24 chars with both letters & digits)
  // Preserves safe short identifiers, Feishu cli_* AppIDs (<= 24 chars), and diag-* IDs.
  out = out.replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-])/g, (match) => {
    if (/^diag-[a-f0-9]{8}$/i.test(match)) return match
    const hasLetter = /[A-Za-z]/.test(match)
    const hasDigit = /\d/.test(match)
    if (hasLetter && hasDigit) return REDACTED
    return match
  })

  return out
}

function resolveCheckedAt(now) {
  const value = typeof now === 'function' ? now() : now
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString()
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
  }
  return new Date().toISOString()
}

function collectSecretValues(credentials) {
  if (!credentials || typeof credentials !== 'object') return []
  const secretKeys = [
    'appSecret',
    'app_secret',
    'botToken',
    'bot_token',
    'token',
    'secret',
    'clientSecret',
    'accessToken',
    'apiKey',
    'password',
  ]
  const values = []
  for (const key of secretKeys) {
    const val = credentials[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      values.push(val.trim())
    }
  }
  return values
}

/**
 * Builds a structured, redacted staged diagnostic report with plain-Chinese
 * summaries and safe copyText.
 */
export function buildDiagnostic({
  platform,
  botId,
  steps,
  now,
  extraSecrets = [],
} = {}) {
  requireThat(
    typeof platform === 'string' && platform.trim().length > 0,
    'invalid_diagnostic_platform',
  )
  requireThat(
    Array.isArray(steps) && steps.length > 0,
    'invalid_diagnostic_steps',
  )

  const normalizedPlatform = platform.trim()
  const rawBotId =
    typeof botId === 'string' && botId.trim().length > 0
      ? botId.trim()
      : '未命名机器人'
  const safeBotId = redactSecrets(rawBotId, extraSecrets)
  const checkedAt = resolveCheckedAt(now)

  const normalizedSteps = steps.map((step) => {
    requireThat(
      step &&
        typeof step === 'object' &&
        DIAGNOSTIC_STAGES.includes(step.stage) &&
        STEP_STATUSES.includes(step.status) &&
        typeof step.detail === 'string' &&
        step.detail.trim().length > 0,
      'invalid_diagnostic_step',
    )
    const stageLabel =
      typeof step.stageLabel === 'string' && step.stageLabel.trim().length > 0
        ? step.stageLabel.trim()
        : STAGE_LABELS[step.stage]
    const detail = redactSecrets(step.detail.trim(), extraSecrets)
    const fixHint =
      typeof step.fixHint === 'string' && step.fixHint.trim().length > 0
        ? redactSecrets(step.fixHint.trim(), extraSecrets)
        : undefined
    return {
      stage: step.stage,
      stageLabel,
      status: step.status,
      detail,
      ...(fixHint ? { fixHint } : {}),
    }
  })

  const firstFailed = normalizedSteps.find((s) => s.status === 'failed')
  const firstWarning = normalizedSteps.find((s) => s.status === 'warning')
  const lastStep = normalizedSteps[normalizedSteps.length - 1]

  let status
  let statusLabel
  let ok
  let stage
  let stageLabel
  let title
  let summary
  let fixHint

  if (firstFailed) {
    status = 'error'
    statusLabel = '需要修复'
    ok = false
    stage = firstFailed.stage
    stageLabel = firstFailed.stageLabel
    title = `${firstFailed.stageLabel}未通过`
    summary = firstFailed.detail
    fixHint = firstFailed.fixHint
  } else if (firstWarning) {
    status = 'warning'
    statusLabel = '部分待确认'
    ok = true
    stage = firstWarning.stage
    stageLabel = firstWarning.stageLabel
    title = `${firstWarning.stageLabel}需要留意`
    summary = firstWarning.detail
    fixHint = firstWarning.fixHint
  } else {
    status = 'healthy'
    statusLabel = '连接正常'
    ok = true
    stage = lastStep.stage
    stageLabel = lastStep.stageLabel
    title = '机器人连接与收发就绪'
    summary = '全部检测阶段均已通过，可以放心在群聊或私聊中使用机器人。'
  }

  const digestHex = createHash('sha256')
    .update(
      JSON.stringify([
        normalizedPlatform,
        safeBotId,
        checkedAt,
        stage,
        status,
        normalizedSteps.map((s) => [s.stage, s.status]),
      ]),
    )
    .digest('hex')
  const referenceId = `diag-${digestHex.slice(0, 8)}`

  const guide = getSetupGuide(normalizedPlatform)
  const platformDisplay = guide?.displayName ?? normalizedPlatform

  const lines = [
    `【连接诊断报告】${platformDisplay}（${safeBotId}）`,
    `状态：${statusLabel}（当前阶段：${stageLabel}）`,
    `结论：${title}`,
    `说明：${summary}`,
    ...(fixHint ? [`建议：${fixHint}`] : []),
    `检查时间：${checkedAt}`,
    `参考编号：${referenceId}`,
    '--- 分阶段明细 ---',
    ...normalizedSteps.map((s, idx) => {
      const tag = STEP_STATUS_LABELS[s.status] ?? s.status
      const base = `${idx + 1}. [${tag}] ${s.stageLabel}：${s.detail}`
      return s.fixHint ? `${base}（建议：${s.fixHint}）` : base
    }),
  ]

  const copyText = redactSecrets(lines.join('\n'), extraSecrets)

  return {
    ok,
    platform: normalizedPlatform,
    botId: safeBotId,
    status,
    statusLabel,
    stage,
    stageLabel,
    title: redactSecrets(title, extraSecrets),
    summary: redactSecrets(summary, extraSecrets),
    ...(fixHint ? { fixHint: redactSecrets(fixHint, extraSecrets) } : {}),
    checkedAt,
    referenceId,
    steps: normalizedSteps,
    copyText,
  }
}

function validatePlatformCredentials({
  platformKey,
  manifest,
  guide,
  botId,
  credentials,
  hasCredentials,
}) {
  const creds = credentials && typeof credentials === 'object' ? credentials : {}
  const hasInlineCreds = Object.values(creds).some(
    (v) => typeof v === 'string' && v.trim().length > 0,
  )
  const trimmedBotId = typeof botId === 'string' ? botId.trim() : ''

  if (!manifest) {
    return {
      ok: false,
      detail: '暂不支持该平台类型，请检查平台名称是否填写正确。',
      fixHint: '目前支持 QQ、飞书、Telegram、Discord、lark-cli 和只读协作看板。',
    }
  }

  // Read-only board adapter does not require write secrets
  if (platformKey === 'board') {
    const boardId = (typeof creds.boardId === 'string' ? creds.boardId.trim() : '') || trimmedBotId
    if (!boardId || /\s/.test(boardId)) {
      return {
        ok: false,
        detail: '缺少有效的看板编号（Board ID），无法定位要观察的看板。',
        fixHint: '请填写不含空格的看板编号，例如 board_sprint_42。',
      }
    }
    const optionalToken =
      typeof creds.token === 'string' ? creds.token.trim() : ''
    if (optionalToken && (optionalToken.length < 8 || /\s/.test(optionalToken))) {
      return {
        ok: false,
        detail: '可选只读访问令牌格式不对（长度过短或包含空格）。',
        fixHint: '如果看板是公开的，直接留空即可；否则请重新复制完整只读令牌。',
      }
    }
    return {
      ok: true,
      detail: '只读协作看板无需写权限密钥，基础看板编号格式校验通过。',
    }
  }

  // Missing credentials altogether when nothing saved yet
  if (!hasCredentials && !hasInlineCreds) {
    const helpNote = guide?.helpLabel ? `可先点击「${guide.helpLabel}」获取密钥。` : ''
    return {
      ok: false,
      detail: `尚未填写${guide?.displayName ?? platformKey}密钥，系统无法验证机器人身份。`,
      fixHint: `请先填好必填密钥后再测试连接。${helpNote}`.trim(),
    }
  }

  // Saved credentials already on host and no new inline overrides submitted
  if (hasCredentials && !hasInlineCreds) {
    if (!trimmedBotId || /\s/.test(trimmedBotId)) {
      return {
        ok: false,
        detail: '缺少有效的机器人标识（botId），无法定位已保存的密钥。',
        fixHint: '请填写不含空格的机器人标识或 AppID 后重试。',
      }
    }
    return {
      ok: true,
      detail: `已检测到本机安全保存的${guide?.displayName ?? platformKey}密钥，格式完整。`,
    }
  }

  // Validate inline credentials per platform
  if (platformKey === 'qq') {
    const appId =
      (typeof creds.appId === 'string' ? creds.appId.trim() : '') || trimmedBotId
    const appSecret =
      (typeof creds.appSecret === 'string' ? creds.appSecret.trim() : '') ||
      (typeof creds.secret === 'string' ? creds.secret.trim() : '')

    if (!appId) {
      return {
        ok: false,
        detail: '还没有填写 QQ 机器人 AppID。',
        fixHint: '请到 QQ 开放平台「开发管理」复制纯数字 AppID（例如 102030405）。',
      }
    }
    if (!/^\d{6,20}$/.test(appId)) {
      return {
        ok: false,
        detail: 'QQ 机器人 AppID 格式不对，应为 6 到 20 位纯数字编号。',
        fixHint: '请确认复制的是 QQ 开放平台「开发管理」里的 AppID，而不是机器人昵称或带空格的文本。',
      }
    }
    if (!appSecret && !hasCredentials) {
      return {
        ok: false,
        detail: '还没有填写 QQ 机器人密钥（AppSecret）。',
        fixHint: '请到 QQ 开放平台「开发管理」重置或复制 AppSecret 后粘贴到这里。',
      }
    }
    if (appSecret && !/^\S{16,128}$/.test(appSecret)) {
      return {
        ok: false,
        detail: 'QQ 机器人 AppSecret 格式不对（长度太短或中间带了空格）。',
        fixHint: '请重新复制完整的 AppSecret，注意前后不要多粘空格或换行。',
      }
    }
    return {
      ok: true,
      detail: 'QQ 机器人 AppID 与 AppSecret 格式校验通过。',
    }
  }

  if (platformKey === 'feishu' || platformKey === 'lark-cli') {
    const appId =
      (typeof creds.appId === 'string' ? creds.appId.trim() : '') || trimmedBotId
    const appSecret =
      (typeof creds.appSecret === 'string' ? creds.appSecret.trim() : '') ||
      (typeof creds.secret === 'string' ? creds.secret.trim() : '')

    if (!appId) {
      return {
        ok: false,
        detail: '还没有填写飞书 App ID。',
        fixHint: '请在飞书开放平台「凭证与基础信息」页面复制以 cli_ 开头的 App ID。',
      }
    }
    if (!/^cli_[A-Za-z0-9_-]{8,64}$/.test(appId)) {
      return {
        ok: false,
        detail: '飞书 App ID 格式不对，正确格式应以 "cli_" 开头且不含空格。',
        fixHint: '请到飞书开放平台「凭证与基础信息」重新复制完整的 App ID（例如 cli_a1b2c3d4e5f6）。',
      }
    }
    if (!appSecret && !hasCredentials) {
      return {
        ok: false,
        detail: '还没有填写飞书 App Secret。',
        fixHint: '请在飞书开放平台「凭证与基础信息」复制应用密钥 App Secret。',
      }
    }
    if (appSecret && !/^\S{16,128}$/.test(appSecret)) {
      return {
        ok: false,
        detail: '飞书 App Secret 格式不对（长度太短或包含空格）。',
        fixHint: '请重新复制完整的飞书 App Secret，确保没有漏字符或多余空格。',
      }
    }
    return {
      ok: true,
      detail: `${guide?.displayName ?? platformKey}的 App ID 与 App Secret 格式校验通过。`,
    }
  }

  if (platformKey === 'telegram') {
    const token =
      (typeof creds.botToken === 'string' ? creds.botToken.trim() : '') ||
      (typeof creds.token === 'string' ? creds.token.trim() : '')

    if (!token && !hasCredentials) {
      return {
        ok: false,
        detail: '还没有填写 Telegram Bot Token。',
        fixHint: '请在 Telegram 中向 @BotFather 发送 /newbot 或 /token 获取完整令牌。',
      }
    }
    if (token && !/^\d{6,15}:[A-Za-z0-9_-]{20,128}$/.test(token)) {
      return {
        ok: false,
        detail: 'Telegram Bot Token 格式不对，应为「数字:字母数字」格式。',
        fixHint: '请回到 @BotFather 对话框，只复制类似 123456789:AAHxxx 的整段 Token，不要混入其他文字。',
      }
    }
    return {
      ok: true,
      detail: 'Telegram Bot Token 格式校验通过。',
    }
  }

  if (platformKey === 'discord') {
    const token =
      (typeof creds.botToken === 'string' ? creds.botToken.trim() : '') ||
      (typeof creds.token === 'string' ? creds.token.trim() : '')
    const appId = typeof creds.appId === 'string' ? creds.appId.trim() : ''

    if (appId && !/^\d{17,22}$/.test(appId)) {
      return {
        ok: false,
        detail: 'Discord Application ID 格式不对，应为 17 到 22 位纯数字。',
        fixHint: '可在 Discord Developer Portal 的 General Information 页面复制 Application ID，或留空不填。',
      }
    }
    if (!token && !hasCredentials) {
      return {
        ok: false,
        detail: '还没有填写 Discord Bot Token。',
        fixHint: '请前往 Discord Developer Portal -> 你的应用 -> Bot 页面点击 Reset Token 复制令牌。',
      }
    }
    const isThreePartToken =
      /^[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{4,24}\.[A-Za-z0-9_-]{18,}$/.test(token)
    const isLongOpaqueToken = /^\S{50,160}$/.test(token)
    if (token && !isThreePartToken && !isLongOpaqueToken) {
      return {
        ok: false,
        detail: 'Discord Bot Token 格式不对，请确认复制的是完整的 Bot Token。',
        fixHint: '注意不要把 Client Secret 或 Public Key 当成 Bot Token，请到 Bot 页面重新复制。',
      }
    }
    return {
      ok: true,
      detail: 'Discord Bot Token 格式校验通过。',
    }
  }

  return {
    ok: true,
    detail: '机器人密钥基础格式校验通过。',
  }
}

/**
 * Deterministic 5-stage setup & connection diagnostic across all built-in platforms.
 * Never echoes raw credentials or secrets.
 */
export function diagnoseBotSetup({
  platform,
  botId,
  credentials,
  hasCredentials = false,
  receiverReady = false,
  checklistCompleted,
  now,
} = {}) {
  const rawPlatform = typeof platform === 'string' ? platform.trim() : ''
  const manifest = getManifest(rawPlatform)
  const platformKey = manifest?.platform ?? (rawPlatform || 'unknown')
  const guide = manifest?.setupGuide
  const extraSecrets = collectSecretValues(credentials)

  const credCheck = validatePlatformCredentials({
    platformKey,
    manifest,
    guide,
    botId,
    credentials,
    hasCredentials: hasCredentials === true,
  })

  if (!credCheck.ok) {
    const steps = [
      {
        stage: 'credential.verify',
        status: 'failed',
        detail: credCheck.detail,
        fixHint: credCheck.fixHint,
      },
      {
        stage: 'permission.check',
        status: 'skipped',
        detail: '请先完成第 1 步密钥验证，再继续检查平台权限。',
      },
      {
        stage: 'connection.start',
        status: 'skipped',
        detail: '请先完成第 1 步密钥验证，再尝试连接平台服务。',
      },
      {
        stage: 'message.receive',
        status: 'skipped',
        detail: '请先完成前面的密钥与连接检查。',
      },
      {
        stage: 'message.send',
        status: 'skipped',
        detail: '请先完成前面的密钥与连接检查。',
      },
    ]
    return buildDiagnostic({
      platform: platformKey,
      botId: botId || credentials?.appId || credentials?.boardId || '未命名机器人',
      steps,
      now,
      extraSecrets,
    })
  }

  const isReadOnly = manifest?.readOnly === true
  const isReady = receiverReady === true
  const firstChecklist = guide?.checklist?.[0]
  const permissionHint = firstChecklist
    ? `请先确认：${firstChecklist.title}（${firstChecklist.detail}）`
    : '请到对应开放平台后台确认已开启消息事件订阅和基础回复权限。'

  let permissionStep
  if (isReadOnly) {
    permissionStep = {
      stage: 'permission.check',
      status: 'passed',
      detail: '只读协作看板无需申请写权限，仅保留安全的只读观察权限。',
    }
  } else if (checklistCompleted === false) {
    permissionStep = {
      stage: 'permission.check',
      status: 'warning',
      detail: '尚未确认开放平台后台的权限勾选清单，可能会收不到群消息或无法回复。',
      fixHint: permissionHint,
    }
  } else if (checklistCompleted === true || isReady) {
    permissionStep = {
      stage: 'permission.check',
      status: 'passed',
      detail: '平台事件订阅与基础消息权限检查通过。',
    }
  } else {
    permissionStep = {
      stage: 'permission.check',
      status: 'warning',
      detail: '尚未核对开放平台后台的权限勾选清单，保存前建议确认已开启消息事件。',
      fixHint: permissionHint,
    }
  }

  const connectionStep = isReady
    ? {
        stage: 'connection.start',
        status: 'passed',
        detail: `已与${guide?.displayName ?? platformKey}服务建立实时连接，状态正常。`,
      }
    : {
        stage: 'connection.start',
        status: 'warning',
        detail: '密钥格式已就绪，但机器人服务尚未启动连接；保存配置后会自动连上平台。',
        fixHint: '点击保存并启用机器人后，再回来点一次「一键检测连接」确认已在线。',
      }

  const receiveStep = isReady
    ? {
        stage: 'message.receive',
        status: 'passed',
        detail: isReadOnly
          ? '看板动态接收通道已就绪，正在按只读模式监听更新。'
          : '群聊与私聊消息接收通道已就绪，在群里发一句话就会自动发现该群。',
      }
    : {
        stage: 'message.receive',
        status: 'warning',
        detail: isReadOnly
          ? '待连接启动后即可接收看板列与卡片的只读动态。'
          : '待连接启动后，在群里给机器人发一句话即可自动发现群聊。',
        fixHint: isReadOnly
          ? '保存并启动连接后，把看板绑定到汇总对话即可查看动态。'
          : '不用手填群号！保存并连上后去群里 @ 机器人一句，它就会自动出现在列表里。',
      }

  const sendStep = isReadOnly
    ? {
        stage: 'message.send',
        status: 'passed',
        detail: '只读模式已锁定禁止写入和发送，确保不会误改任何看板内容。',
      }
    : isReady
      ? {
          stage: 'message.send',
          status: 'passed',
          detail: '回复发送通道已就绪；默认处于安全白名单模式，绑定对话后才会自动回复。',
        }
      : {
          stage: 'message.send',
          status: 'warning',
          detail: '待连接启动并绑定 AI 对话后，即可按你设定的规则自动回复消息。',
          fixHint: '在「我的机器人与群」中给群聊绑定对话，即可选择「被 @ 才回复」或「每条都回复」。',
        }

  return buildDiagnostic({
    platform: platformKey,
    botId: botId || credentials?.appId || credentials?.boardId || '未命名机器人',
    steps: [
      {
        stage: 'credential.verify',
        status: 'passed',
        detail: credCheck.detail,
      },
      permissionStep,
      connectionStep,
      receiveStep,
      sendStep,
    ],
    now,
    extraSecrets,
  })
}
