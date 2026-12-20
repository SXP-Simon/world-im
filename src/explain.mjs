import { channelKey, requireThat } from './event.mjs'
import { declaredActions, getManifest, manifests } from './manifests.mjs'
import {
  checkCompatibility,
  PENGUIN_IM_CONSUMER,
  PENGUIN_IM_RICH_CONSUMER,
  BOARD_AUDIT_CONSUMER,
} from './compatibility.mjs'

const RESOURCE_KINDS = new Set(['resource', 'video', 'post', 'board'])

function safeKey(channel) {
  if (!channel || typeof channel !== 'object') return undefined
  try {
    return channelKey(channel)
  } catch {
    return undefined
  }
}

function resolvePlatformManifest(platformManifest, event, scope) {
  if (platformManifest && typeof platformManifest === 'object')
    return platformManifest
  if (typeof platformManifest === 'string') return getManifest(platformManifest)
  const plat =
    event?.channel?.platform ??
    (typeof scope === 'object' ? scope?.platform ?? scope?.channel?.platform : undefined)
  return plat ? getManifest(plat) : undefined
}

function evaluateAction(
  name,
  {
    platform,
    event,
    isInteraction,
    kind,
    mentioned,
    self,
    scope,
    permissions,
    now,
  },
) {
  const condHint = platform?.dynamicConditions?.[name]
  const declared = platform ? new Set(declaredActions(platform)) : null
  const scopeActions = Array.isArray(scope?.actions) ? scope.actions : null

  if (platform?.readOnly === true && ['reply', 'send', 'reaction.add'].includes(name)) {
    return {
      name,
      available: false,
      reason: `平台适配器 ${platform.adapter} 为只读模式（readOnly），不允许执行写动作 "${name}"`,
    }
  }
  if (declared && !declared.has(name)) {
    return {
      name,
      available: false,
      reason: `平台适配器 ${platform.adapter} 未声明动作 "${name}"`,
    }
  }

  switch (name) {
    case 'reply': {
      if (permissions?.reply === false || permissions?.reply === 'denied') {
        return {
          name,
          available: false,
          reason: '当前权限策略明确禁止原处回复（reply）',
        }
      }
      if (scopeActions && !scopeActions.includes('reply')) {
        return {
          name,
          available: false,
          reason: '当前作用域未开启原处回复（reply）能力',
        }
      }
      if (!isInteraction && self) {
        return {
          name,
          available: false,
          reason: '机器人自身发送的消息不授予原处回复许可',
        }
      }
      if (
        kind === 'group' &&
        !isInteraction &&
        !mentioned &&
        permissions?.replyRequiresMention !== false
      ) {
        return {
          name,
          available: false,
          reason: '群聊普通消息未被 @ 提及，不满足原处回复授权条件',
        }
      }
      if (
        permissions?.replyExpiresAtMs !== undefined &&
        permissions.replyExpiresAtMs <= now
      ) {
        return {
          name,
          available: false,
          reason: '原消息回复有效窗口已过期（TTL 耗尽），无法执行原处回复',
          ttlMs: 0,
        }
      }
      const ttlMs =
        permissions?.replyExpiresAtMs !== undefined
          ? Math.max(0, permissions.replyExpiresAtMs - now)
          : (permissions?.replyTtlMs ?? scope?.output?.origin?.ttlMs ?? 60000)
      return {
        name,
        available: true,
        reason: isInteraction
          ? '当前交互事件持有有效回复许可，可在有效期内执行原处回复'
          : '满足原处回复条件，可在回复窗口内向原消息回复',
        ttlMs,
      }
    }

    case 'send': {
      if (permissions?.proactive === 'denied' || permissions?.send === false) {
        return {
          name,
          available: false,
          reason: '当前作用域的主动发言（send）权限被拒绝（denied）',
        }
      }
      if (permissions?.proactive === 'unknown') {
        return {
          name,
          available: false,
          reason: '平台主动发言权限尚未核实（unknown），需先完成权限核验',
        }
      }
      if (scopeActions && !scopeActions.includes('send')) {
        return {
          name,
          available: false,
          reason: '当前作用域未显式开启主动发言（send）能力',
        }
      }
      if (
        permissions?.proactive === 'allowed' ||
        permissions?.send === true ||
        scopeActions?.includes('send')
      ) {
        return {
          name,
          available: true,
          reason: '当前作用域已显式授权主动发言（send）',
        }
      }
      return {
        name,
        available: false,
        reason: condHint
          ? `主动发言需独立授权：${condHint}`
          : '主动发言需独立授权（当前未提供已核实的 proactive 许可）',
      }
    }

    case 'history': {
      if (permissions?.history === false) {
        return {
          name,
          available: false,
          reason: '当前权限策略未开放历史消息读取（history）',
        }
      }
      if (scope?.history?.enabled === true || permissions?.history === true) {
        return {
          name,
          available: true,
          reason: '当前作用域已开启平台历史记录读取（history）',
        }
      }
      return {
        name,
        available: false,
        reason: condHint ?? '当前作用域未开启平台历史消息读取（需单独 opt-in）',
      }
    }

    case 'media.read': {
      const hasMedia = Array.isArray(event?.media) && event.media.length > 0
      if (!hasMedia) {
        return {
          name,
          available: false,
          reason: '当前事件未携带媒体附件，无需调用 media.read',
        }
      }
      if (permissions?.mediaRead === false) {
        return {
          name,
          available: false,
          reason: '当前作用域未授权媒体读取（media.read）',
        }
      }
      if (scopeActions && !scopeActions.includes('media.read')) {
        return {
          name,
          available: false,
          reason: '当前作用域未开启 media.read 能力',
        }
      }
      return {
        name,
        available: true,
        reason: '事件携带媒体附件，可在投递队头有效期内读取媒体内容',
        ttlMs: 60000,
      }
    }

    case 'reaction.add': {
      if (isInteraction) {
        return {
          name,
          available: false,
          reason: '交互事件不支持附加消息表情（reaction.add 仅适用于消息事件）',
        }
      }
      if (permissions?.reactions === false) {
        return {
          name,
          available: false,
          reason: '当前权限策略未开启表情回应（reaction.add）',
        }
      }
      if (scopeActions && !scopeActions.includes('reaction.add')) {
        return {
          name,
          available: false,
          reason: '当前作用域未配置 reaction.add 扩展能力',
        }
      }
      if (kind === 'group' && !mentioned) {
        return {
          name,
          available: false,
          reason: '群聊消息未被 @ 提及，无法授予本次事件的 reaction.add 许可',
        }
      }
      return {
        name,
        available: true,
        reason: '满足表情回应条件，可在 60s 内提交允许的枚举值',
        ttlMs: 60000,
      }
    }

    case 'discord.defer': {
      if (!isInteraction) {
        return {
          name,
          available: false,
          reason: '仅交互事件（interaction.created）需要延迟确认（discord.defer）',
        }
      }
      return {
        name,
        available: true,
        reason: 'Discord 交互事件需在 3000ms 窗口内执行延迟确认（defer）',
        ttlMs: 3000,
      }
    }

    default: {
      const granted = permissions?.[name] === true || scopeActions?.includes(name)
      return {
        name,
        available: Boolean(granted),
        reason: granted
          ? `平台专有能力 "${name}" 已就绪`
          : condHint ?? `平台专有能力 "${name}" 当前未获授权或未启用`,
      }
    }
  }
}

