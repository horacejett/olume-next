# OLUME 桌面任务收件箱

2026-12-21 复核，**部分完成**。承接[跨机任务列表与宿主](inbox-host-next.md)，起点 `bd2b78b47988c79604272ae4b8ef843d866a851a`，分支 `codex/v198-inbox-host`。GitHub releases/latest 当日返回 [makecindy/cindy v0.1.198](https://github.com/makecindy/cindy/releases/tag/v0.1.198)，正式发布于 2026-12-21 00:39:51 UTC。`git ls-remote --tags upstream` 和本地审计引用均指向 [23943ceee2a77fbf81c8e54632be8f6198dde623](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623)。沿用根 LICENSE、NOTICE，Apache-2.0，Copyright 2026 XD Inc.。保留 OLUME 品牌、协议、授权与统计禁用状态，未升级依赖。

侧栏切换到收件箱，可以查看待处理、进行中、稍后处理和已处理四组任务。项目菜单可在任务所属电脑上静音。离线操作先在当前设备展示，联网后依据所属电脑的实际状态决定是否写入。原有协作消息入口独立保留。

## 行为与源码

下表省略 `apps/desktop/src/`。`CC` 表示 `renderer/features/cc-agent/`，`DL` 表示 `renderer/features/device-link/`，`共享包` 表示 `packages/maker-shared/src/`。除明确写出替代入口的项外，左右两端沿用同名文件与相邻 `__tests__`。上游文件分析和隔离运行先于接线，原测与 OLUME 回归分开计数。

| 场景与预期 | 上游源码与原测 | OLUME 实施与验收 |
| --- | --- | --- |
| 从侧栏切换任务模式，重新打开时保留选择，角标反映未读 | `renderer/components/sidebar/{Sidebar,TaskListModeToggle}`、`renderer/hooks/useTaskListMode`、`CC/CCAgentSidebarUpper`、`CC/sidebar/useInboxUnread` | adapted-port。复用本分支设备选择、已隐藏项目、共享任务与 BOT 分区，加载活动及归档列表。侧栏内容提供角标，不与 PeerInboxBell 混用。`Sidebar.lazy-feature-content`、`TaskInbox`、`SharedTasksSection`、`deviceLinkRemoteRecovery` 覆盖键盘、加载和新回执。 |
| 等待交互、未读、运行、静音、自动化跟进和到期任务分组 | 共享包 `liveTaskPriority`、`sessionActivity`、`projectAliasSync`，`main/agent-island/{state,service}`、`CC/lib/sidebarPriorityContext`、`CC/sidebar/TaskInbox` | adapted-port。沿用实时活动和旧数据时间回退。待交互和运行状态优先于普通静音结果，唤醒时重算时间。`liveTaskPriority`、`TaskInbox`、`remoteSessionActivityStore`、`silencedSessionDoneStore`、`agent-island` 原测及本地测试覆盖同 ID 设备、静音、跟进和提醒到期。 |
| 移动指针或完成任务时保持行位置稳定，处理完显示空状态 | `CC/sidebar/{taskInboxPlacement,inboxWorkingRegistry,useInboxWorkingTask}`、共享包 `inboxClearedMood` 及 `packages/maker-shared/inbox-art/` | direct-port。位置算法、原测、运行状态登记和 24 张上游 WebP 逐文件一致。`taskInboxPlacement`、`TaskInbox` 验证布局与回滚。顶部操作入口仍未启用。 |
| 文本及列表两种任务行支持处理、稍后和恢复 | `CC/sidebar/{TaskInbox,SessionEntryList,TaskInboxSectionList,TaskInboxClearedState,SessionSnoozeAction}`、`TaskInbox.test` | adapted-port。既有行没有上游操作插槽，增加 `navigationOnly` 和 `TaskInboxRowActions`，继续使用现有任务展示和路由。进行中隐藏动作，旧路由不能区分同 ID 设备时拒绝打开。分组文字沿用主题配色并加深对比度。`SessionSnoozeAction` 验证取消、重复点击、旧宿主忽略字段、设备快照失效及切换账号。 |
| 只在宿主上调整项目静音 | `main/projectNotificationMuteStore`、`CC/hooks/useProjectInfo`、`CC/sidebar/sections/ProjectNode`、`main/localDb/ipc/projectAliases`、`DL/remoteProjectAliases` | direct-port 用于 JSON 存储与原测。adapted-port 用于 UI、预加载和 IPC。`project-notification-mutes.json` 按账号隔离，写入核对可信窗口及账号代次，设备只读同步。`projectInboxMutes`、`remoteProjectAliases`、`projectAliasSync` 覆盖外部调用拒绝、撤销和旧响应。 |
| 离线重启仍显示有效静音、提醒时间及活动基准 | `shared/mirrorCacheSessionList`、`main/device-link/{mirrorCacheStore,ipc}`、`DL/{mirrorCacheClient,refreshRemoteSessions,useDeviceLinkRemoteProjects}` | adapted-port。保留本地已有主进程字段筛选和体积限制。缓存只收录当前账号与设备入选任务对应的本机静音键、平台及空别名表。排除 SSH、截断路径和归属无法确认的项目。保留合法时间、单轮策略及绑定布尔值。`mirrorCacheStore`、`mirrorCacheIpc`、`remoteMirrorCache`、`remoteProjectsStartup` 覆盖旧格式、体积降档、冷启动和迟到的跨账号响应。 |
| 点击完成或恢复，拒绝状态已变化的写入 | `CC/CCAgentSidebarUpper`、`CC/hooks/{useMarkSessionsRead,useInboxArchiveAction,useConfirmTaskArchive,useSessionLifecycleActions}`、`CC/lib/taskInboxCompletion` | adapted-port。`CC/hooks/useTaskInboxAction` 汇集本分支接管、自动化和已读入口。普通任务走原有归档确认。置顶、IM 绑定及仍在跟进的自动化保留活动态，依据当前活动时间标记处理。重开核对旧记录，绑定读取失败不自动归档。`useTaskInboxAction`、`useSessionLifecycleActions`、`archiveScheduleWarning`、`scheduleRunReadSync` 覆盖并发、取消、失败重试与定向回执。 |
| 暂缓、解除、归档及恢复后重启 | `main/localDb/{schema,mapper,sessionQueries,inboxHandled,archiveBusyGuard,ipc/sessions,client/WorkerThreadTransport,worker/opHandlers/tx}`、`renderer/lib/sessionService` | direct-port 用于 `inboxHandled` 和 `archiveBusyGuard`。adapted-port 用于已有两条 Worker 事务路径。`apps/desktop/drizzle/0136_task_inbox_state.sql` 给 sessions 增加五个可空时间列，沿用本分支 0135 迁移链。`ipc/registerAll.ts` 仅给会话处理器注入忙碌检查。`migrationReplay` 验证旧库升级、关闭重开和旧行保留。`sessionsUpdate`、`WorkerThreadTransport`、`tx` 验证重复归档、忙碌及条件写入。 |
| 断联后完成、归档、稍后或撤销，恢复时只回放到原设备 | 共享包 `offlineInboxIntent`，`main/device-link/{offlineInboxIntentStore,ipc}`、`DL/{offlineInboxIntentsStore,offlineInboxReplay,remoteProjectsStore,useDeviceLinkRemoteProjects}`、`CC/lib/offlineSessionArchive` | adapted-port，复用共享原测。`SessionTaskMenu` 也接入离线归档与撤销。可信窗口通过预加载读写账号下的 `offline-inbox-intents.json`，任务键包含设备。主窗口重连后核对新活动、运行、接管、持续自动化和工作树。暂时失败保留队列，冲突退回并提示，删除时比对原意图。`offlineInboxReplay`、`offlineInboxIntentStore`、`deviceLinkIpc`、`SessionTaskMenu` 验证多窗口并发、重复投递、撤销后再归档、设备撤权及重试。 |

## 复核与复现

macOS 隔离工作树，Node 22.22.3、pnpm 10.33.2、`XDT_ISOLATED=1`。只用临时目录、测试数据库、合成任务与模拟主机。

- 上游原码在隔离目录运行。共享规则及关联测试 9 文件 310 项，活动和静音原测 42 项，离线规则及落盘 20 项，悬停布局 1 项均通过。日期原测包含在共享规则内。另做活动策略和主进程探针，未将探针或重复运行计入 OLUME 的用例数。
- 桌面类型检查 `pnpm --filter desktop run typecheck` 和共享包目录下的 `pnpm exec tsc --noEmit` 均通过。`pnpm --filter desktop db:validate` 通过全部六步，含 137 条 SQL、迁移快照、历史校验及 schema 一致性。
- 分别在 `apps/desktop` 和 `packages/maker-shared` 执行 `pnpm exec vitest run --minWorkers=1 --maxWorkers=2 <测试文件路径…>`。桌面 79 文件 2,852 项、共享包 8 文件 325 项全部通过，包含本次全部新增和改动测试。另选的桌面回归文件见下方。部分既有组件测试打印 React act 提示，错误处理测试会输出预期的失败日志。
- `GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene` 通过。`git diff --cached --check` 通过。桌面 104 个 TypeScript 文件按文件、规则及消息对比起点，ESLint 从 50 条降至 49 条，无新增。`pnpm check:i18n-glossary` 未通过，7 项涉及日语和韩语模型组、韩语 BOT 模型链、韩语及简繁中文插件引擎。逐键比对相应译文及英文源，均与 `bd2b78b479` 一致。未调整公共基线。
- 在 `apps/desktop` 运行 `pnpm exec vite build --config vite.renderer.config.ts --mode test --outDir "$AUDIT/vite-final" --minify false` 构建通过，`AUDIT` 指向工作树内忽略的 `.codex-audit/ti/`。Vite 实际解析插画资源。Chromium 夹具采用真实任务列表、合成数据及本地处理回调。独立 esbuild 夹具不识别 Vite 的 `import.meta.glob`，仅在夹具中按同一模式展开资源路径。320 × 700 下分别用浅色文本、深色列表验证切换、展开、稍后菜单、Esc 取消、完成、恢复、空状态图像加载及无横向滚动。普通动效和系统减少动态效果均通过。截图与夹具只在本地 `.codex-audit/ti/`。
- 可在此次专项提交上用 `git diff --name-only bd2b78b479 HEAD -- apps/desktop/src packages/maker-shared/src` 找到改动的 `.test.ts` 和 `.test.tsx` 文件。桌面额外回归覆盖以下文件名，省略测试后缀。

`olumeAnalyticsDisabled`、`sessionActivityRelay`、`mirrorCacheIpcBoundary`、`mirrorCachePurgeQueue`、`backupCompatibility`、`mapperMarkdownPreview`、`projectAliases`、`provisionalSessions`、`remoteHistoryPagination`、`sessionActiveTurn`、`sessionLegacyUsdProjection`、`sessionListMessageCount`、`sessionListPagination`、`sessionListProjection`、`botRemoteSessionAccess.db`、`botTx`、`sessionActivityProjection`、`sessionEventPipeline`、`silentOutput`、`automationScheduleSilenceHook`、`dateSessionGrouping`、`mainListModel`、`projectGroupsSelector`、`refreshRemoteSessionsRetry`、`remoteProjectsStore`、`sessionEventNotification`、`sidebarAttentionBadge`、`sidebarPriorityContext`、`sidebarProjectSorting`、`tapdbConsentGate`、`tapdbRegionProject`、`useSessionRunningStatusSilence`、`sharedTaskArchiveGuard`、`useProjectAliases`、`useViewedPriorityHold`、`SessionCard.visual`、`sessionRowKey`、`SharedTasksSection`、`remoteScheduleRows`、`scheduleRunReadSync`、`useSidebarCardMode`。

## 差异与后续验收

- intentional-divergence。项目静音只改变任务收件箱和角标，宿主可写，其他电脑只读。避免扩大现有设备权限及向镜像引入账号、IM 身份或 SSH 连接信息。旧宿主无策略时使用本地已有活动字段。需要恢复提醒可在原电脑取消项目静音。系统通知和各 IM 通道全局静音未纳入本批。
- intentional-divergence。保留现有归档确认和工作树策略，未扩展强行丢弃改动和删除绑定自动化。冲突、共享或身份不明时保留任务，回到所属电脑核实后重试。旧路由遇到重复 ID 时限制跨设备打开，可直接在原电脑操作。完成后的跳转沿用现有行为。可随时切回普通任务列表，已排队归档可撤销。回退代码时保留 0136 及其历史，勿逆向删除列或回写旧库。
- not-started。`TaskInboxIntro`、独立筛选面板、环境健康提示、全局快捷键、任务顶部快捷操作、处理后自动选下一项、`taskInboxViewCore` 对应的语音和 MCP 入口、Orca Worker 到 Lead 的额外映射、额外桌面 Hook 绑定源、非用户发送事件的完整活动时间及跨设备轮次发送链路未接入。本批不改新建任务、设置、模型、计费、移动端或共用 `register.ts`。`orcaTeamStore.test` 只同步合成表字段。
- blocked。原生 Electron 登录与双机断线重连、实际 IM 回执、真实账号冷启、Windows/Linux 客户端及安装产物均未实测。已静态检查平台路径、缓存及资源导入，无新增 Shell、进程终止、图标或打包脚本。未签名、发布或触及生产服务。整合时先核对主线迁移序号，再由总控统一回写交接、版本、公共检查与打包验收。
