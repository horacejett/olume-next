# M02：旧调度草稿与原子暂停创建

核验日期：2026-10-28（Asia/Shanghai）。目标工作起点 `6524a8364d5b4a04ed4dbe248fdfc539082a396f`，分支 `codex/legacy-paused-schedules`。旧 OLume 固定为 `26227bf615c7ec290e6e65731e0e91adb3d358db`（无 tag），底座 Cindy 为 `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`；均 Apache-2.0，保留 LICENSE/NOTICE。此前调度预演证据见 [legacy-schedule-drafts.md](legacy-schedule-drafts.md)，本轮不把已有 timing 建议当成完整执行语义等价。

## 实施前完整链路与范围发现

| 行为 | 来源源码 | 目标源码与核对结果 |
| --- | --- | --- |
| 旧入口与规则 | AutomationFormView → automation-atoms → preload/IPC → automation-manager.ts，v4 JSON | LegacyOlumeScheduleDrafts → Legacy IPC/controller → schedule-drafts.ts；副本、owner、revision 与原子草稿保持，新入口由 schedule-rebuild.ts 编排正式暂停创建 |
| 日周月、月末 | automation-manager.ts:computeNextRunAt | maker-scheduler engine/cron.ts、monthlyClamp.ts；UTC/固定 Etc 偏移可保持时间规则，地区 DST 取重叠时间策略不同 |
| 运行上下文 | automation-scheduler.ts:267–355、automation-runtime.ts:isAutomationSessionCompatible | scheduler-host/runner.ts:持续会话首次绑定、失效后重新绑定；不读旧渠道、目录、凭据或 lastSessionId |
| 会话语义缺口 | daily 跨日/70% 阈值换任务；reuse 也遇 automationGraduated、渠道/工作区/模型变化而重建 | persistentSession 无完整的旧“用户接管后停止复用”与兼容性重建策略；旧 v4 只有 daily/reuse 两种，严格等价转换目前没有成功候选 |
| 正式创建与存储 | 旧 create 可接受 active | maker-ipc/schedule.ts → Scheduler.create → DrizzleScheduleStorage.insert → scheduleCreateToRow → schedules；基线 create 固定 active 并加入 activeSchedules；本批扩展宿主专用初始暂停选项，禁止 create 后 pause |
| 启动与恢复 | 旧过期 nextRunAt 顺延 | Scheduler.start/listActive、tick/claimDueFire 只执行 active；paused 创建应令 status 在 INSERT 时就是 paused、nextFireAt 为空、从未加入活动 Map |
| 编辑器与人工启用 | 旧运行配置不可直接带入 | ScheduleFormDialog/useScheduleForm/ModelEffortChip/ProjectChip；SchedulerPage 后续已有 resume/edit/delete；新配置必须显式选择和核对 |
| 取消、owner 与通知 | 旧 abort、失败策略、通知来源 | 复用 ImportScope 的 owner epoch/跨进程锁及现有 Scheduler；长 await 两侧重查，禁止在恢复或重试时 dispatch；runner/通知由合成 spy 验证 |
| 多存储恢复 | 草稿为原子文件、正式任务为 SQLite | 需创建前保存精确快照；提交回执丢失时核对既有行，不能盲目再创建；已改动/启用/删除目标不能自动覆盖或复活 |

### 本批产品语义（总控依据持续授权作出的可回退收敛）

2026-10-28 02:02，总控依据维护者持续迭代授权选定“仅复用已验证时间规则，显式重建新任务”。这是总控的实施判断，不是维护者逐项批准。旧 daily/reuse 策略不迁移；入口和提交前必须清楚说明，并由用户明确选择新版执行器/模型、工作区、通知与 fresh/persistent 策略。实施状态为 `intentional-divergence`，后续精确策略对齐仍保留；地区 DST、窗口、次数、一次性补跑继续阻止。

## 当前状态

| 行为 | 状态 | 验收要求 |
| --- | --- | --- |
| 调度器原子暂停创建扩展 | adapted-port（已实现，测试通过） | 正式 INSERT 为 paused，内存/tick/重启无执行，普通 create 不变 |
| 来源草稿 → 正式暂停任务入口 | intentional-divergence（已实现、定向验收通过） | 显式重建，复用真实编辑器并在 Main 复核；20 场景 Chromium 验收 |
| 故障恢复、幂等与撤销边界 | adapted-port（已实现、定向验收通过） | 真实 SQLite、虚拟时钟、owner 变化、故障注入、零 runner/通知 |
| DST、窗口、次数、一次性补跑 | blocked | 不静默转为普通无限循环或普通 cron |
| 实机、跨平台、真实旧用户任务 | not-started | 本轮仅 macOS 合成 SQLite/Chromium；不启动 Electron、模型或通知 |