/**
 * Side-effect-free routing & capability explain engine.
 * ZERO queue writes, ZERO lease acquisition, ZERO model calls, ZERO outbound sends.
 */
export function explainRouting({
  scope,
  scopeKey,
  event,
  bindings,
  subscriptions,
  platformManifest,
  consumerManifest,
  permissions = {},
  now = Date.now,
} = {}) {
  requireThat(event && typeof event === 'object', 'invalid_event')
  const currentNow = typeof now === 'function' ? now() : now
  const type = event.type ?? 'message.created'
  const isInteraction = type === 'interaction.created'
  const kind =
    event.channel?.kind ??
    (typeof scope === 'object' ? scope?.channel?.kind ?? scope?.kind : undefined) ??
    'group'
  const segments =
    event.channel?.segments ??
    (typeof scope === 'object'
      ? scope?.channel?.segments ?? scope?.segments
      : undefined) ??
    null
  const version =
    event.version ??
    (isInteraction ||
    (Array.isArray(segments) && segments.length > 0) ||
    RESOURCE_KINDS.has(kind)
      ? 2
      : 1)
  const mentioned = Boolean(event.mentioned)
  const self = Boolean(event.self)
  const hasParts = Array.isArray(event.parts) && event.parts.length > 0
  const partsCount = hasParts ? event.parts.length : 0
  const eventScopeKey =
    event.key ??
    scopeKey ??
    (typeof scope === 'object' ? scope?.key : undefined) ??
    safeKey(event.channel)
  const eventScopeOn =
    typeof scope === 'string'
      ? scope
      : typeof scope === 'object'
        ? scope?.on
        : undefined
  const scopeReceive = typeof scope === 'object' ? scope?.receive : undefined

  const platform = resolvePlatformManifest(platformManifest, event, scope)
  const list = Array.isArray(bindings)
    ? bindings
    : Array.isArray(subscriptions)
      ? subscriptions
      : []

  const eventFields = isInteraction
    ? [
        'interactionId',
        'action',
        'sender',
        ...(event.value !== undefined ? ['value'] : []),
        ...(event.targetMessageId !== undefined ? ['targetMessageId'] : []),
      ]
    : [
        'text',
        'mentioned',
        'sender',
        ...(event.media ? ['media'] : []),
        ...(hasParts ? ['parts'] : []),
      ]

  const matches = list.map((b) => {
    const bindingName =
      b.bindingName ?? b.name ?? b.subscription ?? 'unnamed'
    const sessionId = b.sessionId ?? b.session
    const bindingMatch = b.match ?? b.on ?? 'mention'
    const bindingConsumer = b.consumerManifest ?? b.consumer ?? consumerManifest

    if (!isInteraction && self) {
      return {
        bindingName,
        ...(sessionId !== undefined ? { sessionId } : {}),
        decision: 'skipped',
        code: 'self_message',
        reason: '该事件由机器人自身发送，系统自动忽略以防循环触发',
      }
    }

    if (b.paused === true || b.enabled === false) {
      return {
        bindingName,
        ...(sessionId !== undefined ? { sessionId } : {}),
        decision: 'skipped',
        code: 'binding_paused',
        reason: '该绑定当前处于暂停或禁用状态，跳过投递',
      }
    }

    const targetKey = b.scopeKey ?? b.key
    if (targetKey && eventScopeKey && targetKey !== eventScopeKey) {
      return {
        bindingName,
        ...(sessionId !== undefined ? { sessionId } : {}),
        decision: 'skipped',
        code: 'scope_mismatch',
        reason: '事件所属作用域（scopeKey）与该绑定目标作用域不一致，跳过',
      }
    }
    if (
      typeof b.scope === 'string' &&
      eventScopeOn &&
      b.scope !== eventScopeOn
    ) {
      return {
        bindingName,
        ...(sessionId !== undefined ? { sessionId } : {}),
        decision: 'skipped',
        code: 'scope_mismatch',
        reason: `事件作用域路径 "${eventScopeOn}" 与绑定路径 "${b.scope}" 不一致，跳过`,
      }
    }

    let compat
    if (platform && bindingConsumer) {
      const canResolveConsumer =
        typeof bindingConsumer === 'object' ||
        ['penguin-im', 'penguin-im-rich', 'board-audit'].includes(
          bindingConsumer,
        )
      if (canResolveConsumer) {
        compat = checkCompatibility(platform, bindingConsumer, {
          kind,
          segments,
          eventType: type,
          version,
          fields: eventFields,
          requiredFields: b.requiredFields ?? [],
          actions: b.actions,
        })
        if (compat.status === 'incompatible') {
          return {
            bindingName,
            ...(sessionId !== undefined ? { sessionId } : {}),
            decision: 'incompatible',
            code: compat.code,
            reason: compat.reason,
            compatibility: {
              status: compat.status,
              code: compat.code,
              reason: compat.reason,
              warnings: compat.warnings,
            },
          }
        }
      }
    }

    if (bindingMatch === 'none') {
      return {
        bindingName,
        ...(sessionId !== undefined ? { sessionId } : {}),
        decision: 'skipped',
        code: 'trigger_disabled',
        reason: '该绑定触发模式为 none（仅观察或主动发送），不接收此入站事件',
      }
    }

    if (isInteraction) {
      if (bindingMatch !== 'interaction' && bindingMatch !== 'all') {
        return {
          bindingName,
          ...(sessionId !== undefined ? { sessionId } : {}),
          decision: 'skipped',
          code: 'match_filter_mismatch',
          reason: `该绑定仅监听文本消息（match=${bindingMatch}），不匹配交互事件 interaction.created`,
        }
      }
    } else {
      if (bindingMatch === 'interaction') {
        return {
          bindingName,
          ...(sessionId !== undefined ? { sessionId } : {}),
          decision: 'skipped',
          code: 'match_filter_mismatch',
          reason: '该绑定仅监听交互事件（match=interaction），不匹配普通文本消息',
        }
      }
      if (bindingMatch === 'mention' && !mentioned) {
        return {
          bindingName,
          ...(sessionId !== undefined ? { sessionId } : {}),
          decision: 'skipped',
          code: 'not_mentioned',
          reason: '该绑定要求 @ 提及机器人（mention），但本条消息未被提及',
        }
      }
    }

    if (
      scopeReceive === 'none' ||
      (scopeReceive === 'mention' && !isInteraction && !mentioned)
    ) {
      return {
        bindingName,
        ...(sessionId !== undefined ? { sessionId } : {}),
        decision: 'skipped',
        code: 'outside_scope_policy',
        reason:
          scopeReceive === 'none'
            ? '作用域级接收策略为 none（仅发送），忽略所有入站事件'
            : '作用域级接收策略为 mention，但本条消息未被 @ 提及',
      }
    }

    const compatibilitySummary = compat
      ? {
          status: compat.status,
          code: compat.code,
          reason: compat.reason,
          warnings: compat.warnings,
        }
      : undefined

    if (compat?.status === 'degraded') {
      return {
        bindingName,
        ...(sessionId !== undefined ? { sessionId } : {}),
        decision: 'matched',
        code: compat.code,
        reason: `规则命中，但存在降级提示：${compat.reason}`,
        compatibility: compatibilitySummary,
      }
    }

    return {
      bindingName,
      ...(sessionId !== undefined ? { sessionId } : {}),
      decision: 'matched',
      code: 'matched',
      reason: isInteraction
        ? '命中交互事件监听规则，将投递至目标会话'
        : mentioned
          ? '命中 @ 提及监听规则，将投递至目标会话'
          : '命中消息监听规则，将投递至目标会话',
      ...(compatibilitySummary ? { compatibility: compatibilitySummary } : {}),
    }
  })

  // Dynamic actions evaluation for THIS event & permissions
  const actionNames = new Set(['reply', 'send'])
  if (platform) {
    for (const a of declaredActions(platform)) actionNames.add(a)
  }
  if (Array.isArray(scope?.actions)) {
    for (const a of scope.actions) actionNames.add(a)
  }
  const actions = [...actionNames].map((name) =>
    evaluateAction(name, {
      platform,
      event,
      isInteraction,
      kind,
      mentioned,
      self,
      scope,
      permissions,
      now: currentNow,
    }),
  )

  return {
    sideEffects: false,
    eventSummary: {
      type,
      version,
      kind,
      segments,
      mentioned,
      hasParts,
      partsCount,
      ...(event.interactionId !== undefined
        ? { interactionId: event.interactionId }
        : {}),
      ...(event.action !== undefined ? { action: event.action } : {}),
    },
    matches,
    actions,
  }
}

