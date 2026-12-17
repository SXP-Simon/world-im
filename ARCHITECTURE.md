# World 如何接入不同消息平台

**World 给人、脚本和 Agent 提供统一的消息接口。** 调用者可以查看自己有权访问的位置，监听那里发生的事，或请求平台执行一个动作。当前首先解决 IM 接入。Penguin 提供可选的会话处理能力，也能托管常驻接收进程。

[本地试用](SCOPES.md) · [账号和会话的绑定](BINDINGS.md) · [联合验证](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/VERIFICATION.md)

## 1　谁在运行，谁持有状态

```mermaid
flowchart TB
  U["人 · 脚本 · Agent"] --> C["World CLI"]
  C -->|"ls / watch / call"| W["World 运行时"]
  C -->|"binding ls / set / rm"| H["Penguin 绑定服务"]
  W <-->|"平台事件与动作"| A["适配器 · QQ / 飞书"]
  A <-->|"授权连接"| P["消息平台"]
  W -->|"获准的事件"| H
  H -->|"有资格的公开输出"| W
  H <-->|"任务与上下文"| S["Agent / Session"]
  R["Penguin Receiver 插件"] -.->|"托管连接与进程"| W
  R -.->|"可选启动"| H
```

实线表示调用或数据流，虚线表示进程管理。两个方向的访问资格分别检查。一次性脚本只需访问已经运行的 World 服务。监听需要进程在线，持续收件需要适配器保持平台连接。这两件事都不要求启动模型。

| 组件 | 保存或控制的内容 | 可替换边界 |
| --- | --- | --- |
| [CLI](src/cli.mjs) | 当前参数、请求与输出格式 | 进程退出即结束本次调用。`watch` 退出只关闭自己的监听 |
| [World 运行时](src/receiver.mjs) | 资源树、短时消息窗口、投递位置、在途回执 | 既能只挂一个适配器，也能由 [Hub](src/hub.mjs) 汇集不同账号 |
| [QQ](src/qq-receiver.mjs) / [飞书](src/feishu-receiver.mjs) | 对应的真实账号、原始标识、消息格式与平台限制 | 当前真实连接由 Penguin 提供。适配器把平台行为转换为统一操作，保留平台特有参数 |
| [Receiver](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/HOST.md) | 平台连接生命周期、绑定执行器的启动和退出 | 目前落地为 Penguin 插件。可独立复用的是契约和运行时代码，其他宿主仍需实现装载和鉴权 |
| [Penguin](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-trigger/plugins/world-trigger/IM-HOOK.md) | 项目、Agent、Session、绑定策略、Task 归属及去重记录 | CLI 的 `binding` 请求交给宿主。不同宿主自行决定会话和任务如何实现 |

## 2　保留平台差异的最小模型

- **Scope** 回答“在哪个位置”。`fs1/team/thread/42` 是飞书话题，`qq1/dev` 是 QQ 群。离线样例的 `weixin1` 只有一层。路径供浏览，身份校验使用平台、账号、群或私聊、对端和下级位置生成的稳定键。名字相同或消息编号相同都不会合并上下文。
- **Event** 回答“那里发生了什么”。事件带来源、发送者和点名等可验证信息。原始输入、引用、历史和自发消息有不同的处理资格。只看到了点名时，不推断其他群消息。
- **Action** 回答“现在能做什么”。位置声明支持的动作，原事件还可能附带短期资格。能查看群、接收普通消息、回复原事件和主动发送是不同的权限。发送时重新核对，不把回复失败改成主动发送。

平台可以只支持其中一部分。一个只读适配器可用 [history 接口](src/history.mjs) 实现查询，不必伪造订阅和回复。飞书对原消息添加表情使用 [动作扩展](src/extensions.mjs)，由适配器列出可选参数和限制。增加客户端时先公布它实际支持的能力，再为缺失授权、不可用和不确定结果写对照测试。

## 3　四个入口，有两种生命周期

| 入口 | 用途 | 持续多久 |
| --- | --- | --- |
| `world ls [scope]` | 发现子项、事件和动作，按需查消息 | 一次读取 |
| `world watch <scope> [--event mention]` | 逐条输出当前连接可见的新事件 | 当前进程，断线后需要重新订阅 |
| `world call <action> [scope]` | 按选中位置或原事件申请一次操作 | 一次请求，结果由平台或运行时确认 |
| `world binding ls / set / rm` | 从同一入口查看、调整或解除宿主保存的绑定 | 修改生效后持续到下一次修改或解除 |

