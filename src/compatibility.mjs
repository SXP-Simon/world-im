import { requireThat } from './event.mjs'
import { declaredActions, getManifest, validateManifest } from './manifests.mjs'

const RESOURCE_KINDS = new Set(['resource', 'video', 'post', 'board'])
const WRITE_ACTIONS = new Set(['reply', 'send', 'reaction.add'])

function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value
  Object.freeze(value)
  for (const v of Object.values(value)) deepFreeze(v)
  return value
}

// Legacy text-only IM consumer (mirrors current penguin-harness-im-connector delivery.ts).
// Accepts private/group messages (flat v1 and thread/topic v2), drops structured parts,
// and rejects interaction.created and non-chat resource kinds like board.
export const PENGUIN_IM_CONSUMER = deepFreeze({
  consumer: 'penguin-im',
  supportsInteractions: false,
  supportsParts: false,
  accepts: [
    {
      kind: 'private',
      segments: null,
      eventType: 'message.created',
      versions: [1],
      fields: ['text', 'mentioned', 'sender', 'media'],
    },
    {
      kind: 'private',
      segments: ['topic', '*'],
      eventType: 'message.created',
      versions: [2],
      fields: ['text', 'mentioned', 'sender', 'media'],
    },
    {
      kind: 'group',
      segments: null,
      eventType: 'message.created',
      versions: [1],
      fields: ['text', 'mentioned', 'sender', 'media'],
    },
    {
      kind: 'group',
      segments: ['thread', '*'],
      eventType: 'message.created',
      versions: [2],
      fields: ['text', 'mentioned', 'sender', 'media'],
    },
    {
      kind: 'group',
      segments: ['topic', '*'],
      eventType: 'message.created',
      versions: [2],
      fields: ['text', 'mentioned', 'sender', 'media'],
    },
  ],
})

// Upgraded IM consumer supporting structured message chains (parts) and interaction.created.
export const PENGUIN_IM_RICH_CONSUMER = deepFreeze({
  consumer: 'penguin-im-rich',
  supportsInteractions: true,
  supportsParts: true,
  accepts: [
    {
      kind: 'private',
      segments: null,
      eventType: 'message.created',
      versions: [1],
      fields: ['text', 'mentioned', 'sender', 'media', 'parts'],
    },
    {
      kind: 'private',
      segments: ['topic', '*'],
      eventType: 'message.created',
      versions: [2],
      fields: ['text', 'mentioned', 'sender', 'media', 'parts'],
    },
    {
      kind: 'group',
      segments: null,
      eventType: 'message.created',
      versions: [1],
      fields: ['text', 'mentioned', 'sender', 'media', 'parts'],
    },
    {
      kind: 'group',
      segments: ['thread', '*'],
      eventType: 'message.created',
      versions: [2],
      fields: ['text', 'mentioned', 'sender', 'media', 'parts'],
    },
    {
      kind: 'group',
      segments: ['topic', '*'],
      eventType: 'message.created',
      versions: [2],
      fields: ['text', 'mentioned', 'sender', 'media', 'parts'],
    },
    {
      kind: 'private',
      segments: null,
      eventType: 'interaction.created',
      versions: [2],
      fields: ['interactionId', 'action', 'value', 'sender', 'targetMessageId'],
    },
    {
      kind: 'private',
      segments: ['topic', '*'],
      eventType: 'interaction.created',
      versions: [2],
      fields: ['interactionId', 'action', 'value', 'sender', 'targetMessageId'],
    },
    {
      kind: 'group',
      segments: null,
      eventType: 'interaction.created',
      versions: [2],
      fields: ['interactionId', 'action', 'value', 'sender', 'targetMessageId'],
    },
    {
      kind: 'group',
      segments: ['thread', '*'],
      eventType: 'interaction.created',
      versions: [2],
      fields: ['interactionId', 'action', 'value', 'sender', 'targetMessageId'],
    },
    {
      kind: 'group',
      segments: ['topic', '*'],
      eventType: 'interaction.created',
      versions: [2],
      fields: ['interactionId', 'action', 'value', 'sender', 'targetMessageId'],
    },
  ],
})

