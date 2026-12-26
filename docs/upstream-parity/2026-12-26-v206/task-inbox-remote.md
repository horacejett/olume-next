# 同账号跨机打开与完成收件箱任务

2026-12-26（北京时间）核验。**部分完成**。已接通桌面 MCP、控制端、受控端、数据库及主窗口导航，在 macOS 的隔离环境中验证双端回环。真实双机、外网中继和安装包验收仍待完成。

- 上游 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，本地引用 `refs/tags/olume-audit/v0.1.206` 指向 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，与 [stable-refs.tsv](stable-refs.tsv) 相符。Apache-2.0，Copyright 2026 XD Inc.。沿用仓库 LICENSE、NOTICE 及源码署名。
- OLUME 专项 `codex/v206-inbox-remote` 起点 `093e980a8da141f3bfe30775a16806f3390ae6ec`，含[上一批本机收件箱](../2026-12-21-v198/task-inbox-operations.md)。复查现有订阅注册、工具表、历史作用域、授权快照、远控及归档路径后接线。仅调整收件箱相关的 provider 依赖，保留工具发现和订阅逻辑。
- 环境为 macOS arm64、Node 22.22.3、pnpm 10.33.2，MCP SDK 1.29.0。沿用已安装的工作区依赖，按锁文件恢复本地 host 缺失的两个工作区链接（device-link、maker-core）。未更改依赖、锁文件、协议注册、版本、数据库结构或历史迁移。

## 行为、源码与验证

表中桌面路径相对于 `apps/desktop/src`，主进程省略 `main/`。MCP 路径相对于 `packages/lizi-mcps/src`。同名测试位于对应的 `__tests__` 下。

| 用户动作和预期 | v206 源码及原测 | OLUME 入口和证据 | 状态 |
| --- | --- | --- | --- |
| 调用 `cindy_helper → call_tool`。未带设备前缀的任务走本机，`设备::任务` 保留来源。同一批限 1–50 项，同设备、去重，拒绝嵌套和混批 | MCP `lizi_xdtHelperMcpServer.ts`、`xdt-helper/{open_session,complete_sessions,index}.ts` 和 `taskInboxTools` | 同名工具复用已有 `_inbox_target.ts`、`history.resolveSessionScope`、`maker-host/index.ts` 和 `mcp-integrations/mcp-providers.ts`。测 `taskInboxTools`、`lizi_xdtHelperMcpServer`、`sessionInboxControl` | adapted-port |
| 控制端只接受当前账号和调用实例的实时授权。离线、过期或不完整目录、重复设备、移动端、自身别名、关闭控制、访客与共享上下文均不能借权 | `mcp-integrations/{historyDevices,sessionInboxControl.desktop}.ts`、`device-link/index.ts`、`remoteInvokeSendGuard` | 同名模块复用 `projectHostDevices`、`historyRemote`、`maker-ipc/taskActionAuthorization.ts`。查验数据库与账号一致，复核调用者的内存和持久化共享状态。仅检查本机调用者，不在本机查询远端同名目标。测 `historyDevices`、`sessionInboxControl`、`taskActionAuthorization` | adapted-port |
| 冷连接先取得目标接受。换号、断线、撤权、重新握手、切库后，不再使用旧请求 | `device-link/{index,dispatch,invoke-context,invoke-registry}.ts`、`packages/device-link/src/client.ts`，原测 `dispatchWeakNetwork`、`remoteInvokeSendGuard`、`remoteBotSessionBoundary` | `captureRemoteControlTargetAccess` 和 `ensureRemoteInboxLink` 复用既有 `openRemoteLink`、连接代次、关闭代次及对端链路代次。受控端在 `dispatch.ts` 捕获连接令牌与账号，借用 `assertTaskActionAccess` 和现有注册表。测上述同名测试及 `dispatchSendSafety`、`client` | adapted-port |
| 打开可见任务或 BOT，只交付指定设备的结果，不改状态、不发消息 | `sessionInboxControl.desktop.ts → local-db:sessions:get`、`localDb/taskInboxViewCore.ts`、`deepLink.ts`、`preload/preload.ts`、`renderer/components/layout/MainLayout.tsx`，原测 `deepLink`、`botSessionOwners` | `device-link/inboxInvoke.ts` 重新核实可见性，`openReadyMainWindowSession` 在聚焦与投递前复核权限。预加载桥携带设备和消息锚点，渲染端按当前账号的设备目录二次定位，`renderer/features/bots/botSessionOwners.ts` 限定 BOT 来源，普通会话复用 `SessionRouteOriginGate`。测原测同名项及 `deepLinkIslandEntryBridge`、`sessionDeepLink`、`sessionEntryLocationCommits` | adapted-port |
| 逐项完成。第二项繁忙时保留第一项，返回失败项、未执行项和设备前缀。写帧后结果不明时先查询 | `sessionStatusRemote.ts:createRemoteSessionsCompleter → local-db:sessions:patch-meta`，参数 `[id,{completeInbox:true}]`，原测 `sessionStatusRemote`、`sessionsUpdate` | 同名入口在每项发送前、回包后校验。按 `onRequestWritten`、`preSend` 和传输错误区分未发与结果未知。校验单项、任务 ID、来源、状态和处理时间，不透传原始异常。测 `sessionStatusRemote`、`sessionInboxControl` | adapted-port |
| 受控端须持同账号控制授权。拒绝共享、隐藏、受管、ACP 和忙碌目标，普通元数据接口不能借用完成意图 | `localDb/ipc/{registerAll,sessions}.ts`、`localDb/{completeSessions.desktop,completeSessionsCore}.ts`、上游任务忙碌判定和事务路径 | 同名文件复用路由锁及 `worker/opHandlers/inboxArchiveGuard.ts`，把既有忙碌判定抽取到 `inboxBusy.desktop.ts` 供两端共用。写前复查活动、共享记录、账号和授权。测 `sessionsUpdate`、`completeSessionsCore`、`tx`、`setSessionsStatusInDb` | adapted-port |
| 普通任务归档。置顶、绑定、关注保留活跃。工作树任务保持活跃并静默进入已处理，可手动恢复或因新活动回到待处理 | `completeSessionsCore.ts`、`taskInboxViewCore.ts`、`packages/maker-shared/src/liveTaskPriority.ts` 和收件箱操作，原测为三个同名模块 | 复用上述实现并接入 `localDb/mapper.ts`、`renderer/features/cc-agent/hooks/{useTaskInboxAction,useSidebarInboxCommands,useSessionHeaderInboxActions}.ts`、`sidebar/TaskInboxRowActions.tsx`。测同名模块、`sessionHeaderInboxActions` 和 `TaskInbox`。工作树不回收 | adapted-port |

