import { requireThat } from './event.mjs'

const RESOURCE_KINDS = Object.freeze([
  'private',
  'group',
  'resource',
  'video',
  'post',
  'board',
])
const EVENT_TYPES = Object.freeze(['message.created', 'interaction.created'])

function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value
  Object.freeze(value)
  for (const v of Object.values(value)) deepFreeze(v)
  return value
}

// Declarative Single Source of Truth for every platform adapter.
// Each manifest declares supported resources, events, actions, extensions,
// and dynamic conditions without leaking credentials or raw platform IDs.
export const manifests = deepFreeze({
  qq: {
    platform: 'qq',
    adapter: 'qq-receiver',
    readOnly: false,
    supportedResources: [
      { kind: 'private', maxDepth: 0 },
      { kind: 'group', maxDepth: 0 },
    ],
    supportedEvents: [
      {
        type: 'message.created',
        versions: [1],
        optionalFields: ['media', 'original', 'canRotate'],
        matchFilters: ['mention', 'message'],
      },
    ],
    requiredActions: [],
    optionalActions: ['reply', 'send', 'media.read'],
    platformSpecificActions: ['qq.permissions', 'qq.group.state'],
    dynamicConditions: {
      reply: '需处于原消息 60s 回复有效窗口内，群聊需被 @ 提及且为独占订阅',
      send: '需开启本地主动发送并实时核验 QQ 主动消息权限为 allowed',
      'media.read': '需原事件携带媒体且处于待处理投递队头及 60s 有效期内',
      'qq.permissions': '需已配置权限查询并在就绪状态下刷新',
      'qq.group.state': '由 QQ 网关推送或按需核验群消息接收范围与主动消息开关',
    },
  },
  feishu: {
    platform: 'feishu',
    adapter: 'feishu-receiver',
    readOnly: false,
    supportedResources: [
      { kind: 'private', maxDepth: 0 },
      { kind: 'group', maxDepth: 2, segmentKinds: ['thread'] },
    ],
    supportedEvents: [
      {
        type: 'message.created',
        versions: [1, 2],
        optionalFields: ['original', 'canRotate'],
        matchFilters: ['mention', 'message'],
      },
    ],
    requiredActions: [],
    optionalActions: ['reply', 'send', 'history'],
    platformSpecificActions: ['reaction.add'],
    dynamicConditions: {
      reply: '群聊需被 @ 提及，且处于原消息 60s 回复窗口内（单事件最多 4 条）',
      send: '仅在显式开启 send 的根群聊作用域可用，不支持话题子路径',
      history: '仅在显式开启 history 且 receive=all 的话题(thread)作用域可用',
      'reaction.add': '需命中声明的表情枚举并持有对应事件投递队头回执(60s)',
    },
  },
  telegram: {
    platform: 'telegram',
    adapter: 'telegram-receiver',
    readOnly: false,
    supportedResources: [
      { kind: 'private', maxDepth: 2, segmentKinds: ['topic'] },
      { kind: 'group', maxDepth: 2, segmentKinds: ['topic'] },
    ],
    supportedEvents: [
      {
        type: 'message.created',
        versions: [1, 2],
        optionalFields: ['parts', 'original', 'canRotate'],
        matchFilters: ['mention', 'message'],
      },
    ],
    requiredActions: [],
    optionalActions: ['reply', 'send'],
    platformSpecificActions: [],
    dynamicConditions: {
      reply: '群聊需被 @ 提及或回复机器人消息，且处于原消息 60s 回复窗口内',
      send: '需在该私聊/群聊/话题显式开启 send 权限',
    },
  },
  discord: {
    platform: 'discord',
    adapter: 'discord-receiver',
    readOnly: false,
    supportedResources: [
      { kind: 'private', maxDepth: 0 },
      { kind: 'group', maxDepth: 2, segmentKinds: ['thread'] },
    ],
    supportedEvents: [
      {
        type: 'message.created',
        versions: [1, 2],
        optionalFields: ['media', 'parts', 'original', 'canRotate'],
        matchFilters: ['mention', 'message'],
      },
      {
        type: 'interaction.created',
        versions: [2],
        optionalFields: ['value', 'targetMessageId', 'original', 'canRotate'],
        matchFilters: ['interaction'],
      },
    ],
    requiredActions: [],
    optionalActions: ['reply', 'send', 'history'],
    platformSpecificActions: ['reaction.add', 'discord.defer'],
    dynamicConditions: {
      reply: '群聊普通消息需被 @ 提及，或为已启用的交互事件，且在 60s 窗口内',
      send: '需显式开启 send，单条消息限制 2000 字符',
      history: '需显式开启 history 且 receive=all',
      'reaction.add': '需命中声明的表情枚举并持有事件投递队头回执(60s)',
      'discord.defer': '交互事件需在 3000ms 内完成延迟确认(defer)',
    },
  },
  'lark-cli': {
    platform: 'lark-cli',
    adapter: 'lark-cli-adapter',
    readOnly: false,
    supportedResources: [
      { kind: 'private', maxDepth: 0 },
      { kind: 'group', maxDepth: 2, segmentKinds: ['thread'] },
    ],
    supportedEvents: [
      {
        type: 'message.created',
        versions: [1, 2],
        optionalFields: ['media', 'parts', 'original', 'canRotate'],
        matchFilters: ['mention', 'message'],
      },
      {
        type: 'interaction.created',
        versions: [2],
        optionalFields: ['value', 'targetMessageId', 'original', 'canRotate'],
        matchFilters: ['interaction'],
      },
    ],
    requiredActions: [],
    optionalActions: ['reply', 'send', 'history'],
    platformSpecificActions: ['reaction.add'],
    dynamicConditions: {
      reply: '通过 lark-cli 子进程执行，若开启 confirmWrite 则需先通过写确认',
      send: '需显式开启 send，支持 dry-run 与写操作确认护栏',
      history: '需显式开启 history 且 receive=all',
      'reaction.add': '需命中声明的表情枚举并持有事件投递队头回执(60s)',
    },
  },
  board: {
    platform: 'board',
    adapter: 'board-readonly',
    readOnly: true,
    supportedResources: [
      {
        kind: 'board',
        maxDepth: 4,
        segmentKinds: ['column', 'card', 'thread'],
      },
    ],
    supportedEvents: [
      {
        type: 'message.created',
        versions: [2],
        optionalFields: ['parts'],
        matchFilters: ['message'],
      },
    ],
    requiredActions: [],
    optionalActions: [],
    platformSpecificActions: [],
    dynamicConditions: {
      reply: '只读看板适配器不支持任何写动作',
      send: '只读看板适配器不支持任何写动作',
    },
  },
})

