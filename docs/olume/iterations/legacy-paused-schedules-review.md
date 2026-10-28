# 正式暂停调度重建：后端独立审查

核验日期：2026-10-28，Asia/Shanghai。审查分支 `codex/paused-schedules-review`，基线 `a609187d95d7ef6c23faea16b3450527ddb5cac4`。本轮仅收尾既有专项；不修改 B 的工作树，不合入 ASR 候选或新增功能。公共状态、版本和 CHANGELOG 由总控整合。

## 审查状态与锁定范围

**最终审查锁定 `a5cbff8629afac24888bcba771a05a8da404a97a`，未发现需要修复的后端缺陷。** B 分支 `codex/legacy-paused-schedules` 基于 `6524a8364d5b4a04ed4dbe248fdfc539082a396f`；复验前后 HEAD 一致，工作树干净。236 项定向检查通过，结论限于下列源码与合成行为，不构成完整产品实机验收。

白天接续依据主仓 `docs/olume/NIGHT-REVIEW-2026-10-28.md`。夜间 UI 矩阵曾有 8 项失败；锁定提交的 `docs/olume/iterations/legacy-paused-schedules.md` 已记录模型选择按钮遮挡修复及最终 20 场景通过。本审查只核对真实入口源码与其报告，没有自行重跑 UI 矩阵。

旧 OLume 对照固定 `26227bf615c7ec290e6e65731e0e91adb3d358db`，Cindy 底座固定 `v0.1.115 / 6e12261af3121a1fc8f56a23481f3b99bb32787c`，来源与 Apache-2.0 记录沿用 [调度迁移基线](legacy-schedule-drafts.md)。本次没有重新运行上游或重新移植运行代码；审查对象是 B 在既有 Scheduler 上的增量。此前语义差异不能由暂停创建测试自动关闭。

## 入口与行为映射

以下路径均为新版仓库相对路径；函数名用于定位最终提交中的实际实现。

| 审查行为 | 实际路径 | 结果与实施状态 |
| --- | --- | --- |
| 用户配置与时间规则重建 | `LegacyOlumeScheduleDrafts.tsx` → `LegacyScheduleRebuildDialog.tsx` → `ScheduleFormDialog.tsx` → `LegacyImportController.handle` | `intentional-divergence`：只重用允许的时间规则，用户重新选择模型、执行策略等配置；不继承旧凭据、渠道、目录或会话 |
| 主进程重新校验 | `main/legacy-olume-import/controller.ts:request`、`schedule-rebuild.ts:checkedInput`、`shared/legacyScheduleReview.ts:reviewLegacyScheduleRebuild` | 输入白名单与 `reviewed: true`；时间规则从持久草稿重新计算，拒绝 Renderer 另传 active、绑定会话、脚本或不同 cron |
| 原子暂停创建 | `packages/maker-scheduler/src/engine/scheduler.ts:Scheduler.create` → `main/scheduler-host/storage.ts:insert` → `main/localDb/mapper.ts:scheduleCreateToRow` | `adapted-port`：首次 INSERT 就是 paused，`nextFireAt` 为空；只把 active 插入活动 Map，不存在先创建活动任务再暂停的窗口 |
| 重启与时钟推进 | `Scheduler.start/tick`、`DrizzleScheduleStorage.listActive/claimDueFire` | 重启和跨月/跨年虚拟时钟不调用 runner；不产生运行记录或通知；普通人工 resume 的正向控制能够执行 |
| 账号与锁 | `main/legacy-olume-import/ipc.ts:capture`、`main/localDb/sessionRouteLock.ts`、`maker-ipc/sendToSessionLock.ts`、`device-link/crossProcessLock.ts` | owner scope、boundary pending、DbClient epoch、工作区根目录围栏；生产进程内路由锁和文件锁均参与，拿不到锁返回 BUSY |
| 等待 Scheduler 就绪 | `ipc.ts` 的 `schedules` 宿主 → `maker-ipc/schedule.ts:awaitReadyWithTimeout` → controller 重查 scope，并核对 Scheduler 为当前初始化实例 | 等待期间切换账号时旧请求失效；A→B→A 也由 clientEpoch 拒绝，不能只凭相同 owner 字符串放行 |
| SQLite 提交与文件回执 | `schedule-rebuild.ts:rebuildSchedule/recover`、`schedule-drafts.ts:saveScheduleDraft/readScheduleDraft` | 创建前写 expected 快照及 preparing；固定 ID 和 SQL 唯一键防重复；已有 journal 时只核对原行，不再 INSERT |
| 撤销 | `changeRebuiltSchedule` → `Scheduler.deletePausedUnchanged` → `DrizzleScheduleStorage.deletePausedUnchanged` | 引擎先拒绝正在加载或运行的请求，再以单条 SQL 对比持久化配置快照并要求没有任何运行记录；成功后写 undone；SQL 已删而墓碑写盘失败时可重试封存 |
| 人工改动保护 | 相同的恢复比较与 DELETE CAS | 用户编辑/启用/运行后拒绝覆盖、撤销；已删除的正式行不自动复活，撤销仅封存迁移记录 |

