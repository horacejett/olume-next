# 共享任务访客连接与 4410 恢复

2026-12-21 对照桌面 `4c171a00e9` 与上游 v0.1.192（`1387bd356f`，Apache-2.0）。[上游 #21517](https://github.com/makecindy/cindy/commit/515cabe69da9e18077fc11c1c76cc3cdd7c3c79b) 包含两项独立变更。**已合入宿主端的成员快照兼容，访客专用连接恢复仍待 Agent Net 接入。** 本次只记录核验结果，未改变设备注册或连接行为。

## 已接入的边界

- `171c340e74` 的 `sharedTaskAccess.ts` 允许在任务快照修订号增加、成员版本不变时追加该成员的设备。相同快照修订号的冲突、成员版本回退、同版本移除或替换设备、成员账户变更仍被拒绝。既有设备的权限继续按已验证快照判断。
- 访客列表由桌面 `apps/desktop/src/main/device-link/` 下的 `sharedTaskIpc.ts` 调用 `sharedTaskCommands.ts` 和 `sharedTaskApi.ts`，再由 `packages/device-link/src/sharedTaskApi.ts` 获取账户可见的共享任务。列表本身不提供单任务传输凭据。
- 桌面 `device-link/index.ts` 创建的是普通 `DeviceLinkClient`。另一处 `providerShareCrossRegion.ts` 管理跨区供应商分享，不承载共享任务访客连接。普通客户端的 4410 表示设备登记已被移除。`packages/device-link/src/client.ts` 的 `handleDisconnect` 停机并记录 `device-removed`，前台唤醒和刷新令牌不能重启它。上游 v0.1.192 的普通客户端也通过 `markRegistrationRemoved()` 停止连接。不能用任务列表触发整机重新注册。

## 上游恢复条件

上游桌面 `device-link/agentNetSharing.ts` 的 `listAgentNetSharedTasks` 按服务来源和身份检查当前路由。已有成员标识、路由仍有效且对应任务出现在该来源列表时，才进入 `reviveMemberConnection`。仅当该专用连接的异常为 `device-removed`，且服务端 `serverRetryAt` 已到期，才调用 `dropConnection` 和 `installRoute`。未到期时保留原连接，等待后续列表刷新。这个限流判断也适用于已调用同一恢复函数的供应商分享。

列表不完整且任务缺席时保留访客状态并标记不可用。完整列表确认任务缺席时退役路由。当前已退役或已被替换的路由不会被旧列表重新激活。独立路由还需校验所属账户、身份和成员，不得回落到主连接。

## 离线证据

- `tsc --noEmit -p packages/device-link` 通过。Vitest 桌面 `sharedTaskAccess`、`sharedTaskHost`、`sharedTaskApi`、`sharedTaskCommands` 共 87 项通过。协议包的 `sharedTaskApi`、`sharedTaskListPoller` 共 27 项通过。`client.test.ts` 定向运行 `stops automatic reconnect after device removal and permits a new login lifecycle` 1 项通过，用模拟 WebSocket 确认停机和新登录周期。合计 115 项，未运行整套客户端测试。
- 对 `515cabe69d^`、`515cabe69d` 和正式标签分别从原始 TypeScript 提取 `keyOf`、`originKey`、`listIdentityKey`、`isRemovedPrivateHostRoute`、`listAgentNetSharedTasks`、`reviveMemberConnection`、`dropConnection`，在内存中模拟任务列表、时间、安装和退役。依次输入不完整空列表、正常列出但鉴权失败、4410 且 180 秒限流仅过 30 秒、累计 190 秒后再次列出、完整空列表。三版的专用重建调用次数依次为 0、1、1，退役调用均为 1 次。模拟只验证分支选择，未建立真实连接。
- 将上游 `agentNetSharing.ts` 和 `packages/device-link/src/routedClient.ts` 分别作为单一虚拟入口，以现有各自项目的 tsconfig 和工作树依赖运行 TypeScript 语义检查，分别出现 80、107 条诊断，包含连带错误。前者缺少共享凭据库、`AgentNetSharingClient`、`AgentNetSharingTransport`、中继客户端和账户生命周期等。后者依赖 `OutboundSendGuard`、`DeviceLinkReplacedEvent`、传输认证拒绝事件、独立连接生命周期等。仅复制两行补丁无可调用入口。

## 下一批验收

按上游成组接入设备传输和 `RoutedDeviceLinkClient`，再接入共享凭据库、来源同步、限流及专用传输，最后绑定桌面访客列表。对自有服务另核对专用传输授权和撤销合同。届时直接运行 #21517 的 `agentNetSharing.test.ts` 两项原测，验证不完整列表、重新列出、移除退役和 HTTP 429 的 Retry-After，并复跑普通设备 4410 停机测试。本次未运行该两项完整上游原测，未接生产服务、真实账户或实机。