根/桌面公共版本、CHANGELOG、状态台账由总控维护；本批受影响的 `@cindy/maker-scheduler` 递增至 0.0.1。既有 Legacy IPC API 足够，无新增 bootstrap/preload/聚合声明注册，**不需要 integration.patch**。本轮无新增依赖、历史 migration 改写或第二套 scheduler。


## 前置验证证据

- 旧固定源 `bun test apps/electron/src/main/lib/automation-manager.test.ts`：27/27，通过，190 ms。
- `pnpm --filter @cindy/maker-scheduler exec vitest run src/__tests__/cron.test.ts src/__tests__/monthlyClamp.test.ts --maxWorkers=2 --minWorkers=1`：60/60，通过，208 ms。
- `pnpm --filter @cindy/maker-scheduler exec vitest run src/__tests__/scheduler.test.ts --maxWorkers=2 --minWorkers=1`：161/161，通过，3.56 s（原子暂停的 4 个新增 BDD 先 RED，再 GREEN）。
- `pnpm --dir apps/desktop exec vitest run src/main/legacy-olume-import/__tests__/paused-creation.db.test.ts --maxWorkers=2`：3/3，通过，3.93 s。真实磁盘 SQLite、首次 INSERT 触发器、重启与虚拟时钟、回执丢失和 owner A→B→A；runner/通知为零；人工恢复的正向控制可以执行。
- 上述为夜间前置验证；后续修改对应的最终检查见下表，不把较早通过替代最终结果。

## 实现与恢复合同

| 行为 | 实际文件/函数 | 实施状态与边界 |
| --- | --- | --- |
| 时间兼容性 | `shared/legacyScheduleReview.ts:reviewLegacyScheduleRebuild`、`schedule-rebuild.ts:checkedInput` | adapted-port：UTC/固定 Etc 偏移日周月与无窗口/次数的间隔规则；Main 从保存的草稿重算，拒绝 Renderer 改时间/时区、active、旧绑定或脚本。每日会话警告只在显式重建时间规则的判断中排除，原草稿警告保留 |
| 新配置 | `LegacyScheduleRebuildDialog.tsx` → `ScheduleFormDialog.tsx` / `ScheduleChips.tsx` | intentional-divergence：旧策略不迁移。模型无默认回填、fresh/persistent 无预选，工作区与通知从新版重新配置并明确核对；改配置清除核对，提交期间锁定，双击只提交一次。时间用自然语言展示并锁定 |
| 首次暂停写入 | `Scheduler.create(input, options)`、`ScheduleCreationOptions` | adapted-port：宿主独立参数指定 paused、稳定 ID、beforeInsert、owner 断言；不会短暂 active，没有 nextFireAt，没有活动 Map 条目；普通 create 行为保持 |
| 预提交记录/恢复 | `schedule-drafts.ts`、`schedule-rebuild.ts:rebuildSchedule/recover` | adapted-port：在 SQL 前 fsync 原子快照；固定 ID + SQL UNIQUE；回执丢失或重复请求只核对同一行的 mapper 标准化完整快照与运行记录，不再 INSERT |
| 撤销 | `changeRebuiltSchedule` → `Scheduler.deletePausedUnchanged` → `DrizzleScheduleStorage.deletePausedUnchanged` | adapted-port：引擎拒绝正在加载/运行的人工请求；单条 DELETE 比较完整快照并要求无任何 run。编辑/启用/运行/并发修改拒绝删除，已删除行只封存回执，不自动复活 |
| 真正可达 | `LegacyOlumeScheduleDrafts.tsx`、原生 Legacy IPC、`maker-ipc/schedule.ts:awaitReadyWithTimeout`、`getSchedulerIfInitialized` | adapted-port：既有设置导入入口打开真实编辑器，提交至真实 Scheduler；回执链接 `/cc-agent/scheduled?focus=…`，启用仍由用户在既有定时任务页面操作 |