## 可复验的边界与保留差异

1. 双端测试见 `apps/desktop/src/main/mcp-integrations/__tests__/sessionInboxControl.test.ts` 的“双端回环”。通过 MCP Client 和 InMemoryTransport 走真实工具、provider、两个 DeviceLinkClient、内存中继、`wireInboundDispatch`、`installInvokeCapture`、`registerSessionIpc` 与两套独立 SQLite 夹具。复用 `dispatchWeakNetwork` 的中继，提取为 `dispatchTestRelay.ts`，按微任务交付帧。账号、设备目录、窗口、运行时副作用与部分授权适配器由测试替身提供。建链适配器另由 `remoteInvokeSendGuard` 测试。
2. 两库均有 `target`。挂起目标设备的打开回执，先注入另一来源的同请求 ID 回执。传输层校验 `pending.dst` 与 `env.src` 后只接受目标的标题和 `olume-next://session/target?device=mac`。连续完成两次仅触发一次归档回收，本机仍活跃。下一任务等待路由锁时撤回控制权，随后完成、重试和打开均失败，两库同名记录均保持活跃。
3. **intentional-divergence**。上游打开走普通单 ID 读取，OLUME 增加 `{openInbox:true}` 标记，受控端仅返回设备、任务、标题、来源和状态。缺少来源证明的旧端普通查询不能授权导航，双方需升级。完成沿用原意图，兼容传输已验明来源且未重复标设备的上游回执，显式来源冲突一律拒绝。旧端明确拒绝完成字段时返回 `REMOTE_UNSUPPORTED`。
4. **intentional-divergence**。OLUME 单宿主复用已有连接和本地数据库边界。缓存按首次受理授权复验，重复请求不重新执行写入。重发前重查可见性、标题、状态及相关处理记录，可靠队列实际写帧前同步检查授权，失效后仅发送脱敏错误。既有已处理任务的远端重试不刷新时间、不重复清提醒，取消置顶也不升级为归档。断线或撤权不撤销已提交的写入，结果不明返回 `REMOTE_RESULT_UNKNOWN`，不自动发起新写请求。
5. **intentional-divergence**。沿用品牌协议 `olume-next://`。外部链接在冷启动参数和消息投递中保留 `device`，重复、空、错误编码或非法设备值使本次导航失效。长度沿用桌面新窗口 IPC 的 256 上限。只有设备已核实为自己且无来源冲突时才能本地定位。MCP 打开要求受信任主窗口已就绪，不排队。成功表示已交给窗口，不保证异步页面已经显示。
6. 回退可还原本专项提交，恢复上一批本机入口及远端拒绝行为，无需回退数据库。已归档或已标记的任务仍保留原记录，可通过现有恢复操作处理。禁止将远端失败改投本机。

