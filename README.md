# World

通过 `world` 浏览资源、监听事件和调用平台能力。当前版本首先提供消息接入。与 Penguin 一起使用时，请从 [IM Connector](https://github.com/Prism-Shadow/penguin-harness-im-connector/pull/1) 选择固定的联合版本。它会安装 World 运行时，源码仍在这里独立维护。现有仓库和包的名称不影响命令用法。

[World 的定位与架构](ARCHITECTURE.md) · [给 Agent 接账号或为 Session 选位置](BINDINGS.md) · [Scope 与平台动作](SCOPES.md) · [Penguin 宿主管理](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/HOST.md) · [QQ 双群实测](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/AGENT-BENCH.md)

| 操作 | 用途 |
| --- | --- |
| `world ls` | 浏览消息位置、能力、子话题和获准的最近消息。加 `--permissions` 可[核对 QQ 主动发送权限](SCOPES.md#qq-主动发送) |
| `world watch` | 临时监听当前可见事件，进程退出时结束 |
| `world call` | 按平台和原事件资格执行回复、媒体读取、独立发送或扩展动作 |
| `world binding ls / set / rm` | 由宿主管理账号自动分配规则、具体位置与会话的绑定 |

账号自动分配用 `world binding ls --account fs1` 预览，管理员确认后再保存。Session 由宿主管理。Penguin 提供 `penguin session create` 和 `penguin session ls`，既可先选群，也可先建会话。原 `world hook` 继续可用。没有宿主时前三个入口仍可独立使用。以下 `world` 等价于 `node src/cli.mjs`。无需账号的最短路径是 `node src/cli.mjs demo`。

真实接入按配置启用。QQ 已用双群对照。飞书使用[原 SDK 配合模拟网络](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/FEISHU.md)，验证文本、话题、回复、独立发送、原消息表情和按话题读取一页历史。以下离线夹具与实接适配器分开计数。

## 先检查接收模式

### 四平台离线对照

在 World 根目录用构建好的 [Penguin Trigger](https://github.com/SXP-Simon/penguin-harness/pull/2) 运行。无需 QQ 登录、令牌或模型。脚本把四个来源都投递两次，再倒序消费，核对去重、会话、原处回复计划和确认后的空队列。

```powershell
node --test
node examples/platform-smoke.mjs ../penguin-world-trigger/packages/cli/dist/penguin.js
```

| 样例 | World 资源名 | 测试重点 |
| --- | --- | --- |
| [QQ](examples/qq-mention.json) | qq1/dev | 群点名和私聊分开 |
| [Telegram](examples/tg-topic.json) | tg1/team/topic/42 | 同群不同话题 |
| [飞书](examples/lark-mention.json) | lark1/team、lark1/me | 应用、租户与点名对象 |
| [Discord](examples/discord-mention.json) | dc1/team、dc1/me | 字符串 ID、频道与机器人消息 |

设计对照了 AstrBot 的[飞书消息处理](https://github.com/AstrBotDevs/AstrBot/blob/a3f2be5fc81fd75d316166a5110af7ee8ba8f800/astrbot/core/platform/sources/lark/lark_adapter.py#L620-L649)与 [Discord 会话映射](https://github.com/AstrBotDevs/AstrBot/blob/a3f2be5fc81fd75d316166a5110af7ee8ba8f800/astrbot/core/platform/sources/discord/discord_platform_adapter.py#L265-L299)。[解码器](src/adapters.mjs)只解析本地夹具。群点名取结构化字段，私聊仅限样例绑定的频道。新增两平台没有使用真实凭据，未覆盖回调验签、网关维护、频道权限、附件和真实发送。

### QQ 接收端

QQ 私聊和群聊可按目标开启[主动发图、语音或文件](SCOPES.md#qq-主动发送媒体)。`world call send` 读取本地文件，语音可以直接使用 SILK，WAV 需要在 CLI 端安装可选编码器。旧配置不自动获得媒体发送权限。

群默认只收点名。宿主可逐群配置 `"receive":"all"`，随后 `world watch qq/dev --event message` 能观察平台实际投递的群消息。用 `world ls qq/dev --json` 查看 fullEventObserved。普通群消息不能取得附件或回复资格。群的点名和媒体使用 mention 订阅，私聊使用 message。收件范围与主动发言权限各自独立。

在对应频道单独设置 `"media":{"subscription":"ask","consumer":"agent"}` 后，投递只列出附件种类。以下操作会在本机按需取件，结果可能包含私人数据，避免直接写入日志。确认投递后不能再读取。

```powershell
$d = node src/cli.mjs inbox pull ask --consumer agent --json | ConvertFrom-Json
if ($d.event.media) {
  $media = node src/cli.mjs call media.read --subscription ask --consumer agent --delivery $d.deliveryId --event $d.event.eventId --json | ConvertFrom-Json
}
```

[Penguin 连接配置与真机记录](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/QQ.md) · [QQ 运行时](src/qq-receiver.mjs) · [事件字段](contract/README.md)

在已配置本地令牌和端口的客户端执行 `node src/cli.mjs status --json`。下面的命令要求宿主启用真实模式并授权了别名 dev。客户端不需要 QQ 密钥。

```powershell
node src/cli.mjs ls
node src/cli.mjs ls qq/dev
node src/cli.mjs watch qq/dev --event mention --once --json
```

- `mode=qq-read-only` 关闭原消息回发。群默认只监听点名，开启全量后可监听 message，私聊按 message 接入。媒体另行授权。多个平台合用一个端口时按 status 中的 adapters 分开看。
- `connection` 可能为 idle、connecting、ready、interrupted。收到断线提示请重新核对连接状态。重连期间可能丢消息，未过期投递保留至确认。停用原绑定会清空收件箱和订阅。
- `queued` 统计产生至少一次投递的入站事件次数，非当前队列长度。`rejected` 统计已选范围内的解析或容量失败。`gaps` 统计中断次数。这些数字只反映本次运行时收到的事件。
- `mode=simulation` 是下文的本地演练模式，允许注入合成消息及预演回复。`world serve` 只启动此模式。请勿在同一端口重复启动服务。

## 谁来保持在线

启用 `qq-origin-reply` 时，先用 ls 查看指定会话的 reply。只有配置匹配的订阅与消费者可以回复自己的队首。所有操作员共享本机凭据，消费者名字仅用于路由。不要将令牌交给不可信进程。

如果使用 [Penguin Trigger](https://github.com/SXP-Simon/penguin-harness/pull/2)，执行和确认由它管理。手工接管时先停止该消费者。下例将**实际发送**一条文本，要求已创建订阅且队首存在，发送成功才确认。无任意地址发信，60 秒过期，结果不明不要重试。

```powershell
$d = node src/cli.mjs inbox pull ask --consumer agent --json | ConvertFrom-Json
if ($d) {
  '测试回执' | node src/cli.mjs call reply --live --event $d.event.eventId --subscription ask --consumer agent --delivery $d.deliveryId
  if ($LASTEXITCODE -eq 0) { node src/cli.mjs inbox ack ask $d.deliveryId --consumer agent }
}
```

采用 Penguin 时，优先由 [Penguin Server 的 World Receiver 插件](https://github.com/SXP-Simon/penguin-harness/pull/3) 托管接收端。多个短命令连接同一个接收端，退出命令不会清空它的收件箱。插件加载、卸载和端口管理交给宿主，平台连接、消息转换和动作校验留在 World 运行时。[Trigger](https://github.com/SXP-Simon/penguin-harness/pull/2) 消费独立投递并决定会话。单独演练时可以用 `world serve`，两种启动方式选一种即可。

| 场景 | 接口 | 本轮行为 |
| --- | --- | --- |
| 发现账号、资源、权限 | `ls`、`ls qq1`、`ls qq1/dev`、`ls --event ID` | 可发现的模拟资源、事件范围、动作及限制。动作存在仍需核权 |
| 临时观察 | `watch qq1/dev --event mention --json` | 只输出连接后的事件，每行一个 Event。就绪信息写入 stderr，`--once` 收到首条即退出 |
| 要求显式确认 | `subscriptions create` → `inbox pull` → `inbox ack` | 每个消费者持有自己的订阅。pull 返回带订阅信息的 [Delivery](contract/README.md)，交给 Trigger 的是这份投递 |
| 调用能力 | `call reply --event ID --dry-run`、`call send qq1/dev --dry-run` | 原处回复和主动发送分别判断。此处展示两个预演动作。实际动作以目标能力为准 |

监听不会取走命名订阅的消息。`watch` 省略过滤时按范围可见性选择，明确点名可用 `--event mention`。收到 `receiver_unavailable` 时检查宿主和端口。收到 `watch_disconnected` 时按存在缺口处理。临时流没有补读，完整卸载后内存状态会丢失。

## 先运行一遍

需要 Node.js 24 或更新版本。进入仓库根目录即可运行，无需安装依赖、提供平台凭据或启动 Penguin。

```powershell
node src/cli.mjs demo
node src/cli.mjs demo --json
node --test
```

演示先向与群重号的私聊投一条合成消息，再向群投递普通通知、点名和重复点名。订阅只排队一次。模拟回复能回到原群，主动发送被阻止。确认后没有待处理消息。[固定输出中的投递](contract/delivery.json) · [JSON Schema](contract/delivery.schema.json) · [逐步验收](contract/README.md)

**以下示例为本机单操作员模拟。** 请只使用虚构数据。示例里的能力值和 60 秒保留时间均为本地设定。

## 让多个命令使用同一个收件箱

PowerShell 7 在同一窗口执行以下命令。令牌随机生成，仅用于此次本机演练。独立服务监听系统分配的回环端口。结束时只停止本次创建的作业并恢复环境。

```powershell
$oldToken = $env:WORLD_TOKEN
$oldPort = $env:WORLD_PORT
$env:WORLD_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:WORLD_PORT = '0'
$entry = (Resolve-Path src/cli.mjs).Path
$job = Start-Job -ScriptBlock { node $using:entry serve }
try {
  $ready = $null
  for ($i=0; $i -lt 100 -and !$ready; $i++) {
    Start-Sleep -Milliseconds 100
    $ready = Receive-Job $job | ConvertFrom-Json
  }
  if (!$ready.port) { throw '本地服务启动超时' }
  $env:WORLD_PORT = [string]$ready.port
  node $entry ls
  node $entry ls qq1
  node $entry ls qq1/dev
  node $entry subscriptions create ask --on qq1/dev --event mention --consumer agent
  Get-Content -Raw -Encoding utf8 examples/qq-mention.json | node $entry demo replay qq1/dev
  $d = node $entry inbox pull ask --consumer agent --json | ConvertFrom-Json
  node $entry ls --event $d.event.eventId
  node $entry call reply --event $d.event.eventId --dry-run
  node $entry call send qq1/dev --dry-run
  node $entry inbox ack ask $d.deliveryId --consumer agent
  node $entry inbox pull ask --consumer agent --json
} finally {
  Stop-Job $job
  Remove-Job $job
  $env:WORLD_TOKEN = $oldToken
  $env:WORLD_PORT = $oldPort
}
```

也可以在本地两个终端使用相同的随机 `WORLD_TOKEN` 和指定的 `WORLD_PORT`，第一个运行 `node src/cli.mjs serve`，第二个逐条调用命令。令牌长度为 32–128，只使用字母、数字、下划线和连字符。默认端口 17473。用 Ctrl+C 停止服务。

| 想检查什么 | 方法 |
| --- | --- |
| 没有 @ 时是否运行 | 把示例中的事件类型改为 `GROUP_MESSAGE_CREATE`，先回放并拉取，应为空。再回放原点名，得到一份投递 |
| Telegram 话题是否隔离 | 为 `tg1/team/topic/42` 建立 `message` 订阅。回放 [话题样例](examples/tg-topic.json)。改用别名 `tg1/team/topic/43` 回放同一份输入，应得到 `source_mismatch` |
| 两个消费者能否分开确认 | 再建不同名称的订阅，给另一个 consumer。回放新消息后只确认其中一个，另一份仍可拉取 |
| 谁负责回传 | World 按事件查资格。消费者决定是否公开、回哪一次提问。独立检查主动发送，不能拿最近一条消息充当依据 |

### 选做 · 跨项目联测

已有三份本地检出时，先按[接收端插件说明](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/README.md)构建。下面的命令从本仓库执行，在临时目录内让 Penguin 内核托管模拟运行时。验证 watch 和命名订阅收到同一事件、旧会话结果失效以及最后一次卸载释放端口。

```powershell
node ../penguin-world-receiver/plugins/world-receiver/test/host-smoke.mjs . ../penguin-world-trigger/packages/cli/dist/penguin.js
```

[Penguin Trigger Draft](https://github.com/SXP-Simon/penguin-harness/pull/2) 另行构建后，给脚本传入其 CLI 入口的实际路径。下面假定两份检出是相邻目录。

```powershell
node examples/trigger-smoke.mjs ../penguin-world-trigger/packages/cli/dist/penguin.js
```

该脚本只在临时目录运行自己创建的本地服务和模拟规则库。检查收件、预演、重复计划、原处回复、旧计划失效、确认及解绑。传给消费端的是单份投递，不传服务令牌。