例如，脚本要了解发布话题。以下查询只读取获准的内容，不创建会话。路径为示意值，`world` 可用 `node src/cli.mjs` 代替。无账号时先运行 `world demo`，再按[离线步骤](SCOPES.md)使用模拟数据。

```sh
world ls
world ls fs1/team/thread/42 --json
world ls fs1/team/thread/42 --messages 20
world ls fs1/team/thread/42 --messages 20 --source platform --scope-id <key>
world watch fs1/team/thread/42 --event mention --json
```

第三行查**本地短时窗口**，默认关闭。第四行才查**平台授权的单页历史**，需要适配器支持、显式配置和正确的位置标识。两者都会标明覆盖范围，均不会把查询结果变成可回复事件。**Session 历史**归宿主管理，独立于这两次查询。需要带回执执行动作时见[命令与权限](SCOPES.md)。

## 4　什么时候需要绑定

如果希望平台事件长期交给某个 Agent，或把会话中符合条件的输出送往消息平台，就由宿主管理 Binding。`binding` 是能列出、修改和解除的持久对象，`set`、`ls`、`rm` 是操作。内部执行器仍称 Hook，旧 `world hook` 接口继续使用同一份数据。

| 关系 | 使用方式 | 决定会话的时间 |
| --- | --- | --- |
| 账号规则 | 将机器人账号下已批准的位置交给一个 Agent | 先预览并确认范围。每个位置首次出现合格提及时各自建立具体绑定，后续复用 |
| 具体绑定 | 把一个 Scope 和一个 Session 关联，定义输入与输出 | 手动选择已有会话，或让宿主创建。手动绑定优先于账号规则 |

多条具体绑定可以共享任一端。观察只进入独立的短时窗口，不启动模型。跨来源共用模型上下文必须单独授权。一个事件默认只允许一个自动回发方。账号新增群或话题不会自行纳入已确认的规则。

## 5　跟踪一次提及和一次动作

1. 适配器确认事件确实来自话题 42。World 给订阅者投递事件与短期回执。`watch` 监听者只有观察结果。
2. 宿主查精确绑定，再按已批准的账号规则决定是否首次分配。旁听独立处理。符合条件的对话绑定对同一事件最多启动一个 Task。
3. 宿主只选取该 Task 允许外发的完整公开文字。它可以逐条发送、只发送最终回答或不自动发送。模型显式回复后抑制自动回发。工具、思考和增量片段不外发。
4. 提交前再次检查版本、事件、目标和余量。旧会话晚到的结果无法沿新绑定发出。已经提交给平台的消息无法撤回，回执不明时不自动重发。
5. 桌面任务没有入站事件。只有独立输出绑定和目标的主动发送权限同时满足，才允许发送到指定位置。当前对话任务会话与独立输出会话隔离。

`/new` 可检验上述边界。授权控制人直接输入时，宿主先处理命令。自然语言请求可以经受限工具走同一项操作。成功时只更新一个位置，保留原会话、其他观察者和原来的管理方式。指定已有会话会切为手动管理。两种操作的示例见[绑定指南](BINDINGS.md)。

## 6　验证到哪一层

| 证据 | 结论与限制 |
| --- | --- |
| [真实 QQ 双群](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/AGENT-BENCH.md) | 同一句自然语言，4 人群旁听，5 人群切换并收到前后两条回执。记录标明了当时版本 |
| [多来源隔离](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/test/account-isolation-smoke.mjs) | 两群、一私聊、两个话题复用同一消息编号。使用模拟平台和本地模型替身检查实际请求上下文 |
| [飞书与历史读取](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/FEISHU.md) | 使用已安装 SDK 与模拟网络检查路径和消息归属。真实租户权限、字段和客户端显示尚待确认 |
| [宿主联合预览](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/VERIFICATION.md) | 两个 Penguin 分支的合成构建与可重复验证。正式桌面界面没有随开发分支升级 |

实现范围限于三个 Draft。新的界面可以分别从 Agent、Session 和消息位置进入，复用同一组查询和修改命令。以上图示说明组件职责，不代表已交付新的桌面界面。
