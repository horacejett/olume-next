# 桌面侧栏带 PR 标识的窄行标题

2026-12-26（北京时间）核验。前一批[搜索任务菜单](project-search.md)登记的 144 像素标题缺口，在桌面列表行及紧凑行的 Chromium 组件路径已修复。该结论限于此项布局，未验原生窗口和安装包。

## 基线与复用

- OLUME `codex/v206-narrow-title` 基于 `e9feb7e392d302244e48da6df0acd622ff89a8ce`，复用[项目入口](project-entries.md)迁入的项目图标与任务信息字段。仅修改这两种任务行、配套样式和测试。未修改依赖、版本、共享台账或安装器。
- [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 锁定 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0，Copyright 2026 XD Inc.，保留根 LICENSE、NOTICE 和原声明。上游从 `bcb4f8f06c` 的身份字段、`3dafd27e03` 的置顶任务图标到 [#18459](https://github.com/makecindy/cindy/commit/7212af6522bb681e809edb0e6570778a9d0da245) 的项目图标与 PR 防重叠。该补丁至 v206 的后续 #16903、#19700、#22989、#23968、#24448、#24705 未补窄行标题。v206 原组件 blob 为 `7ed55a92e6d5d257d771faccc1a84861dcbe6bb2`、`c81ebf9ee86e49f252088d1a02ec30e09d1c8052`，界面样例与断言分别为 `effe8480a2c265bd380a18b49fbc2d60f5ea8784`、`aa89fd43183130e56b11fab140dfb1662f4692e0`。
- 另锁定 [上游 main](https://github.com/makecindy/cindy/tree/bf6aa9db3b72ade165454eebd6b145f4875da05b) 的 `bf6aa9db3b72ade165454eebd6b145f4875da05b`，以 v206 为合并基点复核之后的 779 个提交。对照两版实际源码及 Git blob，两行组件和原界面样例涉及的非合并提交只有 `79783453bd`（收件箱活动时间）、`ddb348fdb4`（等待状态播报）和 `76d4df95ac`（重启后待答提示），无标题布局修补。原样例未变。原断言只测定时入口、图标和完整 PR 位置，标题宽度为零时仍通过。

以下 `C` 为 `apps/desktop/src/renderer/features/cc-agent`，`S` 为 `C/sidebar`，`F` 为 `apps/desktop/scripts/fixtures/project-icon-list`。

| 输入、操作与结果 | 上游源码或原测 | OLUME 实现和验证 | 状态 |
| --- | --- | --- | --- |
| 选择任务信息字段，渲染列表或紧凑任务行，保留 Agent、定时、项目和 BOT 标识的来源 | `C/CCAgentSidebarUpper`、`C/hooks/useTaskInfoFields`、`S/{SessionEntryList,sidebarRowIdentity,SessionStatusIcon,ResolvedProjectIcon}`，原测 `sidebarRowIdentity`、`sessionSourceLabel`、`useSidebarFilter` | 复用既有同名链路，`SessionEntryList` 分派至 `SessionCard variant=list` 或 `SessionItem`。原身份、字段顺序和模式存储不变，右状态占用紧凑行时仍优先显示状态 | adapted-port |
| 显示 #12345 并收窄侧栏，标题至少容纳两个汉字和省略号；拉宽后还原单行 | `S/{SessionItem,SessionCard,SessionInfoMeta}`、`F/{fixture.tsx,ui-page.mjs}` | 沿用 `SidebarTitleMarquee`、`PrNumberPiece`、原网格操作槽及项目图标。新增 `S/sessionPrRow.css`，沿用仓库 `components/ui/trackbar-row.tsx` 的容器查询做法。按行内容宽度换行，无新增宽度监听或 React 订阅 | intentional-divergence |
| 按住修饰键、悬停、聚焦更多、双击改名后 Esc 取消，标题和后续行保持稳定 | `S/{sessionOrdinalBadges,SessionItem,SessionCard}` 的原序号占位、`TimeActionsSlot` 和 `C/SessionRenameInput` | 快捷键序号由实际网格单元占宽，操作显示或归档确认时让位。编辑时信息槽不可交互，窄行保留占位。瀑布流卡片保留右上角序号。测 `SessionCard.visual`、`sessionCardReviewRegressions`、`sessionRowRenderIsolation` 以及新增 resize 两例 | adapted-port |
| 在同一窗口内改变侧栏宽度，切换 BOT、项目和多项信息，检查实际命中而非隐藏轨道尺寸 | #18459 的 minimum、narrow 和原字段切换用例 | 扩展 `F`，检查标题与图标左右边缘的命中、完整 PR 不越界、定时入口能点击、各元素不重叠，恢复宽度后矩形一致。用现有序号 store 模拟外层发布，保留 OLUME 图标及素材协议 | adapted-port |

窄行增加高度的代价是同屏任务数减少。内容区不超过 12rem，或同时选多项信息且不超过 19rem 时，PR 和操作用下一行，多项信息按字段折行。内容区不超过 9rem 且项目图标、名称同时启用时保留图标和完整名称提示。只开项目名称不套用这一隐藏规则。正常宽度有空间时保持横排。没有改变 PR 的索引、状态请求与缓存、工作区授权、IPC 和本地持久化，取消、重试、重启恢复沿用原逻辑。撤销可单独 revert 本次提交，无数据迁移。

## 验证与证据

macOS arm64，Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7、Chromium 158.0.8127.18。以下日志和截图相对于本工作树的 `.codex-audit/v206-narrow-title/`。执行前已在 `baseline.md` 记录映射。先复跑上批隔离目录中的 v206 原测 3 套 27 项，再执行 OLUME 原样例 16/16，见 `baseline.log`。新增检查在修复前四项全失败，见 `red.log`、`red/project-icon-list-ijawbQ`。中途复现 BOT 遮挡、改名高度跳动、多项信息越界及 333–335 像素附近标题过短，均纳入回归。

| 侧栏宽度或条件 | 列表行标题宽度 | 紧凑行标题宽度 |
| --- | ---: | ---: |
| 144px 修复前 | 1.64px | 0px |
| 144px 修复后 | 60px | 63px |
| 172px 长标题，修复前 → 修复后 | 9.48 → 71px | 5.83 → 76px |
| 144px 加 BOT 头像 | 44px | 47px |
| 144px 左侧改为项目徽标 | 59px | 64px |
| 256px 常规 PR 行 | 59px | 58px |
| 360px 拉宽恢复 | 84px | 84px |

复测标题字号 14px。短标题“更新首页文案”在 360px 显示完整。长标题按原有规则省略，测量工具标注 clipped 的是省略文本。浏览器用中文、浅深色和减少动态效果。保持 360px 窗口，实际调节侧栏，覆盖 144、172、192、224、236–239、256、320、332–335、348–351 和 360px。下列 `CH` 指向本机 Chromium headless shell。

```sh
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 SessionCard.visual sessionCardReviewRegressions sessionCardPreview sessionRowRenderIsolation sessionInfoMetaPr sessionInfoMetaWorktree sidebarSessionTime sidebarRowIdentity sessionTooltip sessionRowKey SessionStatusIcon sessionOrdinalBadge useSidebarFilter sessionSourceLabel projectIconList ProjectIcon.test sessionRenameOutsidePointerDown sessionBindingAction SessionTaskMenu TaskMoveSubmenu sessionListActivity sessionSelection)
pnpm ui:check --changed=e9feb7e392 --theme all --engine chromium --browser "$CH" --timeout 15000
pnpm ui:check --page project-icon-list --case minimum-list,minimum-compact,narrow-list,narrow-compact,resize-list,resize-compact --theme light --focus '[data-session-id="demo-3-0"] .sidebar-title-marquee__ellipsis' --engine chromium --browser "$CH" --timeout 15000
pnpm check:design-colors --base-ref e9feb7e392 --worktree
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
```

- `verified-tests.log` 的 16 套 **363/363** 通过。菜单与标签测试输出 7 条 React act 提示，异常存储用例有预期警告。ESLint 对比 4 个 TS/TSX 文件，基线和现状均 15 条，新增 0。测试卫生检查 360 文件通过。颜色意外项 0，圆角报告 1 项，紧凑行沿用原 32px 高度对应的 16px 半径，换行后不再扩大。
- `verified/changed-wbIOFX` **20/20** 通过，两个组件、样例和样式均由检查器实际加载。已检查四张总览和关键截图。两条提示是原项目设置的读屏专用说明。查看 `project-icon-list.minimum-compact.light.zh-CN.144x420/project-and-pr.png`、`project-icon-list.minimum-list.dark.zh-CN.144x420/project-and-pr.png`，以及 `project-icon-list.resize-list.light.zh-CN.360x420/` 和同级 resize-compact 目录中的 `sidebar-{144,bot,project,ordinal,ordinal-hover,actions,rename,metadata,rename-metadata,metadata-256,256,restored}.png`。修复前对照见 `base/project-icon-list-olwjED`。
- `verified-focus/project-icon-list-4BX6nr` **6/6** 通过，`verified-focus.log` 记录表中测量值。另见 `verified-checks.log` 和 `lint-final.log`。

未启用真实服务、账号或生产工作区。PR、跟进者、定时任务和身份上下文用合成样本。未验证真实快捷键注册、普通动效播放、外部 PR 请求、极端字号和任意长度编号。未启动 Electron，未验整窗、Windows、Linux 或安装包。静态检查无新增平台路径、Shell、进程控制、图标和打包资源，沿用现有渲染器 CSS 导入。整合、共享交接、类型检查、版本与打包由主开发会话统一执行。

## 主线复验

主线合入 `30741f0e34` 后，另核对到 v0.1.206 的 `53f820b39a`（#24995）调整了项目标题。用原测在现有列表复现字重与缩进两项差异。`d11c5458ec` 复用上游标题、列表间距与测试，补本机项目置顶、移除与 Codex 关联的测试参数。保留原有项目管理操作。

- 项目与层级回归 74 项通过。Chromium 复验项目图标与任务行 20 项、标题测量 12 项，含浅深色。144 像素的列表和紧凑行标题分别为 60 与 63 像素，172 像素下为 71 与 76 像素，360 像素恢复到 84 像素。超长标题按原规则省略。读屏专用文本仍有两条裁切提示。
- 在集成树执行前文两条 `ui:check` 命令时分别用 `--page project-icon-list --case all` 和六个测量用例，两次均使用 `--theme all`。本次未在安装包中做拖动和系统缩放验证。
