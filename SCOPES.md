# World 的 Scope 和消息接口

操作者从路径发现资源，用稳定来源标识判断两次访问是否仍是同一处。World 管理平台能力与原始事件。由 [Penguin Hook](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-trigger/plugins/world-trigger/IM-HOOK.md) 把来源挂到 Session，通过 [Receiver](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/HOST.md) 托管平台连接。当前三个 Draft 配套使用，旧版 Trigger 的一次性命令仍然保留。

## 离线走一遍

在本仓库运行。以下 `world` 等价于 `node src/cli.mjs`。先给两个测试终端设置相同的临时 WORLD_TOKEN 和 WORLD_PORT。令牌为 32–128 个字母、数字、下划线或连字符，避免记录在命令参数中。第一个终端运行 `world serve`，它只提供模拟，不要与同端口的真实 Receiver 同开。

```sh
world ls
world ls lark1/team
world ls lark1/team/thread
world ls lark1/team/thread/42
world ls qq1/dev
world ls weixin1
world demo inject qq1/dev --id m1 --sender a --text hello --mention
world ls qq1/dev --messages 20
world ls qq1/dev --messages --limit 20 --since 1h
world call send qq1/dev --dry-run
```

| 地址 | 可做的事 |
| --- | --- |
| weixin1 | 单层入口本身就是会话。只有离线契约，无真实微信接入 |
| qq1/dev | 两层，账号与聊天。示例中的 dev 与 me 使用相同的 peer，群和私聊仍然隔离 |
| lark1/team | 自身可以收件，也能列出子目录。不自动获得所有子话题的权限 |
| lark1/team/thread | 目录，只能列子项 |
| lark1/team/thread/42 | 飞书话题，可单独挂载。thread 为路径段，42 和 43 是不同来源 |

模拟账号名 lark1 相当于设计样例中的 fs1。支持最多 64 个路径段，逐段校验，精确匹配。默认不递归。平台、机器人身份、范围种类、目标和下级标识参与稳定键计算，不能直接用昵称或路径作键。保留旧版 Telegram 话题字段及 v1 标识，任意下级使用 v2 segments。

## 浏览、监听和操作

| 命令 | 行为 |
| --- | --- |
| `world ls [scope]` | 纯目录列直接子项。可操作范围额外描述 channel、key、events、actions、children |
| `world ls --scope-id <key>` | 按稳定键查找当前路径。另传路径时两者必须一致 |
| `world ls <scope> --messages [--limit 20] [--since 1h]` | 只读取本范围已授权的内存窗口，不创建订阅、不推进确认位置 |
| `world ls <scope> --messages 20 --source platform --scope-id <key>` | 显式向支持的适配器查询一页。不能拿本地记录替代平台结果 |
| `world ls <scope> --event <id>` | QQ 查询仍在待确认队列里的本范围事件，被允许的动作可能为空。模拟器返回离线原事件能力 |
| `world watch <scope> [--event mention] --json` | 监听当前可见事件，每行一个 JSON，含 scope、scopeId、type、eventId。Ctrl+C 结束。断线报错，恢复后需要重新监听 |
| `world call send <scope> --dry-run` | 仅模拟环境，用于检查示例动作 |
| `world ls <scope> --permissions --scope-id <key>` | 对已开放权限查询的具体会话进行一次平台查询 |
| `world call send <scope> --live --scope-id <key> --request-id <id>` | 从标准输入读正文，主动向明确授权的目标发送 |
| `world call send <scope> --live --scope-id <key> --request-id <id> --file <path>` | QQ 主动发一份本地文件。也可改用 `--image` 或 `--voice` |
| `world call reply --event <id> --dry-run` | 模拟回复，必须有原事件。只有订阅或监听实际命中的事件有模拟回执 |

**监听与查询**　watch 只活在当前进程中。省略过滤条件时，点名群只收点名，全量群按实际可见范围接收普通消息与点名。自己发的、范围外的消息不进入最近消息缓存。模拟器每个范围保留 32 条，QQ 需逐范围显式设置 recent。最多 100 条、1 小时，离开绑定或服务退出时清空。结果按接收顺序返回，标出 source=local、coverage 和 complete=false。返回空数组只说明本地窗口里没有符合条件的记录。recent_disabled 表示未开启，container_only 表示不是可读取的会话。

### 查的是哪一份历史

查询不需要绑定或创建 Penguin 会话。先查看具体位置的 `key` 和 `history`，再发起查询。下面假设已经部署[支持话题查询的飞书接收端](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/FEISHU.md)，且管理员明确开启了这个话题的 `history`。

```sh
world ls fs1/team/thread/42 --json
world ls fs1/team/thread/42 --messages 20 --source local --scope-id <key>
world ls fs1/team/thread/42 --messages 20 --source platform --scope-id <key>
```

