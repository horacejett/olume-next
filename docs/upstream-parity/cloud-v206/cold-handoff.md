# 本人跨机交接与调度冷恢复

2026-12-26，独立云 0.1.55 候选，本机专项通过。云端仍未部署。插件主机租约到期才允许新机执行。队列可以恢复交接正文，重启后旧回执不能再次授权。离线完成遇到写入后丢回执，重启只补尚未完成的操作。

**旧版兼容范围**　v206 发送端可以向本次固定的 OLUME 接收端投递普通会话消息，前提是接收端能回连校验。禁止回连时，发送端探测一次就返回 `UNSUPPORTED_CAPABILITY`，不发送正文。旧桌面 `e9feb7e392` 没有上游 `taskActionLease` 单向交接协议。这里的 30 秒租约属于插件自动化主机，不能替代交接授权。

桌面 `92758c795e` 和 `378ab54673` 已支持普通会话单向租约。新旧互通与两版中继结果见[整合验证](model-sharing-integration.md)。

## 基线与新增证据

- 云仓 `2b8561883e7f284865a93bc4662c2a3f54cc41c4`。[原 8 项](integration.md)和[运行前检查 5 项](schedule-control.md)已经验证账户、主机选择、续租、取消、服务重启及旧云兼容。原回环的调度任务保存在 `makeHarness` 内存中，SQLite 仅用来读主机摘要。本轮把调度、运行、会话、交接队列和离线操作串到同一组重启测试中。
- 桌面固定 `e9feb7e392d302244e48da6df0acd622ff89a8ce`。只读 Git 导出，锁文件 blob `c14f68e0837ffeccd30411e6850574576ea5ae6d`。两台合成电脑各建自己的日程和 SQLite 库，经 `createBetterSqliteDatabase`、`loadSqliteVec`、`runMigrationReplay` 迁移到 `0136_task_inbox_state.sql`。两机日程独立，云端只协调主机和租约。
- 上游 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，本地核验引用 `olume-audit/v0.1.206`，提交 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。Apache-2.0，Copyright 2026 XD Inc.。保留 LICENSE、NOTICE 和上游来源。上游公开客户端没有独立云的服务实现。混合测试使用既有 esbuild 0.28.1 临时装配原发送端与回执校验分支，执行前核对 80 个源码文件的 Git blob 及许可证、锁文件，复用固定桌面的 Device Link 和 Zod。未向发行包加入上游载荷。
- [脚本](candidate.mjs)逐段启动新的 Vitest 进程，临时 HOME、TMPDIR、账户数据、数据库和合成请求在整次运行结束时删除。各阶段独立登录，无令牌跨进程传递。时间只模拟 `Date`，HTTP、WebSocket、SQLite、原子文件写入和插件裁决 Worker 实际运行。

## 五次启动的预期与实测

| 阶段 | 输入与动作 | 通过条件 |
| --- | --- | --- |
| `write` | A 确认主机，插件草稿经表单和 `maker:schedule:create` 保存。实际 `runNow` 领租，停在 `will-schedule-run`。用 SQLite 在线备份保留在途状态，先停云再取消原实例 | 快照含一条 `running`。释放已尝试且没有到达云，迟到放行未触发执行。B 独立保存同组织键日程 |
| `takeover` | 重开原云数据和 B 库，B 选机版本从 1 到 2。旧租未过期时触发一次，时钟到第 31 秒再触发。A 向 B 绑定的持续会话交接，离线缓存中点击完成 | 首次 `HOST_LEASE_DENIED`，无插件检查。随后只放行、执行、释放各一次。同一交接重复投递返回 `DELIVERY_UNKNOWN`，只入队一次。离线意图已写盘，无远端写入 |
| `disconnect` | 重载 B 队列与 A 的离线意图，同时触发两次重放。B 已写入 `readAt`，回传前停止 A 客户端并断开套接字 | 两次重放共用同一请求。主进程映射为 `DEVICE_LINK_NOT_CONNECTED`，已读已提交，尚未清提醒或设置 `inboxHandledAt`，离线意图保留 |
| `replay` | 再开库、重连和并发重放 | 原运行 ID 和已读时间逐值不变，不再写已读。仅向 B 清一次提醒、写一次会话处理时间，镜像一致，离线意图清空。再触发无请求，会话保持活动 |
| `verify` | 新进程核对已读与处理时间、空意图。写入新活动后再提交旧完成时间。第 61 秒用 A 快照启动原调度器 | 旧条件写返回 `PRECONDITION_FAILED`，新活动、原已读及处理时间保留。A 原运行 ID 从 `running` 转为 `interrupted`，没有重派 |

后三次启动都重读原入队项，检查来源、正文、交接 ID 和 `taskActionRequiresAuthorization`。原内存授权消失，派发守卫拒绝并返回 `TASK_ACTION_AUTHORIZATION_REQUIRED`。重投原请求经回连校验得到 `UNSUPPORTED_CAPABILITY`，未再入队。离线完成仅处理收件箱，不会授权执行排队消息。

## 源码与状态

桌面路径从 `apps/desktop/src` 开始。验证实现见[冷恢复](candidate-cold.ts)、[双向中继](candidate-relay.ts)、[混合发送端](candidate-mixed.mjs)。本批只改验收脚本与记录。