// Read-only audit consumer dedicated to non-chat board resources.
export const BOARD_AUDIT_CONSUMER = deepFreeze({
  consumer: 'board-audit',
  supportsInteractions: false,
  supportsParts: true,
  accepts: [
    {
      kind: 'board',
      segments: null,
      eventType: 'message.created',
      versions: [2],
      fields: ['text', 'mentioned', 'sender', 'parts'],
    },
    {
      kind: 'board',
      segments: ['**'],
      eventType: 'message.created',
      versions: [2],
      fields: ['text', 'mentioned', 'sender', 'parts'],
    },
  ],
})

export const consumerPresets = deepFreeze({
  'penguin-im': PENGUIN_IM_CONSUMER,
  'penguin-im-rich': PENGUIN_IM_RICH_CONSUMER,
  'board-audit': BOARD_AUDIT_CONSUMER,
})

function resolveConsumer(consumerManifest) {
  if (typeof consumerManifest === 'string') {
    const preset = consumerPresets[consumerManifest]
    requireThat(preset, 'unknown_consumer_preset')
    return preset
  }
  requireThat(
    consumerManifest &&
      typeof consumerManifest === 'object' &&
      typeof consumerManifest.consumer === 'string' &&
      consumerManifest.consumer.length > 0 &&
      Array.isArray(consumerManifest.accepts),
    'invalid_consumer_manifest',
  )
  return consumerManifest
}

function resolvePlatform(platformManifest) {
  if (typeof platformManifest === 'string') {
    const found = getManifest(platformManifest)
    requireThat(found, 'unknown_platform_manifest')
    return found
  }
  return validateManifest(platformManifest)
}

function segmentsMatch(pattern, actual) {
  const hasActual = Array.isArray(actual) && actual.length > 0
  if (pattern === undefined || pattern === null) return !hasActual
  if (pattern === '*' || pattern === '**') return true
  if (!Array.isArray(pattern)) return false
  if (pattern.length === 0) return !hasActual
  if (pattern.length === 1 && pattern[0] === '**') return true
  if (pattern.length === 1 && pattern[0] === '*') return hasActual
  if (!hasActual) return false
  if (pattern.at(-1) === '**') {
    const prefix = pattern.slice(0, -1)
    if (actual.length < prefix.length) return false
    return prefix.every((p, i) => p === '*' || p === actual[i])
  }
  if (pattern.length !== actual.length) return false
  return pattern.every((p, i) => p === '*' || p === actual[i])
}

function inferEventType(spec) {
  if (spec.eventType) return spec.eventType
  if (spec.type) return spec.type
  if (spec.match === 'interaction') return 'interaction.created'
  return 'message.created'
}

function inferVersion(spec, eventType, kind, segments) {
  if (spec.version !== undefined) return spec.version
  if (eventType === 'interaction.created') return 2
  if (Array.isArray(segments) && segments.length > 0) return 2
  if (RESOURCE_KINDS.has(kind)) return 2
  return 1
}

/**
 * Check compatibility between a PlatformManifest, a ConsumerManifest, and a binding specification.
 * Pure, side-effect-free evaluation returning compatible | degraded | incompatible with Chinese reasons.
 */
