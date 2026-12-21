# 飞书与 Discord SDK 加载、区域路由和退出核验

基线为 `9a2750fe7a`，复核至 `codex/align-v192-main@283f0b7005` 时 `packages/lizi-im` 没有后续变更。上游为 Apache-2.0 的 `v0.1.192`（`1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`），移植文件按 Git 树逐项校验。

## 问题与处理

- 引入上游原测后，飞书延迟加载与飞书、Lark 两个路由用例失败。原来的 `feishu/sdk.ts` 和 `feishu/wsClient.ts` 在导入 IM 包时就加载 SDK，区域路由测试无法拦截构造函数。这个结果不能说明原有真实消息投递到了错误区域。
- 原样采用上游 `feishu/sdk.ts` 和四份测试 `lazyFeishu`、`discordLazy`、`handover-disposal`、`serviceRouting`。飞书从 `FeishuIM.init` 进入 `wsClient.start` 后才载入 SDK，复核当前账户和连接代次，再绑定 WS 与出站 REST 客户端。两者根据已保存的飞书或 Lark 配置选择服务区域。工作台已有的个人访客、群话题发送回执和文件重试逻辑继续使用。
- 移植上游连接撤权、离线通知归属、带前置检查的断开流程及严格关闭确认。调用 `createIM(...).dispose(true)` 时，飞书会核对 SDK 内部连接和原套接字状态。SDK 无法证明已断开时返回失败，不能据此接管。普通退出仍走原有快速关闭流程。飞书两个卡片回调在接收和延迟派发时都核验连接代次，避免重连后处理上一连接的操作。拒绝的卡片不再记录原始消息。
- Discord 已通过 `loadDiscord()` 在建立网关或处理消息时加载 SDK。对照上游，目录只多了 10 行异常处理注释，本批保留实现并补上原测。

## 复核

- `XDT_ISOLATED=1 pnpm --filter @cindy/im exec vitest run --maxWorkers=3 --minWorkers=1 src/__tests__/{lazyFeishu,discordLazy,handover-disposal}.test.ts src/feishu/ src/discord/` 通过 42 个文件、793 项。除原测外，增加 SDK 加载时撤权、两种卡片回调重连前后隔离和真实 Lark SDK 连接本机回环网关后确认关闭的用例。
- `pnpm --filter @cindy/im exec tsc --noEmit`、改动文件 ESLint 和 `git diff --check` 通过。按 code-simplifier 复查，沿用现有授权检查、连接代次与区域路由，未另加 SDK 封装或依赖。
- 未连接真实 IM、使用用户数据或运行桌面实机。上游云任务专用卡片及独立 Host 的接管编排仍需配套事件、调用方和联验，本批仅核验包内现有消费者及退出合同。未声明所有 IM 能力已整合或正式上线。
