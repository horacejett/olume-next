# 独立 Host 的排他写入与启动恢复

2026-12-21 在 macOS arm64 验收。**隔离专项通过，正式 Host 仍部分完成。** 同一临时资料的两个 Host 同时启动，只有一个可以写入。切换身份前先停旧写者，重启按已经落盘的身份恢复。48 轮同目录双启动均有一个就绪，另一个报告占用。两个合成身份各保留 24 条写入。默认预览入口仍只读。

## 基线与范围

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
