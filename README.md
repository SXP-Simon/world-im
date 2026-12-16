# World IM

面向人、脚本与 Agent 的独立即时通信 CLI。一个账号由一个接收端维护，消费者通过订阅读取授权事件。对话会话和任务由消费方管理。

## 先运行一遍

需要 Node.js 24 或更新版本。进入仓库根目录即可运行，无需安装依赖、提供平台凭据或启动 Penguin。

```powershell
node src/cli.mjs demo
node src/cli.mjs demo --json
node --test
```

演示先向与群重号的私聊投一条合成消息，再向群投递普通通知、点名和重复点名。订阅只排队一次。模拟回复能回到原群，主动发送被阻止。确认后没有待处理消息。[固定输出中的投递](contract/delivery.json) · [JSON Schema](contract/delivery.schema.json) · [逐步验收](contract/README.md)

**当前实现为本机单操作员模拟。** 命令和服务可以运行，真实 QQ 与 Telegram 接收端、身份认证、历史查询和对外发送尚未接入。请只用虚构数据。这里的能力值和 60 秒窗口只用于对照。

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
  node $entry bots list
  node $entry channels list --bot qq1
  node $entry subscriptions create ask --on qq1/dev --event mention --consumer agent
  Get-Content -Raw -Encoding utf8 examples/qq-mention.json | node $entry demo replay qq1/dev
  $d = node $entry inbox pull ask --consumer agent --json | ConvertFrom-Json
  node $entry capabilities qq1/dev --event $d.event.eventId
  node $entry reply --event $d.event.eventId --dry-run
  node $entry send qq1/dev --dry-run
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

[Penguin Trigger Draft](https://github.com/SXP-Simon/penguin-harness/pull/2) 另行构建后，给脚本传入其 CLI 入口的实际路径。下面假定两份检出是相邻目录。

```powershell
node examples/trigger-smoke.mjs ../penguin-world-trigger/packages/cli/dist/penguin.js
```

该脚本只在临时目录运行自己创建的本地服务和模拟规则库。检查收件、预演、重复计划、原处回复、旧计划失效、确认及解绑。传给消费端的是单份投递，不传服务令牌。
