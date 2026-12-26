# 桌面数据库就绪与切号回归

基于桌面 3307cd49659cb8fa6a278ec3caf8da851fb93497，对照上游 v0.1.206（ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87）。沿用上游 Apache-2.0 许可及仓库现存版权声明。仅改桌面主进程及测试。

## 冷启动告警与真实入口

- Maker 在 `maker-host/index.ts` 注册 Claude、Codex、Pi 的 MCP 列表后，立即发起初次查询。这时登录可能还没完成。原有 `bootstrap-electron.ts` 已在账号数据库就绪后等待初次查询并补刷。缺口在于首次查询未判断就绪、在途旧结果可覆盖新配置、首个 Pi / ACP 桥可能提前固定空列表。
- `maker-ipc/usage.ts` 触发 `usage/claudeSubscriptionUsageRefresh.ts` 的凭据变化处理。CLI 账号为空时会清除 Claude 快照，原逻辑在无数据库时尝试删除，因取不到客户端而报错。另一个独立风险是旧账号写入完成后的补偿删除可误用新账号客户端。本次在隔离测试复现该时序，未发现可证明真实用户已丢失数据的证据。

## 实现边界

- 复用 v0.1.206 的 `mcp-integrations/custom-mcp-registry.ts` 和 `piEnvironment.ts` 注册代次、刷新顺序检查、首次桥接等待、同名配置替换和关停等待逻辑及相应测试。保留现有注册单例、授权和内置服务校验。未就绪时启动预读不查库；显式首次桥接无法加载时仍报错，可在下一次启动重试。新账号不会复用旧账号的在途查询。切换数据库时先撤下旧自定义连接和 MCP Apps 配置，即使新库读取失败也不会沿用上个账号的配置。
- 上游 `usageBroadcasterCore.ts` 依赖多账户存储层，`usage/accountUsageStorage.ts` 的 scope 仍在检查账号前取数据库客户端。保留本地 `usageBroadcaster.ts` 的 SDK 用量事件归并和现有表结构。通过 `getCurrentDbClientSnapshot()` 区分同名账号的不同数据库实例，未登录时仅清内存并发出空值，登录后重新读取，绝不补删新账号数据。异步更新完成后复查归属，补偿删除限定同一客户端及同一快照内容。保留已就绪数据库的真实读写错误日志。
- 未改登录流程、调度器、工作树回收、插件选择器、数据库结构和外部接口。收件箱回环测试夹具显式提供空的自定义 MCP 列表，避免把模拟收件箱数据库当作完整配置库。

## 验收证据

- 隔离运行 15 个 Vitest 文件，887 项通过。主回归覆盖 `usageBroadcasterClaudeSubscription`、`custom-mcp-registry`、`piEnvironment`，包括未就绪后补刷、切号延迟读写、同账号换库、同名替换、真实错误可见、刷新期间关停以及本机桥接。并回归 MCP Apps、收件箱回环、BOT 会话、模型用量、Maker 启动和事件顺序等相关测试。
- `pnpm --filter desktop run typecheck` 通过。最终 7 个源测文件另做 TypeScript 语义检查、ESLint 增量对比、test-hygiene 和空白检查，均无新增错误。术语检查无新增违规，保留原有 18 处候选词提示。
- 仅使用合成数据与本机回环，未启动 Electron，未连接外部 MCP、生产账户、IM 或真实用户目录。需在集成包隔离冷启动中复核两条告警是否消失，登录后实机重载与切号仍待验证。