const PLATFORM_ALIASES = Object.freeze({
  qq: 'qq',
  feishu: 'feishu',
  telegram: 'telegram',
  discord: 'discord',
  'lark-cli': 'lark-cli',
  lark: 'lark-cli',
  board: 'board',
  'board-readonly': 'board',
  boardcli: 'board',
})

export function validateManifest(manifest) {
  requireThat(manifest && typeof manifest === 'object', 'invalid_manifest')
  requireThat(
    typeof manifest.platform === 'string' && manifest.platform.length > 0,
    'invalid_manifest_platform',
  )
  requireThat(
    typeof manifest.adapter === 'string' && manifest.adapter.length > 0,
    'invalid_manifest_adapter',
  )
  requireThat(typeof manifest.readOnly === 'boolean', 'invalid_manifest_readonly')
  requireThat(
    Array.isArray(manifest.supportedResources) &&
      manifest.supportedResources.length > 0,
    'invalid_manifest_resources',
  )
  for (const res of manifest.supportedResources) {
    requireThat(
      res &&
        RESOURCE_KINDS.includes(res.kind) &&
        Number.isSafeInteger(res.maxDepth) &&
        res.maxDepth >= 0 &&
        res.maxDepth <= 32,
      'invalid_manifest_resource',
    )
    if (res.segmentKinds !== undefined) {
      requireThat(
        Array.isArray(res.segmentKinds) &&
          res.segmentKinds.every((k) => typeof k === 'string' && k.length > 0),
        'invalid_manifest_segment_kinds',
      )
    }
  }
  requireThat(
    Array.isArray(manifest.supportedEvents) &&
      manifest.supportedEvents.length > 0,
    'invalid_manifest_events',
  )
  for (const ev of manifest.supportedEvents) {
    requireThat(
      ev &&
        EVENT_TYPES.includes(ev.type) &&
        Array.isArray(ev.versions) &&
        ev.versions.length > 0 &&
        ev.versions.every((v) => Number.isSafeInteger(v) && v >= 1),
      'invalid_manifest_event',
    )
  }
  for (const listName of [
    'requiredActions',
    'optionalActions',
    'platformSpecificActions',
  ]) {
    requireThat(
      Array.isArray(manifest[listName]) &&
        manifest[listName].every((a) => typeof a === 'string' && a.length > 0),
      'invalid_manifest_actions',
    )
  }
  if (manifest.readOnly) {
    const writeActions = ['reply', 'send', 'reaction.add']
    const declared = [
      ...manifest.requiredActions,
      ...manifest.optionalActions,
      ...manifest.platformSpecificActions,
    ]
    requireThat(
      !declared.some((a) => writeActions.includes(a)),
      'readonly_manifest_cannot_declare_writes',
    )
  }
  return manifest
}

export function getManifest(platform, mode) {
  if (typeof mode === 'string' && mode.startsWith('cli:lark'))
    return manifests['lark-cli']
  if (typeof platform !== 'string') return undefined
  const key = PLATFORM_ALIASES[platform.toLowerCase()]
  return key ? manifests[key] : undefined
}

export function listManifests() {
  return Object.values(manifests)
}

export function declaredActions(manifest) {
  validateManifest(manifest)
  return [
    ...new Set([
      ...manifest.requiredActions,
      ...manifest.optionalActions,
      ...manifest.platformSpecificActions,
    ]),
  ]
}

export function declaredMatchFilters(manifest) {
  validateManifest(manifest)
  const filters = new Set()
  for (const ev of manifest.supportedEvents) {
    for (const f of ev.matchFilters ?? []) filters.add(f)
  }
  return [...filters]
}
