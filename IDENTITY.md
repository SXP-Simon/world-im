# QQ 绑定的本机授权

在装有对应 Connector 的可信本机终端使用 `world identity`。管理员需要宿主提供的 `WORLD_HOOK_PORT` 和独立的 `WORLD_HOOK_TOKEN`。请把凭据留在本机，不要交给 Agent，也不要和 `WORLD_AGENT_PROFILE` 或 `WORLD_AGENT_TOKEN` 混用。身份管理、`world artifact` 与 `world binding health` 只请求本机 `/v4/hook`，旧宿主拒绝时不会降级。

## 选择角色和范围

先运行 `world binding health` 检查宿主状态，再用 `world binding ls --status` 核对[绑定](BINDINGS.md)的名称、来源和版本。以下示例假设群绑定为 `a` 和 `b`，独占私聊绑定为 `d`，版本分别为 2、5、7。按实际值替换示例中的名称、版本和尖括号占位符。

| 角色 | 在哪里验证 | 授予的范围 |
| --- | --- | --- |
| `operator` | 指定群，须预选发送者 | 查看和重开当前群的会话 |
| `reporter` | 指定群，须预选发送者 | 仅向该群发送已获批产物，仍需平台发送许可和本次任务授权 |
| `steward` | 独占私聊 | 仅从该私聊查看明确列出的 1 至 8 个群，并对其中至少两个群提议共享或拆分 |

上述角色都无权为他人授权。旧版 `controllers` 的会话切换许可不会自动升级。群内的 `--sender` 使用该群可信入站事件的 `sender` 字段，格式为 64 位小写十六进制。可以在已批准的本地最近消息中核对本人刚发的普通消息。不同位置即使是同一个人也可能有不同摘要。不要用昵称、转发内容或其他群的摘要代替。

## 完成一次配对

1. 本机管理员根据需要执行以下命令中的一条。核对返回的角色和范围，通过可信渠道把本次短码交给本人。

   ```sh
   world identity begin --binding a --if-version 2 --role operator --sender <群A发送者摘要>
   world identity begin --binding b --if-version 5 --role reporter --sender <群B发送者摘要>
   world identity begin --binding d --if-version 7 --role steward --target a@2 --target b@5
   ```

2. 本人在五分钟内从指定位置发送 `/pair <短码>`。群内要直接点名机器人。不要引用消息或附带媒体。短码为 24 位小写十六进制。私聊也可在开始时加 `--sender` 预选本人。
3. 管理员运行 `world identity pending`，核对本次挑战 ID、实际发送者 `sender`、来源绑定和目标列表。只有确认是预期本人时，才执行 `world identity confirm <挑战ID> --sender <实际发送者摘要>`。收到挑战本身不会授予权限。
4. 用 `world identity ls` 查看生效授权。撤权用 `world identity revoke <授权ID>`，其中授权 ID 取自生效列表，和挑战 ID 不同。

配对只在当前 Receiver 独占的 QQ 来源开放。配对码与待确认记录只在宿主内存中有效。宿主重启、超时或相关绑定版本改变后，请重新核对范围并发起新挑战。生效授权绑定到当前项目、Agent、工作区、来源和具体绑定。重开会话会保留角色，删除重建同名绑定不会继承。重新配对后的授权 ID 会改变。勿将短码、个人标识或完整终端回显写入验收记录。

## 重开、拆分和撤权有什么区别

- 群管理员直接点名发送 `/new`，只把当前群移到同一 Agent 的新会话。另一个群继续使用原会话。
- 私聊管理员提出共享或拆分后，请先看机器人返回的绑定、版本和影响范围。只有同一人在原私聊直接发送本轮 `/confirm <短码>` 才会提交。工具只返回待确认状态，确认码由宿主发送给本人，不交给模型。五分钟内未确认、相关版本变化或权限失效都需要重新申请。
- 解绑、拆分或替换原共享授权后，Connector 会封存受影响的旧共享历史，阻止新任务和旧任务的自动回复。使用 `world binding health` 检查 `bindings.blocked` 与 `history.blockedSessions`，可在核对后轮换到新会话。封存会保留 Penguin 的历史记录，旧版 Worker 不能继续打开已升级的绑定库。

## 请管理员批准本次群内文件发送

群成员需要当前群的 `reporter` 角色。请先联系本机管理员，约好要发送的文件，再在该群直接点名机器人并发送“请把已批准的文件发到本群”。请勿在聊天中提供本机路径、引用消息或附带媒体。**管理员从任务开启起最多有 25 秒批准文件，具体以 `remainingMs` 为准。** 审批、制作和发送合计最多 45 秒。过期后不会自动补发。

管理员在可信终端运行 `world artifact ls`，只会看到正在等待批准的任务。逐项核对事件摘要 `event`、绑定名 `name`、版本 `version`、发送者摘要 `sender` 和剩余毫秒数 `remainingMs`。核实文件内容适合该群所有成员查看后，使用同一行的四个标识提交本机选择的文件。

```sh
world artifact approve --event <事件摘要> --binding <绑定名> --if-version <版本> --sender <发送者摘要> --file "<本机文件绝对路径>"
```

命令只向本机宿主提交路径，不读取文件，也不会在结果或错误中回显路径。路径可能保存在终端历史中，请勿分享命令记录。宿主复核任务和权限后才读取文件。`approved: true` 表示本次登记成功，实际送达请在目标群确认。若批准前任务已过期，请让本人从原群重新发起请求。若上传后结果不明，请先核对群内记录，避免重复发送。
