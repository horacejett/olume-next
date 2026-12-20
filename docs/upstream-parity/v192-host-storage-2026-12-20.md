# v192 独立 Host 的隔离启动与数据库预览

2026-12-20 在 macOS arm64 验收。**部分完成**。独立 Node 进程已能在新建的合成资料目录中启动、预览和关闭。正式 Host 的账号、资料接管和写入路径尚未接入。桌面仍自行管理运行时和数据库，版本保持 0.0.65。

## 复现与边界

在已安装工作区锁定依赖的源码树中运行，测试使用 Node ABI 的 better-sqlite3 和仓内对应平台的 sqlite-vec。下列命令无需账号、模型、Electron 或服务安装。

```sh
pnpm --filter @olume/host-storage-probe probe
pnpm --filter @olume/host-storage-probe typecheck
pnpm --filter @olume/host-storage-probe test
node scripts/test-workspaces.mjs --tier db --workspace apps/host
```

实际单次输出如下。

```jsonl
{"type":"ready","schema":133}
{"type":"preview","result":{"activeTaskCount":0,"deletedTaskCount":1,"archivedTaskCount":1,"messageCount":2,"estimatedMessageBytes":24}}
{"type":"stopped"}
```

- 私有包只提供测试命令。父进程新建 HOME，显式传递临时路径和系统必需项。子进程核对 IPC、工作目录、HOME、APPDATA、CODEX_HOME 及隔离标记，再另建随机资料目录。迁移 0025 可能检查 Codex 全局状态，所以连 HOME 也隔离。CLI 拒绝参数，IPC 只受理预览和关闭。没有端口、endpoint 文件、令牌、服务安装、自动启动或应用打包入口。
- 先占用服务及固定测试 owner 的 SQLite 独占锁，在新建空文件中运行仓内 0000–0133 迁移，写入四条合成任务及消息，关闭构造连接。随后只读打开，核对迁移身份与 quick_check。合成数据、迁移清单和锁是临时写入。实验入口没有选择现有库、备份恢复、写回产品或清理任务的能力。
- 数据库路径通过桌面 ownerDatabasePath 生成。预览前后检查根目录、文件实体、硬链接数和两把租约。扫描进程只执行固定参数查询，校验 readonly、query_only 和 trusted_schema。只返回五个聚合值，无正文、路径或 scanId。默认七天，活动任务需显式选择，未来任务不纳入。慢查询取消后等子进程关闭，再关闭只读连接、释放锁并清理临时目录。
- 未运行真实桌面、账号服务、模型、IM、遥测、部署或发布。esbuild 静态遍历启动和命令入口，外部项仅有 Node 内置模块、运行时辅助代码、zod 和 better-sqlite3。检查了动态迁移脚本及内嵌读取程序。该检查没有覆盖操作系统级网络抓包或恶意同权限进程。

## 基线与复用依据

- 分支 `codex/v192-host-storage` 从 `756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b` 建立。对照 [makecindy/cindy 正式版 v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192) 的 [Host 源码](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/apps/host)，commit `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`，tree `f32c3213facf3de351baa86ff272f8f87f0cd578`。按 Git 对象核对 1,799 个文件，包含 apps/host 全部 1,753 个文件。根目录 [LICENSE](../../LICENSE) 与 [NOTICE](../../NOTICE) 和上游一致，Apache-2.0，Copyright 2026 XD Inc. 适配文件标注了修改，原样移植的锁源码及声明和上游 blob 一致。
- 先运行上游最小复现。在隔离副本的 apps/host 执行 `node --import tsx --test src/{up-lock.test.mjs,drain-probe.test.ts,sql-probe.test.ts}`，6/6 通过。临时入口从 maintenance-drain.test.ts 选择不依赖 UI 桥的四项，截取 api-token.test.mjs 的服务锁和旧 endpoint 撤销段，按 databaseScanGrants.test.ts 的 WAL 夹具驱动原 databaseScanCore.ts。锁改为相对路径加载同一上游文件，扫描只加载原 SQL 常量，避免加载桌面工厂。没有启动完整上游服务。原始结果与临时测试入口留在忽略目录 `.codex-audit/host192/`，下表对应的 OLUME 测试已入库。
- 实测环境为 Node 22.22.3、pnpm 10.33.2、better-sqlite3 12.11.1、tsx 4.23.1、TypeScript 5.9.3。锁文件只增加 apps/host importer，复用既有版本。隔离目录使用离线冻结锁安装通过，跳过 Agent 和 Electron 下载。没有调整已有包版本。
- 仓库工作区清单会先校验所有 pnpm 项目。冻结树缺少 apps/account-service 登记，根命令在选定 Host 之前即报错。依据 [HANDOVER 的目录边界](../olume/HANDOVER.md) 在 scripts/test-workspaces.config.mjs 将既有账号来源快照登记为 external，未修改、复制或运行其服务。Host 的测试登记在显式 db 层。

