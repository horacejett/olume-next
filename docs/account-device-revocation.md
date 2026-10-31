# 账户设备会话撤销注入

2026-10-31，专项 A。基于账户候选 `2b46473ee4dcc349fee83259d527f4611f08396c`，分支 `codex/cloud-account`，账户包 patch 为 `0.0.9`。本批独立提交，仅修改账户鉴权/会话实现、测试、版本与此报告；没有改构建器、根合同、根版本或锁文件。统一宿主和 B 的设备目录/WS 接线由总控与 B 完成。

## 接线与行为

入口与 `createCloudAuthenticate` 位于同一个 [cloud-authenticate.ts](../apps/account-service/src/cloud-authenticate.ts)：

```ts
const authenticate = createCloudAuthenticate(sessions);
const revokeDeviceSessions = createCloudRevokeDeviceSessions(sessions);
// revokeDeviceSessions(actor: CloudPrincipal, deviceId: string): Promise<void>
```

两个工厂使用与账户路由相同的 sessions。业务模块仅接收这两个函数，不获得 store、签名密钥或无条件 `revoke`。无需新增根合同签名；返回函数按现有 `CloudPrincipal` 结构类型兼容 B 的注入参数。

`actor` 必须来自服务器调用 `authenticate(accessToken)` 的结果，不可从请求正文反序列化为可信身份。撤销方法不重新解析 JWT：它在存储事务执行时重验 actor 对应会话的存在、到期、issuer、账户 region，并逐项核对固定 ownerId、region、sessionId、deviceId，以及有限且未到期的 principal.expiresAt。无效 actor 统一拒绝 `UNAUTHORIZED` / 401，不发生删除。

校验和删除在 [sessions.ts](../apps/account-service/src/sessions.ts) 的同一个 `store.transaction` 中完成，复用原先持久化再发布的事务实现。按当前验证通过的固定 owner + region + 目标 device 删除全部匹配会话，包含不同 issuer 遗留的同设备记录；不依赖模型绑定、membership、网关用户或请求自报 owner。其他设备、其他 owner、账户档案和模型绑定保持不变。

成功意味着事务已提交。目标设备的 access JWT、refresh/轮换重试令牌和 inference token 都因会话记录不存在而失效。有效 actor 对没有会话的目标重复调用成功；删除自身设备后 actor 本身失效，再次调用须重新登录。写入失败会拒绝 Promise，内存和原持久快照保持一致，B 不应继续按成功路径删除目录。

会话刷新与撤销沿同一个存储队列串行：先刷新的结果随后仍被删除；删除后刷新不能复活会话。同设备重新登录在撤销前提交也会被删除；在撤销后完成真实登录可取得新的随机 sid。测试故意不推进时钟，证明这一判断不依赖 JWT `iat` 或时间戳推断新会话。

## 验证

[cloud-authenticate.test.ts](../apps/account-service/src/__tests__/cloud-authenticate.test.ts) 新增 9 项（含 3 个参数化场景）：

- 固定 owner/region/device 全量撤销，其他 owner/设备隔离，推理与刷新同时失效。
- 错 owner、错 region、错 actor.deviceId、未知 sid、到期/NaN/无限 principal 均拒绝且无部分删除。
- 验证后存储中的 actor 到期、issuer 改变或账户 region 改变时拒绝。
- actor 退出先排队而尚未提交时，随后撤销仍在事务执行时拒绝，防止先读后写竞态。
- 刷新先提交、删除后刷新、同设备新登录前后顺序以及删除自身设备。
- 持久化失败原子回滚；成功提交快照重建后目标会话仍不存在。

BDD 过程：先加测试，旧实现 4 项通过 / 新增 9 项因入口不存在而失败；实现后同文件 13 项通过。全部在合成内存状态、真实签名与现有事务中执行，不联系网关或真实用户数据。

```sh
pnpm exec vitest run apps/account-service/src/__tests__/cloud-authenticate.test.ts --maxWorkers=1 --minWorkers=1
pnpm --filter @olume/account-service test --maxWorkers=2 --minWorkers=1
pnpm --filter @olume/account-service typecheck
git diff --check
```

macOS arm64 / Node 22.22.3 / pnpm 10.33.2：定向 13 项通过；全账户 **8 文件 / 133 项通过，3.98 秒**；typecheck 与 diff 检查通过。code-simplifier 复核只覆盖本批：复用 `requireSession` 和存储事务，一个短验证/删除方法，工厂直接导出受限函数，无额外包装层、HTTP 接口、数据库或 schema 迁移。

## 接入边界

B 在回调成功后负责断开对应连接并删除设备目录；须自行串行协调该设备的删除/重新登记。账户回调提供账户事务边界，不持有 B 的目录锁，不操作 WS，也不把重新登录之后签发的会话永久封禁。调用失败不能宣称设备删除完成；回调成功后 B 自身清理失败的补偿与持久恢复仍由 B 实现。

本批尚未验证 B 真实入口、WS 断连、统一宿主、跨模块恢复或服务器部署。上一批 0.0.8 独立产物及演练记录保留，构建脚本与部署模板未修改，也没有重新生成旧候选产物。总控整合时更新公共 CHANGELOG/项目状态并验收完整删除链路。
