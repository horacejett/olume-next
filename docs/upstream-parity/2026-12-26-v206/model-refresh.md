# Codex 订阅模型刷新和 Astra 可见性

正式基线 `890da81ba0`，对照旧发布源码 `756e9dc19a` 和 Apache-2.0 上游 v0.1.206 `ac1bb38cef`（Copyright 2026 XD Inc.）。两份桌面源码在集成阶段都可能显示 0.0.65，复核需看源码提交、实际选中的 CLI 和订阅来源。

## 问题定位

| 检查点 | 观察和处置 |
| --- | --- |
| CLI 实际版本 | 旧包清单固定 0.159.2，新候选固定 0.180.0。将两份 darwin-arm64 工具复制到独立临时目录，分别用空 HOME、CODEX_HOME 和临时目录，清空环境，用 macOS `sandbox-exec` 禁止网络后执行 `--version` 和标准输入输出 `app-server`。依次发送 `initialize`、`initialized` 和 `model/list`，参数为 `{"cursor":null,"limit":100,"includeHidden":false}`。旧版 8 项，无 Astra 6.3。新版 12 项，首项 `gpt-6.3-astra`，另多出 `gpt-6.2-sol`、`gpt-6.2-astra`、`gpt-6.1-terra`。空环境只验证 CLI 离线目录，无法推断登录后个人授权。 |
| 可执行文件身份 | 两份 `bin/codex` 的 SHA-256 依次为 `16593cc2f422d5f398a8e40f550ebbaf1245392528957be342c295920a300704` 和 `80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c`。下载包另见 [cli-runtime.md](cli-runtime.md)。 |
| 旧缓存 | 旧版主要针对清单为空补拉。集成基线已引入 #14720、#14946。桌面 `maker-host/index.ts` 将运行路径交给 `codexCatalogVersion`，先按已选安装目录的 manifest 核实版本，再回退到随包清单版本。缓存早于当前 CLI、时间无效或超过 24 小时均触发登录后的补拉。版本、缓存、补拉三文件与上游一致，映射器只有末尾空行差异。 |
| 升级后仍漏刷 | 之前协调器只看内置来源。独立 Codex 连接可以登录并手动刷新，开模型面板时却不参与自动发现。本批直接复用上游 #22900、#23762 协调器、共享触发判断、回归与 #18641 中 Codex 调用的有效性检查。可见窗口网络恢复时由 `localCatalogSnapshot` 走原受信 IPC，失败来源可重试，正常来源沿用冷却。打开供应商、选模、前台恢复和唤醒按连接去重。定向启动只刷新指定内置来源，遵守上游约定。 |
| 分组与隔离 | 上游按订阅池标记识别成员。当前桌面还用独立表保存旧账号归属，ProviderView 不保证带齐池标记，故 `standaloneCodexRefresh.ts` 复核本机旧订阅归属、暂停、停用和认证。读不到分组、已合并、切号、已断开和远端成员均不以独立账号启动。显式 API Key 与仅名称相似的来源排除。RPC 前、翻页、提交模型前和交付时确认调用有效。旧入口沿用原有 owner 和过期宿主检查。 |
| 实际投影 | 将上述两次真实 `model/list` 返回交给 `mapCodexAppServerModelsToCatalog`，分别经过内置 `setDiscoveredCodexModels` 与独立 `buildUserProvider`，再读取活动目录、`selectVisibleModels` 及 `deriveModelsFromProviders` 的新路由过滤。两种来源旧版均 8 项，新版均 12 项。新目录下 Astra 默认可见，默认强度 high，原生协议 openai-responses。账号返回 hidden、移除模型或用户明确关闭时保留原规则。不会把订阅模型补到 OLUME 官方或自定义 API 服务。 |
| 请求路由 | 桌面统一模型面板在合成登录态下，对内置和独立账号分别点击 Astra，回传原 providerId 和 `gpt-6.3-astra`。CodexAgent 的模拟 app-server transport 捕获到 `turn/start` 携带该真实 slug。Claude Code 和 Pi 的 ChatGPT 桥接目录使用 `chatgpt/` 前缀。 |

## 验收与复查

最小失败输入分别为已连接的独立 Codex 账号打开本机选模、可见窗口触发 online、单页和多页 model/list 返回时账号已经变化。四项在修复前均失败，修复后通过。新单测文件隔离本机分组与认证依赖，单跑 11 项、208 ms。桌面 standard 套件包括 IPC、账户、可见性和渲染器组件，覆盖停用、登出与在途改组。maker-core 仅选相关控制面与模拟请求。验证命令如下。

```sh
pnpm --dir apps/desktop exec vitest run src/main/agent-binaries/__tests__/codexCatalogVersion.test.ts src/main/maker-host/__tests__/{providerModelAutoRefresh,providerModelRefresh,standaloneCodexRefresh,activeCatalogDiscovery,activeCatalogXdAvailability,codexModelBackfill,codexModelBackfillWiring,codexModelDiscovery,accountProviderModelRefresh,providerModelFetch}.test.ts src/main/maker-ipc/__tests__/{providerHandlers,runtimeSetModel}.test.ts src/renderer/__tests__/{localCatalogSnapshot,modelVisibilityPrefs,modelSelectorTriggerVariant,chatInputModelSelectorRouting}.test.ts src/renderer/__tests__/unifiedModelPanelRendering.test.tsx --maxWorkers=1 --minWorkers=1
pnpm --dir packages/maker-core exec vitest run src/agents/codex/index.test.ts --maxWorkers=1 --minWorkers=1 -t 'model/list|rejects a repeated cursor|persistent|control-plane|account host'
pnpm --dir packages/maker-core exec tsc --noEmit --pretty false
```

冻结离线安装跳过原生构建，首次 IPC 测试缺失 SQLite 绑定。复制同版本 better-sqlite3 12.11.1 的 Node 绑定到本工作树，逐字节核对并用内存库验证后复测。桌面 18 文件 975 项、maker-core 定向 25 项均通过。maker-core 包类型检查与桌面 12 个修改文件的 TypeScript 语法和语义检查通过。7 个测试文件对照仓库卫生基线没有新增违规。

## 交接范围

本批未启动 Electron、真实登录、访问生产、调用付费模型、修改用户偏好或发包。未启用上游后台 ETag 定时器，当前桌面目录源缺少上游变更结果协议。完整账号池的成员级模型缓存和跨 Host 查询仍依赖上游 `subscription-accounts/runtime.ts` 中 `refreshCodexSourceModels`、`refreshSubscriptionPoolCodexModels`、成员身份与原生宿主路由。当前只做本机可明确选择的订阅及去重，不将成员池误当作单个可用账号。真实账号验收须核实已选 CLI 版本、登录态下的 model/list、账号设置的模型开关和会话实际供应商。