| 行为 | 上游与桌面入口、原测 | 云端与采用方式 |
| --- | --- | --- |
| 真实调度落盘与接管 | `main/scheduler-host/{storage,pluginAutomationHostGuard,index}.ts`、`main/maker-ipc/schedule.ts`、`packages/maker-scheduler/src/engine/scheduler.ts`、`storage.db.test.ts` | `adapted-port`。沿用插件选机、运行守卫和真实 Drizzle 存储。`services/runtime.ts` 的 `/api/device-link/plugin-automation-host` 与 `/run` 接入 `services/device-link/plugin-automation-host.ts`，未改排他范围 |
| 同账户普通会话交接 | `main/mcp-integrations/sessionHandoffRemote.ts`、`main/maker-ipc/{sessionHandoffIpc,register,remoteTaskActionReceipt,taskActionAuthorization}.ts`。上游另有 `sessionHandoffCore.ts`、`taskActionLease.ts` 和相应原测 | `adapted-port`。`services/device-link/service.test.ts` 的双向客户端装配接入 `/api/device-link/ws`。用原协议 `maker:session:handoff` 能力查询、投递和反向 `validate-task-action`。原协议发送端及回执校验代码在临时目录直接复用 |
| 交接持久化 | `main/localDb/agentInputQueueSnapshots.ts` 和 `agentInputQueueSnapshotsPersistence.test.ts` | `adapted-port`。复用原 `queued` 工厂和真实写入、等候提交、重载、授权守卫。测试端口只代替模型与队列执行器 |
| 离线完成、重复与冲突 | `main/device-link/{offlineInboxIntentStore,ipc}.ts`、`renderer/features/device-link/{offlineInboxIntentsStore,offlineInboxReplay,refreshRemoteSessions}.ts`、`scheduleRunReadSync.ts`、`main/localDb/{mapper,inboxHandled,ipc/sessions}.ts`，原测 `offlineInboxIntentStore`、`offlineInboxReplay` | `adapted-port`。经实际中继访问调度列表、侧栏索引、标已读。会话端口取原映射和 `writeSessionPatch` 条件写，错误按原 `rethrowDeviceLinkError` 映射。尝试完整设备 IPC 装配时，隔离导出环境无法解析远程 SSH 路径中的 `ssh-config`，因此仅装入本轮需要的原函数 |
| 上游单向交接租约 | 上游 `sessionHandoffCore.ts` 声明 `taskActionLease: 1`，`remoteTaskActionReceipt.ts` 与 `taskActionLease.ts` 管理客户端续租、撤回和结算 | `not-started`。固定桌面只声明 `taskActionVersion: 1`。云端无权代替两端声明或签发。保留双向校验，单向受限时停止。后续须在桌面收发端一起移植并复验撤回、排队和重启 |
| 实机与完整应用 | Electron 窗口、完整 Host 分发及安装包 | `blocked`。本次仅允许本机临时数据和合成设备。未改部署、服务版本、依赖、正式协商或桌面工作树 |

## 复验

在独立云仓根目录运行。`CANDIDATE_DESKTOP` 为已有依赖、含上述 Git 对象的桌面仓。混合模式另需 `OLUME_V206_SOURCE` 指向上述 v206 的本机源码导出，保留 `node_modules/@cindy` 到导出包的工作区链接。缺源码或身份不符时停止。无需正式账户。

```sh
node docs/upstream-parity/cloud-v206/candidate.mjs "$CANDIDATE_DESKTOP" --cold --typecheck
node docs/upstream-parity/cloud-v206/candidate.mjs "$CANDIDATE_DESKTOP" --cold-only
OLUME_V206_SOURCE="$CINDY_V206" node docs/upstream-parity/cloud-v206/candidate.mjs "$CANDIDATE_DESKTOP" --cold-only --mixed --typecheck
node docs/upstream-parity/cloud-v206/candidate.mjs "$CANDIDATE_DESKTOP"
node docs/upstream-parity/cloud-v206/candidate.mjs "$CANDIDATE_DESKTOP" --baseline
env -u NODE_USE_ENV_PROXY pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 --hookTimeout=60000 \
  services/device-link/plugin-automation-host.test.ts services/device-link/service.test.ts \
  services/runtime.test.ts services/full-backup.test.ts
pnpm typecheck
```

- macOS arm64，Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7、TypeScript 5.9.3。新候选 5 个冷启动阶段通过，另跑 21 文件 607/607，含 20 个桌面原测文件 594 项和原 13 项回环。混合模式另跑 5 阶段。逐段按名称选择，日志中每段排除的 13 项在完整套件中运行。旧集成 `4351931a7f` 为 454/454，旧候选 `f061e070be` 为 302/302。云端专项 113/113。回环和云仓类型检查通过。混合模式校验 TypeScript 调用边界，上游临时打包的 JavaScript 以实际互通验证。各组存在重叠。
- 上游原测在独立导出目录以 Vitest 单 worker 运行。`storage.db` 135、`sessionHandoffIpc` 57、`agentInputQueueSnapshotsPersistence` 41、`offlineInboxReplay` 24、`offlineInboxIntentStore` 4，共 261/261。另跑 `sessionHandoffRemote` 64、`remoteTaskActionLease` 5、`taskActionLease` 8，共 77/77。首轮缺 DB Worker 构建配置与向量扩展，补齐后仍有两个超时和一个计时器错误。恢复临时 CommonJS 目录与模块解析后全过。使用本机与上游 LFS 指针 SHA-256 一致的 macOS 扩展 `193e480c50b59a55977d166f4aaf0e1bc8832d6963516e5950f39e4d2ce0b793`。两个仓的原测数和迁移历史不同，未将上游测试数当成桌面覆盖数。
- 未测真实双机、真实插件／模型、完整启动队列消费、物理断电、反向混合版本、Windows/Linux 或安装包。静态核对扩展加载路径和 Linux x64/arm64、Windows x64 对应 Git 载荷。回环保留合成可见性、连接接受、Electron 端口、持续会话建档、通知响应及普通非 IM 会话。离线由缓存断开状态驱动，丢回执则实际断开本机连接。未接触生产账户、旧业务、计费或在用 IM。回退到原测试只需去掉冷恢复参数，无服务或数据迁移。
