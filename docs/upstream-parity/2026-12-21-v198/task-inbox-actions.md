# OLUME 桌面收件箱筛选与任务操作

2026-12-22 核验。**部分完成**。本批接续[桌面任务收件箱](task-inbox.md)，覆盖独立筛选、首次介绍、环境健康条、应用快捷键、会话顶部菜单以及处理后的自动跳转。下文更新上批同名未完成项。语音和 MCP 等入口仍有缺口。

- OLUME 专项分支 `codex/v198-inbox-host`，起点 `d429b7b91186c23eb7dd53df8fd8398c9b4149f2`。
- 上游 [makecindy/cindy v0.1.198](https://github.com/makecindy/cindy/releases/tag/v0.1.198)，GitHub 正式版发布于 2026-12-21 00:39:51 UTC。远端标签与本地审计引用均指向 [23943ceee2a77fbf81c8e54632be8f6198dde623](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623)。沿用 Apache-2.0，保留根 LICENSE、NOTICE 及 Copyright 2026 XD Inc.。
- 未增加依赖、数据库或迁移，`0136_task_inbox_state.sql` 保持原样。保留现有本机及设备路由、工作树预检、用户授权、离线意图和账号隔离。未操作生产、计费或在用 IM。版本、公共基线、交接正本及发布由集成会话统一管理。

## 入口和源码映射

以下路径从 `apps/desktop/src/` 开始，`CC` 表示 `renderer/features/cc-agent`。同名实现也列明测试入口。三项 direct-port 均以 Git blob 核对。

| 可复现行为 | 上游源码及测试 | OLUME 实现与验收 | 状态 |
| --- | --- | --- | --- |
| 首次切入收件箱会显示说明，关闭后再次切换不再自动出现 | `renderer/components/feature-intro/FeatureIntroDialog.tsx`、`renderer/hooks/sidebarModeKey.ts` | 同路径。`SidebarFilterPopover.test` 和下述键盘验收覆盖首次及再次切换 | direct-port |
| 从筛选菜单切换后，旧菜单卸载，介绍仍可操作。也能从使用技巧重开 | `CC/sidebar/TaskInboxIntro`、`renderer/components/feature-intro/GuideCover`、`renderer/components/layout/MainLayout` 和 `globals.css` | `TaskInboxIntroHost` 挂在布局层，保留 `featureIntro.taskInbox.seen`，只移入使用的样式至 `taskInboxIntro.css`。`TaskListModeToggle`、`SidebarFilterPopover`、`Sidebar.lazy-feature-content` 测试覆盖菜单和侧栏 | adapted-port |
| 各自保存项目、执行引擎、最近活跃、隐藏自动化及 IM。重置收件箱后普通列表仍保留原选择 | `CC/hooks/{useSidebarFilter,helpers/sidebarFilterCore}`、`CC/lib/sidebarTaskFilters`、`CC/sidebar/SidebarFilterPopover`、`CC/CCAgentSidebarUpper`，原测 `useSidebarFilter` | 同路径。`MainListScopeHeader` 进入收件箱，使用独立的全状态项目集合，按模式清理失效项目。保留普通列表历史单选键、项目账号归属、跨窗口更新及归档筛选。`useHiddenProjectsFilterSync`、`sidebarTaskFilters`、`SidebarFilterPopover`、`useSidebarFilter` 覆盖重挂载、坏存储、旧账号推送、空结果及重试 | adapted-port |
| 收起、展开和单独关闭提醒，能通过键盘操作 | `CC/sidebar/EnvironmentHealthStrip.tsx` | 同路径。`TaskInbox.test` 验证不改变四组任务、关闭一条及无提醒状态 | direct-port |
| 查看提供方登录、GitHub 授权、自动化异常和工作树回收提醒。点击可进入相关设置或诊断，恢复后再故障能再次出现 | `CC/sidebar/{environmentHealth,useEnvironmentHealthAlerts,TaskInbox}`、`renderer/contexts/PrRefsContext`、`main/scheduler-host/storage`、共享 `schedule-model` 与 `error-redaction`，原测 `environmentHealth` | 同名入口，`CCAgentSidebarUpper` 传入账号与任务状态，`shared/environmentHealthSchedule` 复用分类，`scheduleSidebarIndexRuns` 消费主进程投影。仅读取已有数据，失败分类和结束时间复用现有 IPC，未向任务索引传入错误原文和预检日志。`storage.db`、`environmentHealth`、`useEnvironmentHealthAlerts`、`PrRefsContext.localOwner` 覆盖异步刷新、关闭、恢复、切号及数据库读取 | adapted-port |
| 点击自动化诊断，保留已有草稿，由用户决定是否发送 | `renderer/features/scheduler/lib/automationAiResolve` | 同路径及同名测试。沿用现有本机诊断草稿入口，追加去重后的文本，禁止自动发送及操作远端草稿。旧版未提供等价远程草稿授权，远端可在原设备查看并手动处理 | intentional-divergence |
| 在应用中以 macOS ⌘ 或 Windows/Linux Ctrl 配合 I 切换并展开侧栏，U 转到需关注任务，E 在收件箱完成或在普通列表归档，Shift+H 打开稍后处理 | `shared/appShortcuts`、`main/__tests__/appShortcuts.test`、`MainLayout`、`renderer/lib/{desktopShortcutCommands,terminalShortcutPriority}`、`useAppShortcut` | 同名注册表、设置和命令分发，`renderer/hooks/useInboxShortcuts` 连接布局。复用现有快捷键设置，持续按键、组合输入、录制、交互锁和终端优先时让路。`appShortcuts`、`AppShortcutStore`、`KeyboardShortcutsSection`、`useSidebarInboxCommands`、`appShortcutConflict` 覆盖改键冲突与优先级 | adapted-port |
| 从当前任务顶部完成、归档、恢复、稍后处理。处理中的任务和访客受限。切换账号后旧操作失效 | `CC/{SessionContentHeader,CCAgentSidebarUpper}`、`CC/sidebar/{SessionTaskMenu,useInboxWorkingTask}`、`CC/hooks/useInboxArchiveAction` | 把顶部动作抽至 `useSessionHeaderInboxActions`，经 `lib/inboxTaskCommands` 复用 `useSidebarInboxCommands` 和 `useTaskInboxAction`。普通列表及无侧栏窗口复用相同生命周期。列表筛选隐藏当前项时仍核对原任务和设备，拒绝后不绕走副窗口。`sessionHeaderInboxActions`、`SessionTaskMenu`、`taskArchiveSharing`、`useSessionLifecycleActions` 保留工作树清洁、脏、未知、取消、重试及绑定自动化确认的六个顶栏场景，改为挂载真实 Hook | adapted-port |
| 完成当前条目后优先转到下一条，其次上一条，清空后到新建页。取消、失败或已换页时保留选择。快捷键撤销成功后重新打开 | `CC/CCAgentSidebarUpper`、`CC/lib/sessionRemovalNavigation`、`renderer/__tests__/sessionRemovalNavigation.test` | `captureInboxAdvance` 在异步预检前记录待处理组顺序，成功后复核可见行及设备。`useTaskInboxAction`、`useSidebarInboxCommands`、`useTaskInboxSettlement` 共享结算，保留置顶和持续任务。`sessionRemovalNavigation`、`useTaskInboxAction`、`useSidebarInboxCommands` 及 `TaskInbox` 覆盖换设备、折叠、卸载、新到任务、撤销失败及已读回执 | adapted-port |
| 同一 ID 出现在多台设备时，拒绝无法确认归属的跳转或写入 | 上游侧栏以任务 ID 导航 | 本地 ID 路由无法唯一寻址时，结合行设备、路由参数与现有 `canAutoReadScheduleRuns` 复核。遇到歧义可在原电脑处理。导航行不加入普通列表多选集合。`sessionRemovalNavigation` 和 `sessionHeaderInboxActions` 验证同名任务 | intentional-divergence |

## 复核结果

macOS，Node 22.22.3、pnpm 10.33.2，`XDT_ISOLATED=1`。只使用隔离目录、测试库、合成任务及模拟设备。

- 上游独立复现共 164 项通过。`useSidebarFilter` 135 项使用不涉及本次行为的 Orca 身份替身，`environmentHealth` 13 项，`sessionRemovalNavigation` 14 项移除无关的缺失导入，`appShortcuts` 提取两条原测在完整上游注册表运行。未启动上游应用。
- 在 `apps/desktop` 执行 `pnpm exec vitest run --minWorkers=1 --maxWorkers=2 <测试文件…>`。**117 文件，3,589 项全部通过**，含本次变更的全部 21 个测试文件。部分旧测试仍输出 React act 警告，错误路径有预期日志。覆盖上批 79 个桌面文件及下述 38 个文件，省略测试后缀。

`appShortcuts`、`AppShortcutStore`、`storage.db`、`botGroupLampRendering`、`machineSwitcher`、`machineSwitcherMenu`、`onlineDeviceHeaders`、`pinnedProjectSidebarIntegration`、`projectGrouping`、`remoteSessionSyncInvariants`、`sessionContentHeaderDragRegion`、`sessionGroupArchive`、`sessionHeaderMenuParity`、`sessionRemovalNavigation`、`sidebarOwnerStorage`、`sidebarSessionStatusFilter`、`sidebarUpgradeDefaults`、`useProjectGroups`、`useProjectGroupsReuse`、`useSidebarFilter`、`KeyboardShortcutsSection.accessories`、`KeyboardShortcutsSection.mutationRace`、`PrRefsContext.localOwner`、`sessionHeaderInboxActions`、`useHiddenProjectsFilterSync`、`useSidebarInboxCommands`、`useSidebarPinnedPersistence`、`sidebarTaskFilters`、`taskArchiveSharing`、`MainListScopeHeader`、`SidebarFilterPopover`、`environmentHealth`、`useEnvironmentHealthAlerts`、`sharedTaskCompatibility`、`automationAiResolve`、`scheduleSidebarIndexRuns`、`useAppShortcut.interactionLock`、`appShortcutConflict`

- `pnpm --filter desktop run typecheck` 通过。`GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene` 和 `git diff --cached --check` 通过。对 58 个变动 TypeScript 文件按路径、规则和消息比对，`CCAgentSidebarUpper.tsx` 原有 ESLint 11 条，本批无新增。
- `pnpm check:i18n-glossary` 仍失败 7 项。涉及日语、韩语模型组，韩语 BOT 模型链和韩语、简繁中文插件引擎。逐项核对目标译文和英文源，均与起点一致。未改共享术语基线。新增简繁中文、英语、日语、韩语文案，英语单数使用独立的 `_one` 键。
- `apps/desktop` 下 `pnpm exec vite build --config vite.renderer.config.ts --mode test --outDir "$AUDIT/vite2" --minify false` 构建通过。`AUDIT` 为工作树内忽略的 `.codex-audit/inbox-next`。
- 预览使用项目 `scripts/ui-page` 和 Playwright Chromium，拦截外网并模拟桌面宿主与写入回调。320 × 700 开启减少动态效果，980 × 768 开启普通动效，浅色文本及深色列表分别验证首次说明、Tab 滚至开始使用、Enter 关闭、Esc 取消、切换、筛选、展开及逐条关闭健康提醒、稍后菜单、空状态图片和恢复。实测 Meta/Ctrl + I、U、E 以及键盘点击撤销，终端聚焦时 Ctrl+I 让路。Shift+H 与顶部操作在 jsdom 验证。夹具按同一规则展开 `import.meta.glob`，应用构建使用原 Vite 解析。夹具、截图和日志在 `.codex-audit/inbox-next/`，上游复现在 `.codex-audit/{inbox-filter,health,inbox-next}/`，均未纳入提交。

## 保留差异与后续入口

- blocked。`CC/sidebar/environmentHealth` 中 GitLab 授权和辅助模型健康只保留纯计算与测试。本分支缺少相应数据源，未合成真实告警。可在已有设置中自行检查。
- blocked。核对上游 `packages/lizi-mcps/src/xdt-helper/list_tasks.ts`、`taskInboxTools.test`、`main/localDb/taskInboxViewCore` 及原测，`main/maker-ipc/register.ts` 向语音入口提供可见任务、关注及活动快照。本分支尚缺 `scheduledGroupPreview`、`sessionActivityFacts`、`sessionVisibility`、`hook-control/inboxBinding`、`voice-conversation/taskQuery`、`scheduler-host/scheduleUnread` 和 `shared/sessionOrigin` 等依赖。未移植 MCP 收件箱视图及批量写入、语音检索与工具授权。保留现有列表及工具权限，需单独补齐可见性、跨设备寻址、预览脱敏及授权测试后再接入。
- not-started。Orca Worker 到 Lead 的额外归并、更多桌面 Hook 绑定源、新的创建者及远程目录协议、非用户发送活动时间和完整远端轮次策略仍未覆盖。应用内仅移入本批四个快捷键，其他命令和操作系统全局注册不在本次范围。
- 未实测登录态 Electron、真实设备重连、外部授权、在用 IM、实际自动化发送及 Windows/Linux 原生应用。已静态核对平台组合键、路由和 Vite 资源，未改原生进程、Shell、签名、图标或打包配置。没有生成发布包。
- 可从侧栏切回普通列表。回退本批时保留前一批 `0136` 迁移及其历史，原筛选键仍可读取，额外的模式设置保留供重试，不需要清库。
