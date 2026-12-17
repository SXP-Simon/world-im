# World 的四个命令和两个输出入口

此文给出当前三个开发分支的共同设计。用例里的平台名、路径和会话都是示例，支持情况以 `world ls` 的实际能力和文末验收表为准。

```mermaid
flowchart LR
    U[用户 / 脚本] --> C[World CLI]
    A[Agent] -->|受限操作| C
    C -->|ls · watch · call| W[World 运行时]
    C -->|hook| H[宿主管理接口]
    W <-->|适配器| P[平台]
    H --> I[输入 Hook]
    H --> O[输出 Hook]
    W -->|可见事件| I
    I -->|按需启动| S[Session / Task]
    S -->|完整公开消息| O
    O -->|核验后投递| W
    S --- A
```

## 谁负责什么

| 入口 | 归属 | 关键约束 |
| --- | --- | --- |
| `world ls [scope]` | World | 展示子资源、支持的事件和动作。路径可以改名，身份与权限使用稳定键 |
| `world watch <scope>` | World | 订阅进程存活期间的事件。正式挂载使用租约、收件位置与确认机制 |
| `world call <action>` | World | 只执行适配器已注册的动作。显式答复与自动输出共用原事件许可 |
| `world hook ls/set/rm/rotate` | 当前宿主 | 管理命名关系和 Session，沿用版本前置条件。没有宿主时返回清晰错误，前三个入口仍可独立工作 |

World 核心只认 Scope、Event、Action。平台接入负责身份、原始事件证据、回复额度和格式。宿主管理进程、授权、任务和投递记录。具体人设、学习和偏好留在 Agent 层。Penguin 兼容入口与新入口应当读写同一份挂载库。

## 三种常见挂载

```sh
world hook set chat --scope qq1/group5 --session s1 --on mention --back origin --emit final
world hook set study --scope qq1/group5 --session s2 --on message --observe
world hook set daily --scope fs1/report --session s2 --on none --back scope --emit final
```

- chat 把本次任务的公开回答发回原始事件。没有原事件时禁止回原处。原事件许可不可转给其他来源。
- study 只读，不启用模型，不把旁听正文自动拼到提示里。一个 Session 可以旁听多个范围，查询按挂载与版本隔离。
- daily 仅在目标有独立发送许可时成立。只投递指定会话获准的本地任务，不能把其他群或私聊发起的任务一起转走。挂载不创建定时任务。
- 默认保持历史隔离。给予额外任务来源共享上下文的授权与准许向某处外发是两件事。已经写入 Session 的历史不会因为解除挂载而消失。

## 两条发送路径

1. Agent 显式操作。宿主为正在执行的任务提供限定能力，执行固定参数的 World 操作。模型拿不到管理员凭据或任意命令执行能力。
2. 普通文字自动投递。只接受主会话完整的公开助手文字。排除思考、工具、子任务、压缩输出、增量和日志。每条按顺序交付，最终模式只在成功结束后提交最后答复。

| 选项 | 语义 |
| --- | --- |
| `--on mention/message/none` | 按点名、按消息、关闭输入 |
| `--back origin/scope/none` | 仅原事件、明确目标、关闭输出 |
| `--emit final/each/none` | 最终文字、每条完整文字、不投递 |
| `--split message/line`、`--markdown` | 分行与消息选择相互独立。富文本需要目标支持 |

一条原消息默认只能有一个自动回复方。每次实际发送都需重新检查版本、来源、额度和目标。显式回复后抑制自动重复，发送结果不明时停止。单次回复的 QQ 接入不能在未获许可时改发主动消息，也不能悄悄退回到另一个群。

## 会话切换

- 直接命令 `/new` 由宿主优先匹配。真实授权输入只有一个可操作的对话挂载时才切换，无需模型。
- 自然语言请求允许 Agent 调用 `world hook rotate --current`。宿主从当前任务绑定解出事件、Session 和版本，不查询最近活跃会话。引用、回放、自发消息、越权和歧义一律不能切换。
- 两条路径使用同一切换事务。保留旧会话和旁听关系，版本递增，旧任务未提交的输出失效。重复投递不能造成第二次切换。

## 验收路径

| 场景 | 基线与新目标 |
| --- | --- |
| 两群三挂载和直接 /new | [已验证的 QQ 实验及独立版本号](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/HOOK-BENCH.md) |
| 统一入口和进程管理 | 启动一次宿主，两个客户端交叉读写。退出、重复启动和重启均不产生双消费 |
| 独立输出 | 三条完整助手文字分别验证 each、final、none。手工发起的任务只送指定目标 |
| Agent 自行切换 | 核对实际模型工具调用、CLI 返回、挂载版本和新旧会话历史。单纯文本匹配不算成功 |
| 平台差异 | QQ 真实能力与模拟输出分别计数。飞书同一群两个话题验证独立地址与回复，未获取真实账号证据前只报告模拟结果 |

配套实现见 [Penguin Hook](https://github.com/SXP-Simon/penguin-harness/pull/2) 和 [Receiver](https://github.com/SXP-Simon/penguin-harness/pull/3)。