## 隔离验收与复现命令

**原测**。实现前先运行核心和 IPC 目标用例。基于已有上游隔离目录按审计提交补齐源码，复核时最终清单 811 个文件与 Git blob 一致，使用已装依赖与合成数据。未将这组测试视为完整上游安装。原测共 522 项通过，其中状态、完成和视图 79 项，IPC 2 项，优先级 19 项，弱网、发送与 BOT 边界 247 项，导航 175 项。IPC 使用标题筛选，另外 287 项跳过。以下 Bash 命令在具备依赖的固定上游源码根目录执行。

```bash
export XDT_ISOLATED=1
VT=("$PWD/node_modules/.bin/vitest" run --no-cache --maxWorkers=1 --minWorkers=1 --reporter=verbose)
(
  cd apps/desktop
  "${VT[@]}" src/main/mcp-integrations/__tests__/sessionStatusRemote.test.ts \
    src/main/localDb/__tests__/{completeSessionsCore,taskInboxViewCore}.test.ts
  "${VT[@]}" src/main/localDb/ipc/__tests__/sessionsUpdate.test.ts \
    -t 'completes a pinned task on the account device|reports the exact rejected task'
  "${VT[@]}" src/main/device-link/__tests__/{dispatchWeakNetwork,remoteInvokeSendGuard,remoteBotSessionBoundary}.test.ts
  "${VT[@]}" src/main/__tests__/deepLink.test.ts src/renderer/features/bots/__tests__/botSessionOwners.test.ts
)
(cd packages/maker-shared && "${VT[@]}" src/__tests__/liveTaskPriority.test.ts)
```

**OLUME**。以下四组 Vitest 共 2,925 项通过，无跳过。桌面 75 个文件 2,189 项，MCP 10 个文件 142 项，maker-shared 14 项，设备客户端 580 项。桌面类型检查及两个共享包的 `tsc --noEmit` 通过。测试卫生检查通过，362 个文件在基线内。Bash 命令从本专项根目录执行，使用隔离配置目录和合成数据。

```bash
export XDT_ISOLATED=1
unset CINDY_CHAT_HARNESS_URL
pnpm --filter desktop run typecheck
pnpm --filter @cindy/maker-shared run build
pnpm --filter @cindy/mcps run build
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
(cd packages/maker-shared && pnpm exec vitest run --minWorkers=1 --maxWorkers=1 src/__tests__/liveTaskPriority.test.ts)
(cd packages/device-link && pnpm exec vitest run --minWorkers=1 --maxWorkers=1 src/__tests__/client.test.ts)
(cd packages/lizi-mcps && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 \
  src/__tests__/{lizi_xdtHelperMcpServer,sessionContext,taskInboxTools,historyDevices,botHistoryScope,listSessionsTool,getChatHistoryTool,getChatHistoryToolContract,historyCursor,searchChatHistoryTool}.test.ts)
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 \
  src/main/__tests__/{appSessionBoundary,deepLink,deepLinkWindowsRegistration,deviceId,deviceLinkIpc,olumeAnalyticsDisabled,projectNotificationMuteStore,setSessionsStatusInDb}.test.ts \
  src/main/agent-island/__tests__/{service,sessionActivityRelay,state}.test.ts \
  src/main/bot-autonomy/__tests__/{routineLifecycle,runtime,taskWatch}.test.ts \
  src/main/device-link/__tests__/{dispatchMakerEventBatch,dispatchSendSafety,dispatchWeakNetwork,remoteBotSessionBoundary,remoteInvokeSendGuard,remoteInvokeTiming}.test.ts \
  src/main/hook-control/__tests__/{inboxBinding,paths}.test.ts \
  src/main/localDb/__tests__/{botHistoryScope,completeSessionsCore,inboxReadProjection.db,migrationReplay,remoteHistoryPagination,sessionActiveTurn,sessionListProjection,taskInboxViewCore}.test.ts \
  src/main/localDb/client/__tests__/{drizzleProxy,tx}.test.ts \
  src/main/localDb/ipc/__tests__/{botRemoteResourceProvider,botRemoteSessionAccess.db,historyQuery,sessionsUpdate}.test.ts \
  src/main/maker-host/__tests__/mcpToolApprovalPolicy.test.ts \
  src/main/maker-ipc/__tests__/{botTaskResponsibility,sessionActivityProjection,sessionControlService,sessionRuntimeControl,sessionTurnActivityTracker,taskActionAuthorization,taskToolCallAuthorizer}.test.ts \
  src/main/mcp-integrations/__tests__/{collabSendOutcome,companionCloudHistory,historyDevices,remoteChatHistory,sessionInboxControl,sessionStatusRemote,taskInboxHistory}.test.ts \
  src/main/menubar/__tests__/{collect,quotaInvalidation,snapshot}.test.ts \
  src/main/scheduler-host/__tests__/{cindyGroupDeliveryStore,storage.db}.test.ts \
  src/main/security/__tests__/trustedAppRenderer.test.ts \
  src/preload/__tests__/deepLinkIslandEntryBridge.test.ts \
  src/renderer/__tests__/{agentIslandVisibleSessionRoute,sessionDeepLink,sessionLinkPaste,sessionLinkPasteTitleProjection}.test.ts \
  src/renderer/features/bots/__tests__/botSessionOwners.test.ts \
  src/renderer/features/bots/__tests__/{chatInviteBrowserHandoff,remoteBotSession,sessionEntryLocationCommits}.test.tsx \
  src/renderer/features/cc-agent/__tests__/{CindyMakeSessionGate,sessionHeaderInboxActions}.test.tsx \
  src/renderer/features/cc-agent/hooks/__tests__/{useSidebarInboxCommands,useTaskInboxAction}.test.tsx \
  src/renderer/features/cc-agent/sidebar/__tests__/TaskInbox.test.tsx \
  src/renderer/features/cc-agent/sidebar/__tests__/taskInboxPlacement.test.ts \
  src/shared/__tests__/{botTemplatePreset,deepLinkSchemes,sessionOrigin}.test.ts)
```