**保留差异与回退**：本功能是显式重建新任务，不能称为旧调度完整等价迁移。旧 daily 跨日/70% 阈值换会话、reuse 的接管/兼容性重建仍未移植；地区 DST、窗口、次数、一次性补跑保持 blocked。旧任务及文件始终不变，用户启用前须检查重复调度。新任务若仍暂停且未变/未运行，可撤销；已接管任务通过原任务页管理。

**未知提交结果**：如果 preparing 已落盘而 SQL 行不存在，无法证明是 INSERT 失败还是用户事后删除，因此重试不再 INSERT。用户可显式撤销并封存记录；同一草稿不会自动再建，需通过普通新建入口另建任务。撤销以当前持久快照与运行记录为依据，不声称能识别外部程序改库后又完全还原全部字段/时间戳的历史。

## 最终验证（2026-10-28 收尾）

使用既有 Node 22.22.3 / pnpm 10.33.2，最多 2 workers。均为合成数据，实际业务入口和 SQLite 为生产实现，runner/通知为 spy；人工 resume/runNow 用例是可执行的正向控制，不是迁移自动执行。

| 命令 | 结果 |
| --- | --- |
| `pnpm --dir apps/desktop run typecheck` | 完整桌面类型检查通过（最终提交前快照，日志 `rebuild-final-desktop-types.log`） |
| `pnpm --filter @cindy/maker-scheduler run build` | `tsc --noEmit` 通过 |
| `pnpm --filter @cindy/maker-scheduler exec vitest run src/__tests__/scheduler.test.ts src/__tests__/attemptLifecycle.test.ts src/__tests__/cron.test.ts src/__tests__/monthlyClamp.test.ts --maxWorkers=2` | 223/223，4 文件，3.47 s |
| `pnpm --dir apps/desktop exec vitest run src/main/legacy-olume-import/__tests__ src/renderer/components/settings/__tests__/LegacyOlumeScheduleDrafts.test.tsx src/renderer/features/scheduler/lib/__tests__/scheduleFormLogic.test.ts src/renderer/features/scheduler/hooks/__tests__/useScheduleForm.validate.test.tsx --maxWorkers=2` | 232/232，13 文件，8.75 s；含重建 20 项、原子暂停 3 项 |
| `pnpm ui:check --page legacy-olume-import --case legacy-schedule-rebuild,legacy-schedule-rebuild-narrow --theme all --locale all --engine chromium` | 20/20，0 errors、0 warnings，44.6 s；五语、双主题、900×900/390×1000。最终文案调整后重验，包含显式模型/会话策略、配置变更清除核对、等待时禁用及重复提交拦截、真实路由与撤销回执 |
| `git diff --check` | 通过 |

夜间 `.codex-audit/rebuild-ui-matrix/legacy-olume-import-SmAuz0` 的 **12/20、8 个失败**保留为历史事实：窄窗固定 52px 单行底栏的提交按钮遮挡模型选择按钮，普通点击报 `intercepts pointer events`。修复为窄窗自动高度、纵向布局与配置换行，不使用 force 点击或弱化断言；模型文字截断带 title。旧失败不是缺失 Host API 导致。最终证据 `.codex-audit/rebuild-ui-final-text/legacy-olume-import-5dlLlN/summary.json`（源码摘要 `3942967bdb9c6bd59730684c310d841c2d470df73f17580b42c2c0360d3ebcb5`）；已查看总览及中/英文宽窄截图，其他语言由同一自动矩阵验证。

按 code-simplifier 复核并简化：复用已有 mapper、草稿原子写入、锁、调度器和编辑器；输入投影移除不允许的脚本/绑定字段，Main 独立白名单验证；controller 共用收口，恢复/撤销保持独立清晰分支。没有为了减少代码删除 owner 或 SQL CAS 检查。

## 未验证范围与平台核对

- 未启动 Electron、未读取真实旧用户数据、未调用真实模型/IM/通知、未安装或发布。原生选择器、真实账户切换、通知到达、系统断电与整机崩溃不在合成验证结论内。
- macOS 上真实磁盘 SQLite、文件快照、时钟和 Chromium 已运行；Windows/Linux 仅静态核对增量使用平台 `path.isAbsolute`、既有原子文件/锁实现，没有新增 Shell、进程终止、图标或打包资源。未在这些平台实跑 SQLite、文件锁或安装包。
- C/D 独立审查报告由对应工作树交付，最终锁定提交后由总控整合；本报告不冒充他们的最终放行或公共版本发布。
