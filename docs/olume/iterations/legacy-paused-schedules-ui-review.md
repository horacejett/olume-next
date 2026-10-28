# M02：正式暂停重建 UI 交叉审查

2026-10-28，Asia/Shanghai；客户端专项 C。**UI 审查完成：锁定 B 候选 `a5cbff8629afac24888bcba771a05a8da404a97a`，C-PS-01 窄窗阻断经修复和独立复验关闭，本次范围无未关闭 UI 阻断。** C 运行 31 项定向测试、4 项独立组件探针及 20 个 Chromium 场景，均通过；这不是整合、真实 Electron 或生产验收结论。

## 范围和来源

- C 报告分支 `codex/paused-schedules-ui-review`，从 `a609187d95d7ef6c23faea16b3450527ddb5cac4` 建立；工作树 `/Users/horacejett/Documents/OLume-next-worktrees/cloud-capabilities`。
- 被审查工作树 `/Users/horacejett/Documents/OLume-next-worktrees/legacy-preflight`，分支 `codex/legacy-paused-schedules`；起始 HEAD `6524a8364d5b4a04ed4dbe248fdfc539082a396f` 加未提交实现；最终候选 `a5cbff8629afac24888bcba771a05a8da404a97a`，核验时工作树干净。
- 锁定上游：旧 OLume `26227bf615c7ec290e6e65731e0e91adb3d358db`、Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`，均 Apache-2.0。完整基线与后端实现证据由 B 的 `legacy-schedule-drafts.md`、`legacy-paused-schedules.md` 维护；本次只读交叉审查用户可达路径，不重复整个上游源码审计。
- 范围：旧时间规则草稿 → 新执行配置 → 正式暂停记录 → 显式查看、恢复回执及撤销。当前语义为 `intentional-divergence`：仅复用已验证的时间规则，旧 daily/reuse、旧模型/渠道/目录/任务绑定不迁移；不得称无缝执行迁移。
- C 仅在自己的工作树写报告及临时合成探针，未修改 B 文件；未安装依赖、启动 Electron、读取真实用户资料或调用模型/通知。根版本、CHANGELOG、共享状态正本由总控整合。

## 入口与配置核对

| 行为 | 实际源码链 | 工作树审查结果 |
| --- | --- | --- |
| 从迁移草稿打开新编辑器 | `LegacyOlumeScheduleDrafts` → lazy `LegacyScheduleRebuildDialog` → 既有 `ScheduleFormDialog` | 使用原编辑器，入口与弹窗均提示只复用时间规则、旧 daily/reuse 不迁移、新任务先暂停、旧任务仍保留；复杂规则不能进入重建 |
| 时间与范围 | `reviewLegacyScheduleRebuild` 仅排除 dailySession 的执行策略缺口，其他原因仍保留；Main `checkedInput` 重新推导 timing 并校验用户输入 | UTC/固定偏移日周月及无约束间隔可重建；地区 DST、窗口、次数、完成和一次性补跑没有静默降格。编辑器展示固定时间规则，不提供修改旧规则的旁路 |
| 初值与旧偏好 | wrapper 明确覆盖模型、provider、工作目录、通知、旧绑定、脚本/hook；`legacyRebuild` 禁止模型默认回填 | 模型为空；`ModelEffortChip.emptySelectionLabel` 不展示历史默认路由。workspace 默认为新对话空间、通知全关，均在表单展示，并由提交前核对勾选明确确认；不会复制旧目录/通知地址 |
| 新模型和会话策略 | 复用实际 ModelEffortChip / 模型选择器；fresh/persistent 初始无选中值（null）；绑定旧会话选项隐藏 | 必须选新模型和 fresh/persistent，并勾选已核对后才可提交；表单变化清除核对勾选。模板、脚本和前置 hook 在本入口隐藏 |
| 提交与权限边界 | 编辑器 `toInput` → wrapper 排除脚本/hook/旧绑定 → Legacy IPC `reviewed:true` → controller → `schedule-rebuild.checkedInput` → Scheduler 原子暂停创建 | Main 不信任前端时间字段，也拒绝旧 targetSessionId/hook、脚本、active 等越界字段；第一次 INSERT 即 paused，nextFireAt 为空；不存在先 active 再 pause |
| 关闭与在途取消边界 | `ScheduleFormDialog` 的 Dialog.Root/onEscapeKeyDown、关闭按钮；`LegacyOlumeScheduleDrafts.onClose` | 提交前可关闭，仅清除编辑器并刷新列表；提交在途关闭/ESC 被阻止，避免把已经写入的任务伪装成已取消。成功后如需撤回，走显式撤销；C 最终 20 场景验证实际编辑器 ESC 关闭，零重建请求，重新打开仍需新模型；提交在途 ESC 禁用通过源码核对，未单独注入该键盘事件 |
| 查看正式记录 | 收据链接 `/cc-agent/scheduled?focus=<id>` → router 的 `scheduled` → SchedulerPage focus/status filter | 路由对应真实页面，暂停过滤和选中由现有逻辑处理；收据文案明确“首次保存为暂停，当前状态请到定时任务查看” |
| 重复或未知提交 | 固定新 ID + inputDigest/revision；已保存 preparing 快照后核对原行 | 同一请求恢复同一暂停记录；缺行/目标改变不会猜测创建或复活。错误后关闭编辑器会重新 list-schedules，恢复按钮可达 |
| 切号与晚到结果 | UI owner generation/sequence/alive；Main scope 在 await 前后重查 | 独立组件探针验证在途 A→B→A 不显示晚到回执、不允许旧组件再提交；磁盘合成测试验证对应 owner 行隔离 |
| 撤销与冲突 | `undo-rebuilt-schedule` → `deletePausedUnchanged`；失败映射 TARGET_CHANGED | 只撤销仍暂停、从未执行且配置未变的新任务；冲突显示错误并保留回执，不自动恢复或重建。删除后回执丢失可补 tombstone |

原编辑器保留普通新建的默认模型行为；本入口增加的空模型占位不改变普通编辑器。明确选择模型后，现有能力检查仍会拒绝目录中已不可用的显式型号。真实凭据有效性、执行时环境以及真实通知到达不在本次 UI 合成验证范围。

## 窄窗阻断与修复证据

**C-PS-01 / P2 / BLOCKING → CLOSED（`a5cbff8629afac24888bcba771a05a8da404a97a`）**：390×1000 下，底部固定 52px 的单行布局放不下工作区、模型和提交按钮；“创建暂停任务”覆盖“选择新模型”，模型必选导致整条创建路径无法完成。不是模型目录缺失造成的误报。

- 原始失败矩阵：B `.codex-audit/rebuild-ui-matrix/legacy-olume-import-SmAuz0/summary.json`，北京时间 02:23:03–02:25:05；Chromium 148.0.7778.96，12 通过、8 失败。失败是 zh-CN / zh-TW / en / ko × light / dark 的窄窗；10 个宽窗和日文两个窄窗通过。
- 原始 Playwright 日志明确为 disabled 提交按钮 `intercepts pointer events`，不是单纯找不到元素。C 已目视原始中文窄窗 `rebuild-empty.png`：模型文字被遮挡。该结果保留，不能用宽窗通过覆盖，也不能沿用本报告最初的“尚无确认缺陷”。
- B 修复 `ScheduleFormDialog.tsx`：重建入口在窄窗将底部改为自动高度、纵向排列，并允许配置按钮换行；`ScheduleChips.tsx` 给截断文字补 title。普通调度布局保持原条件。
- 首轮修复后矩阵：B `.codex-audit/rebuild-ui-final/legacy-olume-import-sfm6Kh/summary.json`，北京时间 15:11:09–15:11:53；Chromium 148.0.7778.96；五语 zh-CN / zh-TW / en / ja / ko × light / dark × 900×900 / 390×1000，**20/20 通过，0 errors、0 warnings**。当时 HEAD 仍为 `6524a8364...` 且 dirty；之后新增提交防重断言，B 的 `rebuild-ui-submission/legacy-olume-import-lVVq75` 20/20 再次通过。最终源码一致性以 C 下述复验为准。
- C 已目视修复后中文浅色窄窗初态和英文深色窄窗已配置态：模型按钮、工作区与提交按钮分别可见，底部无覆盖；英文长说明区域可滚动。同时目视 C 最终复验的日文浅色宽窗配置和繁中深色窄窗回执；其余组合以自动断言为证据，不冒充逐屏目视或真实产品启动。
- 脚本使用真实编辑器和模型选择控件，普通 `.click()` 选中 Synthetic Model，没有 force 点击规避遮挡；验证未配置时禁用、fresh 显式选择、核对后可提交、通知修改清除核对、提交期间禁用及重复事件只发一次。提交载荷断言新模型、fresh、通知全关、无旧路径/绑定；随后核验真实路由 href 和撤销回执。
- `hostMissing` 仍有 fixture 未提供的外围 API 提示，页面声明未覆盖 Electron trust、原生选择和真实服务；不能因为 errors/warnings 为空，就说真实宿主全部验证。

## 当前独立验证

使用既有 Node 22.22.3 / pnpm 10.33.2，最多 2 workers。C 保存并核对验证时文件摘要与最终提交。夜间 02:21 的 30/30 与 02:20 的 4/4 为历史证据；白天因实现变化已定向复验，以下以最新结果为准。

在 B 的 `apps/desktop` 执行：

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
pnpm exec vitest run \
  src/renderer/components/settings/__tests__/LegacyOlumeScheduleDrafts.test.tsx \
  src/renderer/__tests__/schedulerModelPopoverOverlay.test.tsx \
  src/main/legacy-olume-import/__tests__/schedule-rebuild.db.test.ts \
  src/main/legacy-olume-import/__tests__/paused-creation.db.test.ts --maxWorkers=2
```

