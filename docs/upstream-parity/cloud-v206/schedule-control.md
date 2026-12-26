# 运行前插件检查与主机租约联验

2026-12-26，独立云 0.1.55 候选。新增 5 项隔离回环，保留[原 8 项与旧云兼容验证](integration.md)。检查等待期间不能重复领租，退出后当前主机可用新 runId 领取。仅调整验收脚本和记录，服务实现、版本、依赖及正式开关均未变动。

## 固定来源

- 云仓 `a5e993faa16085c0ce101938f662d11baddfe9f4`。`services/runtime.ts` 和 `services/device-link/plugin-automation-host.ts` 的 Git blob 分别为 `a861f83c1dfaf885bbd54353d39a08c82f1a341f`、`dc7b9ef260c241719e91610e7033ce2b55503414`。租期、选机版本、设备登记及恢复约束见[接口记录](automation-host.md)。
- 桌面集成提交 `4351931a7f77d1456ab0f46edbd05f4d73f1d050`。每次验证草稿保存 `08e511529bc05881aa2ca053c3be25f303ad0857`、主机守卫 `14a73c5a293064ccd45866329a9e551700da34ec`、插件检查 `9ea7489e8713563fe0e22f2c53d7c8649d5cbbdc` 都是祖先。旧候选 `f061e070be0244cd6bd2ee7c16f15838bd397871` 可独立复验。使用 Git 导出的固定文件，依赖复用已经安装的工作区，锁文件 blob 为 `c14f68e0837ffeccd30411e6850574576ea5ae6d`。
- 上游 makecindy/cindy v0.1.206，核验引用 `olume-audit/v0.1.206`，提交 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0，XD Inc.。核对 LICENSE、NOTICE 和公开源码。原版 `subscriptionGateway.test.ts` 210 项、`scheduleControlPointGate.test.ts` 5 项在本地上游导出副本运行，215/215。上游没有公开私有协调服务，独立云继续复用原有实现。

## 入口与实施

相对路径从桌面 `apps/desktop/src` 开始。团队临时回环的 5 个场景已移入 [candidate-control.ts](candidate-control.ts)。[candidate.mjs](candidate.mjs) 从固定快照提取实际函数、调度器装配和启动参数，在导出目录内组合测试。缺失所需提交或入口时直接失败。保留旧候选的 [candidate-loopback.ts](candidate-loopback.ts)，共用合成登录、WS hello、设备确认、IPC 保存、换机及清理流程。

| 行为 | 桌面源码与原测 | 跨仓检查 | 状态 |
| --- | --- | --- | --- |
| 保留授权实例及主机键 | `main/cindy-brain/scheduleSlot.ts`、`pluginScheduleCreateIntent.ts`、`scheduleFormLogic.ts` 及同名原测，`main/maker-ipc/schedule.ts` | 使用声明并获准的 `will-schedule-run` 组织插件，预填 `preRunCheck` 后经真实 `maker:schedule:create` 保存。核对 `org.acme/notes`、实例 ID、草稿建议的 `onFailure=allow`。保存前无任务，触发前无租约 | adapted-port |
| 先验证主机再等待插件 | `main/bootstrap-electron.ts` 的启动参数，`main/cindy-brain/index.ts` 的筛查与实例解析，`main/scheduler-host/index.ts` 的运行器，`schedulerQueueWiring.test.ts` | `withPluginAutomationHost` 经官方账户入口申请租约，`withScheduleLock` 内调用 `screenScheduleRun`。向指定实例投递一次，核对完整草稿指令、任务 ID 和检查 ID，回复前无执行 | adapted-port |
| 裁决、通知及取消 | `subscriptionGateway.ts`、`scheduleControlPointGate.ts`、`pluginAutomationHostGuard.ts` 及同名原测 | 独立 Node Worker 发送合成 `event-verdict`，真实网关处理。读取内存调度器运行记录。迟到放行不重启，阻止只通知一次 | adapted-port |
| 租约排他及换机 | `pluginAutomationHostCore.ts`、`services/device-link/plugin-automation-host.test.ts` | 云端实跑 `POST /api/device-link/plugin-automation-host/run`。等待期间按原 runId 和其他 runId 各申请一次，均被拒绝。退出后最近一次原设备同号请求不可重放，当前主机以新 runId 成功领取并释放 | adapted-port |

## 五个场景

| 输入 | 预期与实测记录 | 执行次数 | 失败通知 | 关键证据 |
| --- | --- | ---: | ---: | --- |
| 允许 | `success` | 1 | 0 | 等待首次真实续租成功再放行 |
| 跳过 | `skipped` | 0 | 0 | 记录插件决定和 `HOST_VERIFIED` |
| 阻止 | `failed` | 0 | 1 | 记录插件决定和 `HOST_VERIFIED` |
| 检查中暂停 | `aborted` | 0 | 0 | 任务状态为 `paused`，释放后收到放行无效 |
| 检查中换主机 | `aborted` | 0 | 0 | 第二设备确认接管后抢租被拒。旧机续租被拒并释放，旧机不能用新号领取，新机可以。迟到放行无效 |

每项仅产生一条运行记录，结束后在途数为零，脚本执行器从未启动。沿用单写服务 30 秒租约，放行与换机使用实际计时器。最近一次租约的防重放范围限定在同一设备授权，未引入永久去重。

## 可重复验收

macOS arm64，Node 22.22.3、pnpm 10.33.2、TypeScript 5.9.3、Vitest 3.2.7。在独立云仓根目录运行，`CANDIDATE_DESKTOP` 指向已有依赖、历史完整的桌面仓。无需临时脚本、外部服务或真实登录。

```sh
node docs/upstream-parity/cloud-v206/candidate.mjs "$CANDIDATE_DESKTOP" --typecheck
node docs/upstream-parity/cloud-v206/candidate.mjs "$CANDIDATE_DESKTOP" --loop-only
node docs/upstream-parity/cloud-v206/candidate.mjs "$CANDIDATE_DESKTOP" --baseline
env -u NODE_USE_ENV_PROXY pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 --hookTimeout=60000 \
  services/device-link/plugin-automation-host.test.ts services/runtime.test.ts services/full-backup.test.ts
pnpm typecheck
```

- 集成版 16 文件 454/454，含 15 个原测文件 441 项和 13 项跨仓回环。旧候选 11 文件 302/302，其中 8 项回环。均含旧云 501、绑定任务跳过、普通任务继续和旧回执缺少设备 ID 的检查。各次运行有重叠。
- 独立云专项 3 文件 84/84，云仓类型检查通过。集成版与旧候选的回环类型检查均通过。`--typecheck` 在执行前对生成的回环及其导入链使用桌面严格配置和云宿主 Node 22 类型检查。单独的云仓 `pnpm typecheck` 不含临时桌面文件。
- `blocked`　未实测真实 Electron 窗口、物理双机、实际插件、Windows/Linux 和安装包。真实入口只取本次所需函数和调度装配，未启动完整应用。授权资料、网关身份、执行器、通知和 Worker 裁决使用合成样本。未访问在用 IM、付费模型或生产服务，未发布。伙伴安装保护与工作提示的正式协商仍关闭。回退验收入口使用 `--baseline`，无需回退服务或迁移数据。
