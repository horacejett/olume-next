# OLUME 桌面 MCP 只读任务收件箱

2026-12-22（北京时间）核验。**部分完成**。[上批](task-inbox-actions.md)列出的只读查询依赖已接通。桌面通过 `cindy_helper → call_tool → list_tasks` 查询本机或同账号设备的可见任务。语音、账号目录、任务操作和完整创建来源仍有缺口。

- 上游 [makecindy/cindy v0.1.198](https://github.com/makecindy/cindy/releases/tag/v0.1.198)，正式标签与审计引用指向 [23943ceee2a77fbf81c8e54632be8f6198dde623](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623)。Apache-2.0，Copyright 2026 XD Inc.。沿用根 LICENSE 和 NOTICE。
- OLUME 专项分支 `codex/v198-inbox-host`，起点 `a2adb413e863dc88251720baa9efd50b006c2354`。保留 pnpm、SQLite、现有账号边界及 `0136_task_inbox_state.sql`，无新增依赖、迁移或生产写入。未改 `maker-ipc/register.ts`、打包、版本或交接正本。
- 下文桌面路径起于 `apps/desktop/src/main/`。`MCP/` 表示 `packages/lizi-mcps/src/`。测试文件位于所列模块的 `__tests__`。两项整文件直接移植以 `git hash-object` 对照上游树。

## 行为、源码和测试

| 用户操作及结果 | 上游源码与测试 | OLUME 接入与验证 | 状态 |
| --- | --- | --- | --- |
| 任务里调用 `list_tasks`，支持收件箱、进行中、需关注、稍后、归档和全部活跃，保留计数、优先级、阶段、空闲和近期时间窗、游标及大小预算 | `MCP/lizi_xdtHelperMcpServer.ts`、`MCP/xdt-helper/list_tasks.ts`、`mcp-integrations/{mcp-providers,historyToolCallbacks}.ts`、`localDb/taskInboxViewCore.ts`，`taskInboxTools` 与 `taskInboxViewCore` 原测 | 沿用已有 MCP 注册器和参数校验。桌面同名入口注入 `mcp-integrations/taskInboxHistory.ts`，本机读取实时任务、项目静音和排队数。`collabSendOutcome`、`taskInboxHistory`、`taskInboxViewCore` 及 MCP 原有测试覆盖 | adapted-port |
| 中文分词、子串、无结果回给近期任务。共享任务不暴露预览及当前动作 | `voice-conversation/taskQuery.ts` 和 `localDb/taskInboxViewCore.ts`，`taskInboxViewCore` 原测 | `voice-conversation/taskQuery.ts` 原件，blob `67ed9955a4a62040f4a57bbdf117aef0da3f2983`。脱敏由上一行的核心查询执行，另测同名任务和真实翻页 | direct-port |
| 查找已保存的会话状态、标题、开始、结束、清空时间 | `localDb/sessionActivityFacts.ts`，`sessionActivityProjection` 原测 | 同路径，blob `968479df9f274185f7205475784da9a95827dcfa`。原查询和临时 SQLite 读取均覆盖 | direct-port |
| 优先本批可见的实时快照，区分运行、等待权限、等待回答、已中断、完成、错误和进行中的静默轮次 | `maker-ipc/{sessionActivityReader,sessionActivityProjection}.ts`、`agent-island/service.ts`，`sessionActivityProjection`、`service` | 复用本地服务和静默轮次记录。每次查询取一次快照，已清空的旧错误不能复活。`sessionActivityProjection`、`service`、`sessionActivityRelay`、`sessionActiveTurn` 覆盖。未改定时器及推送 | adapted-port |
| 过滤审查、追问、工作节点、隐藏记录，区分普通与已绑定 IM 会话。自动化未读、关注状态和已处理项目参与排序 | `localDb/{sessionVisibility,scheduledGroupPreview}.ts`、`hook-control/inboxBinding.ts`、`scheduler-host/{scheduleUnread,cindyGroupDeliveryStore}.ts`，`persistedInboxBinding`、`taskInboxViewCore` | 同路径及 `../shared/sessionSource.ts`，读取当前账号的群投递快照。明确 `SILENT` 才隐藏匹配的自动化预览。测 `inboxReadProjection.db`、`inboxBinding`、`cindyGroupDeliveryStore`，含损坏 JSON、250 条窗口、切换账号和同文手输预览 | adapted-port |
| `scope=mine`、`teammate_id`、`origin_session_id` 过滤派出或归属任务 | `localDb/taskInboxViewCore.ts`、`../shared/sessionOrigin.ts`、`maker-ipc/botTaskResponsibility.ts`，核心原测 | 同名模块按实际列读取。旧库只用明确的委派或创建记录。`taskInboxHistory`、`sessionOrigin`、`botTaskResponsibility` 覆盖分叉、同名、损坏记录、接手和解除 | adapted-port |
| 同账号来源机按本机数据答复，拒绝来访者、二次转发和覆盖可见性，旧端明确返回不支持 | `localDb/ipc/{historyQuery,historyQueryCore,sessionHistoryExecutionCore}.ts`、`mcp-integrations/{historyDevices,remoteChatHistory}.ts`、`maker-host/index.ts`，`historyQuery`、`historyDevices` | 复用 `DL_HISTORY_QUERY_CHANNEL`，由 `localDb/ipc/historyQuery.ts` 和共用读取器强制 `remoteVisibleOnly`，排除远程主控任务。复用 `getSelfDeviceId` 限定派出来源。测 `historyQuery`、`historyDevices`、`remoteChatHistory`、`taskInboxHistory` | adapted-port |
| 发送前、缓存重放和弱网排队后核对任务及最近条目，隐藏时拒绝整页或移除已不可见的可选 BOT 信息 | `device-link/dispatch.ts`、`device-link/remoteBotSessionBoundary.ts`，后者原测 319–405 行 | 同路径移入 `list_tasks` 的查询条件、结果及引用检查，沿用本机批量读取器和调度链。`remoteBotSessionBoundary` 原测 4 项连同数据库联调在接入前均失败，接入后通过。`dispatchWeakNetwork` 模拟积压、隐藏最近条目、重发，验证未再次执行查询 | adapted-port |
| 链接指向任务及来源设备，避免同名 ID 串机 | `deepLink.ts`、`MCP/xdt-helper/_history_devices.ts`，`deepLink`、`historyDevices` | 同名主进程模块生成 OLUME 协议并转义任务和设备标识。`deepLink`、`renderer/__tests__/sessionDeepLink.test.ts`、`historyDevices` 覆盖链接和设备前缀 | adapted-port |
| 查询过程中换账号、同一数据库连接重新绑定或失去访问范围时丢弃迟到结果 | 上游 `historyToolCallbacks.ts`、`MCP/xdt-helper/_history_devices.ts` 在分发前解析历史范围。原测不含回包前同账号权限收窄 | 继续使用本地 `botHistoryScope`、来访输入和群主授权。`historyToolCallbacks`、`taskInboxHistory` 比对数据库快照，设备整页交付前重新解析 `list_tasks` 范围。`taskInboxHistory` 两个场景修复前均错误返回成功，修复后拒绝并无数据。空授权不读账号账本，内部错误不回显路径 | intentional-divergence |

## 验证记录

macOS，Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7，`XDT_ISOLATED=1`。仅用临时数据、内存传输、模拟设备和真实数据库读路径。MCP 用本地锁定 SDK 1.29.0 和 Zod 4.3.6，上游要求 SDK ^1.32.2，未升级现有依赖。

- **上游隔离复现**。从锁定提交提取源码、原测和所需共享模块。`taskInboxViewCore` 10/10、`sessionActivityProjection` 12/12、`persistedInboxBinding` 5/5、`taskInboxTools` 13/13、`historyDevices` 13/13、会话链接函数原测 3/3、`historyQuery` 8/8、`remoteBotSessionBoundary` 的 4 项收件箱原测 4/4，共 68 项。上游设备回包测试仅提取该通道用到的权限检查和结果处理函数。上游 IPC 测试保留原查询、校验、上下文和截断逻辑，提取所用函数并替代 Electron、无关读取器及错误对象构造。活动与核心原测部分沿用本地 schema、测试夹具和依赖别名。没有运行完整上游应用。`taskInboxTools` 和 `historyQuery` 包含其他入口，其通过不代表已在 OLUME 开放这些功能。
- **本地回归**。桌面 48 文件 1,293/1,293，MCP 包 8 文件 66/66。`taskInboxHistory` 单跑 8/8，4.77 秒。其余新增测试文件单跑在 0.185 到 1.71 秒之间。用 SDK 内存客户端实际调用 `call_tool`，包括只读数据库、内联工作线程经 Drizzle 代理翻页、合法与受限 BOT、未找到的调用任务、撤权、异常和重试。设备侧将 SDK 调用接到同一 IPC 处理器、数据库可见性查询及回包检查，认证上下文和设备传输使用模拟实现。另用隔离 SQLite 完成 0135 写入、升级 0136、关闭重开及 `PRAGMA query_only=ON` 后的活跃、归档、中文检索和空范围验证 1/1，旧 Hook 原测替换本地绑定读取器后 5/5。以上额外复现不重复累计。
- **工程检查**。`pnpm --filter desktop run typecheck`、`pnpm --filter @cindy/mcps run build`、`GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene` 和 `git diff --cached --check` 通过。复用 `scripts/build-desktop-bundles.mjs` 的 Forge 配置生成器，只构建 `src/main/index.ts` 至临时目录。构建完成，Vite 仍提示运行时版本注入、WASM 路径、图像模块 eval 和静态与动态导入同一模块。保留活动服务的按需导入，静态导入曾使两个独立宿主测试加载 Electron 窗口与电源模块，恢复后通过。桌面 40 个变更文件用现有 ESLint 规则相对起点比对，18 条存量问题、无新增。MCP 包无独立 ESLint 配置，借用桌面通用 TypeScript 规则额外检查所改文件，未发现问题。
- **本地证据**。隔离脚本、日志和上游提取件保存在未提交的 `.codex-audit/{mcp-coredeps,mcp-activity,mcp-audit,mcp-read}/`。在专项树根运行 `pnpm exec vitest run --config <配置路径> --minWorkers=1 --maxWorkers=1`，隔离配置包括 `mcp-coredeps/{upstream,upstreamHook,localHook,replay}.config.ts`、`mcp-activity/origin.config.ts`、`mcp-read/{upipc,upboundary}.config.ts`。上游 SDK 和设备分别在 `mcp-audit/up/packages/lizi-mcps` 与 `mcp-audit/up` 运行，见 `up3.log` 和 `up_links3.log`。本地回归命令如下。

```sh
export XDT_ISOLATED=1
pnpm --dir packages/lizi-mcps exec vitest run --minWorkers=1 --maxWorkers=2 src/__tests__/{taskInboxTools,historyDevices,botHistoryScope,listSessionsTool,getChatHistoryTool,getChatHistoryToolContract,historyCursor,searchChatHistoryTool}.test.ts
cd apps/desktop
pnpm exec vitest run --minWorkers=1 --maxWorkers=2 \
  src/main/__tests__/{deepLink,olumeAnalyticsDisabled,projectNotificationMuteStore}.test.ts \
  src/main/agent-island/__tests__/{service,sessionActivityRelay,state}.test.ts \
  src/main/bot-autonomy/__tests__/{routineLifecycle,runtime,taskWatch}.test.ts \
  src/main/device-link/__tests__/{dispatchMakerEventBatch,dispatchSendSafety,dispatchWeakNetwork,remoteBotSessionBoundary,remoteInvokeSendGuard,remoteInvokeTiming}.test.ts \
  src/main/hook-control/__tests__/{inboxBinding,paths}.test.ts \
  src/main/localDb/__tests__/{botHistoryScope,inboxReadProjection.db,migrationReplay,remoteHistoryPagination,sessionActiveTurn,sessionListProjection,taskInboxViewCore}.test.ts \
  src/main/localDb/client/__tests__/drizzleProxy.test.ts \
  src/main/localDb/ipc/__tests__/{botRemoteResourceProvider,botRemoteSessionAccess.db,historyQuery}.test.ts \
  src/main/maker-ipc/__tests__/{botTaskResponsibility,sessionActivityProjection,sessionControlService,sessionRuntimeControl,sessionTurnActivityTracker,taskActionAuthorization,taskToolCallAuthorizer}.test.ts \
  src/main/mcp-integrations/__tests__/{collabSendOutcome,companionCloudHistory,historyDevices,remoteChatHistory,taskInboxHistory}.test.ts \
  src/main/menubar/__tests__/{collect,quotaInvalidation,snapshot}.test.ts \
  src/main/scheduler-host/__tests__/{cindyGroupDeliveryStore,storage.db}.test.ts \
  src/renderer/__tests__/sessionDeepLink.test.ts \
  src/shared/__tests__/{botTemplatePreset,sessionOrigin}.test.ts
```

## 保留差异与回退

- `intentional-divergence`。现有授权仍决定可见范围。账号授权通过的 BOT 可读账号可见集，受限 BOT 按链接和委派取交集，来访输入只能查当前会话。跨机不接受受限范围。数据库快照和交付前的权限复核比上游多一次检查，可能使进行中的请求需要重试。保留旧调用的错误分类，收件箱内部异常只返回通用错误。现有 OS 深链处理只识别任务 ID，聊天内链接支持设备参数。
- `blocked`。本分支缺少 `sessions.created_by_session`、`project_dir`、`im_channel` 和 `side_chat_promoted`。使用工作目录与已验证的路由和委派。`sessions.parent_session_id` 是分叉关系，不算派出。没有来源证据的普通派出和跨设备派出可能漏查。兼容已保存的 `created: true`，接手、解除时保留既有创建证据，本批未启用新的来源写入。群投递只读已有账本，未接写入方。未补全桌面 Hook 绑定提供者、工作树筹备实时状态源、静默中继保留状态及专用侧栏右标。
- `not-started`。本批未接语音会话入口、`list_teammates` 目录、`open_session`、`complete_sessions` 及批量写入授权。已处理本机自动化关注从 Worker 到 Lead 的投影，未补全所有 Orca 和跨机轮次策略。沿用现有设备互信、超时与重试机制，未增加专用取消操作或后台任务。
- macOS 已运行上述测试并完成主进程源码构建。未启动真实登录态 Electron、真实双机或 IM，未测操作系统协议拉起、真实自动化投递、Windows/Linux 原生运行和安装包。静态检查了路径归一化、工作树、设备协议编码及主进程入口。本批无新 Shell、进程终止、图标、原生载荷或打包规则。未生成发布包。
- 回退时撤销本批提交即可移除 MCP 读取回调和对应设备分支，沿用此前的收件箱 UI、原迁移和历史列表，无需清库。升级重试前应保留现存的创建证据，旧版修改接手状态可能丢失该可选标记。
