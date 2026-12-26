# 独立云 0.1.55 与桌面候选联验

2026-12-26，macOS arm64。两项独立云改动在隔离环境通过。桌面候选沿用现有接口即可，无需为这两个专项追加代码。正式安装保护、伙伴工作提示仍关闭，云服务未部署。

新增[运行前插件检查与租约联验](schedule-control.md)。默认命令已固定到桌面 `4351931a7f`，本页原快照使用 `--baseline` 复验。

## 来源与范围

- 云仓基线 `650b7827a1775cd37ca051d10e285de1d0aa8764`。伙伴修复 `c85b9c1fb90246fe33aa486e60d2c8e3cd3fe329` 与插件主机 `3220378ccb034bc943bf0ce617386aa96eb5daac` 在 `c4007716a55cdbaa961882db851f3f08a24229c9` 合并。云仓单独递增 patch，未修改桌面、依赖、生产配置或数据。
- 上游 makecindy/cindy v0.1.206，核验引用 `olume-audit/v0.1.206`，提交 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0，XD Inc.，保留 LICENSE 和 NOTICE。公开仓仅有客户端。上游原测、接口、存储与分歧详见[主机选择](automation-host.md)和[伙伴冷恢复](recovery.md)。
- 桌面固定导出 `f061e070be0244cd6bd2ee7c16f15838bd397871`，核对包含保存绑定 `08e511529bc05881aa2ca053c3be25f303ad0857` 及选机与执行守卫 `14a73c5a293064ccd45866329a9e551700da34ec`。候选的 `pluginAutomationHostCore.ts` 和 `pluginAutomationHostGuard.ts` blob 分别为 `4c1045e96c2e15bab6ca69755b9b0e139f880a6b` 和 `f630634d4eb959985849df8ba71a6d8ef1e49df5`。候选增加账户有效性和失效回调，必须单独运行。

## 从桌面输入到云端结果

桌面路径相对 `apps/desktop/src`。用 [candidate.mjs](candidate.mjs) 导出两仓已锁定的代码和原测试工厂，[candidate-loopback.ts](candidate-loopback.ts) 以合成网关完成本地 PKCE 登录、设备 WS hello 和 HTTP 调用。旧云由基线原版 Device Link 提供。守卫使用真实计时器，首次续租约 8.3 秒。

| 行为 | 桌面入口 | 独立云实现和实测结果 | 状态 |
| --- | --- | --- | --- |
| 确认、取消、选本机、跨机选取与清除 | `main/cindy-brain/deviceSyncSlot.ts`、`pluginAutomationHostAccessCore.ts` → `main/device-link/pluginAutomationHost.desktop.ts`、`deviceLinkApi.ts`、`main/serverApiClient.ts` | `services/device-link/index.ts` → `plugin-automation-host.ts`。GET/PUT `/api/device-link/plugin-automation-host`，只走官方账户入口。取消不写，过期选择要求重读，未登记目标不可选，跨机结果校验设备 ID | adapted-port |
| 从草稿到执行 | `main/cindy-brain/scheduleSlot.ts` → 渲染端 `pluginScheduleCreateIntent.ts` 和 `scheduleFormLogic.ts` → `main/maker-ipc/schedule.ts` 的 `maker:schedule:create` → `@cindy/maker-scheduler` 的 `runNow` 与 `main/scheduler-host/pluginAutomationHostGuard.ts` | 插件传入其他主机键无效，保存后保留 `org.acme/notes`。保存不申请租约，触发时 POST `/api/device-link/plugin-automation-host/run`。同一 runId 依次获取、续期和释放，运行记录成功一次 | adapted-port |
| 运行中换机 | `pluginAutomationHostCore.ts` 和守卫，第二个合成会话确认接管 | 新机抢先申请被拒。原机续租失败后中止并释放，新机随后只执行一次。30 秒排他租期为本仓策略，旧租未释放时需等到期 | intentional-divergence |
| 登出、移除设备、换账号 | 守卫的 `canDispatch`、`onInvalidated` 和 `accountCurrent` | `services/runtime.ts` 下分别登出和由另一台电脑 DELETE 移除。下次续租和释放均为 401，同名设备重登不继承选择。另触发本地账户失效，立即中止且不借新账户释放 | adapted-port |
| 连接和服务中断 | `main/device-link/index.ts` 中 `onStatusChange`、`teardownActiveLink`，与 `PluginDeviceSync` 同步状态 | 单独断 WS 时已登记会话仍可用 HTTP，模拟失去持有权执行 `reset()` 后返回 `SYNC_OFFLINE`。重连后可重读。停机时新任务跳过，在途任务续租失败中止，释放未送达时重启仍拒绝重复领租 | adapted-port |
| 旧云、旧回执 | `pluginAutomationHostAccessCore.ts`、`prepareCrossDeviceSelection` | 基线服务实际返回 501，插件读取得到 `AUTOMATION_HOST_UNAVAILABLE`。绑定任务跳过，无绑定任务照常执行。缺少 deviceId 的旧回执不允许跨机更改 | adapted-port |
| 伙伴同机接管与冷恢复 | `main/companion-cloud/runtime.ts`，blob `a2059ed87a35d5da0968a248fb81c72703c14c3b` | `services/companion-cloud/model.ts`、`retirement.ts` 与 `services/full-backup.test.ts`。受保护的旧认领不能靠成功回执重放恢复权限。测试开关开启时使用首次安装与版本，冲突不删条件重试。账户显式删除保留原合同 | adapted-port |

