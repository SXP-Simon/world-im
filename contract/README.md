# World IM v1 · 消费端约定

[完整结构](delivery.schema.json) · [可复算的投递](delivery.json) · [运行命令](../README.md)

## 从哪里收到，交给谁

一次 `inbox pull ... --json` 输出一个对象，没有待处理项时输出 JSON 的 `null`。默认输出多一层 `{simulated,data}`，供人阅读。单机服务通过回环地址上的 `POST /v1` 接受 `{action,params}`，CLI 会带上操作员令牌。身份校验由受信任的服务负责。**不要把事件 ID、调用者自填的 consumer 或摘要当作授权。**

模拟服务标记 `simulated=true`，QQ 运行时标记 `false`。此字段区分执行路径，回环联测也能使用真实运行时。验证平台来源需另看连接证据。自动消费时先用 `status` 检查模式，`--json` 的投递本身不携带该包装。

| 字段 | 含义 |
| --- | --- |
| `event.version`、`event.type` | 当前只支持 1 和 `message.created`。其他事件不能触发聊天 |
| `event.channel` | 平台、Bot、聊天类型、平台目标和可空话题。演练中的 Bot 名固定，正式适配器须绑定稳定的账号标识 |
| `event.sender` | 平台发言人标识，仅在该来源内使用。群内成员与私聊用户不可默认关联 |
| `event.self`、`event.mentioned` | 明确的来源证据。正文出现 @ 或命令不能作为证据 |
| `event.text` | 不可信文本，最多 8,000 个 UTF-16 代码单元。不含附件、引用或控制指令语义 |
| `event.media` | 可选的附件类型列表，按平台顺序最多四项。image、voice、file、unsupported。旧的纯文本投递保持原样 |

`media.read` 参数为 `{subscription, consumer, deliveryId, eventId}`。返回 `{eventId, deliveryId, parts}`，按索引与类型对应。image 为内联图片，voice 为平台转写，file 为 UTF-8 文本，不可用的项为空字符串。未启用、错误订阅、非队首、并发读取、确认后或过期均拒绝。这个入口不会代为确认。媒体内容和正文一样不可信。

全量观察按群单独开启。与可回复或可读取附件的订阅分开。收到 GROUP_MESSAGE_CREATE 时仅凭结构化标志判断是否点名，GROUP_AT_MESSAGE_CREATE 本身是点名证据。旧群默认只接收后者。
| `subscription`、`consumer` | 单操作员服务内的订阅及消费方标识，多个消费者应分别建订阅 |
| `deliveryId` | 用于确认一份投递。重拉相同标识须复用已记录的处理结果 |

### 摘要规则

QQ 模式通过 `qqPeer(appId, kind, openid)` 计算会话指纹。其中 kind 为 private 或 group。两类会话分别使用用户或群 openid，群成员使用发送者 member_openid。配置中的 name 只是本地别名，改名不影响频道键。bot 标识以 qq- 开头，后接账号摘要的前 24 个十六进制字符。sender 和 messageId 分别由频道键与平台原标识组成的数组计算摘要，旧版标准化消息中可能出现的长 ID 不会进入下游标识字段。群聊和私聊不可按姓名或摘要强行合并。摘要不具备匿名化保证，仍应按私密数据管理。

`H` 表示依次把数组用 `JSON.stringify` 紧凑编码，取 UTF-8 的 SHA-256，输出 64 位小写十六进制。标识字段均使用 ASCII 字符串，包括由数字转来的平台 ID。没有话题时最后一项是 JSON null。消费者还须重新计算摘要并逐一比对。

```text
event.key     = H([platform, bot, kind, peer, topic])
event.eventId = H(["message.created", event.key, event.messageId])
deliveryId    = H([consumer, subscription, event.eventId])
```

同一消息的普通和点名通知共享事件标识。按每份订阅分别筛选。普通通知在只看点名的规则下不占用投递，允许点名随后到达。匹配 `message` 的订阅收到第一份后不会再收到补充通知。需要点名的消费者应在服务端创建 `mention` 订阅，并在路由端再次核验。

## 生命周期与边界

1. **来源**　`demo inject` 由本地操作员设置模拟证据。`demo replay` 检查受支持的合成输入与别名是否一致。QQ 样例使用 `C2C_MESSAGE_CREATE`、`GROUP_MESSAGE_CREATE`、`GROUP_AT_MESSAGE_CREATE`。Telegram 样例只支持普通用户发往超级群话题的文字，按普通消息处理。飞书和 Discord 支持私聊及群点名的合成文本事件，两者都不接受 topic。飞书示例用 chat_id 作为会话，Discord 示例使用 channel_id。模拟入口不校验公网签名。
2. **留存**　单个模拟进程至多 64 个订阅和 4,096 份未过期的投递标记。超限报错，禁止偷偷挤掉旧记录。未获准或未匹配的消息不入队。待确认正文至多可读 60 秒，确认即移出该队列。定时清理和每次读取检查过期。服务不保存聊天历史，不提供离线补读，进程退出会丢失状态。
3. **确认**　未确认时重复拉取队首，确认后才读下一条。窗口内重投不重新排队。确认不能代表外部送达。超过窗口或重启后没有持久去重保证，后续需要单独设计游标和缺口回报。
4. **输出**　模拟服务只允许 `--dry-run`。事件回复固定原频道，另一个频道和未知事件不能借用资格。主动发送只有示例权限为 allowed 才可预演。没有真实请求、回执、配额消耗或重试。请求结果也不承诺今后可发。
5. **消费者**　World 不存储任务或会话。可用 [Trigger 联测](../examples/trigger-smoke.mjs)检查独立消费者。QQ 宿主启用原消息回复时，操作员用 `reply` 提交 `{subscription, consumer, deliveryId, eventId, text}`。必须与允许的队首一致，不能附加目标。发送成功返回 `{replied: eventId}`，再由消费者单独 ack。网络错误表示结果未确认，不可视为发送失败后安全重试。
