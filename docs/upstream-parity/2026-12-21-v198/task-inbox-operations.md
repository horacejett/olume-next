# OLUME 桌面同账号电脑目录与本机收件箱操作

2026-12-26（北京时间）。**部分完成**。继[只读收件箱](task-inbox-mcp-read.md)之后，本机任务可以通过 `cindy_helper → call_tool` 查询同账号电脑、请求主窗口打开可见任务，或完成一批本机任务。跨机仍限已有的只读查询，本批没有开放跨机导航、跨机写入或共享任务权限。

- 上游 [makecindy/cindy v0.1.198](https://github.com/makecindy/cindy/releases/tag/v0.1.198)，2026-12-22 核验正式标签，12-26 复核审计引用 [23943ceee2a77fbf81c8e54632be8f6198dde623](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623) 和关键文件的 Git 对象。Apache-2.0，Copyright 2026 XD Inc.。保留仓库根目录 LICENSE、NOTICE 和移植文件中的来源说明。
- 专项分支 `codex/v198-inbox-host`，起点 `857139870a449a0c728a908243292fb5c6020fb9`。沿用 pnpm、SQLite 和 `0136_task_inbox_state.sql`。未增加依赖或迁移，未改变版本、打包配置、模型注册或主线交接文件。下表桌面路径从 `apps/desktop/src/main/` 起，MCP 从 `packages/lizi-mcps/src/` 起。同名测试位于对应模块的 `__tests__`。

## 行为与源码映射

| 操作与可观察结果 | 上游链路与原测 | OLUME 接入及测试 | 状态 |
| --- | --- | --- | --- |
| 本机调用 `host_devices`，返回本机和同账号电脑的路由 ID、在线状态、远控可用性、离线或禁用原因，以及过期和不完整标记 | MCP `xdt-helper/{host_services,control-catalog}.ts`、`lizi_xdtHelperMcpServer.ts`，桌面 `maker-host/index.ts → mcp-integrations/{mcp-providers,historyDevices}.ts`，原测 `lizi_xdtHelperMcpServer`、`historyDevices`、`deviceList` | 同路径注册 discovery，`machineDirectory.listDeviceDirectory` 复用 `device-link/ipc.ts:handleListDevices`。沿用 `projectHostDevices`、`createDesktopHostDevicesReader` 和共享包 `deviceList.ts:isCindyApp`。历史查询复用同一筛选并保持旧回包。过期和部分名单不刷新名称与在线缓存。见 `deviceLinkIpc`、`historyDevices`、`taskInboxTools`、`sessionInboxControl` | adapted-port |
| 仅当前任务、输入、账号、数据库和授权均有效时才允许操作。撤权、换代、访客、插件托管、未关闭共享或计划模式不能借权 | MCP `providers.ts`、`lizi_xdtHelperMcpServer.ts`、`xdt-helper/{open_session,complete_sessions}.ts`，桌面 `maker-ipc/taskActionAuthorization.ts` 和 `mcp-integrations/sessionInboxControl.desktop.ts` | 同路径在首次异步检查前捕获会话归属、宿主输入和授权快照。沿用 `maker-ipc/{taskToolCallAuthorizer,taskActionHost,register}.ts` 实时权限和 `mcp-tool-approval-policy.ts`。权限切换期间仍可按原权限查询目录。数据库复查 `shared_task_events`。见 `taskActionAuthorization`、`taskInboxTools`、`sessionInboxControl` | adapted-port |
| `open_session` 打开本机可见任务或 BOT 对话，保留归档状态，不发送消息 | `sessionInboxControl.desktop.ts → localDb/taskInboxViewCore.ts:queryVisibleOpenSessionTarget → deepLink.ts`，原测 `completeSessionsCore`、`deepLink` | 同路径保留标题和规范 BOT 名。主页面必须订阅导航，聚焦及发送前检查窗口、主框架、账号生命周期及权限。无窗口、未就绪或投递失败不缓存，返回 `HOST_NOT_READY`。见 `deepLink`、`sessionDeepLink`、`sessionInboxControl` | adapted-port |
| `complete_sessions` 每批 1–50 个同设备 ID，按首次出现顺序去重。预检失败整批不写，执行中失败则保留先前结果，返回失败项及未执行项 | MCP `taskInboxTools`，`localDb/{completeSessionsCore,completeSessions.desktop,archiveBusyGuard,archivedTaskRestore}.ts`，原测 `completeSessionsCore`、`sessionsUpdate` | 同名核心与桌面适配器，复用 `sessionRouteLock` 和 `localDb/ipc/sessions.ts`。普通任务归档，已归档可重试，置顶、可核实的稳定渠道绑定或有活跃自动化的任务保持活跃并写入已处理时间。见 `completeSessionsCore`、`sessionInboxControl` | adapted-port |
| 排队时任务有新活动、绑定、置顶、关注或共享变动，避免按旧状态归档 | 上游完成入口、会话状态事务和 `inboxHandled.ts` | 本地路由锁内复查，归档在 `sessions.setStatus` 同一事务内追加 `inboxArchiveGuard.ts`，供 `worker/opHandlers/tx.ts` 和 `client/WorkerThreadTransport.ts` 共用。处理时间走既有活动时间条件更新。见 `tx`、`sessionsUpdate`、`sessionInboxControl` | adapted-port |
| 完成后只清理已观察到的尾部错误、启动前中断和该任务的未读终态运行 | `localDb/{sessionAlertActions,sessionActiveTurn,completeSessions.desktop}.ts`、`scheduler-host/storage.ts` | 同名模块复核原错误行、消息内容、轮次、活动时间和运行归属。清理失败保留提醒，不回滚已写入的任务状态。见 `sessionActiveTurn`、`storage.db`、`sessionInboxControl` | adapted-port |
| 远端请求不得回退至本机同名任务 | 上游 `mcp-integrations/{sessionInboxControl.desktop,sessionStatusRemote}.ts` 和 `sessionStatusRemote` 原测 | 同设备限制和完整前缀保留。远端目标返回 `REMOTE_UNSUPPORTED`，不转发、不导航、不写 SQLite。拒绝远端调用方，设备目录排除保留标识和含分隔符的远端 ID。见 `taskInboxTools`、`sessionInboxControl`、`historyDevices` | intentional-divergence |

## 验证记录

- 在隔离目录运行锁定上游的 234 项测试。MCP 的 `taskInboxTools` 13 项和 `lizi_xdtHelperMcpServer` 中 1 项设备发现，桌面的 `historyDevices` 13 项、`completeSessionsCore` 16 项、`sessionStatusRemote` 51 项、`deepLink` 120 项和 `sessionsUpdate` 中 2 项收件箱用例，共享包 `deviceList` 18 项。两个筛选文件分别跳过 107 和 238 项。复用本地依赖，MCP SDK 为 1.29.0，上游清单要求 ^1.32.2。未启动完整上游应用。上游跨机和插件用例通过只证明参照行为可复现。
- 本地 macOS、Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。桌面 58 文件 1,757/1,757，MCP 10 文件 142/142，共享包 1 文件 10/10，合计 1,909 项。新增桌面 `sessionInboxControl` 单跑 22/22，用时 4.89 秒，`completeSessionsCore` 单跑 13/13 用时 1.83 秒。并发构建期间前者曾用时 6.16 秒。单跑结果不重复累计。
- `sessionInboxControl` 经 `createDesktopMcpProviders → toClaudeSdkConfig → Client.callTool`，使用 SDK 内存传输、真实鉴权逻辑、临时 SQLite 和实际会话写入函数。模拟账号、窗口、实时权限来源及外部副作用。安排等待路由锁时换输入、切号、同账号挂回同一个数据库客户端、撤权、出现共享和新消息，均未写入。写入后切号保留已处理 ID 并隐藏旧标题与目录。第二项繁忙时首项落库，解除繁忙后重试剩余项成功。目录测试发现直接构造 provider 时遗漏 `remoteHostId`，已补传并复测匿名、远端、Pi 和请求归属改变。主窗口焦点、IPC 失败和导航订阅另由 `deepLink` 模拟测试覆盖。
- 三处类型检查与测试规范检查通过。对 30 个桌面文件按现有 ESLint 检查，另 10 个包文件借用同一套通用 TypeScript 规则。相较起点保留 13 条存量诊断，无新增。复用 Forge Vite 配置构建 `src/main/index.ts` 成功。仍有运行版本空值回退、WASM 运行时路径、图片模块 eval 和混合静态与动态导入提示。另对压缩的独立与内联数据库 Worker 各执行一次过期时间拒绝、原时间归档，均通过。
- 本地未提交的复现材料在 `.codex-audit/`。上游提取件和运行入口位于 `actions-orig/{up,original.sh}`、`mcp-audit/up`，原测日志为 `actions-orig/orig-{core1,ipc2,deeplink1}.log`、`actions-complete/{dirs-up,shared-up}.log`、`inbox-ops/{updevices,upmcp}.log`。构建探针为 `mcp-read/build.mjs` 和 `actions-orig/forge-probe.mjs`，最新本地日志为 `inbox-ops/{regfinal,solo,mcpfinal,libs,type3,worker,forgefinal,lintfinal,hygienefinal}.log`。

以下命令从专项树根执行。桌面测试清单按目录合并，Shell 需支持大括号展开。

```sh
export XDT_ISOLATED=1
pnpm --filter desktop run typecheck
pnpm --filter @cindy/mcps run build
pnpm --filter @cindy/maker-shared run build
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
git diff --cached --check
pnpm --dir packages/maker-shared exec vitest run src/__tests__/deviceList.test.ts
pnpm --dir packages/lizi-mcps exec vitest run --minWorkers=1 --maxWorkers=2 src/__tests__/{lizi_xdtHelperMcpServer,sessionContext,taskInboxTools,historyDevices,botHistoryScope,listSessionsTool,getChatHistoryTool,getChatHistoryToolContract,historyCursor,searchChatHistoryTool}.test.ts
cd apps/desktop
pnpm exec vitest run --minWorkers=1 --maxWorkers=2 \
  src/main/__tests__/{appSessionBoundary,deepLink,deepLinkWindowsRegistration,deviceLinkIpc,olumeAnalyticsDisabled,projectNotificationMuteStore}.test.ts \
  src/main/agent-island/__tests__/{service,sessionActivityRelay,state}.test.ts \
  src/main/bot-autonomy/__tests__/{routineLifecycle,runtime,taskWatch}.test.ts \
  src/main/device-link/__tests__/{dispatchMakerEventBatch,dispatchSendSafety,dispatchWeakNetwork,remoteBotSessionBoundary,remoteInvokeSendGuard,remoteInvokeTiming}.test.ts \
  src/main/hook-control/__tests__/{inboxBinding,paths}.test.ts \
  src/main/localDb/__tests__/{botHistoryScope,completeSessionsCore,inboxReadProjection.db,migrationReplay,remoteHistoryPagination,sessionActiveTurn,sessionListProjection,taskInboxViewCore}.test.ts \
  src/main/localDb/client/__tests__/{drizzleProxy,tx}.test.ts \
  src/main/localDb/ipc/__tests__/{botRemoteResourceProvider,botRemoteSessionAccess.db,historyQuery,sessionsUpdate}.test.ts \
  src/main/maker-host/__tests__/mcpToolApprovalPolicy.test.ts \
  src/main/maker-ipc/__tests__/{botTaskResponsibility,sessionActivityProjection,sessionControlService,sessionRuntimeControl,sessionTurnActivityTracker,taskActionAuthorization,taskToolCallAuthorizer}.test.ts \
  src/main/mcp-integrations/__tests__/{collabSendOutcome,companionCloudHistory,historyDevices,remoteChatHistory,sessionInboxControl,taskInboxHistory}.test.ts \
  src/main/menubar/__tests__/{collect,quotaInvalidation,snapshot}.test.ts \
  src/main/scheduler-host/__tests__/{cindyGroupDeliveryStore,storage.db}.test.ts \
  src/main/security/__tests__/trustedAppRenderer.test.ts \
  src/preload/__tests__/deepLinkIslandEntryBridge.test.ts \
  src/renderer/__tests__/sessionDeepLink.test.ts \
  src/shared/__tests__/{botTemplatePreset,sessionOrigin}.test.ts
```

## 差异、未验项与回退

- `blocked`。跨机打开和完成缺少本批可验证的同账号控制端证明、来源设备绑定、授权撤销与未知结果恢复链。将来需串行核对 `mcp-integrations/sessionStatusRemote.ts`、`device-link/dispatch.ts`、`maker-ipc/register.ts` 和 `localDb/ipc/sessions.ts` 的 `completeInbox` 命令，拒绝共享和受限对端，在发送前、写入前和回包后重验，并做双机断线及重试测试。本批未改公共注册表和分发器，未使用历史读取通道写入。
- `intentional-divergence`。当前数据库缺少上游独立渠道和部分来源列。保留现有 Hook、工作目录与已持久化路由判定，无法核实的渠道、临时接管、BOT 生命周期、插件、共享、SSH 和其他设备执行的任务不进入普通完成流程。尚未覆盖全部上游 BOT 与渠道场景。主窗口未就绪直接失败，避免账号切换后重放旧请求。HarmonyOS 排除仅作用于此电脑查询及其历史目录投影，没有更改其他控制面。
- `not-started`。未引入全量 Host 服务执行器、插件设备目录或额外共享权限。沿用已有取消和重试机制。主状态提交后不自动回滚，不承诺撤回已投递到 Worker 的事务或已发送的导航。工作区回收沿用原有调度，未做真实工作树回收与中途断电验证。
- 未运行真实 Electron 窗口、账号登录、在用 IM、双机网络、计费或安装包。macOS 上验证了主进程构建和进程内与线程测试。Windows/Linux 只核对共用入口、路径、Worker 加载、深链注册及构建配置，无新增 Shell、图标、进程终止或安装包规则。未发包、部署或修改生产数据。
- 回退时可整笔撤销此专项提交，保留上一批只读收件箱及原表结构。代码回退不会恢复已提交的任务或已读提醒。已归档任务可用既有恢复操作，已处理任务可重新打开待处理状态，新活动也会按既有规则重新进入收件箱。