export function checkCompatibility(
  platformManifestInput,
  consumerManifestInput,
  bindingSpec,
) {
  const platform = resolvePlatform(platformManifestInput)
  const consumer = resolveConsumer(consumerManifestInput)
  requireThat(bindingSpec && typeof bindingSpec === 'object', 'invalid_binding_spec')

  const kind = bindingSpec.kind ?? 'group'
  const segments =
    Array.isArray(bindingSpec.segments) && bindingSpec.segments.length > 0
      ? bindingSpec.segments
      : null
  const eventType = inferEventType(bindingSpec)
  const version = inferVersion(bindingSpec, eventType, kind, segments)
  const requestedFields = new Set(bindingSpec.fields ?? [])
  if (bindingSpec.hasParts === true) requestedFields.add('parts')
  const requiredFields = [...new Set(bindingSpec.requiredFields ?? [])]
  const requestedActions = [...new Set(bindingSpec.actions ?? [])]

  // 1. Platform-side resource check
  const platformResource = platform.supportedResources.find(
    (r) => r.kind === kind,
  )
  if (!platformResource) {
    return {
      status: 'incompatible',
      code: 'platform_unsupported_kind',
      reason: `平台适配器 ${platform.adapter} 不支持资源类型 "${kind}"`,
      warnings: [],
      missingFields: [],
    }
  }
  if (segments) {
    if (segments.length > platformResource.maxDepth) {
      return {
        status: 'incompatible',
        code: 'platform_unsupported_segments',
        reason: `平台适配器 ${platform.adapter} 对资源 "${kind}" 仅支持最多 ${platformResource.maxDepth} 层路径段，当前提供了 ${segments.length} 层`,
        warnings: [],
        missingFields: [],
      }
    }
    if (
      Array.isArray(platformResource.segmentKinds) &&
      platformResource.segmentKinds.length > 0 &&
      !platformResource.segmentKinds.includes(segments[0])
    ) {
      return {
        status: 'incompatible',
        code: 'platform_unsupported_segments',
        reason: `平台适配器 ${platform.adapter} 不支持子路径段 "${segments[0]}"（仅支持：${platformResource.segmentKinds.join('、')}）`,
        warnings: [],
        missingFields: [],
      }
    }
  }

  // 2. Platform-side event & version check
  const platformEvent = platform.supportedEvents.find(
    (e) => e.type === eventType,
  )
  if (!platformEvent) {
    return {
      status: 'incompatible',
      code: 'platform_unsupported_event',
      reason: `平台适配器 ${platform.adapter} 不产生事件类型 "${eventType}"`,
      warnings: [],
      missingFields: [],
    }
  }
  if (!platformEvent.versions.includes(version)) {
    return {
      status: 'incompatible',
      code: 'platform_unsupported_version',
      reason: `平台适配器 ${platform.adapter} 的事件 "${eventType}" 仅支持版本 ${platformEvent.versions.join('/')}，不支持 v${version}`,
      warnings: [],
      missingFields: [],
    }
  }
  if (
    bindingSpec.match &&
    Array.isArray(platformEvent.matchFilters) &&
    !platformEvent.matchFilters.includes(bindingSpec.match)
  ) {
    return {
      status: 'incompatible',
      code: 'platform_unsupported_match',
      reason: `平台适配器 ${platform.adapter} 的事件 "${eventType}" 不支持筛选条件 "${bindingSpec.match}"`,
      warnings: [],
      missingFields: [],
    }
  }

  // 3. Platform-side requested actions check
  if (requestedActions.length > 0) {
    const allowed = new Set(declaredActions(platform))
    for (const action of requestedActions) {
      if (platform.readOnly && WRITE_ACTIONS.has(action)) {
        return {
          status: 'incompatible',
          code: 'platform_read_only',
          reason: `平台适配器 ${platform.adapter} 为只读模式（readOnly），不支持写动作 "${action}"`,
          warnings: [],
          missingFields: [],
        }
      }
      if (!allowed.has(action)) {
        return {
          status: 'incompatible',
          code: 'platform_unsupported_action',
          reason: `平台适配器 ${platform.adapter} 未声明动作 "${action}"`,
          warnings: [],
          missingFields: [],
        }
      }
    }
  }

  // 4. Consumer-side kind check
  const kindRules = consumer.accepts.filter(
    (rule) => rule.kind === '*' || rule.kind === kind,
  )
  if (kindRules.length === 0) {
    return {
      status: 'incompatible',
      code: 'invalid_kind',
      reason: `消费者 ${consumer.consumer} 不接受资源类型 "${kind}"（仅接受：${[
        ...new Set(consumer.accepts.map((r) => r.kind)),
      ].join('、')}）`,
      warnings: [],
      missingFields: [],
    }
  }

  // 5. Consumer-side eventType check
  const eventRules = kindRules.filter(
    (rule) => rule.eventType === '*' || rule.eventType === eventType,
  )
  if (
    eventRules.length === 0 ||
    (eventType === 'interaction.created' &&
      consumer.supportsInteractions === false)
  ) {
    return {
      status: 'incompatible',
      code: 'unsupported_event',
      reason:
        eventType === 'interaction.created'
          ? `消费者 ${consumer.consumer} 不支持交互事件 "interaction.created"（例如按钮或卡片点击）`
          : `消费者 ${consumer.consumer} 不支持事件类型 "${eventType}"`,
      warnings: [],
      missingFields: [],
    }
  }

  // 6. Consumer-side segments check
  const segmentRules = eventRules.filter((rule) =>
    segmentsMatch(rule.segments, segments),
  )
  if (segmentRules.length === 0) {
    return {
      status: 'incompatible',
      code: 'unsupported_segments',
      reason: `消费者 ${consumer.consumer} 不支持路径段 ${segments ? JSON.stringify(segments) : '（无子路径）'}`,
      warnings: [],
      missingFields: [],
    }
  }

  // 7. Consumer-side version check
  const matchedRule = segmentRules.find((rule) =>
    Array.isArray(rule.versions) ? rule.versions.includes(version) : true,
  )
  if (!matchedRule) {
    const supportedVersions = [
      ...new Set(segmentRules.flatMap((r) => r.versions ?? [])),
    ]
    return {
      status: 'incompatible',
      code: 'unsupported_version',
      reason: `消费者 ${consumer.consumer} 仅支持事件 "${eventType}" 版本 ${supportedVersions.join('/')}，不支持 v${version}`,
      warnings: [],
      missingFields: [],
    }
  }

  // 8. Field preservation & required fields check
  const preservedFields = new Set(matchedRule.fields ?? [])
  if (consumer.supportsParts === false) preservedFields.delete('parts')
  else if (
    consumer.supportsParts === true &&
    eventType === 'message.created'
  ) {
    preservedFields.add('parts')
  }

  const allRequired = [
    ...new Set([...requiredFields, ...(matchedRule.requiredFields ?? [])]),
  ]
  const missingFields = allRequired.filter((f) => !preservedFields.has(f))
  if (missingFields.length > 0) {
    return {
      status: 'incompatible',
      code: 'missing_required_field',
      reason: `绑定规则依赖必需字段 [${missingFields.join('、')}]，但消费者 ${consumer.consumer} 不保留这些字段（当前仅保留：${[...preservedFields].join('、')}）`,
      warnings: [],
      missingFields,
      matchedRule,
    }
  }

  const droppedFields = [...requestedFields].filter(
    (f) => !preservedFields.has(f),
  )
  if (droppedFields.length > 0) {
    const hasPartsDropped = droppedFields.includes('parts')
    const warnings = droppedFields.map((field) =>
      field === 'parts'
        ? `消费者 ${consumer.consumer} 未启用结构化消息链 parts，投递时将丢弃 parts 仅保留纯文本正文`
        : `消费者 ${consumer.consumer} 不保留可选字段 "${field}"，投递时该字段将被忽略`,
    )
    return {
      status: 'degraded',
      code: hasPartsDropped ? 'parts_dropped' : 'fields_dropped',
      reason: warnings[0],
      warnings,
      missingFields: [],
      matchedRule,
    }
  }

  return {
    status: 'compatible',
    code: 'ok',
    reason: `平台 ${platform.adapter} 与消费者 ${consumer.consumer} 完全兼容（${kind} / ${eventType} v${version}）`,
    warnings: [],
    missingFields: [],
    matchedRule,
  }
}