## 逐项源码映射

下表的 Host 路径相对 apps/host/src，桌面数据库路径相对 apps/desktop/src/main/localDb。

| 行为 | 上游入口、实现或原测 | OLUME 实现与证据 | 状态 |
| --- | --- | --- | --- |
| SQLite 进程互斥 | packages/maker-core/src/runtime-owner-lock.js 与 .d.ts | Host 下同名两文件逐字节相同，database-preview.test.ts 验证互斥、释放及旧句柄 | direct-port |
| 服务和 owner 单独占用 | main.ts 的 acquireHostServiceLease、ensureRuntime，runtime-lock.ts、api-token.test.mjs | runtime-lock.ts 使用 OLUME 锁名，拒绝路径型 owner、链接和不可确认的锁。isolated-storage.test.ts 从第二个进程争锁并验证租约失效 | adapted-port |
| 维护等待与关闭顺序 | maintenance-drain.ts、test-support/maintenance-activity.ts、finish-host-shutdown.ts | 三文件原样保留，maintenance-drain.test.ts 保留四项原测。覆盖未知活动、到期、拒绝及撤销 | direct-port |
| 关闭时阻止新任务、等待在途请求 | main.ts、agent/owner-boundary.ts、managed-stop.test.ts | isolated-storage.ts 只挂真实扫描活动。直接使用关闭函数，回调替代桌面会话抑制。isolated-storage.test.ts 验证正常停止、断连、SIGTERM、释放失败顺序 | adapted-port |
| 数据库读取与取消 | assembly/database-scan.ts → agent/wave4/databaseScanGrants.ts → databaseScanCore.ts 及同目录 databaseScanGrants.test.ts | 同名读取核心仅调整导入并拒绝多硬链接。预览保留目录和文件身份、在途集合、取消及损坏归因。database-preview.test.ts 覆盖 WAL、错误、换库、并发、关闭和 owner 失效 | adapted-port |
| 预览 SQL、参数、截止日期 | 桌面 dbSlimmingScan.ts、dbSlimmingProcessProtocol.ts、ipc/maintenance.ts | 抽取 dbSlimmingScanCore.ts，保留原导出。SQL 与基线及 v192 均逐字相同。避开生产原生绑定工厂和日志依赖，桌面不导入 Host | adapted-port |
| 选库与启动 | main.ts 的 openHostOwnerDatabase、profile-path.mjs、桌面 startupCore.ts | scripts/isolated-storage.mts → main.ts → isolated-storage.ts → test-support/storage-profile.ts。只允许临时夹具，复用现有 modelDefaultsProfile.ts、migrationRunner.ts 与 sqliteVecTestUtils.ts。拒绝缺失、损坏及未来版本，禁止回落到用户路径 | intentional-divergence |
| 调用者授权与写操作 | server.mjs、control.mjs、assembly/request-document.ts、databaseScanOwnerCore.ts | 无外部传输或授权。只允许创建进程的父端请求聚合数据，拒绝 owner、路径、调度、恢复等字段或操作。无确认、备份选择、清理标记或重启 | intentional-divergence |
| 真正交接、恢复、账户与多窗口 | profileHandoverRecoveryCore.ts、maker-core/handover-gate、maker-shared 的 hostIpcRegistry、hostIpcDocumentPolicy、hostEventStream 和 hostChannelContract | 冻结树缺共享交接、IPC 契约与 startupCore。桌面 localDb/index.ts、schemaStartupPolicy.ts、backup.ts 的恢复和写入职责不变。未移植独立账号或后台服务 | blocked |
| 系统托管与产品接入 | service.mjs、app.cindy.host.plist、cindy-host.service、scripts/lifecycle.e2e.mjs | 不注册系统服务，不改桌面入口、打包、产品配置、遥测或回源策略 | not-started |