// Built-in sample scenarios for `world binding explain --sample <type>` and UI previews.
export const SAMPLE_SCENARIOS = Object.freeze({
  'group-message': {
    label: '普通群消息',
    platformManifest: manifests.discord,
    consumerManifest: PENGUIN_IM_CONSUMER,
    scope: { on: 'dc1/project', kind: 'group', receive: 'all', actions: ['reply'] },
    event: {
      type: 'message.created',
      version: 1,
      channel: {
        platform: 'discord',
        bot: 'demo',
        kind: 'group',
        peer: 'project',
        topic: null,
      },
      messageId: 'm1',
      sender: 'alice',
      self: false,
      mentioned: false,
      text: '大家好，今天同步一下进度',
    },
    bindings: [
      { bindingName: 'team-mention', sessionId: 'sess-team', match: 'mention' },
      { bindingName: 'team-observer', sessionId: 'sess-audit', match: 'message' },
    ],
    permissions: { proactive: 'unknown' },
  },
  mention: {
    label: '群聊 @ 点名',
    platformManifest: manifests.discord,
    consumerManifest: PENGUIN_IM_CONSUMER,
    scope: {
      on: 'dc1/project/thread/42',
      kind: 'group',
      segments: ['thread', '42'],
      receive: 'all',
      actions: ['reply', 'reaction.add'],
    },
    event: {
      type: 'message.created',
      version: 2,
      channel: {
        platform: 'discord',
        bot: 'demo',
        kind: 'group',
        peer: 'project',
        topic: null,
        segments: ['thread', '42'],
      },
      messageId: 'm2',
      sender: 'alice',
      self: false,
      mentioned: true,
      text: '帮我检查一下发布清单',
    },
    bindings: [
      { bindingName: 'thread-mention', sessionId: 'sess-thread', match: 'mention' },
      { bindingName: 'thread-buttons', sessionId: 'sess-approval', match: 'interaction' },
    ],
    permissions: { proactive: 'unknown' },
  },
  'rich-parts': {
    label: '带提及的结构化消息链',
    platformManifest: manifests.discord,
    consumerManifest: PENGUIN_IM_CONSUMER,
    scope: {
      on: 'dc1/project',
      kind: 'group',
      receive: 'all',
      actions: ['reply', 'reaction.add'],
    },
    event: {
      type: 'message.created',
      version: 1,
      channel: {
        platform: 'discord',
        bot: 'demo',
        kind: 'group',
        peer: 'project',
        topic: null,
      },
      messageId: 'm3',
      sender: 'alice',
      self: false,
      mentioned: true,
      text: '@bob hello',
      parts: [
        { type: 'mention', target: 'bob' },
        { type: 'text', text: 'hello' },
      ],
    },
    bindings: [
      {
        bindingName: 'legacy-text-only',
        sessionId: 'sess-legacy',
        match: 'mention',
        consumerManifest: PENGUIN_IM_CONSUMER,
      },
      {
        bindingName: 'parts-strict-legacy',
        sessionId: 'sess-strict',
        match: 'mention',
        requiredFields: ['parts'],
        consumerManifest: PENGUIN_IM_CONSUMER,
      },
      {
        bindingName: 'rich-im-handler',
        sessionId: 'sess-rich',
        match: 'mention',
        requiredFields: ['parts'],
        consumerManifest: PENGUIN_IM_RICH_CONSUMER,
      },
    ],
    permissions: { proactive: 'denied' },
  },
  interaction: {
    label: '话题按钮交互点击',
    platformManifest: manifests.discord,
    consumerManifest: PENGUIN_IM_CONSUMER,
    scope: {
      on: 'dc1/project/thread/42',
      kind: 'group',
      segments: ['thread', '42'],
      receive: 'all',
      actions: ['reply'],
    },
    event: {
      type: 'interaction.created',
      version: 2,
      channel: {
        platform: 'discord',
        bot: 'demo',
        kind: 'group',
        peer: 'project',
        topic: null,
        segments: ['thread', '42'],
      },
      interactionId: 'c1',
      sender: 'alice',
      action: 'button.confirm',
      value: 'approve',
    },
    bindings: [
      {
        bindingName: 'legacy-im-binding',
        sessionId: 'sess-legacy',
        match: 'interaction',
        consumerManifest: PENGUIN_IM_CONSUMER,
      },
      {
        bindingName: 'rich-approval-binding',
        sessionId: 'sess-approval',
        match: 'interaction',
        consumerManifest: PENGUIN_IM_RICH_CONSUMER,
      },
      {
        bindingName: 'thread-text-binding',
        sessionId: 'sess-text',
        match: 'mention',
        consumerManifest: PENGUIN_IM_RICH_CONSUMER,
      },
    ],
    permissions: { proactive: 'unknown' },
  },
  board: {
    label: '看板只读资源消息',
    platformManifest: manifests.board,
    consumerManifest: PENGUIN_IM_CONSUMER,
    scope: {
      on: 'board1/sprint',
      kind: 'board',
      receive: 'all',
      actions: [],
    },
    event: {
      type: 'message.created',
      version: 2,
      channel: {
        platform: 'board',
        bot: 'board1',
        kind: 'board',
        peer: 'sprint',
        topic: null,
      },
      messageId: 'b1',
      sender: 'alice',
      self: false,
      mentioned: false,
      text: '卡片 #42 已移至待验收',
    },
    bindings: [
      {
        bindingName: 'im-connector',
        sessionId: 'sess-im',
        match: 'message',
        consumerManifest: PENGUIN_IM_CONSUMER,
      },
      {
        bindingName: 'board-audit-watcher',
        sessionId: 'sess-audit',
        match: 'message',
        consumerManifest: BOARD_AUDIT_CONSUMER,
      },
    ],
    permissions: {},
  },
})
