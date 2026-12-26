# 插件自动化主机联验

2026-12-26。云仓基线 `650b7827a1775cd37ca051d10e285de1d0aa8764`。makecindy/cindy `olume-audit/v0.1.206` 对应 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0，XD Inc.，LICENSE 和 NOTICE 与云仓一致。公开仓提供客户端，无服务端实现。云仓已具备设备目录、授权和原子存储，缺少选机和运行租约路由。未改本地调度或插件同步。

## 源码与验证映射

上游文件相对于 `apps/desktop/src`。核心消费者 `main/device-link/pluginAutomationHostCore.ts` 的 Git blob 为 `d5d06b7f498209b83103d5164b197829931fc577`，`main/scheduler-host/pluginAutomationHostGuard.ts` 为 `78b17833f775997f1db88b6384e453155a118237`。实施前核对上述文件、下表入口和原测，上游 5 文件 225 项通过。

| 行为 | 上游实现及测试 | 云仓入口及验证 | 状态 |
| --- | --- | --- | --- |
| 已确认插件从命名空间构造 key | `shared/pluginIdentity.ts`、`main/cindy-brain/{scheduleSlot,deviceSyncSlot}.ts` 及各自原测，`main/localDb/schema.ts` | 复用 `services/plugin-market/upstream/protocol/src` 的插件 ID、组织名校验。排程留在桌面 | adapted-port |
| 账号切换取消、跨机选择、清除与 409 冲突 | `main/device-link/{pluginAutomationHost.desktop,deviceLinkApi,pluginAutomationHostCore}.ts`、`main/cindy-brain/pluginAutomationHostAccessCore.ts`、`main/__tests__/serverApiClient.test.ts` | `services/device-link/index.ts` → `plugin-automation-host.ts`，复用 `directory.ts`、统一宿主会话及 `apps/account-service/src/store.ts` 的原子写盘 | adapted-port |
| 调度申请、续租失败停止、结束释放 | `main/scheduler-host/pluginAutomationHostGuard.ts` 及其原测 | `services/device-link/plugin-automation-host.test.ts`，合成 HTTP 与 WS、并发、撤权和重启 | adapted-port |

## 桌面联验

统一宿主 `services/runtime.ts` 构建 Device Link 服务。使用官方 `deviceLinkApiBaseUrl`，同一地区同一账号的两台测试电脑各自登录并完成 WS hello。以 `Authorization: Bearer …` 调用以下接口。无需开启整机远控。仅使用合成会话，不连接正在使用的设备。

| 请求 | 结果 |
| --- | --- |
| `GET /api/device-link/plugin-automation-host?key=public%2Fcindy-contacts` | 初始 `{"revision":0,"selected":false,"isPrimary":false,"deviceName":null,"deviceId":null}`。已选择时同账号读取同一台设备，只有该设备是主机。 |
| `PUT /api/device-link/plugin-automation-host` | `{"key":"public/cindy-contacts","revision":0,"useThisDevice":true}` 选本机。改为 false 并给 `targetDeviceId` 选其他电脑，或给 `clearAnyDevice:true` 清除当前选择。单独 false 仅可清本机。成功返回同形，版本加一，旧版本 409，客户端应重新读取并确认。 |
| `POST /api/device-link/plugin-automation-host/run` | `{"key":"public/cindy-contacts","runId":"本次唯一标识","action":"acquire"}` 成功返回 `{"granted":true,"validForMs":30000}`。同一任务使用同一 ID 执行 `renew` 和 `release`。拒绝或释放后无执行权，返回 `{"granted":false,"validForMs":0}`。 |

- 键为 `public/<ghostId>`、`local/<ghostId>` 或 `org.<namespace>/<ghostId>`。`org.local` 不是独立组织。认证失败 401，未按当前会话登记、非桌面平台或跨机目标不可用 403，参数或组合无效 400。目标名字取目录当前别名或上报名称，客户端不能指定归属。组织名仅用于区分插件，接口不授予组织资源或执行权限。
- 服务复用 `CloudAuthenticate`、`sessions.isSessionActiveSync`、`DeviceDirectory.authorization` 和设备移除中的标记。读取请求体后再次校验会话、设备及登记代次。重新登录、撤权、移除、重新登记改变代次时，选择失效且保留版本。同一登记断线或服务正常重启后仍可用。服务不检查插件是否安装，插件同步、确认、执行和中止由桌面负责。
- **intentional-divergence**　私有后端没有公开租期、抢占和存储策略。云端按地区、账号和 key 持有一份选择及一个 30 秒租约。换机和清除立即阻止续租，旧授权尚在有效期时仅允许原设备原任务释放。授权失效时等待到期。这样新机最多延后一个租期。守卫以请求发出时刻减去 5 秒余量，约 8.3 秒后首次续租。每次调度使用新 UUID。仅保留最近一次租约记录用于拒绝重复申请，历史 runId 没有永久去重。
- 单写宿主在 `device-link/plugin-automation-host/<账号分桶>.json` 原子写入，按地区和账号生成文件名，不记令牌或会话 ID。每个账号最多 512 个键、2 MiB，清除后保留版本防止旧 CAS 复活。存储损坏仅拒绝对应账号，禁止重置为空后继续写。没有旧格式迁移。回退前先停止调度并等待旧租约结束，保留文件，旧版不提供该接口。系统时钟大幅跳变、集群多写和回滚到过期快照不在单实例保证范围内。

## 验证结果

macOS arm64、Node 22.22.3、pnpm 10.33.2，云仓根目录。`OLUME_CLIENT_SOURCE` 指向已有依赖并持有该提交树的本地桌面仓，`OLUME_V206_SOURCE` 指向已导出的上游源码根，内含工作区包链接。联验脚本核对关键入口与测试 Git blob，用临时源码副本与隔离 HOME，原测试和消费者均未改写。

```sh
node docs/upstream-parity/cloud-v206/automation.mjs
env -u NODE_USE_ENV_PROXY pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/device-link services/runtime.test.ts services/full-backup.test.ts
pnpm typecheck
```

- 5 组原测 225 项，另加 `automation-loopback.ts` 1 项，共 226/226。合成会话和任务函数接入原版 `createServerApiClient`、`createOfficialDeviceLinkApiFetch`、`createPluginAutomationAccounts` 和 `withPluginAutomationHost`，实跑 HTTP/WS。验证未选中时跳过、409、跨机 PUT 回读校验、等待旧机续租被拒、AbortSignal 中止、释放后新机仅执行一次、跨机清除后跳过。
- 初始 7 项接口用例在原基线均失败，路由返回 501。补齐后增加请求中重新登记及清除重选用例，专项 9/9。云端 20 文件 392/392，含 `services/runtime.test.ts` 的 PKCE、JWT、跨账号、移动平台拒绝、重启与登出，以及 `services/full-backup.test.ts` 的加密冷恢复。恢复后旧会话 401，原设备重登看到保留版本和空选择，不能续旧租。`pnpm typecheck` 通过。各轮有重叠。
- 上游原测用 Electron stub。本地使用合成设备、任务与账号。未启动真实 Electron 或独立 Host、未运行真实插件，未实测 Windows/Linux 客户端、线上网关、安装包及多机时钟。静态核对 `controllerPlatform.ts` 的 darwin / win32 / linux、Host 对同一账户消费者的复用、统一宿主路由、默认网关转发、已有打包入口和原子写盘的 Windows 分支。未更改线上、账户实现、计费、IM、总版本或部署配置。
