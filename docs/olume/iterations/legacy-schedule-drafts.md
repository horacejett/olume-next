# M02：旧定时任务迁移草稿

基线核验：2026-10-28。旧 OLume `26227bf615c7ec290e6e65731e0e91adb3d358db`；Cindy `6e12261af3121a1fc8f56a23481f3b99bb32787c`；本批起点 `6021a6f661a9aa5eb4687a3e19321d2def202106`。两份上游均为 Apache-2.0，保留仓库 LICENSE/NOTICE。本批复用目标调度器，不移植会回写旧文件的读取器。

仓库：[horacejett/OLume](https://github.com/horacejett/OLume)（该 commit 无 tag）与 [makecindy/cindy](https://github.com/makecindy/cindy)（`v0.1.115`）。`git diff 6e12261... HEAD` 核对目标 maker-scheduler、scheduler-host、schedule IPC、schema 和 mapper 无差异；本批也未修改这些生产模块。

## 实施前源码基线

| 行为 | 旧源码 | 目标源码 / 实施决定 |
|---|---|---|
| v4 索引、具名规则 | `packages/shared/src/types/automation.ts`、`main/lib/automation-manager.ts` | `legacy-olume-import` 独立只读解析；版本和身份不明拒绝导入 |
| 入口、状态、持久化 | `AutomationFormView` / `automation-atoms` → IPC → manager JSON | `maker-ipc/schedule.ts` → `Scheduler` → `scheduler-host/storage.ts` → `localDb/mapper.ts` / `schema.ts:schedules`；禁止绕过 scheduler 直接插表 |
| 暂停创建 | 旧 create 接受 active | 目标 `Scheduler.create` 固定 active 并加入 activeSchedules，无原子暂停创建；采用导入域原子草稿，绝不 create 后 pause |
| 日/周/月 | manager `computeNextRunAt` | `engine/cron.ts` / `monthlyClamp.ts`；月末 clamp 已一致；旧无 IANA 时区，必须用户显式选定 |
| DST | 旧 JS Date 本机时区、重复时刻取较早值 | 新 `fromWallClock` 重复时刻取较晚值；非固定时区保留 DST 复核原因，不声称等价 |
| 间隔 | 完成时刻 + interval；窗口内对齐窗口起点；可限制星期 | 目标 intervalMs 保留完成后间隔，启动/恢复重置；窗口/星期限制未实现，保留规则草稿 |
| 一次性 | 绝对 scheduledAt，过去未执行的补跑；执行一次停用 | 目标 recurring=false 以 cron 下次时刻计算，不能保证绝对时刻/补跑语义；不伪造 cron |
| 次数 / 完成 | maxRuns/runCount；失败也计数、skipped 不计；完成/最后失败区别 | 目标无等价总次数预算；原始数值保留，不转无限循环 |
| 复用与恢复 | `automation-scheduler.ts` daily 默认，日期或上下文 70% 换任务；reuse 可沿用最后任务 | 目标 persistentSession 不含 daily 策略，旧任务引用绝不接入；仅保留复用意图 |
| 执行与通知 | `automation-runtime.ts`、`automation-execution-profile.ts`、notification-service、retry-policy | `scheduler-host/runner.ts` / notifier / startup-lifecycle；不携带 sourceSession、目录、渠道、模型、权限、IM 或凭据，之后须独立配置 |
| 取消 / owner / 恢复 / 撤销 | 旧 scheduler 进程内并发、超时 abort | 复用导入域 owner、窗口 token、只读校验、文件锁、原子替换和 revision；不操作旧 scheduler |

本批不新增调度引擎、schema 或 migration。草稿不具有启用/runNow 能力，不进入自动化列表或 runner；正常调度器与已存在的用户自动化维持各自生命周期。旧规则在本地只作可见、可审查资料，提示词仅作文本展示，不作为可执行任务输入。

实施前已复现基线：旧纯函数 runtime / execution-profile / run-outcome 测试 15/15（Bun，172 ms）；目标 cron / monthlyClamp 60/60（Vitest，178 ms）。未启动旧应用或新 Electron。

## 实施状态与证据

| 行为 | OLUME 实现 / 测试 | 状态 |
|---|---|---|
| 具名预览和旧规则 | `main/legacy-olume-import/schedule-plan.ts` → `plan.ts` / `controller.ts` → `LegacyOlumeScheduleDrafts`；`schedules.test.ts` | `adapted-port`：v4、有效 ID/时间/提示词和有界整数规则；重复、损坏、旧版本拒绝。daily 默认行为正确识别为每日复用 |
| 显式时区 | `shared/legacyScheduleReview.ts`、空初值 IANA 输入；Main 再验证；Renderer BDD | `intentional-divergence`：没有静默采用机器时区。UTC / 固定 Etc 偏移已证明日周月规则可转换；地区时区可保存草稿，但不自动转换 |
| 月末与基本间隔 | 时间建议仅含 cronExpr 或 intervalMs，不是 CreateScheduleInput；真实 Scheduler + Drizzle DB 测试 | `adapted-port`：单纯日周月/无约束间隔有时间映射；月末 31 日→2 月 28 日由现有引擎验证。更正早期清点误报 `MONTH_END_CLAMP_DIFFERS`，保留类型常量兼容旧报告 |
| 无瞬间激活 | `schedule-drafts.ts`；`schedules.db.test.ts` 经真实 Scheduler.start/tick/runNow、磁盘 SQLite | `intentional-divergence`：导入域草稿，不创建调度表记录，不新增第二套调度器。即使调用目标引擎 runNow(草稿 ID) 也找不到任务 |
| 幂等、恢复、所有者 | owner + 旧 ID/createdAt 摘要；完整源文件摘要、写入前后验证、宿主跨进程锁、原子备份、revision；Main/Renderer BDD | `adapted-port`：重启、重复、写入后取消、A→B→A、迟到回执和 `.bak` 恢复。相同来源换时区不覆盖原稿；已保存源变化需人工保留原稿 |
| 查看 / 改名 / 撤销 | list/open/rename/undo-schedule，复用既有 Legacy IPC；真实组件测试 | `adapted-port`：提示词仅纯文本、不可执行。只撤销未修改草稿；改名或外部篡改/激活标记不自动覆盖。撤销 tombstone 不被重复导入复活 |
| 运行环境与通知 | 严格字段白名单、匿名导出 | `intentional-divergence`：不复制渠道、模型、凭据、旧 source/lastSessionId、工作目录、IM target、权限、SDK resume 或 Chat 历史运行绑定。失败重试/连续失败/上次执行状态不作为新运行状态迁移 |
| 复杂规则执行迁移 | 原规则及具体原因在草稿里可读 | `blocked`：窗口/星期限制、maxRuns/runCount 预算、每日/上下文阈值复用、绝对一次性及过去补跑、地区 DST 策略没有已验证的完整等价执行映射 |
| 转为可执行的新调度 | 本批没有启用/配置执行的按钮或 IPC | `not-started`：必须另行复用既有编辑器和调度服务，明确选择新模型/授权/工作目录/通知，并建立无瞬间激活的原子创建边界。不能把本批说成全部定时任务迁移完成 |

草稿存放在当前 owner 的 `legacy-olume-import/schedules/`，沿用 `atomicWriteFileSync/readAtomicFileSync`，通过既有宿主锁序列化，fsync 使用跨平台 `r+`。单份原子记录包含原规则、选定时区、兼容性、来源摘要和编辑状态；不引入事务外的调度表写入。写入中断保持 `interrupted`，重扫后重试；其他已完成草稿不回滚。撤销保留 tombstone，源副本字节/mtime 不变。

地区时区保守保留复核原因，并不声称所有地区目前都实行 DST。已直接运行旧 `computeNextRunAt`：`TZ=America/New_York`、2026-11-01 01:30 得 `05:30Z`；目标 `fromWallClock` 得 `06:30Z`；2026-03-08 02:30 两者均得 `07:30Z`。因此不能只验证春季跳时就判定全年等价。一次性时间保留绝对毫秒，不因输入时区重新解释，过期也不补跑。

## 验证命令与结果

- BDD RED：新增生产 controller 场景先因 `preview.schedules` 不存在失败，再实现闭环。
- `bun test apps/electron/src/main/lib/automation-manager.test.ts`（旧源码只读运行）：**27/27**，68 ms；覆盖真实 computeNextRunAt、月末、窗口锚点、过去 once、次数重置、旧版本归一化。另有上述 runtime/execution-profile/run-outcome **15/15**，未触发源索引读取或写回。
- `pnpm --filter @cindy/maker-scheduler exec vitest run src/__tests__/cron.test.ts src/__tests__/monthlyClamp.test.ts --maxWorkers=2 --minWorkers=1`：**60/60**。
- `pnpm --dir apps/desktop exec vitest run src/main/legacy-olume-import/__tests__ src/renderer/components/settings/__tests__/LegacyOlumeScheduleDrafts.test.tsx src/renderer/components/settings/__tests__/LegacyOlumeProviderDrafts.test.tsx --maxWorkers=2`：**85/85**，7.48 秒。包含原有 Chat、Provider、预检、执行拒绝回归；本批新增 11 个主流程、1 个真实调度/SQLite、3 个组件测试。
- 可读性复核后定向复跑上述新增三文件：**15/15**，4.07 秒；与 85 项有重叠，不相加。
- DB 场景先让正常合成任务通过真实调度器触发，证明虚拟时钟有效；清除控制项后导入，跨月 tick、runNow 拒绝、停止/磁盘重开和 owner A→B→A，调度表/运行记录为空、runner 和通知 spy 调用均为 **0**。外部 Agent/通知边界为 spy，不声称运行真实模型、IM 或 DesktopNotifier。
- `pnpm exec tsc -p .codex-audit/legacy-tsconfig.json --pretty false`：相关 Main、Shared、Renderer、测试与 fixture **通过**；全 Desktop tsc 留给统筹集成。
- `pnpm check:i18n`：五语言 **13440 keys 一致**，存量 1369 警告不变；`pnpm check:i18n-glossary` 无新增违规，18 条存量待裁决提示。
- `pnpm ui:check --changed=6021a6f66 --case legacy-schedule-flow,legacy-schedule-narrow --theme all --locale all --engine chromium`：首轮完成 **20/20**，15.0 秒。真实设置组件、输入/选择/保存/查看/撤销，五语言 × 明暗 × 900/390 px；已目检 overview、中文窄窗草稿及英文深色规则。最终增加地区时区复核步骤的结果见收尾。

## 集成、分歧与验收缺口

已读数据库/migration、凭据与本地存储、任务命名、远程与移动适配规则。入口仍是本机原生副本选择；不读 SSH 远端工作目录，不增加 device-link 白名单，手机和远程控制端不提供旧数据迁移入口（`intentional-divergence`，延续本地数据授权边界）。UI 只传 token/key/IANA；文件路径由 Main 保存。

本批无需 bootstrap/preload/vite-env/SettingsView 改动，复用现有强类型 Legacy IPC，所以无需 integration.patch。没有新增依赖、历史 schema/migration、scheduler 修改、gateway-binding/model-access 或根版本/AGENTS/README/CHANGELOG 变更；这些集成状态由统筹维护。只做本地 DCO 提交，不 push。

macOS 已运行合成文件/SQLite 测试与 Chromium 实际组件；未启动 Electron、未导入真实用户数据、未读取系统凭据、未调用模型/IM、未停止旧任务或变更任何生产服务。Windows/Linux 仅静态核对 path API、摘要锁 ID、既有原子替换/备份、fsync r+，没有新增 Shell、进程、平台资源和打包路径；未实机验收。旧仓库仅原有用户未跟踪目录，未修改。

回退：回退本批代码不会删除草稿或原副本；不需要数据库回滚、停止任务或撤销通知。可执行配置阶段仍未实施。本批交付为**具名预演与暂停迁移草稿完成，执行迁移部分完成**；保留上述 blocked/not-started 项。

## 收尾（2026-10-28）

- 最终 UI（包含显式地区时区及 DST 复核步骤）：上述同命令，**20/20**，16.3 秒。证据位于 `.codex-audit/schedule-ui-reviewed/changed-NJ1I7N/`；已目检中文 390 px 深色 DST 状态，最终文案与保存/查看/撤销均通过。初版和最终 UI 是重复验收，不累计为 40 个独立场景。
- 最终相关类型检查通过；五语言术语检查仍无新增违规。`git diff --check` 通过。
- `code-simplifier` 复核仅限本批：规则展示拆为独立组件函数，时区评估为 Main/Renderer 共用纯函数，草稿摘要不耦合 Provider 解析器；复用宿主锁和原子文件工具，不抽象第二套通用迁移框架，不改现有调度服务。
- 没有编辑共享 bootstrap/preload/vite-env/SettingsView；没有待应用的 integration.patch。完整 Desktop typecheck、根版本和状态台账由统筹整合。

## 定向审阅与修复（2026-10-28）

审阅固定提交 `e576c6ae775315eb2e2d347faee558c7c5c904a4`，不混入 B 后续 Agent 历史分支；修复分支 `codex/schedule-draft-review` 从统筹集成基线 `d4d165d46cadb108c422388bac09ea1fed0634da` 建立。仅调整调度候选摘要、规则展示、专用 i18n key 和对应回归，不改导入共享入口、scheduler、存储或迁移结构。旧 OLume 与 Cindy 来源 commit、Apache-2.0 许可及上述映射继续有效。

确认并修复两项问题：

1. `schedule-plan.ts:prepareSchedules` 原本对每个有效候选都计算一次完整 `automations.json` SHA-256。1000 条纯合成任务的源文件为 2,188,809 字节，重复哈希共 2,188,809,000 字节，本机纯解析耗时约 687 ms；源体积与条数同时增加会放大 Main 同步工作量，单项导入重新预演时也会再次发生。现将完整源摘要提到循环外计算一次，每项身份摘要保持独立，源变化检查的输入和比较不变。实施状态 `adapted-port`。
2. `LegacyOlumeScheduleDrafts` 原本对所有 interval 都显示“从执行完成后计时”，与旧源码的窗口锚点规则不符。固定旧 commit 的 `computeNextRunAt` 最小复现：UTC、窗口 09:00–18:00、间隔 30 分钟、09:35 完成，实际下次为 10:00，而完成后计时会得到 10:05。现用 `schedules.kinds.intervalWindow` 区分窗口锚点与普通完成后间隔，五语言同步；窗口仍保留 `window` 复核原因且没有时间转换建议。实施状态 `adapted-port`。

审阅同时核对了已有 SQLite/虚拟时钟测试源码和最终日志，未重复运行整套测试。草稿未调用 scheduler.create、未写 schedules/schedule_runs；owner、源只读、revision/edited 与撤销 tombstone 边界保持。纯函数交叉复现覆盖 UTC、Etc/GMT-8、Etc/GMT+5 的日/周/月规则共 9 种组合，结果与旧源码一致；纽约秋季重复 01:30 的旧 05:30Z / 新 06:30Z 差异再现，地区时区仍无 timing 建议。窗口、预算、默认 daily 会话和 once 不降格。以上证据不扩大为真实模型、通知或系统启动验收。

另澄清前表的“启动/恢复重置”：目标 `nextIntervalFire` 在重启时保留尚未到期的 `lastFinishedAt/createdAt + intervalMs`，已过期才从现在重新倒计时；显式 resume 从现在重算。本批没有迁移旧 nextRunAt 或加入可执行转换，因此该澄清不改变草稿范围。

新增回归先红：完整源摘要实际调用 **100 次而非 1 次**，两个 interval 都显示完成后计时，合计 **2 失败 / 14 通过**。修复后以下两文件 **16/16 通过**（1.16 秒）；哈希测试计量实际原生 SHA-256 输入，不设机器耗时阈值，组件测试验证两种文案选择及窗口仍需复核。

```sh
pnpm --filter desktop exec vitest run src/main/legacy-olume-import/__tests__/schedules.test.ts src/renderer/components/settings/__tests__/LegacyOlumeScheduleDrafts.test.tsx --maxWorkers=2 --reporter=dot
pnpm exec tsc -p .codex-audit/schedule-review/tsconfig.json --pretty false
pnpm --filter desktop exec eslint src/main/legacy-olume-import/schedule-plan.ts src/main/legacy-olume-import/__tests__/schedules.test.ts src/renderer/components/settings/LegacyOlumeScheduleDrafts.tsx src/renderer/components/settings/__tests__/LegacyOlumeScheduleDrafts.test.tsx
pnpm check:i18n
pnpm check:i18n-glossary
git diff --check
```

相关类型检查通过：临时配置继承 Desktop tsconfig，限定上述四个 TS/TSX 文件及其依赖，并加载 `renderer/vite-env.d.ts`、`apps/desktop/env.d.ts`。ESLint 与差异检查通过；五语言 **13443 keys 一致**，存量 1369 警告和术语表 18 条待裁决提示不变。code-simplifier 复核保持为一个源摘要局部变量和一个展示分支，没有新增框架或扩大接口。复现脚本、固定提交导出的纯函数及日志保留在修复工作树 `.codex-audit/schedule-review/`；关键结果以上述正文为准。

未编辑 B 工作树，未启动 Electron/真实调度、读取用户数据或外网，未新增依赖；这轮不重复截图或完整 Desktop typecheck，后者继续由统筹集中执行。可撤销本轮代码提交回退，无数据格式变化；原有 blocked/not-started 项保持，不将暂停草稿写成执行迁移完成。
