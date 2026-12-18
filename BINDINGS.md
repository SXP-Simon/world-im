# 给 Agent 接账号，或给 Session 选消息位置

[World 的定位与架构](ARCHITECTURE.md) · [平台查询与动作](SCOPES.md) · [Penguin 管理员手册](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-trigger/plugins/world-trigger/IM-HOOK.md)

**群、会话和绑定各自存在。** 可以先建一个空会话，再选一个飞书话题。也可以先打开话题，再选择一个已有会话。解除绑定只影响后续收发，原来的群与会话历史都保留。

| 对象 | 用户会问什么 | 操作 | 谁负责 |
| --- | --- | --- | --- |
| 消息位置 Scope | 我能访问哪些群、私聊和话题 | `world ls / watch / call` | World 与平台适配器 |
| 会话 Session | 哪个 Agent 来处理，沿用哪段历史 | `penguin session create / ls` | Penguin |
| 消息绑定 Binding | 哪里的消息交给谁，什么结果可以发到哪里 | `world binding ls / set / rm` | 由 Penguin 实现，World CLI 调用 |

绑定是可查询、编辑、解除的关系。Hook 指内部执行机制，Trigger 表示触发任务的条件。`world hook` 是兼容入口，继续读写相同的记录。`world binding` 提供三项绑定管理操作，另有供[本机管理员](IDENTITY.md)检查运行状态的 `world binding health`。

```mermaid
flowchart LR
  F[飞书 · 发布话题] <-->|chat · 被点名后回复| A[会话 1 · 对话]
  F -->|watch42 · 仅观察| B[会话 2 · 工作总结]
  Q[QQ · 测试群] -->|study · 仅观察| B
  B -->|daily · 只发本地任务的最终回答| D[飞书 · 日报群]
```

箭头表示授权方向。**旁听不会自动生成日报。** 挂在会话 2 上的两路观察各有自己的短时窗口。用户可以分别查询。它们不会自动进入会话历史或模型输入。日报只跟随该会话新发起的、合格的本地用户任务。如果以后要把观察内容交给模型总结，需要单独设计读哪些来源、披露给谁以及发送前如何确认。图中跨平台组合是设计示例。实测范围见末尾。

## 从 Agent 接一个机器人账号

先给接收端的目标群或话题显式配置 `autoSession: true`。需要回复时一并配置原处回复资格。QQ 需独占该群的输入。保存账号规则前备份宿主绑定数据库，保存后会升到 v3。完整的[开关与回退](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-trigger/plugins/world-trigger/IM-HOOK.md)由宿主管理。

```sh
world binding ls --account fs1 --json
world binding set team --scope fs1 --agent ema --selection <本次预览的selection> --back origin
world binding ls --accounts --json
world binding ls --scope fs1/team/thread/43 --status
```

假设 42 已手动交给 s1，43 允许自动分配。管理员先核对预览中的具体位置、稳定键和回发资格。保存后 42 沿用 s1。43 首次收到合格的原始文本提及时，单独创建 s2 并处理这条输入。普通消息、附件和首条 `/new` 不用于首次分配。新加入的其他话题下次需要重新预览确认。

| 用户操作 | 作用对象 | 结果 |
| --- | --- | --- |
| `world binding set team --pause <43的key> --if-version <账号版本>` | 话题 43 | 停用这条自动关系，保留 s2。相邻话题不受影响 |
| `world binding set team --resume <43的key> --if-version <新账号版本>` | 话题 43 | 从新收件位置等待下一次提及，重新分配 |
| 在已绑定的 43 发送授权的 `/new` | 43 的具体绑定 | 使用新会话，管理方式仍为自动 |
| `world binding set <自动绑定名> --session s4 --if-version <绑定版本>` | 43 的具体绑定 | 转为手动，使用已有会话 s4 |
| `world binding rm team --if-version <账号版本>` | 账号规则 | 只移除仍由它管理的具体关系，保留手动关系、会话和平台连接 |

表中各项可独立使用。改账号规则要核对账号版本，操作某条具体绑定要用它自己的版本。`--selection` 只确认预览的范围，不代替管理员授权。

## 从 Session 或消息位置选择同一条绑定

以下是界面交互设计与已实现的命令对应关系。已验证两个 CLI 和本地 Server，日用桌面仍是原来的消息绑定界面。示例中的路径和 ID 需要替换。`world` 指 `node src/cli.mjs`，`penguin` 指已构建的 Penguin CLI。

| 界面动作 | 命令或行为 |
| --- | --- |
| 在会话侧栏查看消息绑定 | `world binding ls --session s1 --status` |
| 从 World 选位置 | `world ls`，逐层展开 `world ls fs1/team`、`world ls fs1/team/thread/42`，保存叶节点的 `key` 和路径 |
| 查看某话题有哪些会话在用 | `world binding ls --scope fs1/team/thread/42` |
| 选已有会话 | `penguin session ls --agent-id ema --json`，使用完整 ID，检查项目、Agent、工作区与审批模式 |
| 新建会话 | `penguin session create --agent-id ema --workspace <目录> --json`，返回 `sessionId`，不会开启任务。已登记受限工具的 Agent 另带 `--approve always-ask` |
| 设定收发规则 | 以 `world ls` 返回的 `events`、`actions`、`output` 过滤可选项。新建绑定用下方完整 `set` |
| 只换会话 | `world binding set chat --session s3 --if-version 1`。其他设置沿用原值 |
| 解除绑定 | `world binding rm chat --if-version 2`。其他连接、会话和消息均保留 |