- `local` 是默认值，读取 World 的临时窗口。`platform` 才调用平台 API，必须带同一位置的路径和稳定键，不支持 `--since`。账号和父目录不能代替目标话题。
- 平台一次查询最近 1 到 50 条，默认 20。当前飞书实现按时间正序返回这一页内未撤回的文本。`omitted` 统计页内非文本、已撤回或空白等省略项，`hasMore` 表示平台还有后续页。`complete: false` 表示不能推断全部群历史。
- 结果中的 `ref` 仅供识别历史行，不能换取发送凭据。不生成 Event，不进入订阅、旁听、缓存或 Session。Penguin 的会话历史由宿主单独管理。

| 结果 | 下一步 |
| --- | --- |
| 成功返回空 `messages` | 查看 `source`、`coverage`、`omitted` 与 `hasMore`，只判断本次读取 |
| `history_unsupported` | 该适配器或当前版本没有此能力。例如本项目的 QQ 接入和离线模拟器 |
| `history_not_enabled` / `history_denied` | 分别检查本地话题配置、已识别的平台权限或可见性拒绝 |
| `scope_mismatch` / `history_scope_unconfirmed` | 路径与键冲突，或未能逐条核对群和话题。不会退回父群 |
| `not_ready` / `history_busy` / `history_unavailable` | 连接未就绪、同一位置查询中、请求失败或回包不能验证。均不表示历史为空 |

可在本地运行 `node --test test/history.test.mjs test/feishu-history.test.mjs`，无需凭据。前者只使用独立的查询适配器，后者使用模拟数据。

**动作与回执**　真实 QQ 原处回复还需本地操作员权限、订阅、消费者、当前投递及原事件，正文由标准输入提供。仅事件 ID、watch 输出或历史记录均不能用于发信。下面的第一行会真实发出回复，只应由有授权的原消费者执行。不要另开进程抢占 im serve 正在消费的队列。

```sh
world call reply --event <id> --subscription <name> --consumer <owner> --delivery <receipt> --live
world call media.read --event <id> --subscription <name> --consumer <owner> --delivery <receipt>
```

## QQ 主动发送

