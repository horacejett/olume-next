# 服务商 transport 实施与验证（2026-11-03）

**独立 transport 已完成，完整 OAuth 产品链仍部分完成。** 本批在候选 `7b178f100f15da271d8e8876cca7fe6d3e355fb5` 上增加真正发送 HTTP 请求的飞书/Jira adapter；本目录未接入共享 runtime，也未打开正式客户端端点。全部网络测试只访问 loopback，没有真实 OAuth 授权或服务商凭据。

## 固定来源与实施映射

客户端基线为 [makecindy/cindy](https://github.com/makecindy/cindy/tree/727afb1ad6902176e2ec55254154b900c489a998) v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。公开树没有私有 broker 后端，故 transport 是根据官方协议编写的自有实现，不称为该私有后端的移植。此前完整链路及原源码指纹见 [v121 基线报告](../../docs/upstream-parity/oauth-broker-2026-11-03.md)；该报告描述前一批候选，本文件补充其中 transport 缺口的当前状态。

服务商规范在 2026-11-03 03:37:05 +08:00 固定，URL、字节数及 SHA-256 见 [transport-sources.json](transport-sources.json)。官方文档不是移植代码的 Apache 授权来源；只保存来源指纹，下载全文留在忽略目录 `.codex-audit/oauth-broker/official-docs/`，不纳入发行包。

| 规范/上游行为 | 当前实现与验证 | 实施状态 |
| --- | --- | --- |
| [飞书授权码](https://open.feishu.cn/document/authentication-management/access-token/obtain-oauth-code.md)：state、PKCE、注册回调 | 原 `ghostOauthFlow.ts` 及原测试保持不变；transport 要求精确 redirect 白名单和合法 verifier，真实 app/授权页组合未验收 | `adapted-port`（消费者）；真实注册 `blocked` |
| [飞书 v2 换取](https://open.feishu.cn/document/authentication-management/access-token/get-user-access-token.md)、[刷新](https://open.feishu.cn/document/authentication-management/access-token/refresh-user-access-token.md) | `transport.ts:createProvider` 固定 v2 官方端点、JSON；`transport.integration.ts` 真实 HTTP 验证编码及 rotation | `intentional-divergence`（自有服务端实现） |
| [飞书 v3 换取](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3.md)、[刷新](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3.md) | 同一 adapter 显式选择 v3 固定端点，采用文档推荐的表单编码；要求 Confidential Client secret | `intentional-divergence` |
| [Jira 3LO](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/)：JSON exchange/refresh、轮换 refresh token | 固定 `auth.atlassian.com/oauth/token`；两次刷新必须使用新 token；旧 token 拒绝经原消费者映射 | `intentional-divergence`（transport）；`adapted-port`（消费者接入测试） |
| 官方错误合同与原 `ghostOauthBroker.ts` invalidGrant 白名单 | `BrokerGrantRejected` 仅用于下述已核验状态/码；普通 401、限流、配置和未知错误不触发授权失效 | `adapted-port`（原错误消费者）；`intentional-divergence`（服务商分类） |
| 原 `ghostOauthBroker`、`ghostOauthFlow`、`ghostOauthAccounts` 测试 | `build-consumers.ts` 从固定 Git tree 编译；`upstream.integration.ts` 执行 155 项原断言 | `direct-port`（仅测试执行） |
| 原 manager/vault 恢复、撤销竞态、回调链 | 前批 `service.integration.ts` 8 项继续通过；vault 为内存替身，不能称系统保险库恢复实测 | `adapted-port`（合成集成） |
| 正式 profile 加载、账户 allowlist、共享 runtime 接线、客户端正式 endpoint | 本批只导出 factory 和类型，交由 root 明确配置与接线；不改 V5/注册 | `not-started`（本目录） |
| 真实 app 注册、公开 bounce、原生 UI/保险库、跨平台发布验收 | 没有注册配置、真实凭据或实机授权；不以 loopback 替代 | `blocked`（外部验收依赖） |

## 可审查的接入合同

宿主从受控服务端配置提供 `OAuthProviderProfiles`，再将 `createOAuthBrokerProviders(profiles)` 返回值交给 `createOAuthBroker({ authenticate, authorize, providers })`。`authenticate` 沿用账户服务的有效会话校验，`authorize` 必须是 root 明确的账户准入策略；不能用合成测试中的放行函数上线，也不能把普通 JWT 当插件安装证明。

- 每个 profile 必须包含 `clientId`、`clientSecret`、非空 `redirectUris`。飞书还必须指定 `tokenVersion: 'v2' | 'v3'`。profile 缺席不创建 adapter；显式提供不完整/畸形 profile 会抛 `PROFILE_INVALID`，不借默认 app 接续。
- clientId、secret、回调列表复制成构造时快照；回调列表冻结。secret 仅存 adapter 闭包，不暴露在返回的 provider 对象，不读取环境/文件，不持久化 token。
- 回调逐字匹配受控白名单，只允许 HTTPS 或带端口的 `http://127.0.0.1`，不允许 URL 用户信息、查询或片段。固定端点不可由 HTTP 请求指定；禁止跟随重定向，不带 Cookie/Authorization。
- 默认 10 秒传输预算，宿主最多指定 15 秒；外部取消、预算覆盖响应头和响应体。JSON 响应最大 256 KiB，声明长度及实际流字节双重检查。失败只返回静态错误，丢弃第三方正文、异常 cause 和额外响应字段。
- 成功字段仅 `accessToken`、`expiresIn`、可选 `refreshToken`/`scope`；刷新必须包含新的 refresh token，不能补回旧值。换取时未获 offline 授权可只返回 access token。任何失败、超时或刷新响应丢失均不自动重试。

### 明确的 grant 失效白名单

飞书同时满足 HTTP 400、`error === 'invalid_grant'`，且 exchange 错误码为 `20003/20004/20065`，或 refresh 错误码为 `20026/20037/20064/20073`，才抛 `BrokerGrantRejected`。未知码、secret/app/用户状态/功能配置错误、HTTP 200/401 均不据此删除用户授权。

Jira 仅 refresh 操作的 HTTP 403 + `invalid_grant` 被当前官方页面明确覆盖。exchange 同样返回 403、HTTP 400 `invalid_grant` 或其他未核验组合均保守归为 `PROVIDER_REJECTED`，不猜测错误语义。后续扩大白名单须补官方证据和行为测试。

## 验证命令和结果

依赖均复用现有安装，无新增依赖。下述命令在 macOS arm64、Node 22.22.3、Vitest 3.2.7 执行；`OLUME_CLIENT_SOURCE` 必须包含固定 v121 Git tree，不扫描用户账户目录。

```sh
export OLUME_CLIENT_SOURCE=/absolute/path/to/client-with-v121
node node_modules/vitest/vitest.mjs run --config services/oauth-broker/vitest.config.ts
node node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler --allowImportingTsExtensions --esModuleInterop --types node services/oauth-broker/*.ts
```

2026-11-03 03:43:16 +08:00 最终结果：**3 文件 / 203 项通过（40 transport + 8 既有 HTTP 集成 + 155 原测试），0 失败、0 跳过，2.77 秒；严格 TypeScript 检查 exit 0。** 日志 `.codex-audit/oauth-broker/transport-tests-final.log`。最终检查收紧了 Jira grant 判定的操作范围，并增加 exchange/refresh 区分测试。

新增验证包括：飞书 v2 JSON/v3 表单及 Jira JSON 的真实 wire 编码（Unicode、`+&=%`）；端点、敏感请求头隔离；精确回调/PKCE/profile 快照；grant 错误白名单；畸形/超大/流式响应；禁止重定向；响应头前和读取 body 时的超时/取消；刷新已被消耗但响应丢失时不重试；原 v121 broker consumer 经真实候选 HTTP、真实 transport、loopback provider 连续两次轮换和旧 token 失效。

测试注入的 fetch 先断言目标等于固定官方 URL，再仅将 origin 改为本机替身，保留 path、method、headers、body、signal 并调用 Node 原生 fetch。只验证编码、取消及协议组合，不声称真实网络、应用注册、第三方令牌或服务商可用性已经验证。

## 保留差异、回退与未验证项

| 差异/限制 | 原因与影响 | 回退/后续 |
| --- | --- | --- |
| 飞书显式版本，不自动迁移 | 官方将 v2 标为历史版本；授权码页仍有 PKCE 配 v2 的迁移提示，v3 token 页已描述 PKCE。真实 app 组合尚未验证 | 用经注册验收的版本配置；禁止失败后静默降级。v3 能接受 v2/v3 refresh token 不等于已验证迁移 |
| 仅支持 Confidential Client；飞书必须 PKCE，Jira 拒收 verifier | 匹配固定消费者与当前官方 3LO 合同；不猜 Public Client、app ID 或 secret，也不静默丢弃请求字段 | 新模式须单独官方映射/测试；当前无匹配 profile 则关闭 |
| 单一 provider profile，不从请求选择第三方 app | v121 broker wire 不含 clientId/区域/安装证明；客户端声明必须与服务端配置一致 | root 接线时验证一致性；多 app wire 保留后续设计 |
| 不请求 scope，不自动增加 offline_access | scope 由授权阶段决定；刷新依赖真实授权批准 | Host/注册验收核对 scope；未获 refresh token 不伪造可续期状态 |
| 不返回 refresh token 独立过期时间，不保存 token、不 revoke | v121 成功 wire 没有该字段或远程撤销接口；服务端不接管原 Host 保险库 | 保留消费者行为；本地断开仅遗忘。需扩合同后再增加能力 |
| 丢失刷新响应不自动重试 | 无法可靠判断一次性 grant 是否已消耗 | 保留错误，后续由 Host 已有恢复/重新授权流程处理；不承诺无损恢复 |
| 实测平台仅 macOS Node | 无 Shell、平台路径、原生二进制或打包资源新增；这些静态事实不能代替 Windows/Linux/正式包运行 | root 后续 CI/原生验证，当前明确未实测 |

按 code-simplifier 完成局部可读性复核：一个 transport request 路径、独立配置校验/令牌投影/限额读取函数；不加服务框架、数据库、重试抽象或多 app 路由。回退仅撤去 root 的显式 providers 注入即可保持关闭，不涉及数据迁移。根版本/README/AGENTS 和共享 runtime 由 root 负责，本批未修改。