每条绑定恰好有一个消息位置和一个会话。多条绑定可共享任一端。目录深度由适配器决定。父目录可以列出话题，不能据此获得子话题的收发权限。私聊与群聊、两个群、同群不同话题都有不同的稳定键。

```sh
world binding set chat --scope fs1/team/thread/42 --scope-id <所选话题的key> --session s1 --on mention --back origin --emit each --markdown
world binding set study --scope qq1/group5 --scope-id <所选群的key> --session s2 --on message --observe
world binding set daily --scope fs1/report --scope-id <日报群的key> --session s2 --on none --back scope --emit final
```

- 首次使用一个名字成功返回 v1。删除重建后版本继续递增。带 `--scope` 的更新是完整替换，需要提供所有保留项和 `--if-version`。交互式客户端应同时传 `--scope-id`，旧脚本仍可用路径。省略 `--scope` 表示只换会话，禁止夹带收发策略。
- `scope_mismatch` 表示路径和用户选中的目标不一致。重新选择消息位置。`stale_hook` 表示页面的绑定版本已过期。刷新后让用户核对差异，不自动用新版本覆盖。
- 只换会话时按已存键定位，即使别名被占用也不跟随错误群。新建成功但关联失败时，保留空会话并指出其 ID，用户可重新选择。旧绑定保持有效。

## 在群里说“我们重新开个对话吧”

1. 确定性命令 `/new` 先走[宿主命令表](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-trigger/plugins/world-trigger/src/command-map.ts)，无需模型。自然语言走当前任务的原生工具审批。仅说“已切换”不能证明切换。
2. 宿主验证原始入站、授权发言者、直接点名或私聊、无附件、唯一候选、当前会话及版本。引用、回放、模型输出和最近活跃会话都不能提供权限。
3. 同一事件先占位，创建同一 Agent 的空会话，再校验原事件与版本，提交这一条绑定。其他旁听、日报、旧历史不动。已经提交给平台的消息无法撤回，未提交的旧结果失效。
4. `rotate` 是保留的兼容组合命令。模型只可申请当前事件的操作，不持有通用创建、选择其他会话或编辑连接的管理员权限。不能让两次任意 Shell 调用代替受保护的组合操作。

## 哪些内容可以发出去

| 选择 | 允许的来源与目标 |
| --- | --- |
| `--observe` | 只存授权观察，不启动模型，不自动转发 |
| `--back none` | 匹配时可启动任务，默认不回发 |
| `--back origin` | 本次入站触发的任务回到原事件。默认一个自动回复方，明确回复后不追加 |
| `--on none --back scope` | 不订阅入站，只将合格的本地会话输出投到有独立发送许可的位置 |
| `--emit final / each / none` | 成功结束的最终回答、逐条完整公开文字、关闭自动投递。逐条模式已经发出的内容不会因任务失败而撤回 |

只转交主任务公开文字，排除增量、工具、子任务、思考和压缩记录。`--split line` 与 `--markdown` 受目标能力限制。每次发出前复核版本、来源、目标和额度。结果不明时不自动重发。一个会话曾经承担 IM 任务，就不能再作为独立输出会话，反向也受限。额外授权 `--share-context` 会共享对话历史，不能用它保证私聊隔离。

CLI 退出不影响常驻接收。平台令牌、连接和临时回执留在受信服务内。宿主持久化绑定、版本与去重状态。进程重启不保证补投，最近消息、旁听和活动计数只在内存中。`world binding ls --status` 能区分已观察、已启动任务、已回原处、已向指定位置发送和未确认。它无法证明平台从未投递某条消息。

## 验收与复现

| 证据 | 覆盖范围 |
| --- | --- |
| [QQ 双群自然语言实测](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/AGENT-BENCH.md) | 真实 QQ、Penguin、模型。4 人群只观察，5 人群前后各回一次。一次审批切换 chat。对应提交单独列明 |
| [QQ 直接命令对照](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/HOOK-BENCH.md) | 单独一轮真实 `/new`。可和自然语言路径比较 |
| [新建与更换会话](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/test/session-hook-smoke.mjs) | 真实命令与 Server，飞书 SDK 模拟网络。两种入口、错误目标、并发保护与解绑，零模型任务 |
| [独立输出](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/test/feishu-agent-smoke.mjs) | 真实模型与普通用户任务、原话题卡片、独立日报与撤销。飞书网络模拟，未验证真实租户 |
| [受限工具](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/test/current-agent-smoke.mjs) | 真实模型申请当前操作、明确回复与自动回复抑制。未开放通用平台管理权限 |

[命令与本地接收窗口](SCOPES.md) · [绑定配置和回退](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-trigger/plugins/world-trigger/IM-HOOK.md) · [Receiver 与联合预览](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/README.md)

## QQ 身份挑战的传输边界

`/pair <24 位小写十六进制码>` 与私聊 `/confirm <24 位小写十六进制码>` 为保留输入。QQ 端只接受直接发送的纯文本，群内还须点名。引用、附件、格式错误和群内确认不会回落到聊天。近期记录、监听、普通订阅都不接收这些命令。请勿将口令写进一般消息或图片。

声明 `inbox.controls` 的运行时接受带租约和 `controls: true` 的订阅。只有该订阅的 `inbox.pending` 在普通事件之外给出 `control: { op, proof }`，正文为空。`proof` 是 `digest(['world.control.v1', op, code])`。该摘要仅用于比对，不证明身份。宿主仍须验证原始事件、当前绑定、发言人、挑战范围和有效期，执行一次性消费与本机授权。此能力不授予任何角色。旧订阅不会接到挑战。