`Scheduler.create` 的内部 options 没有成为通用 Renderer/MCP 创建参数；现有 IPC 和运行队列继续复用。源码核对了 bootstrap 的 Scheduler readiness 重置、动态 DbClient 获取和后台 runner 入口。新路径不创建会话、不调用模型、不读取旧密钥，也不自动启用旧任务或停止旧版调度。

## 独立运行结果

执行环境为 macOS、本地 Node 22.22.3 / pnpm 10.33.2 / Vitest 3.2.7。磁盘 SQLite 使用 `better-sqlite3` 与生产 `DrizzleScheduleStorage`；异步代理补充用例使用生产 `createDbClient({ useInlineWorker: true })` 的内存 SQLite 和 worker RPC 协议链；临时库和源副本由 `os.tmpdir()` + `mkdtemp` 创建并清理，runner/通知均为合成替身。不是 Electron 或真实用户 profile 验收。

审查配置与日志放审查工作树 `.codex-audit/paused-schedules-review/`，Vite cache 也在此目录；B 的源码只读。配置指定 B 为测试根目录、B 的 `@cindy/maker-scheduler` 源码和 Electron 测试 stub，最多 2 个 worker。最初一次因 Vite 跨工作树 fs allowlist 未配置而收集失败，未执行测试；补上两个工作树的只读访问范围后下列运行通过。

在审查工作树运行：

```bash
export PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH
pnpm exec vitest run --config .codex-audit/paused-schedules-review/vitest.config.mts paused-creation.db.test.ts schedule-rebuild.db.test.ts
pnpm exec vitest run --config .codex-audit/paused-schedules-review/vitest.config.mts packages/maker-scheduler/src/__tests__/scheduler.test.ts apps/desktop/src/main/scheduler-host/__tests__/storage.db.test.ts
pnpm exec vitest run --config .codex-audit/paused-schedules-review/vitest.config.mts adversarial.test.ts
```

| 范围 | 结果 | 已观察行为 |
| --- | --- | --- |
| B 的 `paused-creation.db.test.ts` + `schedule-rebuild.db.test.ts` | 22/22，4.23 s | 首次 SQL INSERT 触发器、跨月重启、原请求重复、SQL 回执丢失、SQL 失败不猜测重建、DELETE 回执丢失、编辑/启用/运行/删除、CAS 并发启用、owner、DST/输入校验 |
| 既有 Scheduler 与 SQLite 存储回归 | 204/204，3.49 s（161 + 43） | 普通调度创建/执行等原行为与生产存储回归 |
| 独立补充的锁/文件故障/owner/CAS/异步代理检查 | 9/9，4.89 s（用例体 482 ms） | 下表逐项说明；未重复计入前两组 |

独立探针不是拷贝业务实现。controller、Scheduler、SQL、原子文件写入、路由锁和文件锁直接调用 B 源码；仅 `ipc.ts:capture` 因整个 Electron adapter 无法在纯 Node 中直接初始化，通过 TypeScript AST 提取真实函数并转译，注入合成 app/session/DbClient 依赖执行。因而这部分证明 capture 的围栏及锁行为，不证明 Electron IPC 注册、可信窗口校验或完整登录切换过程。

