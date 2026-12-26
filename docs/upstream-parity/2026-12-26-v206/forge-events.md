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

- 子代理用量的生产入口和预演见第二批。父轮次总量不能代替子代理回执。
- 消息及任务状态需要 `29919bb748`、`a78189d777` 的主题声明、逐项批准、安装收据、订阅索引及数据库写入后的通知。工具执行需要 `46b03b0d6f`、`bf58912fca`、`740c0d2e24` 的工具投影和隔离。原生恢复还依赖 `2b1f732bbc` 的引擎观察器与宿主接线。新增主题不能继承本版 `session` 或 `turn` 批准，也不能仅凭清单绕过过期、失效或已撤销的授权。

## 第二批 · 独立子代理用量

从 `3339af9b11` 分支接续，复用上游 `2050ce96b3` 与 `2f56846bac` 的子代理回执生产和投递代码、相关原测试。插件预演由此支持 13 种事件。未增加安装授权或模型调用。

- 在已订阅 `turn` 的插件中监听 `did-subagent-usage`。桌面 `maker-ipc/register.ts` 的 `session.onEvent` 接入 `createGhostSessionTap`，由 `GhostTurnTranslator` 核对独立回执的引擎、内部来源标记和分段字段，发布经匿名化的 `usageId`、`subagentId` 和数值明细。可按会话合并，父轮次结束后仍可收到。父级合计、已包含的同步用量及伪造的普通字段不会触发独立事件。
- Codex 处理子线程的 `thread/tokenUsage/updated`，应用上游游标去重、分叉初始基线及乱序修正，产生 `codex/usage_receipt`。本版保留旧结算，子线程不调用或消耗父请求的价格匹配，不写额度快照。仅保留已观测的子模型元数据。
- Pi 读取已存在的后台运行状态文件 `usageSegments`，核对所属会话和累计量后产生 `pi/request_usage`。保留多代任务扫描与分段去重，跳过扩展侧已经结算的同步运行。启动首轮扫描曾先于账户边界变量初始化，现已前置边界变量，使用上游日志接线，复测无未捕获异常。
- 复用上游包子路径 `@cindy/maker-core/tool-lifecycle` 导出所需的内部标记和请求标识。这里没有引入完整工具控制、模型代理的请求关联账本或新的账户计费，不承诺逐请求时间配对。未移入原生恢复、消息、任务状态和工具执行的额外权限与通知。

### 复验

```sh
pnpm --filter @cindy/maker-core build
pnpm --filter @cindy/maker-core exec vitest run --maxWorkers=2 src/agents/codex/index.test.ts src/agents/shared/usage-tracker.test.ts src/agents/pi/__tests__/{pi-auto-review-dispatch,pi-subagent-runs}.test.ts -t 'usage|tokenUsage|emits idempotent|parses valid usageSegments|descendant|extension-owned|latest per task|selects only the newest|UsageTracker|usageTracker'
pnpm --filter desktop exec vitest run --maxWorkers=2 src/main/cindy-brain/__tests__/{forgeSimulation,sessionTap,subscriptionGateway}.test.ts src/main/maker-ipc/__tests__/sessionEventPipeline.test.ts
pnpm --filter desktop typecheck
```

引擎定向回归 52 项，桌面 4 个文件 271 项，均通过。引擎和桌面类型检查通过。另用临时夹具复跑 3 个跨包场景，将模拟 Codex 宿主和 Pi 状态源下生产引擎生成的原始回执直接交给桌面生产会话监听与翻译函数。每条重复投递两次后，测试接收器只收到一条事件，并核对输入量及匿名标识。该验证替换了外部进程和最终插件监听器，没有启动 Electron、真实模型、实际插件或用户任务。
