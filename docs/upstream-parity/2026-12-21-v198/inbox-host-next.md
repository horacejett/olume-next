# OLUME 跨机新建、远端任务列表和插件预览

2026-12-21，**部分完成**。本批从 OLUME `2b755ca682b0d5d486aed91dfb0de675a32eaf97` 快进后开始，承接[上一批](inbox-host.md)的跨机跟进、调度状态和预览缺口。GitHub 最新非预发布版和远端标签均为 [makecindy/cindy v0.1.198](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623)，提交 `23943ceee2a77fbf81c8e54632be8f6198dde623`，发布于 2026-12-21 00:39:51 UTC。增量起点为 v0.1.192 的 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`。上游 Apache-2.0，Copyright 2026 XD Inc.，根 LICENSE、NOTICE 保留。下文省略桌面源码前缀 `apps/desktop/src/`，测试名对应相邻 `__tests__` 目录。

## 从入口到结果

| 用户动作与预期 | 上游源码与测试 | OLUME 实现和验证 |
| --- | --- | --- |
| 选择电脑新建，或继续向已有任务发消息 | `packages/lizi-mcps/src/{lizi_xdtHelperMcpServer,xdt-helper/{send_to_session,capabilities}}.ts`，`sendToSessionTool`、`getCapabilitiesTool` | adapted-port。同路径通过 handoff 的 list_tools 与 call_tool 暴露。新建传 device，续发传 target_session_id，两者互斥。明确拒绝 all、组合地址、共享访客及远端 coordination。没有远端能力时不回退到本机。保留 `main/maker-host/mcp-tool-approval-policy.ts` 中 TASK_ACTION_TOOLS 的逐次审核入口，实际交互由现有权限模式决定。验证直接、渐进调用、缺失工具名及重复授权。 |
| 同账号另一台电脑接收普通任务 | `main/mcp-integrations/{mcp-providers,sessionHandoffRemote}.ts` → `shared/remoteSessionCreation.ts` → `main/maker-ipc/{sessionHandoffCore,remoteTaskActionReceipt,register}.ts`，`sessionHandoffRemote`、`sessionHandoffIpc` | adapted-port。沿用 `main/device-link/{index,dispatch}.ts` 的已认证隧道和隐藏任务限制。接收逻辑在现有 `sessionHandoffIpc.ts`。先探测 taskActionVersion 与 ordinaryCreateVersion，再发送新 UUID、目的设备上的路径和来源权限。回执绑定设备、发送和目标会话、正文及规范化建档参数。接收端只认认证设备前缀，拒绝重复请求及转发。旧端拒绝、参数替换、延迟派发、过期、回执错位均有测试。 |
| 按目的电脑的模型和目录建档，首条消息进入已有队列 | `main/mcp-integrations/projectManagementCore.ts`、`main/maker-ipc/{remoteSessionCreation,sessionExecutionSelection,handoffWorktree,register}.ts`、`main/localDb/sessionOpening.ts` | adapted-port。使用本地 `projectManagement.ts` 的登记、可见性和物理目录检查，复用 `checkRemoteWorkingDir`、模型选择、会话锁、工作树、openSession 和已有 sessions 表。广播创建后经 sendToSessionInternal 强制排队，按已存权限执行。验证 `createProject`、`sessionOpening`、`remoteSessionCreation`、`sessionExecutionSelection`，包括工作树准备中取消、迟到回收、写入前撤权、写入结果未知时保留工作树、重复 UUID 及供应商不可用。 |
| 从插件发起任务并接收回信 | `main/maker-ipc/{register,remotePluginTaskReturn,pluginTaskService,botTaskCreation}.ts`，`botTaskCreationResponsibility`、`pluginTaskService` | adapted-port。主进程取得活跃输入与账号快照，复用 withRemotePluginTaskCreation 串行化创建和 noteOpenedTask，回信使用已整合的 deliverRemotePluginTaskReturn、持久跟进回执和去重。只关联已选择加入跟进的运行。伙伴责任记录在 `botWorkbenchTools.ts` 限定为目标电脑前缀，不扩大读取或继续操作的权限。首条未投递或结果未知时返回可查询地址，不重发。写入前、写入中和回执后切号均不返回原账号地址。 |
| 在任务列表看运行、待回复、成功和失败未读 | `renderer/features/device-link/{refreshRemoteSessions,remoteProjectsStore,useDeviceLinkRemoteProjects,remoteSessionActivityStore}.ts`、`cc-agent/sidebar/{TaskInbox,useInboxWorkingTask,useInboxUnread}` 和 `cc-agent/lib/sidebarPriorityContext.ts` | adapted-port。本分支 `main/maker-ipc/schedule.ts` 已提供 inflightPolicies。读取和 maker:schedule:event 推送按设备、运行和会话合并。绑定与终态优先于迟到快照，断线、撤权和换号清理。通过 useRemoteScheduleActivity、CCAgentSidebarUpper、SessionItem、SessionCard、自动化分组、项目灯与主列表消费。验证 `remoteScheduleRows`、`sessionRowRenderIsolation` 和侧栏回归。 |
| 两台电脑有同名会话或本机 ID 重复 | `cc-agent/sidebar/sessionRowKey.ts` 和 `sessionRowKey.test.tsx`，`mainListModel`、`automationSidebarGrouping` | direct-port 行键及归档测试。adapted-port 分组、待回复与未读归属。按设备区分同 ID 行，不能因一台电脑完成而清掉另一台的未读。 |
| 插件反复打开同一预览，切换网页或刷新 | [上游预览提交](https://github.com/makecindy/cindy/commit/42f1e5092b4e589f939ba73dbb08c24dd71a7904) 的 `main/cindy-brain/previewSlot.ts`、`shared/{ghost,rightSidebarWindow,sidebarTabWindow}.ts`、右侧栏和独立标签窗口 controller 与 IPC，`previewSlot`、`controller`、`openInSidebarBrowser`、`useBrowserWebview`、`BrowserTabBody.navigation` | adapted-port。原 ghostPreload 的 preview 请求经主进程绑定插件身份、校验清单、URL、slot 和 reload，由 preload 转到 makerChatStore。按账号、会话、插件实例和槽位复用。独立侧栏或标签由主窗明确转发，普通副窗跳过广播。复用右侧栏 store 和持久化，处理导航失败、过时回调、窗口交接、回退及重试。direct-port 为 `renderer/features/right-sidebar/lib/browserTabNavigation.ts` 与 `renderer/lib/webviewCall.ts`。 |

## 边界和回退

- **intentional-divergence**。本地[协议约定](../../dev-rules/protocol-compatibility.md#跨电脑任务行动回执)要求消费前回查发送 Host。保留双向远控及最长一小时的内存回执，为创建加 operationValidated，旧发送端仅确认正文不能触发建档。重启后待执行的远程授权不恢复。未宣告仅凭租约单向投递，两端均须升级并允许回查。若需回退可停止宣告 ordinaryCreateVersion，既有任务续发沿用原回执。
- **intentional-divergence**。当前表按工作目录归组，没有独立项目路径列。显式 project_path 须为可见登记项目且与 working_dir 一致，省略时仅精确匹配的可见目录自动归组。远端 null 表示对话，本机 null 明确拒绝。子目录不推断父项目。实际来源沿用首条消息的 origin，不新增 createdBySession 列。未升级存储，回退后原会话可读。
- **intentional-divergence**。自动已读只在查看目标的设备归属唯一时发送。归属未就绪或多台电脑重名时保留未读，手动指定设备的操作不变。旧端没有 inflightPolicies 时依赖已有推送，仍可显示已经接收的状态。预览沿用现有网页白名单与账户隔离，去掉 slot 和 reload 仍支持旧调用。
- **blocked**。独立 TaskInbox 的分区、稍后处理、归档与离线操作依赖本分支尚缺的 shared 优先级和静音规则、回合收件策略与离线意图，本次只接现有侧栏。跨机插件引擎、模型组、额外供应商设备、指定 base_ref 和异步工作树依赖相应目标执行合同，不做能力宣告。现有同步工作树支持取消后清理，未增加远端取消协议。工作树写入结果未知时先查原 ID。
- **blocked**。远端卡片快捷操作还需要 `maker-shared/ghostCardAction`、`cardSanitizer`、`cardRemoteResource`、`ghostCardActions`、`useRemoteTaskShortcuts`、移动端及远程预览资源链路。未扩大插件声明能力、未改独立 Host、SDK、IM 或移动端。上一批飞书调度卡片缺口仍由相应专项联验。

## 验证与复现

macOS arm64，Node 22.22.3，pnpm 10.33.2，使用隔离目录、本地依赖和合成数据。原版隔离测试选跑 sendToSessionTool 93、botTaskCreationResponsibility 10、sessionRowKey 1、previewSlot 和窗口控制器 163。另跑原版 remoteSessionCreation 2、taskActionLease 8、remoteTaskActionLease 5、sessionHandoffRemote 9、sessionHandoffIpc 2。最后三组按名称筛选，另 107 项未选。外部模型、网络、无关引擎或主机依赖在隔离夹具中替代，不能代表上游整机实测。上游源码、临时配置、截图和日志留在本工作树被忽略的 `.codex-audit/`。

本分支共 169 个文件、3,153 项测试通过。最终桌面和 MCP 类型检查、测试规范（362 个基线文件）及暂存区差异检查通过。下列四组分别为 MCP 89、桌面主机与审批 844、远端列表 836、插件预览与侧栏 1,384。日志为 `tn-mcp-last.log`、`tn-core-final.log`、`rr-final.log`、`pv-cross-full.log`。

```sh
pnpm --dir packages/lizi-mcps exec vitest run src/__tests__/{sendToSessionTool,getCapabilitiesTool,lizi_xdtHelperMcpServer}.test.ts --maxWorkers=1
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 src/main/maker-ipc/__tests__/{pluginTask*,taskAction*,sendToSession*,sessionExecution*,sessionHandoffIpc,handoff*,remoteSessionCreation,botWorkbench*}.test.ts src/main/mcp-integrations/__tests__/{collabSendOutcome,createProject,botTaskCreationResponsibility,sessionHandoffRemote,pluginTaskHelperScope}.test.ts src/main/localDb/__tests__/sessionOpening.test.ts src/main/__tests__/{remoteWorkdirGuard,deviceLinkHostDispatch}.test.ts src/main/maker-host/__tests__/mcpToolApprovalPolicy.test.ts src/main/device-link/__tests__/remoteBotSessionBoundary.test.ts)
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 src/renderer/features/cc-agent/sidebar/__tests__ src/renderer/features/device-link/__tests__/remoteSchedule src/renderer/__tests__/{mainListModel,deviceLinkRemoteRecovery,sidebarAttentionBadge,remoteInterruptedAttention,remoteSessionSyncInvariants,scheduleRecoveryStatus,remoteBotLampFoldExemption,railActivityOrigin,deviceLinkRemoteProjects,remoteProjectsStore,remoteProjectsStartup,remoteSessionActivityStore,automationGeneratedSessions,automationGroupCollapse,botGroupLampRendering,dialogueSidebarSection,pinnedProjectSidebarIntegration,projectLampMerge,projectsSidebarSection,projectCollapsedAttention,sidebarPriorityContext,sidebarRightStatus,sidebarProjectSorting,refreshRemoteSessionsRetry,onlineDeviceHeaders})
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 src/main/cindy-brain/__tests__/previewSlot.test.ts src/main/{right-sidebar-window,sidebar-tab-window}/__tests__ src/renderer/__tests__/{makerChatStoreTextDeltaBatching,makerChatStoreBackgroundTaskReconcile}.test.ts src/renderer/lib/__tests__/rightSidebarWindowState.test.ts src/renderer/features/right-sidebar/)
pnpm --dir packages/lizi-mcps run build
pnpm --filter desktop run typecheck
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
git diff --cached --check
```

曾遇到 Vitest 无法加载跨工作树链接的 ssh-config。核对锁定版本 5.2.0 后仅在本树 node_modules 中复用同版文件，设备派发 19 项重跑通过。中途类型检查发现远端索引 hook 仍用旧名，已统一为 useRemoteScheduleIndexByRow。侧栏测试在基线的两处品牌模板断言和一处设备监听 mock 也失败，修正夹具后通过。插件预览原测先出现两项失败，另复现普通副窗重复开页。跨机入口测试先复现捕获账号抛错、写前权限撤销、责任记录写入时切号，再修复复测。已按 code-simplifier 检查重复判定、无效审批分支及窗口路由。

```sh
pnpm ui:check --entry .codex-audit/rr-ui.tsx --engine chromium --locale zh-CN --case all --theme all --viewport 640x500 --output .codex-audit/rr-ui
TMPDIR="$PWD/.codex-audit/pv-ui/tmp" PV_STAGE=green node .codex-audit/pv-ui/runner.mjs
```

按 apple-design 核看 Chromium 真实列表文字行及卡片双主题 2/2，预览双主题 2/2。已检查待回复、成功和失败未读、同槽换址与刷新、点击和 Esc、非法地址与过期账号。三个辅助窗口接到原广播均开零页，独立侧栏收到主窗转发后同页加载一次、刷新一次。预览用真实组件与合成页面，模拟 Electron IPC、安装身份和 webview 的 loadURL/reload。静态核对现有跨平台目录判断、工作树清理、窗口 IPC，未改 Shell、进程退出、图标或打包配置。

**未实测**原生 Electron、多机网络、实际模型与插件服务、真实 IM、Windows/Linux、安装包及发布。没有运行付费调用，没有切换实际账号、调整计费或更动发布清单。专项分支交由总控整合和出包。
