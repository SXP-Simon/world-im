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
    setupGuide: {
      displayName: 'QQ 机器人',
      tagline: '把 AI 请进你的 QQ 群或私聊，群里 @ 它就会乖乖回答问题',
      helpUrl: 'https://q.qq.com/',
      helpLabel: '打开 QQ 开放平台后台',
      supportsQrScan: true,
      quickstartSteps: [
        '打开 QQ 开放平台创建一个机器人，记下 AppID 和 AppSecret（也可以直接扫码快速绑定）。',
        '把下面的密钥填好后点「先测试连接」，确认密钥和权限都没问题再保存。',
        '把机器人拉进你的 QQ 群，在群里发一句「@机器人 你好」，这个群就会自动出现在列表里。',
      ],
      fields: [
        {
          key: 'appId',
          label: '机器人 AppID',
          placeholder: '例如 102030405',
          hint: '在 QQ 开放平台「开发管理」页面复制的一串纯数字编号。',
          required: true,
          secret: false,
        },
        {
          key: 'appSecret',
          label: '机器人密钥（AppSecret）',
          placeholder: '粘贴开放平台生成的 AppSecret',
          hint: '只保存在你自己的电脑里，测试和复制诊断信息时都会自动打码隐藏。',
          required: true,
          secret: true,
        },
      ],
      checklist: [
        {
          id: 'qq_sandbox_or_group',
          title: '已把测试群或自己的 QQ 号加入机器人可用范围',
          detail: '未上线前，需要在 QQ 开放平台「沙箱配置」里添加测试群或测试成员。',
        },
        {
          id: 'qq_event_subscription',
          title: '已开启「群聊 @ 消息」与「私聊消息」事件',
          detail: '没勾选消息事件时，机器人连上了也收不到大家的发言。',
        },
        {
          id: 'qq_whitelist_safe',
          title: '了解默认安全白名单规则',
          detail: '刚加进来的群默认只记录不乱插嘴，等你手动绑定 AI 对话后才会回复。',
        },
      ],
      troubleshooting: [
        {
          symptom: '在 QQ 群里 @ 机器人，但是完全没反应',
          cause: '可能是还没在开放平台开启群聊 @ 消息事件，或者这个群还没绑定对话。',
          fix: '先检查「我的机器人与群」里是否出现了「刚发现 · 待绑定」，再确认开放平台已勾选群消息事件。',
        },
        {
          symptom: '测试连接提示 AppID 或 AppSecret 不正确',
          cause: '复制时多带了空格，或者错把机器人 QQ 号当成了 AppID。',
          fix: '回到 QQ 开放平台「开发管理」重新复制纯数字 AppID 与完整 AppSecret。',
        },
        {
          symptom: 'AI 思考太久，最后提示回复已过期',
          cause: 'QQ 规定单条消息的快捷回复窗口只有 60 秒，超时后不会擅自群发打扰大家。',
          fix: '把问题拆短一点再问，或在确认安全后为该群单独开启主动发送权限。',
        },
      ],
      friendlyHint:
        '不用手动找群号！保存配置后去 QQ 群里 @ 一下机器人，这个群就会自动出现在「我的机器人与群」里，而且默认不会乱说话。',
      capabilitiesSummary: [
        '支持 QQ 群聊 @ 回复与 1 对 1 私聊对话',
        '支持读取群友发来的图片、语音等附件消息',
        '默认安全白名单：未绑定的新群只自动发现、不自动回复',
      ],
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
    setupGuide: {
      displayName: '飞书机器人',
      tagline: '连接飞书群聊和话题串，帮你整理讨论、回答提问，还能贴表情回应',
      helpUrl: 'https://open.feishu.cn/app',
      helpLabel: '打开飞书开放平台后台',
      supportsQrScan: false,
      quickstartSteps: [
        '在飞书开放平台创建一个企业自建应用，并添加「机器人」能力，复制 App ID 和 App Secret。',
        '在「事件与回调」里开启长连接并订阅接收消息事件，然后在这里填好密钥并点「先测试连接」。',
        '把机器人拉进飞书群并 @ 它发一句话，群聊就会自动出现，再给它选一个 AI 对话即可。',
      ],
      fields: [
        {
          key: 'appId',
          label: '飞书 App ID',
          placeholder: '例如 cli_a1b2c3d4e5f6',
          hint: '在飞书开放平台「凭证与基础信息」里复制，通常以 cli_ 开头。',
          required: true,
          secret: false,
        },
        {
          key: 'appSecret',
          label: '飞书 App Secret',
          placeholder: '粘贴应用密钥 App Secret',
          hint: '仅保存在本机安全存储中，不会出现在日志或诊断复制文本里。',
          required: true,
          secret: true,
        },
      ],
      checklist: [
        {
          id: 'feishu_bot_enabled',
          title: '已在应用能力中开启「机器人」',
          detail: '没有开启机器人能力时，飞书群里搜不到这个应用。',
        },
        {
          id: 'feishu_long_connection',
          title: '事件订阅方式已选「使用长连接接收事件」并订阅 im.message.receive_v1',
          detail: '使用长连接无需公网域名，本机直接就能收到飞书消息。',
        },
        {
          id: 'feishu_publish_version',
          title: '修改权限或事件后已发布一个应用版本',
          detail: '飞书后台改完权限必须点「创建版本并发布」才会真正生效。',
        },
      ],
      troubleshooting: [
        {
          symptom: '在飞书群里搜不到刚建好的机器人',
          cause: '应用还没开启「机器人」能力，或还没有发布可用版本。',
          fix: '到飞书开放平台开启机器人能力，并在「版本管理与发布」中发布一次。',
        },
        {
          symptom: '能把机器人拉进群，但 @ 它没有反应',
          cause: '常见原因是没有订阅 im.message.receive_v1 消息事件，或未选择长连接模式。',
          fix: '在「事件与回调」选择长连接接收事件，添加「接收消息 v2.0」后重新发布版本。',
        },
        {
          symptom: '提示权限不足，无法发消息或加表情',
          cause: '缺少「获取与发送单聊、群组消息」等基础通讯权限。',
          fix: '在「权限管理」中批量开通消息收发权限并重新发布版本。',
        },
      ],
      friendlyHint:
        '飞书群和群里的话题（Thread）会分开管理，不用担心不同话题聊串；保存密钥后去群里 @ 机器人一句就能自动发现这个群。',
      capabilitiesSummary: [
        '支持飞书私聊、群聊以及群内独立话题串',
        '支持快捷回复、可选主动发消息及表情回应（Reaction）',
        '支持按话题单独开启历史记录查看与绑定独立 AI 对话',
      ],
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
    setupGuide: {
      displayName: 'Telegram 机器人',
      tagline: '只需要一串 BotFather 给的 Token，几秒钟就能在私聊、群组和话题区聊起来',
      helpUrl: 'https://t.me/BotFather',
      helpLabel: '前往 Telegram @BotFather 创建机器人',
      supportsQrScan: false,
      quickstartSteps: [
        '在 Telegram 里找官方机器人 @BotFather，发送 /newbot 按提示起个名字，拿到一串 Bot Token。',
        '把这串 Token 粘贴到下面，点「先测试连接」确认格式没问题后保存。',
        '给机器人发一条私聊消息，或者把它拉进群里 @ 它一下，聊天窗口就会自动出现在列表里。',
      ],
      fields: [
        {
          key: 'botToken',
          label: '机器人令牌（Bot Token）',
          placeholder: '例如 123456789:AAHxxxxxxxxxxxxxxx',
          hint: '由 @BotFather 生成的专属密钥，中间带有一个英文冒号。',
          required: true,
          secret: true,
        },
      ],
      checklist: [
        {
          id: 'tg_token_copied',
          title: '已从 @BotFather 复制完整 Bot Token',
          detail: '包含冒号前面的数字编号和冒号后面的长串字母数字，中间不要有空格。',
        },
        {
          id: 'tg_group_privacy',
          title: '如果要在群里读全部聊天，请确认隐私模式设置',
          detail: '默认只看 @ 机器人和回复它的消息（最省心）；若要观察全群消息需在 @BotFather 里执行 /setprivacy 关闭。',
        },
        {
          id: 'tg_network_ok',
          title: '本机网络可以正常访问 Telegram 服务',
          detail: '如果平时上 Telegram 需要网络代理，请确认本机代理已开启。',
        },
      ],
      troubleshooting: [
        {
          symptom: '测试连接提示 Bot Token 格式不正确',
          cause: '漏复制了冒号前的数字，或者不小心把提示文字一起粘进去了。',
          fix: '回到 @BotFather 对话框，只复制「数字:字母数字」这一整段重新粘贴。',
        },
        {
          symptom: '私聊正常，但拉进群后只有 @ 它才理我',
          cause: 'Telegram 默认开启了群聊隐私保护（Privacy Mode），这是正常的安全设计。',
          fix: '如果只想被点名才回答就不用改；如果想看全群消息，去 @BotFather 发送 /setprivacy 选择 Disable。',
        },
        {
          symptom: '一直显示连接中，收不到任何消息',
          cause: '可能是本机无法直连 Telegram 接口，或者同一个 Token 被别的程序同时占用了。',
          fix: '检查本机网络环境，并确保没有其他机器人程序正在使用同一串 Token。',
        },
      ],
      friendlyHint:
        'Telegram 支持把群里的不同话题（Forum Topic）分别连到不同的 AI 对话，学习、写代码和闲聊可以彻底分开！',
      capabilitiesSummary: [
        '支持私聊、普通群组以及论坛话题（Topic）独立隔离',
        '支持识别 @ 提及、引用回复以及图文混合消息',
        '只需一个 Bot Token 即可接入，上手最快',
      ],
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
    setupGuide: {
      displayName: 'Discord 机器人',
      tagline: '把 AI 接进你的 Discord 频道和子帖，支持 @ 聊天、表情回应和卡片按钮交互',
      helpUrl: 'https://discord.com/developers/applications',
      helpLabel: '打开 Discord 开发者后台',
      supportsQrScan: false,
      quickstartSteps: [
        '打开 Discord Developer Portal 新建应用，进入 Bot 页面点 Reset Token 复制机器人令牌，并开启 Message Content Intent。',
        '在 OAuth2 -> URL Generator 勾选 bot 权限生成邀请链接，把机器人邀请进你的服务器。',
        '把 Bot Token 填到下面并点「先测试连接」，保存后在频道里 @ 机器人发句话即可自动发现该频道。',
      ],
      fields: [
        {
          key: 'botToken',
          label: '机器人令牌（Bot Token）',
          placeholder: '粘贴 Bot 页面生成的完整 Token',
          hint: '在 Developer Portal -> Bot 页面获取，只保存在本机且诊断导出时会自动脱敏。',
          required: true,
          secret: true,
        },
        {
          key: 'appId',
          label: '应用编号 Application ID（可选）',
          placeholder: '例如 123456789012345678',
          hint: '在 General Information 页面可见的 17~20 位纯数字，不填也可以正常使用。',
          required: false,
          secret: false,
        },
      ],
      checklist: [
        {
          id: 'dc_message_intent',
          title: '已在 Bot 页面开启 Message Content Intent',
          detail: '不开启这个开关时，机器人能看到有人发消息但读不到具体文字内容。',
        },
        {
          id: 'dc_server_invite',
          title: '已通过邀请链接把机器人加入目标服务器并赋予发言权限',
          detail: '确认机器人在目标文字频道有「查看频道」和「发送消息」权限。',
        },
        {
          id: 'dc_length_limit',
          title: '了解 Discord 单条消息 2000 字限制',
          detail: '回复特别长时，打开回复规则里的「长消息自动分段」就不会被截断。',
        },
      ],
      troubleshooting: [
        {
          symptom: '机器人在线，但读到的消息内容全是空的',
          cause: '忘记在 Discord 开发者后台打开 Message Content Intent 权限开关。',
          fix: '进入 Developer Portal -> 你的应用 -> Bot -> Privileged Gateway Intents，打开 Message Content Intent 并保存。',
        },
        {
          symptom: '提示 Bot Token 格式不对或登录被拒',
          cause: '复制了 Client Secret 而不是 Bot Token，或者 Token 已被重新重置。',
          fix: '进入 Bot 页面重新点击 Reset Token，复制新生成的三段式长令牌再试。',
        },
        {
          symptom: '点卡片按钮后提示交互超时',
          cause: 'Discord 要求按钮点击必须在 3 秒内收到确认回执。',
          fix: '检查本机网络延迟，保持机器人运行状态后再重新点击按钮。',
        },
      ],
      friendlyHint:
        'Discord 频道里的每个子帖（Thread）都可以单独绑定不同 AI 对话，非常适合把不同项目的讨论分开管理。',
      capabilitiesSummary: [
        '支持私聊、服务器文字频道与子帖（Thread）',
        '支持图片/附件图文消息、表情回应与按钮交互事件',
        '内置 3 秒交互确认保护与按频道隔离的回复规则',
      ],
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
    setupGuide: {
      displayName: '飞书命令行工具（lark-cli）',
      tagline: '通过本机 lark-cli 桥接飞书消息与卡片交互，自带模拟试跑和写前确认护栏',
      helpUrl: 'https://open.feishu.cn/document/',
      helpLabel: '查看飞书开放平台文档',
      supportsQrScan: false,
      quickstartSteps: [
        '先在本机装好并登录 lark-cli 命令行工具，记下飞书应用的 App ID 和 App Secret。',
        '把应用信息填在下面并点「先测试连接」，确认格式和命令行环境准备就绪。',
        '开启流式监听后在飞书群里 @ 机器人发消息，就可以按安全规则自动接入对话。',
      ],
      fields: [
        {
          key: 'appId',
          label: '飞书 App ID',
          placeholder: '例如 cli_a1b2c3d4e5f6',
          hint: '飞书应用凭证，通常以 cli_ 开头。',
          required: true,
          secret: false,
        },
        {
          key: 'appSecret',
          label: '飞书 App Secret',
          placeholder: '粘贴应用密钥 App Secret',
          hint: '仅用于本机鉴权，绝不会输出到日志或复制的诊断报告中。',
          required: true,
          secret: true,
        },
      ],
      checklist: [
        {
          id: 'lark_cli_installed',
          title: '本机终端可以正常运行 lark-cli 命令',
          detail: '在命令行输入 lark-cli --version 能正常打印版本号即可。',
        },
        {
          id: 'lark_cli_write_guard',
          title: '已按需设置写操作确认护栏（confirmWrite）',
          detail: '开启后每次向外发送消息前都会先核对，适合团队重要群聊。',
        },
      ],
      troubleshooting: [
        {
          symptom: '启动后提示找不到 lark-cli 命令',
          cause: '本机尚未安装 lark-cli 或没有加入系统 PATH。',
          fix: '安装 lark-cli 并重启终端，确保命令行能直接执行该命令。',
        },
        {
          symptom: '收到消息了但无法发送回复',
          cause: '可能处于 dry-run 演练模式，或尚未通过写操作确认。',
          fix: '检查是否开启了试跑模式，或确认已批准本次写操作。',
        },
      ],
      friendlyHint:
        '适合喜欢命令行自动化或需要「写前人工确认 + 模拟试跑」双保险的进阶用户，普通用户直接选「飞书机器人」更简单。',
      capabilitiesSummary: [
        '支持飞书私聊、群聊、话题串以及卡片按钮交互事件',
        '支持 dry-run 模拟试跑与写操作确认护栏',
        '支持话题历史读取与表情回应（Reaction）',
      ],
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
    setupGuide: {
      displayName: '只读协作看板',
      tagline: '只看看板动态不改卡片内容，让 AI 帮你盯任务进度、做汇总审计，绝不误操作',
      helpUrl: 'https://github.com/world-im/world-im',
      helpLabel: '查看看板只读接入说明',
      supportsQrScan: false,
      quickstartSteps: [
        '准备好要观察的协作看板编号（Board ID），确认它只需要「只读观察」权限。',
        '填好看板编号后点「先测试连接」，系统会确认它处于安全的只读模式。',
        '把它绑定到你的项目汇总对话，之后看板上的列、卡片和评论动态就会自动汇总过来。',
      ],
      fields: [
        {
          key: 'boardId',
          label: '看板编号（Board ID）',
          placeholder: '例如 board_sprint_42',
          hint: '用来标识要观察的看板，只用于读取动态，不会修改任何卡片。',
          required: true,
          secret: false,
        },
        {
          key: 'token',
          label: '只读访问令牌（可选）',
          placeholder: '如果看板是私密的，可填入只读 Token',
          hint: '公开或本机模拟看板可以留空；填入后会自动保密隐藏。',
          required: false,
          secret: true,
        },
      ],
      checklist: [
        {
          id: 'board_readonly_understood',
          title: '确认该看板仅用于观察和汇总，不会自动回写评论',
          detail: '系统层面已彻底关闭写动作（reply / send），从根源防止 AI 误改看板。',
        },
        {
          id: 'board_audit_consumer',
          title: '使用支持非聊天资源的汇总/审计对话来接收动态',
          detail: '普通聊天对话不处理看板事件，选对接收方就能安心看进度。',
        },
      ],
      troubleshooting: [
        {
          symptom: '尝试让机器人往看板里发回复时被拒绝',
          cause: '只读协作看板本身禁止一切写入动作，这是刻意设计的安全护栏。',
          fix: '如果需要在群里通知大家，请把汇总结果发到对应的 QQ/飞书/Discord 群聊，不要直接写回看板。',
        },
        {
          symptom: '模拟试跑提示「无法接入：类型不匹配」',
          cause: '当前选中的接收对话只支持普通聊天，不支持看板卡片事件。',
          fix: '切换到支持看板审计的对话模式，或在普通群聊中使用其他聊天机器人。',
        },
      ],
      friendlyHint:
        '只读看板天生不会乱改任务卡片、也不会给任何人乱发消息，放心用来做日报和进度追踪！',
      capabilitiesSummary: [
        '支持追踪看板下的列（Column）、卡片（Card）与讨论串',
        '严格只读模式：零写权限，绝不会误改或误发消息',
        '适合配合 AI 做项目进度巡检与每日汇总',
      ],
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

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function validateSetupGuide(guide) {
  requireThat(guide && typeof guide === 'object', 'invalid_manifest_setup_guide')
  requireThat(
    isNonEmptyString(guide.displayName),
    'invalid_manifest_setup_guide_display_name',
  )
  requireThat(
    isNonEmptyString(guide.tagline),
    'invalid_manifest_setup_guide_tagline',
  )
  requireThat(
    isNonEmptyString(guide.friendlyHint),
    'invalid_manifest_setup_guide_friendly_hint',
  )
  if (guide.helpUrl !== undefined) {
    requireThat(
      isNonEmptyString(guide.helpUrl),
      'invalid_manifest_setup_guide_help_url',
    )
  }
  if (guide.helpLabel !== undefined) {
    requireThat(
      isNonEmptyString(guide.helpLabel),
      'invalid_manifest_setup_guide_help_label',
    )
  }
  if (guide.supportsQrScan !== undefined) {
    requireThat(
      typeof guide.supportsQrScan === 'boolean',
      'invalid_manifest_setup_guide_qr_scan',
    )
  }
  requireThat(
    Array.isArray(guide.quickstartSteps) &&
      guide.quickstartSteps.length > 0 &&
      guide.quickstartSteps.every(isNonEmptyString),
    'invalid_manifest_setup_guide_quickstart_steps',
  )
  requireThat(
    Array.isArray(guide.fields),
    'invalid_manifest_setup_guide_fields',
  )
  for (const field of guide.fields) {
    requireThat(
      field &&
        typeof field === 'object' &&
        isNonEmptyString(field.key) &&
        isNonEmptyString(field.label) &&
        isNonEmptyString(field.placeholder) &&
        isNonEmptyString(field.hint) &&
        typeof field.required === 'boolean' &&
        (field.secret === undefined || typeof field.secret === 'boolean'),
      'invalid_manifest_setup_guide_field',
    )
  }
  requireThat(
    Array.isArray(guide.checklist) && guide.checklist.length > 0,
    'invalid_manifest_setup_guide_checklist',
  )
  for (const item of guide.checklist) {
    requireThat(
      item &&
        typeof item === 'object' &&
        isNonEmptyString(item.id) &&
        isNonEmptyString(item.title) &&
        isNonEmptyString(item.detail),
      'invalid_manifest_setup_guide_checklist_item',
    )
  }
  requireThat(
    Array.isArray(guide.troubleshooting) && guide.troubleshooting.length > 0,
    'invalid_manifest_setup_guide_troubleshooting',
  )
  for (const item of guide.troubleshooting) {
    requireThat(
      item &&
        typeof item === 'object' &&
        isNonEmptyString(item.symptom) &&
        isNonEmptyString(item.cause) &&
        isNonEmptyString(item.fix),
      'invalid_manifest_setup_guide_troubleshooting_item',
    )
  }
  requireThat(
    Array.isArray(guide.capabilitiesSummary) &&
      guide.capabilitiesSummary.length > 0 &&
      guide.capabilitiesSummary.every(isNonEmptyString),
    'invalid_manifest_setup_guide_capabilities',
  )
  return guide
}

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
  if (manifest.setupGuide !== undefined) {
    validateSetupGuide(manifest.setupGuide)
  }
  return manifest
}

for (const builtIn of Object.values(manifests)) {
  requireThat(builtIn.setupGuide !== undefined, 'missing_builtin_setup_guide')
  validateManifest(builtIn)
}

export function getManifest(platform, mode) {
  if (typeof mode === 'string' && mode.startsWith('cli:lark'))
    return manifests['lark-cli']
  if (typeof platform !== 'string') return undefined
  const key = PLATFORM_ALIASES[platform.toLowerCase()]
  return key ? manifests[key] : undefined
}

export function getSetupGuide(platform, mode) {
  return getManifest(platform, mode)?.setupGuide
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