**失败复核与验收限制**

- 首轮授权和重连测试暴露了旧连接仍可使用、来源未传递等问题，修正后回归通过。扩展回归曾有 11 项失败，在起点提交对照复现，来自 `deepLinkSchemes`、`sessionLinkPaste` 的上游品牌夹具。按 `packages/maker-shared/src/brandIdentity.ts` 改用本产品协议，并增加对 `cindy`、`xdt-maker` 的拒绝断言。另将 `setSessionsStatusInDb` 的两处精确预期补齐起点已有的 `archivedAt`、`snoozedAt`、`snoozedUntil` 空字段。
- 使用桌面 ESLint 配置逐文件对比起点和本批 51 个 TS/TSX 文件，库文件按 shared 规则检查。原有报告 31 条，本批仍为 31 条，新增 0 条。遗留在 `dispatch.ts`、`dispatchWeakNetwork.test.ts`、`sessionsUpdate.test.ts`、`maker-host/index.ts`。
- 使用仓库 Forge ViteConfigGenerator 的生产配置单独构建 `src/main/index.ts`、`src/preload/preload.ts` 通过。主进程仍有动态与静态导入并用、`core.wasm` 运行时解析及 `runtimeVersion.ts` 常量判断等警告。用 Forge 配置压缩 `dbWorker.ts` 和 `WorkerThreadTransport.ts` 后，在独立 SQLite 夹具中分别走线程和内联模式，活动变更时均拒绝旧请求，水位匹配均可归档。
- 使用本机 Chromium headless shell 路径作为 `$CH`，运行 `pnpm ui:check --changed=093e980a8d --theme all --engine chromium --browser "$CH"`（实测时 HEAD 即起点）。24 个预览页面、296 个场景全部通过。34 个场景有 46 条提示，涉及设备选择、群聊等 7 个页面。该预览未覆盖 `MainLayout`、三个操作 hook、`TaskInboxRowActions` 和 `vite-env.d.ts`，不能代表窗口联调。
- Chromium 158.0.8127.18 额外检查 `TaskInbox` 和 `TaskInboxRowActions`，通过仓库 UI harness 与合成回调运行。直接 `--entry` 无法解析清空状态插图的 `import.meta.glob`，测试在内存中将该表达式展开为相同的 WebP 导入。浅色和深色各以 320×480、减少动态效果执行，展开已处理后聚焦恢复按钮并按 Enter，确认回到待处理。另注入新活动确认重新出现。六张截图无横向溢出，未捕获页面异常或外部请求。三个操作 hook 另由组件单测覆盖。
- **blocked**。未启动实际 Electron 主窗口，未在真实账号与两台独立设备上验证断网、系统协议唤醒、旧端混用或公网中继。静态核对了 `bootstrap-electron.ts` 的 macOS open-url、冷启动参数与第二实例入口，以及 `forge.config.ts` 的系统协议和 Linux MIME 注册。Windows 注册与启动参数有定向测试。本批未修改 Shell、进程终止、图标或平台资源。Windows、Linux 实机、安装升级、签名和打包未测。未连接在用 IM、真实凭据或计费服务，未发布和部署。
