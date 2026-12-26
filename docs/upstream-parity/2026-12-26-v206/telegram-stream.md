# Telegram 进度限流与并发引用

本批独立候选基于 `7d569f6b34`，在 0.0.66 冻结范围之外。上游采用 v0.1.206 的 `ac1bb38cef`，核对 #18525、#24415（`f7f830d799`）、#24439（`0347b19a88`）和 #1558 相关轮次前置。保留 Apache-2.0 来源与许可。

## 行为和边界

- `packages/lizi-im/src/streamingFlush.ts`、`telegram/streamingText.ts`、`telegram/outboundPolicy.ts` 和 `telegram/__tests__/streamingText.test.ts` 与该上游版本逐文件 Git 对象一致。飞书、Discord 沿用固定延时，Telegram 的进度发送和编辑在收到 429 后遵守服务端等待时间，降低本轮刷新频率，合并等待期间的更新。终稿有独立的重试路径。
- 桌面个人通道 `im/telegram/adapter.ts` 传递真实实例，`im/shared/turnRunner.ts` 在派发时领取本地轮次标记，重排时复用，完成、失败、撤权或销毁时释放。`TelegramIM.startStreamingText` 将引用绑定到所属回合，群内并发、交互续答、排队提示和独立转播分开处理。保留既有群准入、出站鉴权和关闭引用的设置。显式提供失效标记、换账号或跨会话误用标记时返回既有 `IM_OUTPUT_INVALIDATED`，防止退回另一轮。
- 桌面官方通道由 `hook-control/dispatcher.ts` 按既有协商结果创建 `telegramTurnCarrier.ts`。进度不阻塞终稿，等待时间越过 120 秒交接期限时将未确认结果交回原服务端处理。保留本地的文案和签名策略。没有引入新的云端协议、放宽群成员权限或更改在用 IM。
- 仅覆盖当前桌面 Telegram 的进度、限流、终稿和引用路径。未接入独立的上游共享机器人署名规则，未实连 Telegram、云服务、真实账号或付费模型，未验证 Electron、实际网络时延、服务端最终投递或发包。

## 验证

旧逻辑在提交前的合成场景下，首帧与中间帧的两项在途测试失败，官方限流组 8 项失败。引入上游后额外发现 3 个旧标记错误回落案例，补上失效检查后通过。

- IM 包 `tsc --noEmit` 通过。Telegram 全部测试和飞书、Discord 流式回归共 17 个文件、378 项通过。
- 桌面沿用 `apps/desktop/tsconfig.json` 定向类型检查，包含本批 4 个桌面源码与测试文件、其依赖及桌面声明文件，通过。桌面 Telegram 适配器目录、官方 dispatcher、telegramTurnCarrier 和 turnRunnerSendOutcome 共 8 个文件、471 项通过。
- 共 25 个文件、849 项。上游原测试使用合成 API、轮次和计时器，未将结果记作实际 IM 送达。
