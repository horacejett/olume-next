# Telegram 群接入与消息身份核验

## 群准入

本批从 `olume-audit/v0.1.198` 复用群准入逻辑与测试。来源包括 `14aae166965`、`706ec71d51b`、`24a2487cea5`、`0fd708b6284` 及其后续解绑回滚。对比 `olume-audit/v0.1.206`，群准入模块和独立测试文件无变化。OLUME 适配中文提示和既有安全存储接口。

- `TelegramIM` 的轮询入口先处理成员变更，准入状态落盘后才推进消费游标。其他成员的消息在批准前不能进入群窗口、相册、下载或任务派发。绑定用户仍可使用。私聊审批仅接受绑定用户和有效的当次群申请。
- 审批请求失败等待下一次入站重试。按群分别计算 60 秒与 Telegram `retry_after` 的较晚时间。此处不涉及独立 Host 的全局重启延迟或模型过载重试。
- 桌面端按当前账号及连接前缀存储群授权。解绑必须确认删除，任一文件删除失败都返回错误。凭据只删除了一部分时先确保下线，再尝试还原。历史不清空，失效按钮不能恢复授权。
- 新增 `groupApprovalOf` 与 `setGroupApproval` 供上游桌面相关模块接入。目前通过 Telegram 私聊按钮处理。桌面统一群设置、跨机接管和真实 IM 收发仍需另验。

## 本地验证

- 新版原测试在旧实现复现陌生群成员入站、解绑无法确认、429 冷却及陌生私聊共四项失败。前三项在群准入提交回归，私聊问题独立追踪。
- 在 `packages/lizi-im` 执行 `pnpm exec tsc --noEmit` 和 `pnpm exec vitest run src/telegram --maxWorkers=3`，15 个文件 271 项通过。
- 在 `apps/desktop` 执行 `pnpm exec vitest run src/main/im/__tests__/ownerScopedStorage.test.ts src/main/im/telegram --maxWorkers=2`，6 个文件 51 项通过。使用内存 API、临时目录和故障注入，不接入用户账号或在线通道。
- 桌面完整类型检查 `pnpm --filter desktop typecheck` 通过。
