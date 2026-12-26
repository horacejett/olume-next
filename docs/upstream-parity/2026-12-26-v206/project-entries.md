# 桌面任务的项目菜单、项目列和本机归属

2026-12-26（北京时间）核验。**部分完成**。已接通本机任务头、侧栏列表行和卡片行，可进入项目设置、从已有任务创建项目、改归属或移回对话。跨机写入、独立 Host 和原生安装包验证仍有缺口。

- 上游 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 的 `refs/tags/olume-audit/v0.1.206` 指向 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，已核对 [stable-refs.tsv](stable-refs.tsv) 与原始文件 Git blob。Apache-2.0，Copyright 2026 XD Inc.，保留根目录 LICENSE、NOTICE 和原源码声明。
- OLUME 分支 `codex/v206-project-entries` 从 `4f342e6010d67c602aca4b31fa3886933c3fc411` 开始。沿用[第二十八批](mainline.md#第二十八批)项目设置、导入、目录授权和静音逻辑。未变更依赖、锁文件、包版本、数据库结构、模型或插件。未改导航索引、任务回复、独立 Host 及工具注册。
- macOS arm64，Node 22.22.3，pnpm 10.33.2，Vitest 3.2.7，Chromium 158.0.8127.18。全程使用临时目录、内存数据库、模拟账户和合成任务。未连接真实账户或在用工作区。

## 操作、实现和证据

以下路径相对于 `apps/desktop/src`。表中 `C` 表示 `renderer/features/cc-agent`，`S` 表示 `C/sidebar`。同名模块与测试位于两侧对应目录，测试文件在相邻的 `__tests__` 或 `renderer/__tests__`。

| 操作和预期 | v206 源码及原测 | OLUME 路径和验证 | 状态 |
| --- | --- | --- | --- |
| 打开任务头项目图标，项目菜单与侧栏复用同一组动作。关闭菜单后设置面板仍存在，换任务或账号丢弃旧请求 | `C/SessionContentHeader`、`S/SessionProjectMenuButton`、`renderer/state/headerProjectMenu`、`renderer/components/sidebar/Sidebar`、`C/CCAgentSidebarUpper`、`S/sections/ProjectNode` | 同名入口保留折叠侧栏与副窗挂载，接入既有 `ProjectSettingsDialog`、`useProjectInfo`、静音和文件入口。测 `headerProjectSettingsLifetime`、`sessionContentHeaderDragRegion`、`sessionHeaderMenuParity`、`sessionHeaderInboxActions` | adapted-port |
| 项目下拉、把文件夹添加为项目、隐藏但保留任务 | `S/{HeaderProjectDropdown,AddFolderAsProject,HideProjectMenuItem}.tsx` | 三个组件及 `AddFolderAsProject.test.tsx`、`headerProjectSettingsLifetime.test.tsx` 与锁定版本逐字节相同 | direct-port |
| 项目设置只在允许的上下文出现。保存使用当前目录授权，广播限定在同账户已登记窗口 | `S/SessionTaskMenu`、`ProjectSettingsDialog`、`addFolderAsProjectLifetime`、项目别名与侧栏设置 IPC | 复用 `projectGrantScope`、`localDb.projectAliases.updateInfo`、`sidebarSettings.setProjectHidden`、`recentWorkdirsStore`。保留本机和已允许的 SSH 设置，访客、只读、BOT 限制及原设备权限。测 `SessionTaskMenu`、`ProjectSettingsDialog`、`addFolderAsProjectLifetime`、`projectAliases`、`writableDirectoryGrantWiring` | adapted-port |
| 任务和收件箱独立记忆显示项，跨窗口同步 | `C/hooks/useTaskInfoFields.ts`、`renderer/hooks/sidebarModePreference.ts` | 两个同名模块与上游字节一致，测 `sidebarModePreferences`、`useStableCallback` | direct-port |
| 扁平列表和直接置顶行可显示项目图标、名称、对话或来源标识。分组子行避免重复，设备同 ID 分开处理 | `S/SidebarFilterPopover`、`C/hooks/helpers/sidebarFilterCore`、`C/lib/{projectGrouping,sessionSourceLabel}`、`S/{sidebarRowIdentity,SessionStatusIcon}` | `ProjectsSection/PinnedSection/TaskInbox → SessionEntryList/AutomationSessionGroupItem → SessionItem/SessionCard → ResolvedProjectIcon`。按 `sessionRowKey` 区分设备。测 `sidebarRowIdentity`、`sessionSourceLabel`、`useSidebarFilter`、`sessionRowRenderIsolation` 和 `scripts/fixtures/project-icon-list` | adapted-port |
| 当前项目不可重复选择，排除缺失目录和 BOT 目录，保留选目录、新建和移回对话 | `S/SessionProjectMoveSubmenu.tsx`、`shared/worktreeMoveGuardError.ts` | 两个同名模块与工作树错误原测字节一致，测 `TaskMoveSubmenu`、`worktreeMoveGuardError` | direct-port |
| 任务头和侧栏打开同一移动菜单，隐藏项目不进入本机候选，别名用于显示，提交原路径 | `C/{SessionContentHeader,CCAgentSidebarUpper}`、`renderer/hooks/useProjectPickerOptions`、`S/{SessionItem,SessionCard,sessionMoveTarget,NewProjectFromTaskDialog}` | 抽取 `S/useTaskProjectMove` 复用两入口逻辑。沿用上游 `normalizeProjectAliases`，从同账户项目快照读别名并按平台核对隐藏键。侧栏只取匹配本机行，同 ID 设备不能盖掉本机操作。测 `TaskMoveSubmenu`、`NewProjectFromTaskDialog`、`useHiddenProjectsFilterSync`、`useProjectInfo` 和浏览器右键回放 | adapted-port |
| 运行中的任务可停止或等本轮结束。取消、覆盖或换号撤销待执行动作，重新检查新增 Worker | `S/{runningTaskMove,taskMoveDispatch}.ts` 和 `runningTaskMove.test.ts` | 同名模块及原测字节一致。等待静稳 500 ms，重试间隔为 1、2、4 秒。按设备与任务串行，写入派发后不再接受取消。10 项原测覆盖排队、停止、替换、失败和换号 | direct-port |
| 建项前给出推荐名称与父目录。取消不写入，重名可改名再试，成功后才更新本机列表 | `preload/preload.ts`、`renderer/vite-env.d.ts`、`main/{bootstrap-electron,createProjectFromTask,createProjectFromTaskHost}` | `create-project-from-task:{prepare,chooseParent,create,move}` 经 `main/taskProjectWindow` 校验受信顶层文档、账户、区域和会话代次。选择器绑定原窗口，导航、崩溃或切号失效。复用 `projectRootHandlers`、`projects-root-settings`。测 `taskProjectWindow`、`projectRootHandlers`、`NewProjectFromTaskDialog` | adapted-port |
| 仅迁移可确认属于该任务的托管对话文件。拒绝原目录内建项、替换目录和覆盖已有内容，保留任务与消息 | `main/createProjectFromTask`、`main/cindy-files/localFileActionsCore:captureDirectory`、`main/utils/pinnedDirectory` | 抽取目录身份检查至 `main/utils/captureDirectory`，复用固定目录句柄与 `localDb/dialogueWorkspace`。先登记，再改归属。测 `createProjectFromTask.test.ts`（原件 11 项）、`dialogueWorkspace`、`sessionsUpdate` 的临时目录和内存库实测 | adapted-port |
| 选择现有项目、浏览新目录或移回对话，写前重新检查活动状态、IM、BOT、评审、远程和运行中 Worker | `main/createProjectFromTaskHost`、`main/mcp-integrations/moveSession`、`main/localDb/ipc/sessions` | 复用 `assertSessionMovable`、`withSessionRouteLock` 与现有 `withSendToSessionLock` 实现，在 SQL 派发前复核权限。绑定状态不明时停止。成功才 `patchLocal`、刷新最近项目并按需展开。测 `moveSession`、`sessionsUpdate`、`taskActionAuthorization`、`sessionInboxControl` | adapted-port |

## 差异、失败恢复和回退

- **intentional-divergence**。本机库以 `workingDir` 和 `workspaceKind` 持久化，渲染层可读上游 `projectDir`，无独立项目列迁移。工作树仍绑定时拒绝切换根目录或从任务建项，可移回对话并保留工作目录。回收工作树后可重试。支持不同项目根和工作树工作目录并存前，需要另行补齐存储和迁移。
- **intentional-divergence**。本机菜单通过专用 `move` 桥提交。除本窗口经原生选择器确认的目录外，只接受当前可见的已登记项目或有效项目任务目录。普通候选排除已隐藏项目，草稿与自动化选择器不变。旧窗口、过期根、跨账户请求和未知绑定拒绝，不降级到通用更新。移入已有项目或移回对话不会批量搬移旧文件。
- **intentional-divergence**。创建时按已识别根、日期分区与任务 ID 核实文件归属。外部目录、其他任务目录及仅有摘要的 `dialogue-recovery` 保持原位。目标父目录若在待迁出的目录内，创建前即拒绝。确定未提交时尽力恢复文件、隐藏新登记项并清理空目录。回执不明先重读任务，无法确认或授权已失效时保留现场，须核实后再操作。记住默认位置失败只记录警告，已建项目仍保留。
- 显示偏好写入 v4，v2/v3 的旧默认组合迁至当前默认，保留自定义选择，损坏值回退到默认。撤销本提交可恢复旧入口，无数据库回滚。旧版可能将 v4 显示项恢复为默认。已提交的项目与文件不会随代码回退，移回对话只改归属，文件恢复需先核对实际位置和备份。
- **blocked**。未接通新增的授权后跨机项目设置写入、跨机建项与迁移、独立 Host 客户端。仍使用原设备路径，未扩大设备链接写权限。真实双机、共享访客、SSH、IM、换号中断及断网恢复缺少隔离实机条件。
- **not-started**。独立 Host 服务适配、MCP 项目管理扩展和上游搜索结果专用菜单不在本次本机入口内。未制作或签名安装包。保留项目历史、权限和回复逻辑的已有测试，未作全产品验收。

## 验证记录

移植前按固定提交取原件，在隔离目录复用已装依赖。原测 **56/56**，其中任务头生命周期和稳定回调 3、行身份与来源及显示字段 27、建项 11、运行中移动与新建弹窗及工作树错误 15。其中 `useSidebarFilter` 仅提取 `taskInfoFields` 组的 9 项原测。窗口、外围 UI、状态、项目分组和远端活动依赖按需替代，未启动完整上游应用。在固定上游 `apps/desktop` 和已装依赖下可按组复核。

```bash
pnpm exec vitest run headerProjectSettingsLifetime.test.tsx useStableCallback.test.tsx
pnpm exec vitest run sidebarRowIdentity.test.ts sessionSourceLabel.test.ts
pnpm exec vitest run useSidebarFilter.test.ts -t taskInfoFields
pnpm exec vitest run createProjectFromTask.test.ts
pnpm exec vitest run runningTaskMove.test.ts NewProjectFromTaskDialog.test.tsx worktreeMoveGuardError.test.ts
```

本机扩展回归 **83 文件，1,643/1,643**。含 9 条 React `act` 提示。补齐受信窗口、Vite、未登记窗口广播、目录授权参数和移动弹窗的候选数据测试环境。新增同 ID、别名与隐藏目录、源内建项的回归。以下命令从本分支根目录运行，使用 Bash。

```bash
export XDT_ISOLATED=1
(
  cd apps/desktop
  pnpm exec vitest run --minWorkers=1 --maxWorkers=2 \
    src/main/__tests__/{createProjectFromTask,dialogueWorkspace,projectCreation,projectDirectories,projectImportCore}.test.ts \
    src/main/__tests__/{projectInfoCore,projectNotificationMuteStore,projectOrderStore,projectRootHandlers,sidebarSettingsStore}.test.ts \
    src/main/__tests__/{taskProjectWindow,webContentsEventHubCore,writableDirectoryGrantWiring}.test.ts \
    src/main/localDb/__tests__/{dialogueWorkdirSelfHeal,projectAliases,taskInboxViewCore}.test.ts \
    src/main/localDb/ipc/__tests__/{projectAliasesBroadcast,projectInboxMutes,recentWorkdirsDelete,recentWorkdirsRetention,sessionsUpdate}.test.ts \
    src/main/maker-ipc/__tests__/taskActionAuthorization.test.ts \
    src/main/mcp-integrations/__tests__/{createProject,moveSession,sessionInboxControl,taskInboxHistory}.test.ts \
    src/main/security/__tests__/trustedAppRenderer.test.ts \
    src/renderer/__tests__/{addFolderAsProjectLifetime,headerProjectSettingsLifetime,projectLampMerge,useProjectGroups,useProjectGroupsReuse}.test.tsx \
    src/renderer/__tests__/{conversationSearchBox,iconButtonTooltips,machineSwitcherMenu,pinnedProjectSidebarIntegration,projectCollapsedAttention}.test.ts \
    src/renderer/__tests__/{projectGrouping,projectGroupsSelector,projectsSidebarSection,remoteSessionSyncInvariants,sessionContentHeaderDragRegion}.test.ts \
    src/renderer/__tests__/{sessionHeaderMenuParity,sessionSourceLabel,sessionTitleProjectionOutlets,sidebarProjectRestore,sidebarProjectSorting}.test.ts \
    src/renderer/__tests__/{sidebarProjectVisibility,sidebarSessionTime,sidebarUpgradeDefaults,sidebarUpperSingleButton,useSidebarFilter}.test.ts \
    src/renderer/__tests__/{newMakerProjectPicker,deviceLinkProjectPicker}.test.ts \
    src/renderer/components/ui/__tests__/dropdownMenuHighlight.test.tsx \
    src/renderer/features/cc-agent/__tests__/sessionHeaderInboxActions.test.tsx \
    src/renderer/features/cc-agent/sidebar/__tests__/{AddFolderAsProject,AutomationTimerIcon,NewProjectFromTaskDialog,ProjectDirectoriesEditor,ProjectIcon}.test.tsx \
    src/renderer/features/cc-agent/sidebar/__tests__/{ProjectImportRow,ProjectIntro,ProjectSettingsDialog,SessionTaskMenu,SidebarFilterPopover}.test.tsx \
    src/renderer/features/cc-agent/sidebar/__tests__/{TaskInbox,TaskMoveSubmenu,automationGroupCollapsedAlerts}.test.tsx \
    src/renderer/features/cc-agent/sidebar/__tests__/{SessionCard.visual,runningTaskMove,sessionCardReviewRegressions,sessionInfoMetaPr,sessionInfoMetaWorktree}.test.ts \
    src/renderer/features/cc-agent/sidebar/__tests__/{sessionRowRenderIsolation,sidebarRowIdentity,taskInboxPlacement}.test.ts \
    src/renderer/features/task-tags/__tests__/TaskTagMenuSection.test.tsx \
    src/renderer/hooks/__tests__/{sidebarModePreferences,useStableCallback}.test.tsx \
    src/shared/__tests__/worktreeMoveGuardError.test.ts \
    src/renderer/features/cc-agent/hooks/__tests__/{useHiddenProjectsFilterSync,useProjectInfo}.test.tsx
)
pnpm --filter desktop run typecheck
pnpm check:i18n
pnpm check:i18n-glossary
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
pnpm check:design-colors --base-ref 4f342e6010 --worktree
```

- TypeScript、测试规范和五种语言 14,749 个键检查通过。翻译检查有 1,412 处提示，术语检查有 18 处待裁决提示，无新增违规。ESLint 按规则和文案逐个对比 76 个 TS/TSX 文件，基线 57 项，当前 57 项，新增 0。硬编码颜色未授权项 0，间距和半径报告 11 项，涉及窄行、任务头图标按钮、装饰性运行环。沿用上游窄行间距和现有主题变量，运行环支持减少动态效果。
- 直接使用 Forge 的 Vite 配置生成器分别构建 `src/main/index.ts`、`src/preload/preload.ts` 成功。存在 `import.meta`、运行时解析 `core.wasm`、动态导入及第三方代码提示。静查 `forge.config.ts` 的 `buildWindowsDirectoryPin` 依目标架构生成 `resources/tools/windows-directory-pin/directory_pin.node` 和 `main/utils/pinnedDirectory.ts` 平台分支。没有新增 Shell、子进程、应用图标或安装器资源。未实测 Windows/Linux 原生运行、Electron 整包、原生选择器、真实跨卷迁移和崩溃时恢复。

## Chromium 入口验证

设置 `CH` 为本机 Chromium 可执行文件。全量命令在提交前以 `HEAD=4f342e6010` 运行，提交后使用下列固定基线。

```bash
pnpm ui:check --changed=4f342e6010 --theme all --engine chromium --browser "$CH" --timeout 15000
pnpm ui:check --page project-icon-list --case all --theme all --engine chromium --browser "$CH" --timeout 15000
```

1. 五种语言公共资源触发 43 页 **620/620** 场景通过，226 条提示。此轮在最后的同 ID、隐藏与别名修正前运行。报告列出 16 个未覆盖文件，含上层侧栏、任务头和移动调度。未将该数字作为整窗或全部改动的验证。最终版本重跑项目列表 **16/16**，2 条仅供读屏的 `p.sr-only` 描述裁切提示。查看了 144、172、360 像素和浅深色行，验证图标、PR、自动化入口及字段开关。144 像素下多标识和长 PR 曾挤掉标题，已在[窄行专项](narrow-title.md)修复并通过 Chromium 浅深色复测。桌面实际侧栏默认宽 260，最窄展开宽 180。
2. 使用仓库 `buildPage/mountPage` 挂载真实任务头、项目菜单、设置和移动弹窗。930×690，简体中文，浅深色，开启减少动态效果。Enter 打开项目菜单与设置，Esc 关闭，在任务菜单按右方向键展开子菜单。当前项目禁用，缺失与隐藏目录排除。新建输入自动聚焦，Esc 无写入。重名保留内容，更改目录、空格切换记住位置、改名并再次提交。移入显示别名的项目时核对原路径，打开任务设置，移回对话，再浏览目录。macOS 及模拟 win32、linux 分支共 6 次回放通过，后两者另验文件管理器文案。
3. 另挂载真实 `SessionEntryList` 的普通行和卡片行。右键打开后用键盘分别新建和移动，注入同 ID 异机行、隐藏及缺失目录和项目别名，核对调用目标和成功补丁。两主题通过。组件回放均使用模拟 Electron 接口、账户和目录，阻断外部请求，无页面异常或外部请求。未加载完整的 `CCAgentSidebarUpper`，写盘与授权由独立服务测试覆盖。
4. 本地证据保存在未纳入版本管理的 `.codex-audit/v206-project-entries/`。原测见 `header/up2.log`、`column/orig-r.log`、`service/orig.log`、`orig4.log`，本机见 `final83.log`、`type-verified.log`、`build.log`、`ui-changed/changed-Xm3Qdp/summary.json`、`ui-final/project-icon-list-mrX9vc/summary.json`、`{component,rows,platform}-results.json`，回放脚本为 `replay-{ui,rows,platforms}.sh`。截图、脚本、临时库和构建目录不随提交分发。

## 集成接续

- 原共享设计清单执行 `pnpm check:design-inventory` 未通过。主布局、侧栏、Host 客户端、远程桌面、资源占用、语音浮窗共 6 项引用的公共样式计数已变。仅在 `CINDY_INVENTORY_DOC` 临时副本运行 `pnpm design:inventory` 和 `pnpm check:design-inventory`，56 项一致。集成者合入后需重生成并复核共享清单，再更新交接正本、主台账和集成记录。本分支未改共享文档与版本。
- 对 `codex/olume-foundation@3307cd4965` 只读三方预检。双方共改 `bootstrap-electron.ts`、`vite-env.d.ts` 和五份 `common.json`，7 个文件均可文本合并，合并后的 JSON 可解析。实际集成后还需联验窗口注册、类型和翻译。