**31/31，4 文件通过**，15:16:16 开始，5.66 秒：旧设置组件 4、模型弹层 4、真实 controller/SQLite 重建 20、原子暂停创建 3。新增覆盖用户手动运行仍在加载配置时撤销保留任务。包括正常、重复、未知回执、磁盘重开、owner、越界输入、启用/编辑/执行/删除后的恢复与撤销、CAS 竞争；runner/通知为 spy，不是实际模型或 IM 验收。

C 的临时配置将 `@` 指向 B 的真实 renderer，使用 JSDOM、合成 IPC 和内存数据；重建子弹窗替换为最小提交/关闭按钮，**不据此声称完整编辑器已交互验收**。模型占位探针挂载真实 ModelEffortChip，仅隔离模型目录、外部选择器与刷新请求。

```sh
pnpm exec vitest run \
  --config .codex-audit/paused-schedules-ui-review/vitest.config.mts --maxWorkers=2
```

**4/4，2 文件通过**，15:16:33 开始，1.85 秒：

1. 合成 rebuild 返回失败，但列表已存 preparing；关闭编辑器后出现“恢复创建回执”，调用序列仅 list → rebuild → list，不自动再创建；重新挂载仍可见。
2. rebuild 等待期间 A→B→A，晚到 created 不显示，旧组件不能再次提交。
3. undo 返回 TARGET_CHANGED，保留 created 收据和正确查看链接，仅请求 list → undo，不隐式 resume/rebuild。
4. 存在历史模型偏好时，重建入口空模型显示明确的待选文字且不回填；普通编辑器仍按旧行为显示默认型号。

