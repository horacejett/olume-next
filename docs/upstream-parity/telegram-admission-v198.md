# Telegram 群接入与消息身份核验

## 群准入

本批从 `olume-audit/v0.1.198` 复用群准入逻辑与测试。来源包括 `14aae166965`、`706ec71d51b`、`24a2487cea5`、`0fd708b6284` 及其后续解绑回滚。对比 `olume-audit/v0.1.206`，群准入模块和独立测试文件无变化。OLUME 适配中文提示和既有安全存储接口。

- `TelegramIM` 的轮询入口先处理成员变更，准入状态落盘后才推进消费游标。其他成员的消息在批准前不能进入群窗口、相册、下载或任务派发。绑定用户仍可使用。私聊审批仅接受绑定用户和有效的当次群申请。
- 审批请求失败等待下一次入站重试。按群分别计算 60 秒与 Telegram `retry_after` 的较晚时间。此处不涉及独立 Host 的全局重启延迟或模型过载重试。
- 桌面端按当前账号及连接前缀存储群授权。解绑必须确认删除，任一文件删除失败都返回错误。凭据只删除了一部分时先确保下线，再尝试还原。历史不清空，失效按钮不能恢复授权。
- 新增 `groupApprovalOf` 与 `setGroupApproval` 供上游桌面相关模块接入。第一批通过 Telegram 私聊按钮处理。下文记录桌面审批接入进度。

## 本地验证

- 新版原测试在旧实现复现陌生群成员入站、解绑无法确认、429 冷却及陌生私聊共四项失败。前三项在群准入提交回归，私聊问题独立追踪。
- 在 `packages/lizi-im` 执行 `pnpm exec tsc --noEmit` 和 `pnpm exec vitest run src/telegram --maxWorkers=3`，15 个文件 271 项通过。
- 在 `apps/desktop` 执行 `pnpm exec vitest run src/main/im/__tests__/ownerScopedStorage.test.ts src/main/im/telegram --maxWorkers=2`，6 个文件 51 项通过。使用内存 API、临时目录和故障注入，不接入用户账号或在线通道。
- 桌面完整类型检查 `pnpm --filter desktop typecheck` 通过。

## BOT 私聊与旧授权

- 对照上游 `92d2ce114ff` 与 v0.1.206（`ac1bb38cef9b`）的实际入口。旧版桌面 `im/host.ts` 对所有 BOT 连接直接打开 Telegram `guestDm` 和飞书 `privateGuests`。用户没有独立授权入口，访客任务还会共用 BOT 的文件和记忆。本次覆盖 v192 飞书记录中保留访客私聊的决定。
- Telegram `processInboundMessage` 路径和飞书 `im.message.receive_v1` 在附件下载和任务派发前检查绑定用户。飞书首次私聊认领与原群聊配置保持原样。Telegram 给未绑定用户的拒绝提示仍按用户限频。桌面 `messageHandler` 调用 `buildTelegramAdapter().groupHistoryAccessFor` 时也验证身份，兼容旧专线且不授予访客跨群检索权限。原有历史不删除。群准入后使用该 BOT 的配置、资料、记忆与模型额度，只有可信群应获准。
- 额外修正 OLUME 的移交和离线移除。上游 v0.1.206 的 `botImConnectionRuntimeCore.ts` 与本地旧清单都没有群授权键。直接复用原有 `SECRET_KEYS_BY_CHANNEL` 的快照、回滚和清理流程，给 Telegram 补齐授权键。停连接保留授权，移除不留旧授权，个人移交成功后新 BOT 重新申请，失败时恢复旧记录。保持存储本身的错误处理，未改其他通道。
- 新增测试先在旧实现复现 4 个私信或历史授权失败及 3 个记录生命周期失败。绑定用户、已批准群与旧专线的原可用行为继续回归。桌面消息平台说明同步现有五个语言版本。独立帮助源文件 `apps/desktop/help-knowledge/teammates.md` 在本分支不存在，内置生成文件未找到对应旧文。
- 在 `packages/lizi-im` 跑 `pnpm exec tsc --noEmit`、`pnpm exec vitest run src/telegram src/feishu --maxWorkers=2`，41 文件 800 项通过。桌面 `src/main/im/telegram`、`src/main/im/feishu`、`ownerScopedStorage.test.ts`、`botChannelsPage.test.tsx` 共 13 文件 161 项通过。连接 Core、Runtime 与 Store 另有 3 文件 44 项通过。五种语言键一致，术语检查无新增违规。有全仓现存翻译和待裁决术语提示。
- `pnpm --filter desktop typecheck` 通过。补录 Telegram 授权键及其回归后，对连接 Runtime、对应测试、飞书和 Telegram 适配器另做定向 TypeScript 检查通过。
- 已和 v0.1.206 对照，桌面消息平台统一群设置、飞书及其他通道的按群成员开关、独立 Host 与跨进程接管仍需集成。未操作真实 IM，未实测 Telegram、飞书客户端的收发或群审批通知。

## v0.1.206 桌面 Telegram 群审批

来源为 `olume-audit/v0.1.206`（`ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0）。复用 `ImChatSettingsSection.ChatMembersField` 的复选框和 `chatSettingsService` 将 `members` 写回 Telegram 准入模块的逻辑，移植相应测试。上游统一消息设置依赖独立 Host 和多通道授权模型，当前桌面沿用自有连接的两处入口，未替换整个 Host。

- 个人 Telegram 设置经 `TelegramBotSection → TelegramGroupActivationSettings → telegramBot:list-groups`，BOT 消息平台经 `BotChannelsPage → ConnectionGroups → botImConnection:list-groups`。群列表合并已知群与准入记录，能显示尚未收到第一条获准消息的待批准群。只有自有 Telegram 连接有有效的群申请或决议才显示「允许群成员提问」。勾选批准，待批准时可点「拒绝」，取消勾选撤销授权。绑定用户本人的既有权限保留。
- 两处分别复用受信的 `set-group-activation` 入口，成员授权与「仅 @ / 全响应」分开写，拒绝混合参数。授权只写连接的准入记录，桌面仅接收群信息、状态和临时版本标识。登出、换绑、退群、旧审批卡和并发决议不能复用过期授权。窗口已打开时，Telegram 私聊的新决定不会主动推送到该窗口，旧操作被拒后可重读。
- 撤销立即阻止其他成员发起新请求，群历史工具在查询前和返回前均核验发起时的授权。撤销再批准也不会使已失效的历史查询恢复。原有群档案保留，不撤回已交付的内容，不中止已交给模型的推理。
- 复现了接入前桌面没有审批记录、撤销前后查询仍能返回旧历史的问题。修复后 `packages/lizi-im` 的 `pnpm exec tsc --noEmit` 和 Telegram 15 个测试文件 273 项通过。桌面 Telegram 适配器、BOT 连接 IPC、群历史工具、个人与 BOT 设置共 9 文件 120 项通过。桌面完整类型检查 `pnpm --filter desktop typecheck` 通过。五种语言键集与术语检查通过，仍有既有提示。
- 离线 Chromium 载入实际个人设置组件、桌面主题和合成群记录，在 560 px 浅色、368 px 深色及减少动态效果下用空格键批准和撤销，确认响应模式保持原值且无横向溢出。未启动 Electron，未登录真实 IM。官方托管连接、其他通道的统一设置、跨机接管和真实多端收发仍需另验。
