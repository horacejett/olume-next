# 桌面搜索结果的任务菜单、项目归属和来源隔离

2026-12-26（北京时间）核验。**部分完成**。展开与折叠侧栏可以从搜索命中行管理任务、选择本机项目或在原设备内更换项目。已复现双机同 ID、同名项目和筛选刷新。实测限于隔离组件和模拟宿主，尚未发包。

- 上游 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 锁定 `refs/tags/olume-audit/v0.1.206` → `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。已核对原件 Git blob。Apache-2.0，Copyright 2026 XD Inc.，保留 LICENSE、NOTICE 和源码声明。
- OLUME `codex/v206-project-search` 从 `4351931a7f77d1456ab0f46edbd05f4d73f1d050` 分出，沿用[桌面项目入口](project-entries.md)及原授权链。保留 `codex/v206-project-entries`。没有新增 IPC、依赖、库表、数据迁移或打包资源，没有更改版本。
- 在 macOS arm64 上使用 Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7 和 Chromium 158.0.8127.18。使用合成数据、隔离目录和模拟设备。下文证据路径相对本工作树的 `.codex-audit/v206-project-search/`。原始源码映射见 `baseline.md`。

## 行为与源码

路径相对于 `apps/desktop/src`。`C` 表示 `renderer/features/cc-agent`，`S` 表示 `C/sidebar`。测试按文件主名标注，位于相邻的 `__tests__` 或 `renderer/__tests__`。

| 操作和预期 | 上游文件及测试 | OLUME 实现和验证 | 状态 |
| --- | --- | --- | --- |
| 右键标题或正文命中、按 Shift+F10，菜单不切换任务。按 Escape 返回原行，内联改名与弹窗独立存活 | `C/CCAgentSidebarUpper`、`S/{ConversationSearchBox,conversationSearchContext,SearchResultTaskMenu,SessionTaskMenu}` 与 `SearchResultTaskMenu`、`ConversationSearchBox` 原测 | 同名入口共用 `S/searchTaskMenuBridge`。展开和折叠都保留搜索词。菜单 23 项含 11 项移植用例和 12 项本地用例，命令桥 9 项，通用菜单 34 项，浏览器覆盖键盘返回 | adapted-port |
| 右键分页窗口外的旧任务，先按原设备补读。失败可重试，换账号或设备重连时丢弃旧结果 | `S/searchResultTaskMenuModel`、`S/SearchResultTaskMenu`、仓库根 `packages/maker-shared/src/sessionIdentity.ts` | 同名模块读 `sessionsStore` 或 `remoteProjectsStore`，缺行走本机 `localDb.sessions.get` 或指定设备的 `local-db:sessions:get`。用设备和任务标识订阅补丁。测 `SearchResultTaskMenu` 和 `remoteProjectsStore` 79 项 | adapted-port |
| 两个 Design 显示完整目录，选择第二个只提交 `/projects/design`。排除隐藏及缺失项目，当前项禁用。可选择文件夹、新建或移回对话 | `S/{SessionProjectMoveSubmenu,TaskMoveSubmenu,NewProjectFromTaskDialog,sessionMoveTarget}`、`C/CCAgentSidebarUpper` | 复用 `S/useTaskProjectMove`、项目候选与 `taskMoveDispatch.moveTaskNow`。仅本机普通活动任务进入本机移动。沿用 `main/createProjectFromTaskHost.ts`、`main/mcp-integrations/moveSession.ts` 与 `main/localDb/ipc/sessions` 的授权、写入和通知。测 `TaskMoveSubmenu` 22 项、创建对话框 5 项、`createProjectFromTask` 11 项 | adapted-port |
| 远端任务仅在原设备内改归属，不能误改同 ID 本机任务。回执错设备、错任务或过期时拒绝覆盖 | `S/TaskMoveSubmenu`、`S/{runningTaskMove,taskMoveDispatch}`、`main/task-migration/service` | 沿用 `deviceLink.taskMigration` 的 `move-project`、`preload/preload.ts` 和服务端 `routeTaskCopy`。按设备和任务串行。核对账号、设备代际和回执后补读，`captureSessionRead` 防止覆盖更新推送，`notifyProjectMove` 在漏推时通知筛选。服务 62 项、运行中移动 10 项以及子菜单测试 | adapted-port |
| 同 ID 改名、置顶、归档、恢复和删除仅作用于选中来源。取消与失败不移除命中 | `C/hooks/{useSessionLifecycleActions,useInboxArchiveAction}`、`S/SessionTaskMenu` | 命令桥显式传递状态写入目标，沿用 `patchMeta` 和确认流程。关闭任务传设备，异机及身份冲突时保留仅按 ID 存储的草稿与布局。测生命周期操作 55 项、命令桥及归档回归 | adapted-port |
| 先选项目再搜，移出项目后刷新。空索引不恢复旧清单，同目录对话不会混入。切换账户或清空查询后迟到页无效 | `renderer/lib/{conversationSearchFanout,conversationSearchService}`、`S/ConversationSearchBox`、`shared/conversationSearch`，原测 Fanout、Lifecycle、Catalog | 结果键用来源与 ID 的 JSON 元组，处理冒号与名为 local 的设备。按项目来源选择本机、SSH 或设备，本机与异机混选分别过滤。索引未提供该项目时才用菜单快照。复核旧宿主返回的任务 ID 和筛选条件，保留截断标志。成员变化使旧的 250/900 ms 请求失效，状态补丁按筛选更新。测 Fanout 45 项、Lifecycle 24 项 | adapted-port |
| 搜索 🚀 不误中其他表情，匹配位置与 UTF-16 下标一致 | `shared/fuzzyMatch.ts` 与 `C/lib/fuzzyMatch.ts`、`fuzzyMatch` 原测 | 两份源码与上游 blob 分别一致，`e7133fee08faeb2e00cc6ccb9520c37bea71c4df`、`7182e521c10ecaf8e1a1d537ddc11d1f1cc99f`。覆盖代理对、希腊词尾 sigma、İ 和 `emoji-titles` | direct-port |
| 标题和路径高亮，合并相邻命中，长路径限制标记数 | `S/keywordRanges.addMergedRange`、`S/ConversationSearchBox`、`keywordRanges` 与 `highlightSegments` 原测 | 复用区间合并与行内标记，路径显示最多 8 段，保留已有查询解析器。浏览器 `path-highlights` 与相邻单测 | adapted-port |

## 分歧和待办

- **intentional-divergence** 详情未就绪、离线、共享访客、来源不明等结果只允许复制链接或重试。BOT、审查和 Worker 等非普通任务不授予普通任务写权限。右键不改当前来源，不排入离线队列，不主动关闭共享。SSH 和设备任务不能借用本机移动授权。共享状态无法复核时拒绝破坏性操作。要放开需先有可按来源授权、撤销和恢复的入口。
- **intentional-divergence** 搜索改名在 `C/SessionRenameInput` 禁用仅凭任务 ID 的 AI 生成标题，其他入口保持原行为。待生成接口支持指定设备后可恢复。无正文时同一路径只展示一次，有正文时保留元信息。要恢复上游双行展示只需回退该行渲染。
- **not-started** 搜索结果拖入分屏或新窗、Ctrl/Cmd 点击及中键打开新窗、标为未读、合并置顶筛选、行标签圆点和完整高级查询语法仍有差距。已有菜单新窗口命令保留。跨设备复制及真实远端任务的停止、后台等待和异常恢复没有端到端验收。
- **blocked** 窄行压力测试仍有标题被挤掉的问题。上游 [7212af6522，#18459](https://github.com/makecindy/cindy/commit/7212af6522bb681e809edb0e6570778a9d0da245) 处理图标与 PR 标识。复核 `SessionItem`、`SessionCard` 和 144/172 像素截图，未找到可直接移植的标题修补。未重排现有侧栏。复现见 `ui-results/project-icon-list-IVcHka/project-icon-list.minimum-list.light.zh-CN.144x420/project-and-pr.png`。

## 回放和检查

先用隔离的上游原文件、测试与模拟宿主回放 `bash .codex-audit/v206-project-search/original/replay.sh`。移植菜单前 7 套 137 项通过，含 SearchResultTaskMenu 14、ConversationSearchBox 24、Lifecycle 19、Catalog 7、Sort 10、Prefs 8、Fanout 55。浏览器原例暴露表情误匹配后，移植匹配修复前加入 fuzzyMatch 28、keywordRanges 11、highlightSegments 16，合计 10 套 192 项通过。记录见 `original/fourth.log`、`orig2.log`。本地先复现 6、4、4 个失败，见 `red.log`、`red2.log`、`red3.log`，修复后执行以下回归。

```sh
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 conversationSearch SearchResultTaskMenu searchTaskMenuBridge useSessionLifecycleActions useInboxArchiveAction sessionRenameOutsidePointerDown imeEnterCompositionGuard SessionTaskMenu TaskMoveSubmenu NewProjectFromTaskDialog runningTaskMove remoteProjectsStore sessionMoveTarget projectGrouping projectIconList taskMoveDispatch createProjectFromTask.test taskProjectWindow worktreeMoveGuardError sessionProjectMove SessionRenameInput sessionService.test sidebarUpperSingleButton fuzzyMatch sessionSearch highlightSegments keywordRanges sessionBindingAction worktreeRemovalWarning.test SessionStatusWriteTarget taskArchiveAction task-migration/__tests__/service.test.ts)
pnpm --filter desktop run typecheck
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
pnpm check:i18n
pnpm check:design-colors --base-ref 4351931a7f --worktree
```

- `all-final.log` 32 套 **625/625**，已有 `SessionTaskMenu.test.tsx` 的 3 条 React act 警告。类型检查通过。测试卫生检查 360 个文件通过。五种语言共 14,774 键一致，仍有 1,412 条警告。用 ESLint 的 lintText 按文件、规则与消息对比暂存内容和基线，27 个 TS/TSX 文件新增 0 条，`CCAgentSidebarUpper` 既有 11 条。颜色检查意外项 0，6 项圆角提示涉及已有输入框、按钮、行、标识和搜索高亮。
- 共享 `pnpm check:design-inventory` **未通过**，定时任务、主布局、Host 客户端、远程桌面、资源占用、侧栏和语音浮窗 7 处计数不同步。仅将 `docs/design-rules/design-inventory.md` 复制到临时 `CINDY_INVENTORY_DOC`，导出该变量后运行 `pnpm design:inventory && pnpm check:design-inventory`，56 项一致。合入后由整合者统一再生成共享清单并回写主台账。

以下 `CH` 指向本机 Chromium 可执行文件。界面样例来自上游 `apps/desktop/scripts/fixtures/conversation-search/{fixture.tsx,ui-page.mjs}`，按现有菜单和模拟宿主适配。

```sh
pnpm ui:check --changed=4351931a7f --theme all --engine chromium --browser "$CH" --timeout 15000
pnpm ui:check --page conversation-search --case all --theme all --engine chromium --browser "$CH" --timeout 15000
pnpm ui:check --page project-icon-list --case all --theme all --engine chromium --browser "$CH" --timeout 15000
bash .codex-audit/v206-project-search/ui/replay-ui.sh
```

- 变更关联场景 **364/364**，112 条提示，见 `ui-changed/changed-hRl2ux`。该轮早于最后的远端回执保护与折叠菜单用例。检查器未加载 CCAgentSidebarUpper、useSessionLifecycleActions、conversationSearchContext、searchTaskMenuBridge、sessionMoveTarget 和 useTaskProjectMove，部分页面替代了 remoteProjectsStore。因此另做服务、组件和入口测试。
- 最终搜索页浅深色 **16/16**，8 条标题省略提示，见 `ui-results/conversation-search-8crxq7` 和 `ui-results-rail-submit.log`。键盘取消不移动，两个 Design 分别显示 `/old/design` 与 `/projects/design`。展开与折叠都断言选择后只发送目标目录。项目图标页 **16/16**，2 条读屏专用文本提示。图标检查不能证明窄行标题可读。
- 独立 Chromium 930×690、中文、减少动态效果，挂载真实结果行、项目菜单、移动、设置与创建对话框。每种主题通过 15 组交互、5 项焦点和 2 项路径断言。重试、取消、同名冲突修正、双机同 ID 补丁、离线和归档限制均通过。页面异常及外部请求为 0。见 `ui/report.md`、`ui/component-results.json`。该组直接注入搜索结果，查询执行另由上面的入口和单测覆盖。

## 平台、整合与回退

仅静态复核 Windows 盘符和 UNC、POSIX 路径及现有项目比较逻辑。没有新增 Shell、子进程、终止路径、系统图标或安装器变更。未启动 Electron，未验 macOS 原生窗口、真实 IPC 与持久化重启、物理双机、独立 Host、Windows、Linux 和安装包。没有连接真实用户、工作区或 IM，没有修改云端和 H5。

交付为一个独立 DCO 提交。撤销时对该提交执行 `git revert`，保留原有项目入口，无需回滚数据结构。已完成的移动保留原结果，如需撤销，须在对应来源的项目菜单重新选择原归属。