## 复验

在有 Git 历史及已按各自锁文件安装依赖的云仓执行。Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。`CANDIDATE_DESKTOP` 指向含上述候选和历史提交的桌面仓，候选锁文件 blob 为 `c14f68e0837ffeccd30411e6850574576ea5ae6d`。`OLUME_CLIENT_SOURCE` 指向保留历史引用与依赖的桌面仓。`OLUME_V180_SOURCE`、`OLUME_V192_SOURCE`、`OLUME_V206_SOURCE` 指向相应上游导出源码根，含所需工作区链接。使用本地源码，临时 HOME 和回环服务，无需正式登录。

```sh
node docs/upstream-parity/cloud-v206/candidate.mjs "$CANDIDATE_DESKTOP" --baseline
node docs/upstream-parity/cloud-v192-desktop/verify.mjs "$CANDIDATE_DESKTOP" --candidate
env -u NODE_USE_ENV_PROXY pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 --hookTimeout=60000 \
  services/companion-cloud services/bot-worker.test.ts services/bot-auth-bridge.test.ts \
  services/device-link services/runtime.test.ts services/full-backup.test.ts
pnpm typecheck
```

- 候选 11 文件 302/302，含 10 个原测试文件 294 项和 8 项跨仓回环。首条命令末尾加 `--loop-only` 可单跑回环。
- 0.0.64 `9d35f070a25ea7f3f408b469e82a5ef79d48bd59`、0.0.65 `756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b` 和候选，JSON / SQLite × 开关合计 12 组。50 项通过，18 项因关闭协商按原条件跳过。混合版本 80/80。旧版缺少本地测试入口，沿用[既有脚本](../cloud-v192-desktop/verify.mjs)的测试接线及冲突断言适配。
- 云端 87 文件 941/941，零跳过。首次 `external-companions-interop.test.ts` 在准备阶段超过默认 10 秒，复跑仅放宽准备时限至 60 秒，原 10 项与其余测试均通过。云仓类型检查通过。以上与专项测试有重叠，不合计。

## 边界与回退

- `blocked`　正式启用仍待真实桌面双机、混合升级回退及客户端打包验收。未声明 `companionInstallRetirementVersion` 或 `workNotificationsVersion`。从未协商保护的旧端仍可能同机误停用，受保护时部分旧端正常停用可能返回 409。遇到冲突需重新确认主力。
- 测试复用候选调度器与内存存储、表单工厂、真实 IPC 处理函数和云端运行时。Electron 网络适配、窗口、确认操作、应用会话事件和实际任务回调用合成端口。调度摘要使用内存 SQLite 独立投影。未实测完整 Electron、实际插件、桌面持久化重启、独立 Host、Windows/Linux、跨物理设备、真实模型、账号、IM 或线上部署。云端类型检查不包含临时桌面测试副本。
- 单写云服务回退前先暂停绑定任务，待旧租释放或期满，保留选择文件。旧云不提供选机，切回后绑定任务会跳过。保持原有伙伴存储和已受保护的绑定记录，禁止通过去掉安装条件消除冲突。上线前需单独评估退回旧代码后重现的回执风险。
