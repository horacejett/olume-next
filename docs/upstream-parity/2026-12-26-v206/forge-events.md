# 插件预演和会话标题变更

桌面基线 `932f3344d4`，上游 `v0.1.206`（`ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0）。本专项接续[预演入口](forge-simulation.md)。

## 第一批 · 会话标题变更

复用 `5b4385fd0c` 的会话更新事件，以及 `75f7b07e74` 对首条消息和附件名的隐私处理。桌面现有自动起名逻辑位于 `maker-ipc/sessionAutoTitle.ts`，沿用本版的条件写入与会话队列，移入原有标题比对及占位标志。没有增加新的权限主题。

- 手动改名经 `local-db:sessions:update` 或 `local-db:sessions:patch-meta` 落库，再由 `broadcastSessionPatched` 发出变更。经会话资格与账户复核后，已订阅 `session` 的插件收到 `did-session-updated`，包含会话 ID、可选工作目录和 `changes.title`。
- 自动起名只向插件提供符合上游规则的标题。首次输入、附件名和匹配首条消息的自动标题仍在本机显示。临时会话、无标题变更及切号中断时不发送标题。手动改名和自动提取的标题按各自来源处理。
- 桌面工具预演使用现有隔离队列，场景可填 `{"kind":"event","name":"did-session-updated","data":{"changes":{"title":"项目周报"}}}`。订阅、禁用和未订阅三个样本分别核对预期投递和队列清理。该批支持的事件由 11 种增加至 12 种，解析器总计 17 种。
- 本版没有上游 `refineCreatedTaskTitle` 的组合标题流程。后续迁入该流程时应一并带入 `topicRepeatsInput` 及其标题包裹、截断测试。

## 复验

```sh
pnpm --filter desktop exec vitest run --maxWorkers=2 src/main/{cindy-brain/__tests__/{subscriptionGateway,sessionFocusRetryContract,forgeSimulation},localDb/ipc/__tests__/{sessionsUpdate,sessionAutoTitlePersist},maker-ipc/__tests__/sessionAutoTitle,mcp-integrations/__tests__/ghostWorkdirGate}.test.ts
pnpm --filter cindy-tools exec vitest run --maxWorkers=1 forgeSimulationSchema.test.ts ghostMcp.test.ts
pnpm --filter desktop typecheck
```

桌面 7 个文件共 580 项，工具包 2 个文件共 111 项，均通过。初次类型检查发现预演测试的联合类型未收窄，修正样本后桌面复测与类型检查均通过。桌面回归用内存 SQLite 调用真实的会话写入处理器，通知测试用生产函数和真实事件网关，替换外部依赖。没有启动 Electron、接触生产环境或用户资料。

## 接续边界

- 子代理用量依赖 `2050ce96b3` 和 `2f56846bac`。本版缺少来自 Codex 与 Pi 的独立分段标记和原生用量回执。父轮次总量不能代替子代理回执。
- 消息及任务状态需要 `29919bb748`、`a78189d777` 的主题声明、逐项批准、安装收据、订阅索引及数据库写入后的通知。工具执行需要 `46b03b0d6f`、`bf58912fca`、`740c0d2e24` 的工具投影和隔离。原生恢复还依赖 `2b1f732bbc` 的引擎观察器与宿主接线。新增主题不能继承本版 `session` 或 `turn` 批准，也不能仅凭清单绕过过期、失效或已撤销的授权。