| 独立探针的最小输入/故障 | 断言 |
| --- | --- |
| 先持有相同草稿 `.lock`，调用真实 controller 重建，再释放锁重试两次 | 持锁时 BUSY、零正式行；释放后仅一行，时钟推进零执行 |
| 在最终 `created` 回执临时文件 rename 时注入 EIO，重开真实 SQLite 并恢复 | preparing 仍可读取；只确认原暂停行，无第二次创建或执行 |
| DELETE 成功后，在 `undone` 墓碑 rename 时注入 EIO，重开库后再次撤销 | 正式行保持不存在，墓碑完成；旧创建请求被拒绝，不复活 |
| 执行真实 capture，模拟 clientEpoch A→B→A，以及 pending boundary | 旧 scope 抛 OWNER_CHANGED，pending 时不能捕获新 scope |
| controller 等 Scheduler 就绪期间 A→B→A | 返回 OWNER_CHANGED，两账号数据库零创建 |
| 另一真实 SQLite 连接在 CAS DELETE 前插入 running 记录，保留 schedule 原快照 | 撤销返回 TARGET_CHANGED；原任务和运行记录保留；未调用真实 runner |
| 两个重建请求同时进入生产路由锁及文件锁 | 两个回复一致，只有一条暂停记录 |
| 先持有生产路由锁，旧 scope 排队，账号代次变化后释放 | 取得锁后拒绝业务回调，零正式写入 |
| 经生产 DbClient 异步代理执行包含 NOT EXISTS 的 DELETE RETURNING | 快照不符返回 false，匹配返回 true 且行已删除，有 run 时返回 false 并保留行；不是仅验证同步 Drizzle 的返回值 |

这些探针只补现有覆盖缺口。文件错误是故障注入，数据库重开是连接关闭/重新打开；没有通过杀死产品进程或系统断电进行验证。

## 取舍与保留限制

- 旧 daily/reuse 不是新版 fresh/persistent 的等价映射；当前明确重建新配置。地区 DST、窗口、次数、一次性补跑等不支持项仍阻断，不能称为旧调度完整迁移。
- preparing 已保存但 SQL 没有行时，重试不自动 INSERT；因为缺行也可能表示用户已经删除。用户可显式撤销该记录，此安全取舍会限制同一草稿直接重新创建。
- 撤销依据当前持久快照和运行记录，不是完整历史审计账本；不宣称能识别外部程序直接改库后又完全还原所有字段/时间戳的历史。
- 本审查没有启动 Electron、调用真实模型/ASR/IM/桌面通知、读取真实旧数据；未重做 B/C 的 Chromium 交互或五语矩阵。B 的锁定报告记录完整桌面 `pnpm --dir apps/desktop run typecheck` 与 Scheduler `pnpm --filter @cindy/maker-scheduler run build` 通过；本审查未重复大类型检查，总控仍需按整合后的影响面验收。
- Windows/Linux 仅核对增量路径：使用平台 `path` 与已有锁/原子写入工具，无新 Shell、进程终止、图标或打包载荷修改；没有在这两个平台运行 SQLite/文件锁或安装包。跨进程锁当前以同进程两个调用竞争实际文件锁验证，未启动第二个产品进程。
- 整机崩溃、断电、跨文件/SQLite 的持久化落盘顺序未实机验证；本报告的恢复结论限于明确列出的异常、回执丢失和数据库重开场景。

按 code-simplifier 检查了新增边界：复用既有 Scheduler、锁和 mapper，checkedInput / rebuild / recover / undo 职责可分辨；owner 检查与 CAS 保留，不为减少行数合并异常分支。本轮只读审查，没有重构 B 代码。

## 最终提交复验

在 `a5cbff8629afac24888bcba771a05a8da404a97a` 上重新运行：

```bash
pnpm exec vitest run --config .codex-audit/paused-schedules-review/vitest.config.mts
```

**5 文件，236/236，通过，6.42 s。** 分别为 Scheduler 161、存储 43、暂停创建 3、正式重建 20、独立探针 9。最终重建测试比夜间预审增加一项“人工 runNow 尚在加载配置时禁止撤销”，已在此轮通过；不要将不同轮次数相加。八个关键后端文件与白天预审保存的 SHA256 一致；另核对最终提交的 UI、shared、包版本和报告增量，未改 B 文件。

审查报告仅改文档，`pnpm check:dev-docs` 10/10 与 `git diff --check` 通过；无需为文档重跑无关包 typecheck。报告独立 DCO 提交并同步审查分支，版本/CHANGELOG/状态整合由总控负责。真实 Electron、产品账号切换、模型/通知、Windows/Linux 实机和断电恢复仍保持上节的未验证状态。
