# 新任务检出前查看本地提交历史

2026-12-26 核验。**部分完成**。在新任务中选择已登记的本机 Git 主项目，展开分支菜单，点击“查看提交历史”。可以翻页、打开提交、查看相对首个父提交的文件变更和包含该提交的本地分支。关闭后原预览失效。此次不创建工作区，不改变任务发送方式。Agent 自动查询和按需检出仍待接入。

## 固定来源和前置

- OLUME 专项分支 `codex/v206-project-query` 从 `832b37befd80bdede5c5784ae2fd296cf3cd010b` 分出。沿用[项目登记入口](project-entries.md)和[工作树就绪逻辑](worktree-ready.md)。没有改变根清单、依赖、版本、用户数据格式、打包或线上服务。
- [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 固定为 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，见 [stable-refs.tsv](stable-refs.tsv)。沿用 Apache-2.0、Copyright 2026 XD Inc.。根 LICENSE、NOTICE 与上游的 Git 对象分别同为 `d645695673349e3947e8e5ae42332d0ac3164cd7` 和 `8a0a725caa23a95d89f25fdd6475d847c12501f3`。
- [#24940](https://github.com/makecindy/cindy/commit/059f7ce07281677615398e160effadd50222f573) 从 `aca8e55d36949a7e3a92d322f43845a930a0c0c2` 改了八个文件。核心、原测、工具和提示之外，另有 Maker、Claude 的测试及中英文任务文档。没有新增桌面菜单。专项保留本地新任务入口，明确将手动预览和自动调用分开验收。
- 上游 [#18201](https://github.com/makecindy/cindy/commit/1fb7fc24c6df661698260dad8ac0432f8df40dba) 引入按需创建。先查看了已移植的项目设置与回收逻辑，确认本分支的 `WorktreeManager.createWorktree` 仍直接检出。将上游共享查询、检出及其前置放入本分支隔离副本，原测 33 过 1 失败，类型检查报告缺少工作区预留冲突、回合续接和会话查询协议。补入上游前置的实验副本 34/34 通过，未把实验副本或写操作带入本分支。

## 入口和实现

下表桌面路径相对 `apps/desktop/src`，核心路径相对 `packages/maker-core/src`。测试名对应同目录或相邻 `__tests__`。

| 用户操作或行为 | 上游源码和原测 | OLUME 入口及验收 | 状态 |
| --- | --- | --- | --- |
| 只沿固定提交及其祖先浏览历史，显示新增、修改、删除文件和包含该提交的本地分支 | `main/worktree/projectSnapshotCore.ts`、`projectSnapshotCore.git-integration.test.ts` | 同名读取器和原测，接本地 `gitExec.ts`、`git-snapshot/gitIsolationArgs.ts`。另测分支歧义、SHA-256、中文标题、替代对象库和脏文件 | adapted-port |
| 工具名、参数、翻页和检出前提示 | `agents/shared/{project-query,project-checkout}.ts`、`maker.test.ts`、`agents/claude-code/__tests__/plan-mode.test.ts` | 同名模块只移植只读查询分支及提示，`index.ts` 导出，`agents/shared/__tests__/project-query.test.ts` 覆盖六种查询、跨会话及失败。主进程实际调用 `runProjectQuery`，提示和工具描述未注入模型 | adapted-port |
| 过滤凭据目录、临时凭据文件和令牌路径 | #13399 `8d96d27af4867f05d3b3d9b3d9ece3d2cb51ea47`、#17613 `8ef6fc5c31336d4efa95d514f40ef1e07632e03c` | `agents/shared/sensitive-credential-paths.ts` 与同名原测。保留六项规则和十二项匹配模式，并复测 review 读取边界 | direct-port |
| 在新任务中选本地分支，主动打开历史，返回详情前的滚动位置，重试或退出 | 上游 `renderer/features/cc-agent/NewMakerDraftRoute.tsx:7935` 随任务附带预留请求。任务说明在 `apps/docs/src/content/docs/{en,zh-cn}/work/tasks.md` | 本地 `NewMakerDraftRoute.tsx:6365` → `renderer/components/new-chat/WorktreeChipsRow.tsx` → `ProjectHistoryDialog.tsx`。复用分支列表、Radix、现有主题和五语文案。测 `ProjectHistoryDialog.test.tsx`、`branchPick` 和 `scripts/fixtures/project-query` | intentional-divergence |
| 主进程核对来源、账号、项目许可和固定提交。关闭、切号、换目录或重载可撤销 | 上游 `main/worktree/projectCheckoutCore.ts:26–102` 使用预留的工作树记录、所有者和 `checkReservation` | `preload/preload.ts`、`renderer/vite-env.d.ts`、`shared/projectHistory.ts` → `main/bootstrap-electron.ts:9915` → `worktree/index.ts` → `projectHistory.ts`。测 `projectHistory.git-integration.test.ts`、`trustedAppRenderer`、`projectDirectories`、`recentWorkdirsDelete` | intentional-divergence |

### 权限、错误和恢复

- 通道 `worktree:project-query` 和 `worktree:close-project-query` 只供受信任的本机顶层窗口。限定当前数据库、账号代次、可见的已登记主项目及目录身份，排除附加目录授权和跨设备委托。旧登记缺少根目录身份时由主进程显示路径，默认取消，接受后仅对本次预览有效。既有身份无法核实时拒绝，不改写授权。
- 首次固定分支的完整对象 ID。渲染进程不能传入任意起点、Git 参数或调用文件读取。只有 `snapshot_log`、`snapshot_show`、`snapshot_branches` 经 IPC 公开。底层另有上游 `snapshot_list`、`snapshot_read`、`snapshot_search`，只读固定版本。40/64 位对象 ID 必须与仓库格式相同。页大小默认 80，最多 200，按 24 KiB 响应预算提前翻页。变更不显示补丁、链接或受限路径。标题取 Git 主题，文件路径过滤不负责识别提交说明中人工写入的敏感文字。
- 只有本地菜单实际列出的分支可以从界面打开。底层另测 HEAD 和已获取的远端引用，不增加远程入口。固定的是提交。上游按查询当时的引用计算包含该提交的分支，若翻页间增删分支，结果可能重复或漏项，可关闭重开刷新。
- 主仓必须有物理 `.git`、`objects` 和 `refs`。拒绝关联工作树、父仓回退、裸仓、共享对象库和路径穿越。只用既有本机 Git，关闭钩子、外部驱动、可选锁、自动维护、网络取数和全局 `safe.directory` 修复，限制输出和执行时长。日志指定 UTF-8，长标题避开拆分 Unicode 代理对。
- 预览只驻留在主进程内存，无持久化、迁移、预取或后台任务。首个请求可以按 `openId` 取消，后续使用主进程生成的 `snapshotId`。每次启动 Git 前再查当前窗口、账号和目录链，回包前复核登记和许可。失效时阻止后续子进程，并丢弃在途响应。已启动的单个 Git 命令可能运行到返回或超时。用户取消直接关闭，失败允许重试，过期要重新固定版本。重启后必须重新打开。

## 未接通的上游行为

| 上游链路 | 当前差距和下一步 | 状态 |
| --- | --- | --- |
| `packages/maker-shared/src/worktreePaths.ts:209` → `WorktreeManager.ts:1585,1828` → `checkoutReservationCore.ts` → `main/maker-host/index.ts:2490` → `projectCheckoutCore.ts` | 缺 `pendingCommit`、预留代次、持久化、受保护引用、恢复及冲突处理。本地仍走原有立即创建和回收流程。预览不会让发送动作自动使用旧快照 | blocked |
| `maker.ts:833` → `withProjectCheckout` → `session.ts:3642`，检出失败、取消及恢复 | 需成组移植 `ReservationConflictError`、`WORKTREE_RESERVATION_CONFLICT_REASON`、`imProjectQuery`、`TurnContinuationCancellationReason`、`ERROR_DRAIN_COMPLETE` 和回合监听。只移植工具提示无法保证错误时终止原轮次 | blocked |
| Claude `index.ts:3511–3545`、Codex `index.ts:5349,10733`、Pi `index.ts:2500,5363,5473` 和 `cindy-bridge-source.ts:5372` | 本地 `readOnlyTools` 只有基类声明及 ACP 拒绝路径，尚缺三引擎启动限制和工具权限。未注册自动模型调用，也未打开 `cindy_request_worktree`、插件、文档写入或浏览器。后续需按上游逐轮确认并验证拒绝、失败重试、回合继续和来宾隔离 | blocked |
| 独立 Host、远程预创建、IM、移动与说明站 | 未扩展 Host/设备协议。上游 `NewMakerDraftRoute.tsx:7446,7537` 的预创建另有设备条件，`hook-control/session-runner.ts:1315,1379` 的 IM 工作目录和已授权附件查询不等于固定提交快照。手机和中英文站点不宣称自动检出已上线 | not-started |

回退时整体撤回本专项提交，移除菜单、两条 IPC、分派及读取器。没有已写入的授权、快照或数据库字段需要清除。若其他批次已使用同一凭据路径过滤规则，应保留该保护。

## 验证记录

2026-12-26 在 macOS arm64 使用 Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7、Git 2.54。Git 行为验证只用自建临时仓，未在用户项目上试跑。日志和临时夹具相对本工作树的 `.codex-audit/v206-project-query/`。

1. **上游和失败复现**。从固定标签取源码及原测，在隔离副本运行 `vitest run --config vitest.config.mjs --minWorkers=1 --maxWorkers=1` 指定快照原测，7/7 通过。Git 使用真实子进程，无关日志、未走的平台及锁路径使用替身。上游敏感路径 7/7，旧本地代码套原测 2 项失败。上游 Maker 核心选测 70 项通过，含 Claude project-query 8、project-business 25、project-checkout 1、Maker 33 和 Claude plan-mode 3。仅将工具和检出说明恢复到父版本，#24940 两项变更测试均失败，切回后均通过。见 `snapshot/up.log`、`credentials/{up,red,green}.log`、`maker-audit/{red,green,tools,flows,probe-test,probe-ts,adapted-test}.log`。
2. **桌面**。在 `apps/desktop` 执行 `pnpm exec vitest run --maxWorkers=2 --minWorkers=1` 分两批。首批 11 个文件 252/252，含 projectHistory.git-integration 24、projectSnapshotCore.git-integration 13、gitExec 45、worktreeReveal、projectDirectories、trustedAppRenderer、recentWorkdirsDelete、branchPick、newMakerProjectPicker、newMakerWorktreeSend 和 ProjectHistoryDialog。第二批 7 个文件 136/136，含 sidebarSettingsStore、worktreeDetectCwd、freshBase、recentWorkdirsRetention、worktreeManagerCreate、newMakerWorktreeBranchPreferenceHandler 和 precreatedCancellation。首次取消、数据库换代和旧授权重放等 4 个失败用例已转绿。非 UTF-8 仓库日志配置导致空列表，强制 UTF-8 后通过。实际核对引用、工作树、未提交文件及两个哈希格式。见 `ipc-red.log`、`encoding-red.log`、`desktop.log`、`adjacent.log`。
3. **核心**。`pnpm --filter @cindy/maker-core exec vitest run --minWorkers=1 --maxWorkers=1` 指定 project-query、fast-mode-policy、sensitive-credential-paths、review-read-scope 和 project-root-identity，44 过，9 项 Windows 和 1 项真实工作区用例按环境跳过。六项真实查询通过包导出和本机读取器运行，合计 241.8 ms，工作区未更改。见 `maker.log`、`maker-audit/runtime.log`。
4. **交互**。`pnpm ui:check --changed=832b37befd --theme all --engine chromium` 首轮 674/680，234 条警告。六个失败都来自新增场景在 ready 阶段提前读取翻译工具。另一次预览环境缺随机 UUID，已仅在测试场景提供模拟序号。修复后 `pnpm ui:check --page project-query --case all --theme all --locale all --engine chromium` 30/30，零警告，覆盖五语、浅深主题、760×640 与 360×580、减少动态效果、Tab、Enter、返回、Esc 焦点恢复及失败提示。另用 `--changed=832b37befd --case neptune-narrow,neptune-retry --theme all --engine chromium` 4/4。已检查概览、中文长路径详情。未重跑完整 680 项。真实组件配合模拟 preload、项目选择和文件夹弹层，见 `ui/{changed,keyboard,changed-neptune}/`。
5. **隔离 Electron**。为验证窗口身份，实际启动了 Electron 42.11.12 隐藏测试进程。未另行确认启动授权，未启动正式 OLUME 或使用日常配置。临时 HOME、用户目录和离线窗口，完整 preload、contextBridge、真实顶层来源判定、IPC 注册、查询及临时 Git 仓，登录、数据库、项目登记、确认框响应及无关业务为替身。通过同一文件重载复现主框架被复用，旧编号仍有效。加主文档导航撤销后 19/19 通过，锚点跳转保留，重载、关窗、切号和跨窗口被拒，网络请求为零。见 `electron/{navigation-verdict,navigation-green}.log`。未实测原生授权窗点击或完整打包应用。
6. **检查**。`pnpm --filter desktop run typecheck` 首次报告闭包内根目录可能为空，调整函数定义以保留校验后的类型，再跑通过。`pnpm --filter @cindy/maker-core exec tsc --noEmit`、两包改动文件 ESLint、`pnpm check:test-hygiene`、`pnpm check:i18n`、`pnpm check:i18n-glossary`、`pnpm check:design-colors --base-ref 832b37befd --worktree` 与 `git diff --cached --check` 通过。设计检查两项圆角人工复核为菜单和列表内部高亮层，沿用既有样式。使用 code-simplifier 复核预览生命周期、读取分派和错误边界。
7. **平台限制**。静态核对 Windows 路径分隔、UNC 拒绝、大小写、NUL、现有进程树退出策略，Linux/macOS 绝对路径、空设备和 POSIX 进程组。沿用 execFile 传参，不启动 shell。没有新增图标、资源或二进制。Windows、Linux、旧 Git、模型、外部服务、独立 Host、安装包及分发均未实测。
