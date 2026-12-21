# 独立 Host 的排他写入与启动恢复

2026-12-21 在 macOS arm64 验收。**隔离专项通过，正式 Host 仍部分完成。** 同一临时资料的两个 Host 同时启动，只有一个可以写入。切换身份前先停旧写者，重启按已经落盘的身份恢复。48 轮同目录双启动均有一个就绪，另一个报告占用。两个合成身份各保留 24 条写入。默认预览入口仍只读。

第二批增加[隔离驻留与子进程交接](#第二批隔离驻留与子进程交接)。该批 Host 共 83 项测试通过。第三批接入[独立后台启动与重连](#第三批独立后台启动与重连)。第四批增加 [CLI 与本机 daemon 桥接](#第四批-cli-与本机-daemon-桥接)。第五批接入[隔离对话的纯文本队列](#第五批隔离对话的纯文本队列)。下文保留各批验证边界。

## 第一批基线与范围

- 从桌面分支 `codex/olume-foundation` 的 `4c171a00e970b6adc51286504fde51dc20837bb4` 单独切出 `codex/v192-host-lifecycle-next`。沿用[上批存储层](../v192-host-storage-2026-12-20.md)。变更仅在 `apps/host` 和本报告，未调整版本、根脚本、锁文件、Electron 或统一交接文档。
- 核对 GitHub 正式发布、远端标签及本地 `olume-audit/v0.1.192`。[makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192) 仍是本次核验时的最新正式版，锁定 [1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)。核对上游 Host 树 1,753 项及相关共享包和桌面文件。Apache-2.0，Copyright 2026 XD Inc.。仓内 [LICENSE](../../../LICENSE) 和 [NOTICE](../../../NOTICE) 与上游逐字节相同。改动的移植文件注明来源，跨 ESM/CJS 的锁与错误 Symbol 保留原值。
- 移植前在独立上游副本运行 `node --import tsx --test src/ledger-probe.test.ts`，7/7。该最小复现从上游 `apps/host/src/agent/handover-admission.test.ts` 取第 1–17、357–510、534–703 行，使用原 maker-core 账本及错误模块，补临时模块导出。覆盖截断、残留标记、链接、目录不可读、WAL 和 ESM/CJS 再入。未运行上游全应用。OLUME 改动前的 Host 测试 23/23。
- 工作区使用锁定的 Node 22.22.3、pnpm 10.33.2、TypeScript 5.9.3、tsx 4.23.1、better-sqlite3 12.11.1。离线冻结安装，禁用 Electron 下载与 Agent 安装。Node 的 `node:sqlite` 输出实验性警告。所有运行使用独立 HOME、TMPDIR 和 CODEX_HOME。

## 行为和源码对应

下表中 Host 路径以 `apps/host/src/` 为根。上游代码均取上述提交。

| 行为 | 上游实现和用例 | OLUME 落点和验证 | 状态 |
| --- | --- | --- | --- |
| 启动时先占服务锁，按身份打开和释放运行时 | [main.ts](https://github.com/makecindy/cindy/blob/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/apps/host/src/main.ts) 第 738、745、1402、4863、6510、6593 行，runtime-lock.ts、maker-core/runtime-owner-lock | [main.ts](../../../apps/host/src/main.ts) → [lifecycle.ts](../../../apps/host/src/lifecycle.ts)。沿用 runtime-lock、runtime-owner-lock、owner-boundary 和 finish-host-shutdown。lifecycle.test.ts 覆盖双启动、重开、过期请求与关闭 | adapted-port |
| 交接记录、旧写者互斥、逐库排他验证 | agent/production-cutover.ts → [agent/handover-admission.ts](https://github.com/makecindy/cindy/blob/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/apps/host/src/agent/handover-admission.ts) → packages/maker-core/src/handover-gate.ts、handover-error.ts。同目录交接测试 | agent/handover-admission.ts、handover-gate.ts、handover-error.ts。账本用 BEGIN EXCLUSIVE，先持久化 pending 并写标记。两库均获得 BEGIN IMMEDIATE 后才校验及初始化，复核文件集合和实体后发布 host。handover-admission.test.ts 适配 18 项原测 | adapted-port |
| 切换、冻结、取消在途扫描、重启恢复 | auth/local-mode.ts、auth/local-mode.test.ts、agent/owner-boundary.ts、main.ts 的 drain、prepare、publish、recover | [auth/local-mode.ts](../../../apps/host/src/auth/local-mode.ts)、lifecycle.ts。先排空读取，再记录意图，关闭旧库并释放旧身份锁，准备目标，原子更新 app-session.json，发布后再清除意图。local-mode.test.ts 保留 12 项上游用例并增加 1 项并发回归 | adapted-port |
| 每笔任务写入前复核身份 | packages/maker-shared/src/hostIpcRegistry.ts 的 HostIpcOwnerStamp，agent/provisional-session-commit.ts 的 captureHostTaskWriteAdmission | agent/task-write-admission.ts 抽取原校验，入口另加进程实例标识。事务开始前、事务内和提交前均验租约、资料修订、会话与代次。lifecycle.test.ts 验证 A → B → A、强退后旧请求和相同操作重试 | adapted-port |
| 本地身份目录 | apps/desktop/src/main/dataOwnerPath.ts | storage/dataOwnerPath.ts，逐字节相同。由身份切换与恢复测试覆盖 | direct-port |
| 固定目录及有界读取 | apps/desktop/src/main/utils 的 maintenanceDirectory.ts 和 readBoundedFile.ts | storage 下同名文件，使用 macOS 的 /.vol 或 Linux 的 /proc/self/fd 和同步句柄校验。当前桌面读取函数仅返回字节，交接需要同一句柄的文件状态。覆盖目录替换、链接和会话变化 | adapted-port |
| 两个 Host 同时升级锁均返回忙 | runtime-owner-lock 的非阻塞 BEGIN EXCLUSIVE | 底层锁不变。只对启动服务锁的占用结果做最多 3 次错开重试，等待窗口依次为 1–4、1–8、1–16 毫秒。每次重验范围，其他错误立即停止。重试耗尽仍拒绝写入 | intentional-divergence |
| 输入、迁移和写入范围 | profile-path.mjs、server.mjs、agent/production-cutover.ts、桌面 migrationRunner.ts、profileHandoverRecoveryCore.ts | test-support/launch.ts、lifecycle-files.ts、storage-profile.ts。只用临时目录、现有 v1 清单及 0000–0133 迁移，不写上游 v2。旧写者兼容保护只覆盖参与本交接协议的进程。仅父子 IPC，没有生产接管入口 | intentional-divergence |
| Windows 写入 | apps/desktop/src/main/utils/windowsMaintenanceDirectory.ts 的 koffi 目录句柄 | 当前冻结依赖没有 koffi。在创建写入租约前拒绝启动，保留只读预览。Windows 专用拒绝用例已加入，需在对应系统运行 | blocked |
| 产品资料接管、账号、设备及常驻服务 | host-cutover-launch、profileHandoverRecovery、linuxCutoverBinding、profile-coexistence、service.mjs、plist 和 systemd 单元 | 未在桌面注册服务、导入历史库、检查真实进程或连接 IM。未接入外部授权、产品任务写入或发布流程 | not-started |

## 实测与失败复现

`createLifecycleSandbox()` 独占创建随机临时 HOME、固定子目录和两份空库。其 `start()` 直接派生实际 `src/main.ts`，只能重复使用本次父进程创建的资料。父端传递文件和目录实体标识，子端逐次核验。两个身份固定为 `isolated-probe` 和 `local-v1`，前者只模拟上游 cloud 状态，未读取登录信息。只接受带当前身份标记的切换请求或带当前身份标记和 UUID v4 的固定测试记录，同一库的相同操作编号只插入一次。调用者不能指定文件、账号、正文或 SQL。退出后由创建者清理。

| 输入和动作 | 观察结果 |
| --- | --- |
| 上批入口启动两次 | 两个进程分别创建资料并同时就绪，不能测试同目录互斥。新增入口复用同一临时目录，失败方返回 WRITER_STILL_RUNNING 并以 1 退出 |
| 反复双启动、切换、各提交一次当前和过期请求，正常退出与 SIGKILL 交替 | 初次压测第 3 轮两个进程均报告忙。定位到 BEGIN EXCLUSIVE 同时返回 SQLITE_BUSY，诊断复跑 22 轮有 4 轮双拒绝，无双写。修复后两次各 48 轮，单次 96 个进程，48 次就绪、48 次拒绝。按两库 sessions 的 probe-write- 前缀计数均为 24，过期请求均报告 OWNER_CHANGED |
| 第一个或第二个迁移清单刚生成时强杀进程 | 两次重开均达到 schema 133。另以占用空库中断首次交接，旧写者被隔离，解除占用后按 pending 完成建库 |
| 目标身份锁被占用时切换并强退，或切换提交后强退 | 未提交时冻结写入并保留意图，重启恢复原身份。已提交时恢复目标身份，旧进程请求失效。原测试另覆盖会话已提交但尚未通知时的恢复 |
| 外部改写会话、等待期间改写、替换数据库、混入 settings.json、截断账本或同时移除账本与标记 | 回归先复现未拒绝的情况。修复后保留外部会话，旧写者不能续写，无法确认的资料不再按空库初始化。已存记录不丢失，混入其他文件的目录在加锁前拒绝 |
| 默认 probe 的父环境添加伪造范围和外部路径，再发送 record 或 switch | 仍拒绝写请求，库和目录项不变。一次预览得到归档 1、删除 1、消息 2、估算 24 字节，随后正常停止 |

### 复跑命令与结果

在已按锁文件安装依赖的工作区运行。测试总数已包含专项用例，下面的复跑次数不另加。

```sh
pnpm --filter @olume/host-storage-probe typecheck
pnpm --filter @olume/host-storage-probe test
pnpm --filter @olume/host-storage-probe probe
node scripts/test-workspaces.mjs --tier db --workspace apps/host
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
(cd apps/host && node --import tsx --test src/lifecycle.test.ts)
```

- 类型检查通过。Host 63/63，零跳过，db 工作区通过。测试卫生门禁通过，362 个基线文件。真实子进程与迁移用例沿用手动 db 层。分别用 `node --import tsx --test src/<文件>.test.ts` 实测 handover-admission 18 项 0.62 秒、local-mode 13 项 0.69 秒、isolated-storage 8 项 2.14 秒、lifecycle 9 项 3.95 秒。
- 用 esbuild 遍历 main.ts 及 isolated-storage.mts 共 41 个输入，静态依赖中未发现 Electron、TapDB、分析模块或直接网络模块。外部依赖只有 Node 内置模块、运行时辅助代码、zod 和 better-sqlite3。桌面与移动端的 olumeTapdbDisabled 及 olumeAnalyticsDisabled 共 3/3，TapDB 保持关闭。未做操作系统级流量监测。
- 桌面及脚本回归使用 Vitest 的 procUtilRetry 8/8，以及 Node 的 dev-docs-contract、package-args 中 Windows/Linux CI 与打包参数 12/12。3 份 Linux 脚本通过 bash -n。核对 ICO、PNG、Windows x64 与 Linux x64/arm64 的 sqlite-vec 文件格式。子进程由 process.execPath 直接派生，不经 Shell。没有修改安装包资源。
- 按 code-simplifier 复核请求分发、关闭顺序与测试隔离。共享建库及兼容检查，保留默认只读文件实体检查。逐个关闭交接连接，失败时撤销已取得的租约。合并重复建库的损坏恢复用例。专项工作树的 `.codex-audit/host-lifecycle-next/logs/` 留有本地结果和失败记录，另有 competition.mjs、recover.mjs 临时复现脚本。未提交临时库、原始输出或上游副本。

## 剩余差距与回退

未实测 Windows、Linux、断电、整机重启、父子进程一起被强杀后的目录回收、完整 CI 和安装版。未运行原生客户端、真实账号、IM、付费服务、部署或签名。单独的 Host 锁和 v1 清单不足以阻止未参与协议的桌面写者，不能把本入口用于用户资料。后续需统一共享交接模块、桌面退场与旧版本保护、迁移清单和 Windows 目录句柄，再按平台复验。当前可继续使用默认只读 probe。整体回退只需撤销本专项提交，无产品数据迁移或服务注册需要反向处理。

## 第二批隔离驻留与子进程交接

2026-12-21，macOS arm64。基线为 [549cc6f3ac](https://github.com/horacejett/olume-next/commit/549cc6f3acc459ebbcee11408c838a68da1e9366)。复核远端正式标签 [makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)，仍为 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`。按提交树的 blob 校验桌面调度、会话、启动恢复和依赖清单，复核 Apache-2.0 及 XD Inc. 版权，根 LICENSE、NOTICE 与该提交一致。本批不改根依赖、安装包或共享文档。

**父进程存活期间可以重复连接一个独立 Host，重启后能接续同一合成身份的未完成任务。** 入口只在本次新建的临时目录运行。沿用第一批两份合成库及迁移清单，额外独占创建观察锁文件。固定任务在独立只读子进程观察合成库，执行七天归档预览，领取时复读。它不接受任意命令、SQL、目录、用户身份或消息内容。未接管产品资料，未注册系统服务。

### 复用与分歧

上游路径以 `apps/host` 为起点，标注桌面的路径以 `apps/desktop/src/main` 为起点。OLUME 路径以 `apps/host` 为起点。

| 行为 | 上游代码及用例 | OLUME 接入及验收 | 状态 |
| --- | --- | --- | --- |
| 复用已有 Host | [src/background.mjs](https://github.com/makecindy/cindy/blob/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/apps/host/src/background.mjs) 的 existingHost、ensureBackgroundHost，src/api-token.test.mjs 第 31–70 行，scripts/lifecycle.e2e.mjs 第 284–300 行 | [test-support/background.ts](../../../apps/host/src/test-support/background.ts)、launch.ts、main.ts、lifecycle.ts。并发启动共享同一启动结果，复用前验证健康状态、PID、实例和 clientProtocol 1。父子 IPC 取代端口与地址，退出后清除记录。resident.test.ts 验证误认、并发和重启 | adapted-port |
| 中断候选及分批恢复 | 桌面 maker-ipc/startupAutoContinuePending.ts、startupInterruptedAutoResume.ts 及同名原测 | [startupAutoContinuePending.ts](../../../apps/host/src/agent/startupAutoContinuePending.ts)、[startupInterruptedAutoResume.ts](../../../apps/host/src/agent/startupInterruptedAutoResume.ts) 逐字节相同。原测 15 + 10 项通过 | direct-port |
| 恢复批次与取消 | [src/main.ts](https://github.com/makecindy/cindy/blob/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/apps/host/src/main.ts#L3209) 第 3209、3241、3253、4902、6469 行，agent/startupResumeCore.ts、startupResumeDispatcher.ts 与原测，桌面 localDb/sessionActiveTurn.ts、interruptedResumeCandidates.ts | [startupResumeCore.ts](../../../apps/host/src/agent/startupResumeCore.ts) 保留批次状态机。网络恢复模块只取原错峰常量。lifecycle.ts 在身份恢复与准入完成后启动，切换和退出先取消。startupResumeCore.test.ts 移植 7 项，涵盖暂停、回执未知、同身份换库、排队、超时和派发放弃 | adapted-port |
| 观察、领取和单项停止 | ipc-bindings 的 maker-background-task-control、maker-session-background-tasks，桌面 maker-ipc/sessionBackgroundTasksSnapshot.ts、stopAgentTaskHandler.ts，Host agent/wave4/databaseScanCore.ts | [resident-tasks.ts](../../../apps/host/src/agent/resident-tasks.ts) 调用仓内桌面 registerStopAgentTaskHandler 和移植的会话快照，按 UUID v4 定位。复用扫描程序、只读 SQL 和退出等待，允许同时观察不同任务。resident.test.ts 验证只停止指定任务及结果重试 | adapted-port |
| 排他交接与重启证据 | agent/production-cutover.ts 第 391 行、retirement-coordinator.ts、reboot-witness.ts、handover-admission.ts、runtime-lock.ts 及 retirement-coordinator.test.ts | [resident-retirement.ts](../../../apps/host/src/agent/resident-retirement.ts) 接入同目录核验，持有服务与观察锁，逐库加锁前后复核并消费证据。retirement-coordinator.test.ts 移植 4 项，使用合成机器、启动标识和传输状态 | adapted-port |
| 旧写者保护 | maker-core/handover-gate、Host handover-admission 及桌面交接恢复 | [handover-gate.ts](../../../apps/host/src/handover-gate.ts) 在驻留模式将隔离账本 minimum 从 1 提至 2，旧入口继续只认 1，更高版本先拒绝再退出。此处的 2 仅标记本试验的写者版本。数据库迁移清单仍为 v1，未接入产品 v2 清单 | intentional-divergence |
| 任务执行与持久化 | agent/scheduler.ts、startupResumeDispatcher.ts，桌面 scheduler-host/index.ts、storage.ts、localDb/sessionInterruptionBoot.ts | 实际调度器牵涉 Electron、Drizzle、模型和 IM，只给本地只读预览接入端口。沿用 sessions 的开始、结束、清除和隐藏字段，仅认专用前缀、标题与有效编号。完成和取消都结束轮次，结果只在当前实例保存，进程中止后重算未结束项。无对外副作用的任务才可采用这条恢复路径 | intentional-divergence |
| 父端退出后的独立后台服务、账户和 IM | background.mjs、service.mjs、平台服务配置、production-cutover.ts | 保持父进程所有权，断连时清理，不创建监听端口或脱离父进程。未接入桌面注册、真实进程清点、机器标识、IM、模型、离线排队、定时触发或历史资料迁入 | not-started |
| Windows 目录与平台接管 | 桌面 utils/windowsMaintenanceDirectory.ts、上游 apps/desktop/package.json 第 59 行，Linux 的 linux-profile-import.ts | Windows 需核对上游固定的 koffi 3.5.0 和目标架构载荷，当前根依赖没有该模块，写入口继续拒绝。Linux 实机与平台资料导入未验 | blocked |

### 实际入口与异常复现

- 首次移植前，在独立副本运行 `node --test background.test.mjs`，抽取 api-token.test.mjs 的两段原测试体并保留所需导入，2/2。原 startupInterruptedAutoResume.test.ts 在只提取上游错峰常量的副本中 10/10。移植后按上游目录结构复跑两份未改动的 Vitest 原测，使用原 sessionInterruptionBoot、sessionSource、sessionActivity、cindyMakeFeature 及两个模块别名，25/25。前述 10 项包含在 25 项内。未启动完整上游应用。
- [isolated-resident.mts](../../../apps/host/scripts/isolated-resident.mts) 依次启动、复用、列出任务、停止、启动新实例、核对原编号、领取、确认清空并退出。只向父进程返回汇总，实测复用成功、恢复和完成各 1 个，消息 2 条、估算 24 字节。原有默认只读入口仍返回 schema 133 和相同预览。
- [resident.test.ts](../../../apps/host/src/resident.test.ts) 的 9 项覆盖旧请求排队时切换身份、两项任务仅取消一项、轮次去重、异常退出、观察锁未释放、升级与降级、协议不符、领取受阻、父端断连、锁文件替换及非空初始库。先以 SIGSTOP 暂停子进程再强杀 Host，新实例报告 `WRITER_STILL_RUNNING`。初次实现曾短暂缓存被拒实例，恢复子进程后立即重试仍拿到旧错误。改为等待拒绝进程退出并清除记录后再返回，复测恢复成功。另以 BEGIN IMMEDIATE 阻止写入结束标记，释放后同一任务再次领取成功。
- 分别从上一批提交提取实际 Host，按当时的范围格式启动。旧版首次可写，新版接续后旧版因未知重启证据返回 `HANDOVER_UNVERIFIED`。仅在合成目录去掉这份证据再试，旧版仍返回 `WRITER_UPGRADE_REQUIRED`，前后账本字节相同，随后新版恢复原任务。单测另将下限改为 3，当前入口拒绝且没有新建重启证据。
- 独立压力复验 6 轮。每轮启动 3 项，旧写者并发尝试均被拒绝，取消其中一项后交替用 SIGTERM 和 SIGKILL 结束 Host，重启累计恢复并领取 12 项，6 项取消记录均未重跑。第一批双启动另复跑 8 轮，均仅一个写者就绪，两个身份各新增 4 条记录。
- 按 code-simplifier 复核。单项查询与列表、结束操作共用待处理条件，单项查询按主键读取。父端固定文件实体和调用时的身份，子进程先加观察锁并等待原 Host 再次授权，随后打开只读库，关闭库后释放观察锁。拒绝启动、任务结束、切换和关闭均检查资源回收。

### 复跑与未验范围

沿用第一批 Node 和 pnpm 环境，在临时 HOME、TMPDIR、CODEX_HOME 运行。

```sh
pnpm --filter @olume/host-storage-probe typecheck
pnpm --filter @olume/host-storage-probe test
pnpm --filter @olume/host-storage-probe probe
(cd apps/host && node --import tsx scripts/isolated-resident.mts)
node scripts/test-workspaces.mjs --tier db --workspace apps/host
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
git diff --cached --check
```

- 类型检查通过，Host 83/83，零跳过，包含第一批 63 项和本批 20 项。db 工作区通过，卫生门禁通过，基线 362 个文件。Node 仍提示 node:sqlite 实验性警告。失败记录、回退复现与脚本保留在本地 `.codex-audit/host-resident/`，未提交副本、临时库或日志。
- esbuild 遍历 main.ts 和两份验证脚本的 55 个输入，无 Electron、TapDB、分析模块或直接网络模块。桌面、移动端禁用统计用例 3/3，平台参数及 CI 合同 12/12，procUtilRetry 8/8。3 份 Linux 脚本语法通过，复核 ICO、PNG 及 Windows x64 和 Linux x64/arm64 的 sqlite-vec 文件格式。无 Shell 拼接，无新增产品品牌入口、签名、部署或打包变更。
- 观察锁仅覆盖这个父进程创建且遵守协议的进程。未实测 Windows、Linux、整机重启、整机掉电、父子进程同时强杀后的目录回收、系统级网络监测、安装版和完整 CI。未改变真实资料接管条件。回退时关闭并清理该临时目录，撤销第二批提交即可恢复第一批入口。不得降低旧账本门槛或复用这份目录作为用户资料。

## 第三批独立后台启动与重连

2026-12-21，macOS arm64。从 [47b57ef08e](https://github.com/horacejett/olume-next/commit/47b57ef08ec275332cea0d219e5a0a4baf4695d1) 继续。上游仍锁定 [v0.1.192，1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/apps/host)，沿用 Apache-2.0、XD Inc. 版权与根 LICENSE、NOTICE。以下路径相对 apps/host。只更改 Host 和本专项报告，沿用冻结依赖。

**启动器退出后，独立的 OLUME Host 仍可被另一个启动器重新发现和复用。** 两次启动之间可以保留后台任务并领取结果。仅此入口启用本地 HTTP，绑定 `127.0.0.1` 的随机端口。默认预览和第二批父子 IPC 入口保持原行为。验收进程拥有独立回收管道，关闭或异常退出时自动停服。整个过程仅使用自动创建的合成临时目录，未启动桌面或生产服务。

| 上游行为及源码 | OLUME 实现和验证 | 状态 |
| --- | --- | --- |
| [background.mjs](https://github.com/makecindy/cindy/blob/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/apps/host/src/background.mjs) 发现实例、后台派生、复用、就绪等待，api-token.mjs 生成和校验本地令牌，maintenance-release.ts 双向许可 | src 下的三个同名文件及 api-token.test.mjs 逐字节比对通过。原测以 api-token.upstream.mjs 保存，由 api-token.test.ts 纳入现有测试命令。实际启动使用原 ensureBackgroundHost、existingHost、confirmMaintenanceGate 和 waitForMaintenanceRelease | direct-port |
| [scripts/lifecycle.e2e.mjs 第 58–76、284–300 行](https://github.com/makecindy/cindy/blob/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/apps/host/scripts/lifecycle.e2e.mjs#L58) 的短命启动器，src/maintenance-launch.ts 第 35–55 行，main.ts 的 serve、status、stop 和第 6486 行发布 | [launch-detached.ts](../../../apps/host/src/test-support/launch-detached.ts) 以固定参数派生 src/main.ts serve，在打开写入租约前完成私有通道握手。[serve.ts](../../../apps/host/src/serve.ts) 在现有恢复流程成功后才发布端点。沿用 finishHostShutdown，在释放服务锁前撤销本代端点。detached.test.ts 用独立启动器验证 PID、实例、协议及重连 | adapted-port |
| src/control.mjs 第 1–102 行，server.mjs 第 241–251、521–537、991–1010、1098–1112 行，web-auth.mjs 的 isLoopbackRequest | [control.mjs](../../../apps/host/src/control.mjs) 保留原子发布、实例与地址核验、状态读取和绑定实例的停止。删除未接入的产品依赖，发送前再次核验本机端点。[server.mjs](../../../apps/host/src/server.mjs) 仅保留回环检查、健康和受控停止，停止回执写完后开始关闭。匿名健康检查只返回服务名 olume-host 与运行状态。沿用内部协议头 | adapted-port |
| 上游服务还提供桌面 IPC、模型及多类控制路由，后台进程可独立于会话长期运行 | 仅增加受保护的 /control/isolated-task 路由，复用第二批固定预览的启动、列表、领取、取消及身份检查。无身份切换、任意命令、内容写入、浏览器配对或 IM 路由。控制文件与合成库分开，启动器不继承真实凭据或产品配置。验收进程持有的额外管道限制服务寿命，避免遗留常驻进程 | intentional-divergence |
| 安装版、平台服务、完整生产接管及 remote-daemon | 本次优先完成独立 Host 入口，未安装平台服务，未引入 remote-daemon 或后续产品依赖，未触碰真实服务或资料 | not-started |

### 本批新增验证

- 移植前运行 `node --import tsx --test api-token.test.mjs`。上游副本使用原 runtime-lock.ts，临时映射字节相同的 maker-core/runtime-owner-lock，7/7。运行时使用 Node 22.22.3、pnpm 10.33.2，沿用前述临时 HOME、TMPDIR 与 CODEX_HOME。
- 在 apps/host 中运行 `node --import tsx --test src/{api-token,detached}.test.ts`，12/12，零跳过。含同一组原测 7 项与新入口 5 项。覆盖控制文件替换、实例不符、非本机来源、缺少令牌、退出后端点撤销、后继实例保留、并发提交的启动请求、SIGTERM、SIGKILL 及未完成任务的恢复。多个请求由同一个验收进程排队，各自派生启动器，未模拟多个独立产品安装器争抢启动。
- 首次运行断连用例，管道关闭先于端点清理，出现短暂旧记录。保留管道写方向直至资源释放完成后复测通过。另以独立临时脚本强杀验收进程，确认独立 Host、扫描子进程均退出且端点已撤销。异常退出后临时目录由外层验证程序清理。
- `node --import tsx scripts/isolated-detached.mts` 实测两次启动、一次复用、完成一项任务、受控停止成功。额外传入资料路径即退出 1，目标目录未创建。按 code-simplifier 复核原入口、权限检查、退出顺序及清理逻辑，复用既有派生环境、所有权校验和预览程序。
- `pnpm --filter @olume/host-storage-probe typecheck`、`node scripts/test-workspaces.mjs --tier db --workspace apps/host`、`GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene` 及 `git diff --cached --check` 均通过。esbuild 检查入口依赖共 64 项，新增 node:http 回环服务和 node:net 回收管道，未引入 Electron、TapDB 或分析模块。本批未重复运行无改动的全平台静态检查。临时副本、日志及复现脚本仅存于 `.codex-audit/host-detached/`。
- Windows 仍缺目录维护句柄，独立写入入口拒绝运行。Windows、Linux、发行版、整机重启、系统服务及生产协议未实测。未运行完整上游应用或完整 CI。回退时先关闭隔离验收入口并清理试验目录，撤销第三批提交即可，不涉及真实数据或系统服务变更。

## 第四批 CLI 与本机 daemon 桥接

2026-12-21，macOS arm64。在 `codex/v192-host-lifecycle-next` 快进至 `fe30fc7a5cf3792ea31d70b278b37a6341cf2138`，锁定 [makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)（`1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`，Apache-2.0，Copyright 2026 XD Inc.，保留根 LICENSE、NOTICE）。按 Git blob 核对 daemon、Host、device-link 和桌面任务实现。继续使用当前工作区冻结的 ws、Drizzle 和 better-sqlite3。daemon 源码标记 ESM，避免同一个 DeviceLinkError 被加载两遍而丢失错误码。未增加独立发行包或改动根版本、锁文件和共享 IPC。

**在仓库根目录用 Node 22 和 pnpm 10 执行以下命令。** 每行输出一个结果及实际 Host PID。省略 id 沿用当次最近创建的会话或预览。输入结束会撤销端点并删除临时目录。仅用合成文本。

```sh
pnpm --silent --filter @olume/host-storage-probe run cli tasks <<'JSON'
{"op":"create","title":"整理验收记录"}
{"op":"search","query":"验收"}
{"op":"tags","request":{"action":"list"}}
{"op":"preview"}
{"op":"restart"}
{"op":"get"}
{"op":"jobs"}
{"op":"collect"}
JSON
```

| 行为 | 上游源文件和用例 | OLUME 落点及验证 | 状态 |
| --- | --- | --- | --- |
| 桥接 v1、发现端点、鉴权、替换、超时、关闭 | apps/remote-daemon/src 下 paths、protocol、bridgeClient、edge/daemonServer、__tests__/daemonEdgeAndBridge.test.ts，apps/host/src/remote-daemon-bridge.ts 及测试 | [本机服务](../../../apps/remote-daemon/src/edge/daemonServer.ts)、[客户端](../../../apps/remote-daemon/src/bridgeClient.ts)、Host 同名桥接、daemon.test.ts。只收本次实例和 127.0.0.1 随机端口。沿用 0.1.0、v1、双端超时策略和错误码，超时释放等待项，迟到回包忽略 | adapted-port |
| 对话 ID 和工作目录原测 | apps/host/src/create-session-request.test.mjs | 同字节 create-session-request.upstream.mjs 两例 | direct-port |
| 创建、查询、改名、归档、恢复、标题模糊搜索、任务标签 | Host device-link.ts、create-session-request.ts、session-reads.ts，桌面 sessionIds、sessionRequest、createUserSession、taskTagService、taskTagsTx 和 taskTags.test.ts | [任务服务](../../../apps/host/src/isolated-task-service.ts)、create-session-request.ts、task-tags.ts。复用当前 mapper、schema、fuzzyTitleMatch、标签事务与写入租约。每次在同一连接事务前后核验身份，仅允许普通对话 UUID，隐藏临时夹具及路径。每次 CLI 调用直接读取落盘结果 | adapted-port |
| 本机 CLI 和后台预览接手 | Host main.ts、background.mjs、启动恢复与停止入口 | [cli.ts](../../../apps/host/src/cli.ts)、serve.ts、lifecycle.ts、cli.test.ts。CLI 内运行 daemon，短命启动器交给独立 Host。会话操作走 WS，预览启动、查询、取消和领取继续走第三批本机鉴权接口，未增加设备通道。预览扫描固定合成库中满足七天条件的记录 | adapted-port |
| 资料、运行范围和服务生命周期 | 上游常驻 daemon、桌面/Host 接入、服务安装与升级 | 隔离 CLI 只保留本次运行的资料。拒绝指定目录、端口和远程地址。无桌面事件广播、工具调用、外部工作区、网络设备或升级控制器。不扩大共享通道清单。回退可撤销本批，沿用第三批本机控制入口 | intentional-divergence |
| 桌面正式接管、后台系统服务、远程媒体、真实模型执行及安装包 | 上游平台服务和完整 Agent 运行时 | 保持关闭，未接用户资料、系统服务、生产宿主、付费模型、外部设备或统计。Windows 沿用交接拒绝策略 | not-started |

验收结果如下。

- 上游隔离副本中运行缺少 daemon 原测 1/1。Vitest 定向复现 #15119 与 taskTags.test.ts 14/14，标签用内存 better-sqlite3 代替 Electron 工厂。初用当前 device-link 复现时，项目设置通道未放行导致等待超时，换回锁定上游依赖后通过。OLUME 移植用例只测允许的普通、慢通道与移动调度。未把临时副本误收集的无关桌面测试计入通过数。
- `cd apps/host && node --import tsx --test src/daemon.test.ts src/cli.test.ts` 两套分开跑分别 6/6 和 3/3。覆盖缺服务、过期实例、错误协议、来源和授权、替换旧连接、超时和迟到响应、事务失败后继续、重新发现、预览取消、SIGTERM 和 EOF 清理。
- `pnpm --filter @olume/host-storage-probe typecheck` 通过，`pnpm --filter @olume/host-storage-probe test` 104/104，零跳过。上面 CLI 另跑十条命令，重启前后 PID 改变，保留标题并领取两条合成消息的统计。首次导入桌面目录工具触发 Electron 安装器，已中止并移除该依赖，子进程禁用下载。纯 Node 入口复验通过。
- 按 code-simplifier 复核复用边界、同步事务、超时释放和停服清理。`git diff --cached --check` 通过。全仓 `GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene` 在此基线仅报告 pluginTaskService.test.ts 一项 sourceReads。其 blob 与 fe30fc7a5c 同为 `109f6033b2fa4309a72a7ea5f01c547c55952a71`，专项未改。未实测 Windows、Linux、安装升级、桌面接管和真实服务。

## 第五批隔离对话的纯文本队列

2026-12-21，macOS arm64。基于第四批 `bb9cbfe06638058eaf3d94fb45eb7b10efc01687` 单独提交。本批锁定 [makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) 的 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`，Apache-2.0，Copyright 2026 XD Inc.。沿用根 LICENSE、NOTICE 和当前工作区依赖，无新增迁移、IPC 通道或服务。

**同一次 CLI 运行中，独立 Host 重启后仍可查看、编辑、移除已提交的输入。** 队列始终暂停。相同会话中重试待处理的 clientId 保留第一条内容，跨会话互不影响。移除后该编号可再次使用。CLI 退出清空临时资料，不保留跨 CLI 的历史。

```sh
pnpm --silent --filter @olume/host-storage-probe run cli tasks <<'JSON'
{"op":"create","title":"整理合成验收记录"}
{"op":"enqueue","clientId":"queued-1","text":"核对合成记录"}
{"op":"restart"}
{"op":"enqueue","clientId":"queued-1","text":"重试不应覆盖原文"}
{"op":"edit","clientId":"queued-1","text":"核对修订后的合成记录"}
{"op":"queue"}
{"op":"remove","clientId":"queued-1"}
JSON
```

### 上游映射和差异

| 行为 | 上游来源和测试 | OLUME 实现和验收 | 状态 |
| --- | --- | --- | --- |
| 排队、读取、编辑、移除、重试 | apps/host/src/agent/input-queue.mjs 的 composeInput、enqueue、updateText、remove 及 input-queue.test.mjs 的暂停编辑、重启去重用例。桌面 agent-input-coordinator.ts、sessionControlCore.ts、shared/agentInputQueue.ts | [CLI](../../../apps/host/src/cli.ts) 通过本机 daemon 转发四个 maker:input 通道。[任务服务](../../../apps/host/src/isolated-task-service.ts) 限定当前会话和事务。[暂停队列](../../../apps/host/src/agent/paused-input.ts) 保留接受时间、输入顺序和暂停标记，复用桌面编辑与保存前清理逻辑。[CLI 用例](../../../apps/host/src/cli.test.ts) 覆盖归档、复原、重试与会话隔离 | adapted-port |
| 暂停快照、撤权回滚、容量上限 | 桌面 localDb/agentInputQueueSnapshots.ts 及 __tests__/agentInputQueueSnapshotsPersistence.test.ts。上游快照源文件 blob 为 `ae40d55af73852c9ae7ad4efd6cc459f43cc8846` | 复用现有 agent_input_queue_snapshots 表。沿用上游 JSON 数组、独立的 queue-user-paused v1 标记、空队列删行和 16 × 1024 × 1024 的字符串长度判断。[事务测试](../../../apps/host/src/agent-input.test.ts) 用 SQLite 触发器在写入或删除后撤权，提交前回滚。超限保留原值，可缩短重试 | adapted-port |
| 隐藏输入和系统消息 | maker-shared 的 queue.ts、interaction.ts、syntheticTrigger.ts 和桌面 agentInputQueue.test.ts | 复用 isSyntheticTriggerText，移植上游隐藏编号判据。普通输入使用非空 clientId，省略时生成 UUID。禁止系统前缀、伪造来源和目录。重复编号、未知标记、非普通对话或损坏快照均拒绝覆盖 | adapted-port |
| 已退出 Host 的任务接手 | Host background.mjs、启动恢复、agent/input-queue.test.mjs 的重开队列 | [独立启动器](../../../apps/host/src/test-support/detached.ts) 串行核验旧实例，关闭原控制管道后等待释放，再复用已有接手入口。避免向已退出的进程请求停止。cli.test.ts 覆盖正常重启及 SIGKILL 后显式 restart，detached.test.ts 覆盖替代端点拒绝接手 | adapted-port |
| 仅接受暂停的普通文本 | 上游完整调度器还连接 Agent、插件、附件、跨设备引用、SSH、自动恢复和消息回执 | 此入口没有这些授权或执行环境。仅返回输入编号、原文和暂停状态，链接保留为文本。已归档任务可查不可改，缺失的编辑和移除目标返回错误。保存失败不自动重发。回退本批即可恢复第四批入口 | intentional-divergence |
| 启动自动派发和完整投递 | 上游 listResumableQueuedSessionIds 查询 sessions.archived_at，完整运行时另有消息去重和取消回执 | 当前库仅用 sessions.status 表达归档，直接运行该上游查询会报缺列。未改表或开启自动派发，需整合者协调归档字段和调度器后复验 | blocked |

### 实测与复验

- 上游隔离复现使用原版快照模块和测试中的 SQLite 夹具。以 `vitest run --configLoader runner --no-cache --maxWorkers=1` 执行写者撤权、暂停标记和超限三例，3/3 通过。以当前工作区同源 schema、文本清理函数和模拟 DbClient 提供依赖，未接入的编辑确认与任务授权接口不参与用例。
- 额外双向实验 1/1。将 OLUME 生成的快照交给原版 loadAgentInputQueueSnapshotState，读回一条输入和暂停态，计数为一。原版 saveAgentInputQueueSnapshot 写入 `queued('普通输入','client-2')` 并指定暂停，Host 正确查询、编辑，原版再读回修订内容，移除后为空。自动发现另在原版含 archived_at 的内存夹具重放同一份数据，有暂停标记时不选中，去掉暂停标记后选中。当前库缺列的失败单独保留，不能据此宣称自动恢复已兼容。
- 上述七行命令逐条核验通过，重启后 PID 更换，待处理内容正确，最终清空。先复现再修复了非 UUID 输入被拒、异常快照被部分覆盖和进程强停后 restart 报 fetch failed 三类问题。默认预览、生产宿主、账户与权限设置均未改动。
- `pnpm --filter @olume/host-storage-probe typecheck` 通过。`pnpm --filter @olume/host-storage-probe test` 109/109，零跳过。`node scripts/test-workspaces.mjs --tier db --workspace apps/host` 通过，11.6 秒。分别在 apps/host 执行 `node --import tsx --test src/<文件>.test.ts`，agent-input 4/4 用时 1.10 秒，detached 5/5 用时 5.70 秒，cli 4/4 用时 9.62 秒。后两者运行真实独立进程、SQLite 迁移和重启，固定归入手动 db 层，无延时轮询。
- 按 code-simplifier 复核入口、事务、队列与重启职责。仓库 scanTestSource 对以上三份测试的 resetModules、realWaits、sourceReads 均为零。第四批报告的全仓插件测试问题在本专项旧基线仍有一处，核验主线 `c37e4fd21e` 对应文件已为零，未改共享文件。未实测 Windows、Linux、真实桌面、安装版、模型执行、系统服务或跨设备通信。