首轮跨工作树测试配置曾加载两份 React，导致 Invalid hook call；统一模块解析后复验通过，这是探针配置问题，不是产品缺陷。探索时的“关闭后缺恢复记录”假设没有在当前实现复现，B 已在编辑器关闭时重新加载列表，不列为开放缺陷。

临时证据：C 的 `.codex-audit/paused-schedules-ui-review/`，含夜间原始日志、`final-component-probes.log`、`final-candidate-tests.log`、`final-source-hashes.json` 及两份探针；正式结论与场景在本报告保留。未运行整仓 typecheck/build；B 专项类型检查与总控集中验收不能由这些单测替代。

## 最终 Chromium 与提交一致性

C 在自己的临时探针中复用 B 的真实 fixture、检查脚本和单页运行器，显式指定 `--engine chromium`，仅把证据写到自己的工作树；不修改 B 文件、不运行 Electron。除原 20 场景断言外，C 在每个场景的空编辑器阶段增加：按 ESC → 弹窗关闭 → `rebuildCalls === 0` → 重新打开 → 提交仍禁用且显示“选择新模型”。提交后额外校验 `agentKind === 'claude-code'`、`workspaceKind === 'dialogue'`、`executionMode === 'agent'`。

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
node .codex-audit/paused-schedules-ui-review/final-ui-review.mjs
```

- **20/20，0 errors、0 warnings**；15:23:13–15:24:00，46.065 秒；macOS arm64 / Chromium 148.0.7778.96；五语、双主题、900×900/390×1000。证据 `.codex-audit/paused-schedules-ui-review/chromium/c-final-review-1khsGg/summary.json`，清理状态确认浏览器退出和 scratch 删除。
- 运行时尚未生成 B 的提交，摘要如实记录旧 HEAD 和 dirty。B 提交后，C 核对 **6034 个 UI 输入文件全部未变**，运行前后 source/bundle digest 也完全一致，因此本次 UI 结果可对应最终候选 `a5cbff8629afac24888bcba771a05a8da404a97a`。源码摘要为 `3942967bdb9c6bd59730684c310d841c2d470df73f17580b42c2c0360d3ebcb5`。
- 31+4 测试完成后的 26 个候选源码/测试文件摘要中，25 个未变；仅 wrapper `LegacyScheduleRebuildDialog.tsx` 做了换行格式整理，该文件已由之后的完整 Chromium 复验覆盖。不存在未经复核的行为变化；未因仅生成 Git 提交而重复整仓测试。
- 关键组件来源为 `apps/desktop/src/renderer/components/settings/LegacyOlumeScheduleDrafts.tsx`、`LegacyScheduleRebuildDialog.tsx` 与 `apps/desktop/src/renderer/features/scheduler/components/ScheduleFormDialog.tsx`、`ScheduleChips.tsx`；Main 边界为 `apps/desktop/src/main/legacy-olume-import/schedule-rebuild.ts`、`controller.ts`。行为、采用方式和测试映射见前表与 B 实施报告。
- 按已读 code-simplifier 要求复核组件边界和本报告表述。本次 C 只新增报告与临时探针，没有产品代码重构；实际输入边界仍由 Main 白名单校验，不把 wrapper 的字段排除误写为完整安全白名单。

## 保留差异与未验证项

1. 本次 UI 范围完成，整合与公共版本由总控执行；B 专项类型检查见其实施报告，C 未重复整仓 typecheck/build。
2. 本次没有 Electron、原生目录选择、真实账户/凭据、真实模型/通知或旧用户文件验收；Windows/Linux 未实机运行。Chromium fixture 的外围 Host API 提示及真实宿主缺口保留。
3. 旧 daily/reuse 的跨日、上下文阈值和接管语义仍未等价实现；地区 DST、窗口、次数、一次性补跑继续阻止。新任务仍需用户到定时任务页自行启用，并检查旧版是否仍在调度。
4. 新配置默认新对话空间、通知全关，用户核对后提交；没有强制用户逐一点击所有默认选项。项目目录选择、真实通知设置和目标任务页的完整导航未在本轮 Chromium 中逐项实操；本轮验证真实编辑器、输入载荷、href 与对应路由/focus 源码，不能扩大成真实执行链验收。
