# 推送发送前的账户会话复核（2026-11-02）

后续状态：[V5 专项](account-status-v5-2026-11-02.md) 已把持久 disabled 接入共享 active()，因此该 hook 现已拒绝停用账户；本报告以下保留初次 V4 交付证据。

供总控 APNs 候选 `018e53a99` 接线的独立账户增量，不含 push、runtime、根 contract、版本或部署修改，不依赖本轮尚未提交的 account-create/account-revoke-sessions。

## 接口

```ts
sessions.isSessionActive(
  identity: Pick<CloudPrincipal, "ownerId" | "region" | "deviceId" | "sessionId">,
): Promise<boolean>

createCloudIsSessionActive(sessions)
```

factory 位于 `apps/account-service/src/cloud-authenticate.ts`，保持现有只注入单个能力的方式，不暴露 store。`sessions.ts` 每次读取当前 store，复用 `active()` 的会话存在、会话期限、issuer 和账户 region 检查，再严格匹配 sessionId/ownerId/deviceId/region。未知身份、错误归属、注销、同设备新登录替换、设备撤销和服务端会话过期均为 false。纯读不签发令牌、不写盘、不访问网关。

identity 应来自已验证且加密保存的推送注册记录，不能接受本次未鉴权请求的自报 owner。发送端每次发送前重新 await；true 是调用时刻的有效性，不能跨队列缓存为长期授权。存储读取异常会 reject，发送端必须失败即不发送，不能把异常当 true。读取不是一个覆盖外部 APNs 网络调用的锁；读取后发生撤销仍须由发送端的取消/队列策略处理，不能声称不存在跨网络 TOCTOU。

函数刻意不接收 `expiresAt` 和 JWT：已验证 access JWT 一小时到期后，仍有效的持久 refresh 会话应继续为 true；持久 session 的 expiresAt 到期立即为 false。区域/issuer 与当前配置不符同样拒绝，无刷新或后台重新签发副作用。

**持久账户停用尚未实现**：V4 AccountRecord 无 disabled/status 字段，现有 active() 也无停用判断。本 hook 没有独立发明状态或绕过原校验，不能宣称已验证“停用”场景。后续引入停用时须统一扩展 active() 和登录/签发、状态格式/迁移合同，hook 才会共享该拒绝条件；当前已经撤销或不存在的会话返回 false。此缺口不以一次会话撤销替代。

## BDD 与结果

先添加 `session-active.test.ts`，6 项因 factory 缺失按预期失败；实现后测试通过，未改变原鉴权测试断言。所有账户、加密密钥、网关记录和持久文件均为临时目录合成数据。

| 验证 | 结果 |
| --- | --- |
| `pnpm exec vitest run apps/account-service/src/__tests__/session-active.test.ts apps/account-service/src/__tests__/cloud-authenticate.test.ts --maxWorkers=2` | 2 文件，19/19 通过，其中新 hook 6 项 |
| `pnpm --filter @olume/account-service typecheck` | 通过 |
| `pnpm exec tsc -p tsconfig.json` | 通过 |
| `git diff --check` | 通过 |

覆盖错误 owner/device/region/session、错误持久 issuer/region、JWT 已到期但 refresh 仍可用、持久会话到期边界、注销、同设备新登录替换、设备撤销、真实加密文件关闭/重启后的有效与撤销状态、只读不改变密文。code-simplifier 复核：复用 active() 与既有 factory 模式，未添加缓存、额外抽象或依赖。

macOS 已运行合成测试，Linux/Windows 本批仅静态核对共享 TypeScript/Node 路径，未实测推送；真实 APNs 凭据、外部网络、账户库和服务器均未接触。总控负责服务接线、发送端失败处理与版本/共享文档。