先按 [Receiver 配置](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/QQ.md#主动文本与权限) 为每个会话单独开启 `permissions: true`（只查）或 `send: true`（允许尝试发送）。旧配置默认关闭。全量收件、原事件回复和主动发言是三个独立选择。以下命令面向本地操作员，无需 Session、入站消息编号或挂载。

```sh
world ls qq1/group5 --json
world ls qq1/group5 --permissions --scope-id "$KEY" --json
```

将 `KEY` 设为核对过的第一步结果中的 `key`。普通 `ls` 只读本地快照。显式查询会访问 QQ，结果里 `proactive` 为 `allowed`、`denied` 或 `unknown`，群另列 `receive`。`localSend` 是本地许可。`targetKnown` 表示已定位到真实目标。`actions` 出现 `send` 只代表可以发起检查。网关变更会更新对应字段，重连清除旧结论。

下面这条命令会真实发送一次，先确认收件人和正文。每次调用会重新检查平台开关，也可能因配额或平台审核失败。文字从标准输入读取，要求非空，最多 1500 个 UTF-16 码元。

```sh
printf '%s' '明早九点开会' | world call send qq1/group5 --live --scope-id "$KEY" --request-id meeting-01 --json
```

### QQ 主动发送媒体

仅对明确获准的私聊或群，在 Receiver 对应的 `channels` 项同时设置 `"send":true` 和 `"sendMedia":true`。操作员核对 `world ls` 的 `key` 和 `output.scope.media.kinds`。没有该字段就先检查本地设置、连接、目标和平台开关。收附件的 `media` 设置、原事件回复资格和 Session 输出绑定均不会授予读盘发附件的能力。

以下每行都是一次独立的真实发送，按需选一行。切换到私聊时要同时换地址、该地址的 `KEY` 和请求编号。每条只给一个媒体参数，不与 Markdown 或正文混发。

```sh
world call send qq1/group5 --live --scope-id "$KEY" --request-id logo-01 --image ./logo.png --json
world call send qq1/group5 --live --scope-id "$KEY" --request-id voice-01 --voice ./notice.wav --json
world call send qq1/group5 --live --scope-id "$KEY" --request-id file-01 --file ./notice.txt --json
```

| 输入 | CLI 的处理 |
| --- | --- |
| `--image` | 接受 PNG、JPEG，检查扩展名及文件头。最终解码和审核由 QQ 完成 |
| `--voice` | 接受 SILK v3。单声道 16 位 PCM WAV 需在 World CLI 所在仓库运行 `npm ci --include=optional`，在本机转为 SILK。支持 8、12、16、24、32、44.1、48 kHz |
| `--file` | 原样传输，WAV 也会作为文件。文件名对接收者可见 |

文件由 CLI 打开，仅接受非空本地普通文件，输入和上传各上限 20,000,000 字节。文件名上限 180 个 UTF-8 字节。操作员接口 `POST /v1/media` 使用同一令牌，单独接收二进制，最多两个并发请求。Receiver 只接收文件名和内容，不按调用方指定的路径读盘。普通 JSON 请求仍限 64 KiB。

发送会在向 QQ 登记媒体前和提交消息前各查一次权限。撤权可能发生在字节已经上传之后，此时阻止消息提交，无法撤回已经上传的内容。恢复不重放旧请求。实测记录见 [Receiver 权限切换和六条媒体回执](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/QQ.md#主动媒体与动态权限实测)。

### QQ 发送结果

| 结果 | 处理 |
| --- | --- |
| `media_not_enabled` | 核对该目标的 `sendMedia`、Receiver 版本和公布的媒体类型 |
| `media_read_failed` / `invalid_image` / `invalid_voice` | 检查本地路径、字节上限和媒体格式，不能只改后缀 |
| `voice_encoder_unavailable` | 安装 CLI 可选依赖或提供现成 SILK |
| `media_busy` / `upload_failed` | 并发已满或媒体登记未完成。检查连接、文件与平台限制，尚未提交消息 |
| `target_unknown` | 等待这个会话的匹配入站，或由管理员配置已核验的目标 |
| `permission_api_denied` | 应用无权查询。核对应用接口资格，群内的主动开关仍未知 |
| `relationship_missing` | 平台返回无好友关系，核对目标私聊是否已建立。不要改投其他账号 |
| `send_not_enabled` / `read_only` | 核对本地配置、连接和权限快照。若开关刚恢复，显式刷新 |
| `permission_unavailable` / `permission_changed` | 未能取得可信授权或期间收到变更。重新查看状态 |
| `send_denied` | 发送被拒绝。检查对应会话的主动开关，不能借用另一个群的回复资格 |
| `permission_rate_limited` / `send_rate_limited` | 减少查询或发送频率 |
| `duplicate_output` / `send_unconfirmed` / 超时 | 先核实原会话是否收到，不能换编号盲目重试 |

请求标识按目标去重 5 分钟，最多 4096 个在途或近期键，与限流状态一样保存在内存中。重启后不保证防重。一次有效回执只代表平台受理，不证明对方已读。离线验证可在 World 根目录运行以下命令。

```sh
node --test test/permissions.test.mjs test/qq-access.test.mjs test/qq-send.test.mjs test/qq-media.test.mjs test/media-cli.test.mjs test/media-voice.test.mjs
```

## 先确认用途再操作

`world binding` 只管理持久关联，使用 `WORLD_HOOK_PORT` 和 `WORLD_HOOK_TOKEN`。它们与平台端口、凭据分离。`world binding ls --status` 不读取消息。完整创建、更换会话和受限当前事件操作见[消息绑定指南](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-trigger/plugins/world-trigger/IM-HOOK.md)。

已单独授权的飞书群可使用 `world call send fs1/report --scope-id <key> --request-id <本次请求编号> --live`。正文从标准输入提供，可加 `--markdown`。每次新发送使用新的请求编号，超时后先核实实际结果。不要用改编号的方式重试。运行时的防重窗口有限且不会跨重启保留。Hook 执行器另有持久记录。

原事件操作先查 `world ls fs1/team/thread/42 --event <id>`。支持 `reaction.add` 时仅可选择已登记值。回执和选择值均须有效。操作者示例与 SDK 网络边界见[飞书适配](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/FEISHU.md)。平台参数、事件编号或同一选项重复传入时，CLI 拒绝执行。

## 给执行器的约定

- 请求 subscriptions.create 时可同时申请 checkpoint 和临时租约。cursor 是本接收实例中按来源计数的位置。旧消息重投不会因此获得新的收件资格。新进程的 epoch 不同，内存收件箱不负责断电补投。
- inbox.pending 可预览前 16 条，便于执行正在排队的控制命令。replyAvailable 只对尚有效的授权队首为真。显式答复、回调结果不确定或过期都不能再自动回复，发送时仍要重新校验。旧 inbox.pull 保持原格式。
- 只有真实受信接收端能赋予 original 和 canRotate。离线 demo、转述或模型回复不能触发切换。执行是否授权、Hook 版本和 Session 选择由 Penguin 判定。
- 手工订阅和临时订阅分别管理。临时订阅由消费者续期，释放时必须核对范围、调用方和租约，失联一分钟后过期。WORLD_TOKEN 仍是本地操作员级别的凭证，请勿提供给普通模型或不同权限的租户。

## 复跑

在 World 根目录执行 `node --test`。在相邻的 Trigger 根目录执行下面两条。第二条需要已经构建的 CLI。两个脚本都不接真实网关或模型。

```sh
pnpm exec tsx ../world-im/examples/hook-smoke.mjs .
pnpm exec tsx ../world-im/examples/hook-smoke.mjs . packages/cli/dist/penguin.js
```

[五平台地址基准](examples/hook-smoke.mjs) 为 6 个 Scope 各建 2 条挂载，验证重复投递、飞书相邻话题、控制资格、串行切换和独立旁听。第一条应有 7 次模拟 Task、6 次模拟回复和 1 次切换。第二条增加[受限 CLI 客户端](examples/agent-client.mjs)，共 8 次模拟 Task、6 次模拟回复和 2 次切换。两者真实发信数均为 0。另见[双群真机记录](https://github.com/SXP-Simon/penguin-harness/blob/feat/world-receiver/plugins/world-receiver/HOOK-BENCH.md)。