## 验收记录

| 命令或场景 | 结果 |
| --- | --- |
| 上述 Host 命令 | typecheck 通过，23/23 测试通过，根目录指定 db 工作区通过。默认结果见上。显式包含活动任务得到 3 条消息、36 字节。预览前后数据库文件和目录项一致 |
| 异常与重试 | 缺表报 INTERNAL，补回表可重试。损坏页首报 INTERNAL，再调用拒绝。换库、硬链接、符号链接、租约修订变化均使原请求失效。扫描中换库或关闭，观测到 reading 后为 closed，在途数归零 |
| 退出验证 | 发现父进程主动断开 IPC 时 Node 可能只触发 exit。改以 exit 回收无输出流的 Host，并处理创建进程失败。就绪前后断连与 SIGTERM 均覆盖，验收目录残留数为 0 |
| apps/desktop 下运行 `pnpm typecheck` 和 `XDT_MIGRATION_BASE_REF=756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b pnpm db:validate` | 通过。6 步校验覆盖 134 条 SQL、47 个运行时脚本及历史迁移身份，没有增加迁移 |
| apps/desktop 下运行 `node ../../node_modules/vitest/vitest.mjs run --no-cache --maxWorkers=3 src/main/localDb src/renderer/components/settings/__tests__/StorageManagementCard*.test.tsx src/main/__tests__/authPassiveSharedInstance.test.ts` | 140 文件，2,334/2,334 通过。桌面四个改动文件 ESLint 通过 |
| `node --test scripts/__tests__/{test-workspaces,package-args,test-related}.test.mjs` | 124/124 通过 |
| 桌面 olumeAnalyticsDisabled、olumeTapdbDisabled 和移动 olumeTapdbDisabled | Vitest 共 3/3 通过 |
| 跨平台静态检查 | dev-docs-contract 和 package-args 的平台筛选 12 项通过，部分与工作区脚本测试重合。procUtilRetry 8 项通过。三个 Linux Shell 文件通过 bash -n，核对 ICO、PNG 和 Windows x64、Linux x64/arm64 的 sqlite-vec 格式。子进程用 process.execPath，不经 Shell，传递 SystemRoot 及临时路径，读取进程沿用 windowsHide 和取消时强制退出 |

未实测 Windows、Linux、完整 CI、安装包、真实用户迁移、登录、多窗口、设备交接、断电或不可捕获的强制退出。Windows 下符号链接权限及信号语义不同，两项对应测试显式跳过。不能据此承诺异常断电后无临时文件。未跑五分钟真实超时。无需 UI 改动，没有界面验收。

## 后续整合与回退

1. 先在冻结基线上独立复跑以上命令，保留纯测试入口。共享 maker-core 提供上游 runtime-owner-lock 导出后，用该导出替换本地同源文件，先回归双进程抢锁和原租约撤销。
2. 以现有桌面 owner 路径、迁移身份、备份恢复和 schema 租约为准，统一上游 startupCore、handover-gate 和交接恢复。验证旧写者完全停止、新写者唯一、异常可回退，再考虑真实资料。保持账号实现唯一。
3. 接共享协议、事件流、调用文档身份和账号失效。先验只读，验证换号、窗口销毁和代次变化作废。生产入口禁止复用测试的空闲活动源或固定 owner。
4. 独立验证授权、确认、持久化回执、取消、恢复及跨平台托管，再决定是否开放写入与发布。当前回退可整体撤销专项提交，桌面沿用原入口和导出，无用户数据需要降级。
