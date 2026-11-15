# OLUME H5 HTTPS 登录回跳

2026-11-15（北京时间）。固定公开上游为 `makecindy/cindy v0.1.136 @7227e8311a2d782f399323b21483c072fb1353b8`，Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。上游 `packages/auth-client/src/types.ts` 已含 `AuthClientType = "desktop" | "mobile" | "web"`，授权 URL、PKCE 及一次性码兑换沿用公开消费者实现。私有业务云没有可直接复用的服务端源码。 [正式发行](https://github.com/makecindy/cindy/releases/tag/v0.1.136) · [公开类型合同](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/packages/auth-client/src/types.ts#L308)

| 行为 | 实施与验收 |
| --- | --- |
| 托管登录入口 | `createAccountService` 既有授权入口接收 `client_type=web`。无配置拒绝；只接受部署环境提供的本区唯一 HTTPS `/auth/callback`。测试验证默认关闭、跨区输入、同域另一子域、请求 `Origin` 和转发头伪装均拒绝。 |
| 精确目标 | `readWebAuthCallback` 校验规范的 HTTPS URL、区域域名后缀及合法域名标签，不接收通配、非默认端口、账号凭据、query、fragment、路径变体或请求动态指定地址。有效值从同一运行时 `readConfig` 传入现有账户服务。 |
| 会话合同 | 使用现有队列、CSRF、同源表单、S256、设备绑定及一次性授权码。原 303 只增加已有的 `code` 和 `state` 参数，密码仍提交到云表单同源；H5 BFF 持有服务端会话，云不新增跨域浏览器 token 端点。HTTP 测试覆盖错误 verifier、错误设备、重放和刷新。 |
| 兼容 | 桌面继续仅用本机 HTTP 回环，原生保持固定应用 scheme。无新状态 schema、网关授权或会话 token 字段。旧客户端无需升级以保留原有登录。 |

国内服务只可配置 `olume.cn` 域空间，国际只可配置 `olume.ai`。有效示例 `OLUME_ACCOUNT_WEB_CALLBACK_URL=https://h5.olume.cn/auth/callback`。示例域名不代表已经配 DNS 或发布。只有受控部署中实际到达 H5 BFF 的 HTTPS 回跳可供验收。移除该配置并按现有管理流程重启账户服务即可关闭新 H5 授权；现有账户与桌面/原生回跳行为保持不变。

本项为云 `0.1.34`、账户服务 `0.0.32` 的独立源码候选，既有已入库且固定 SHA 的云33继续对应其原验收。生产 `c.olume.cn` 仍运行云26。云34与 H5 的 HTTPS 实际域名、TLS 和手机实测随放行窗口验收。

```sh
pnpm typecheck
pnpm exec vitest run apps/account-service/src/__tests__/mobile-auth.test.ts \
  apps/account-service/src/__tests__/preflight.test.ts \
  apps/account-service/src/__tests__/http.test.ts services/runtime.test.ts --maxWorkers=2
```

全工作区类型检查通过，4 个文件 74 项通过。直接 HTTP 测试复用现有真实 PKCE 客户端和假身份源，统一宿主另验私有环境配置进入实际授权入口。可读性复核保留一个配置校验函数和一条显式 Web 分支，未引入新的授权、会话或表单实现。
