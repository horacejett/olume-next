# 组织身份与 Connection JWT 基线（2026-11-03）

本批先锁定公开消费者，形成默认关闭的受限发证候选。**组织成员来源、组织授权目录和真实接收服务均未配置，组织产品链为部分完成**；不生成生产密钥、不修改真实账户、不把个人账户改为组织成员，不扩展根 `CloudPrincipal`。

根整合补记：0.1.24已纳入e7d77654b模块和可选路由，account0.0.24；标准typecheck/测试配置包含真实HTTP验收。根没有注入authority，正式宿主继续503。本页下方not-started/未接线为专项交付快照，不代表根仍未接线；真实组织源等blocked项保持。新增membership合同及根检查结果见[membership报告](membership-discovery-2026-11-03.md)，24已在02:19同SHA双平台完整恢复后部署，未配置authority的503边界经公网验证。

## 可复现来源

2026-11-03 01:50 前后官方 GitHub API 再次核验：makecindy/cindy 最新正式 release 为 v0.1.121，真实 tag commit `727afb1ad6902176e2ec55254154b900c489a998`，发布时间 `2026-10-30T06:31:54Z`；Apache-2.0。未发布 main 仍为 `e1bed8973a72a7555405fccc297ecf832851a05e`，不引入。云候选基点为 0.1.23 / `67b6ea09e293a5726f540dd55c768d4979cd10b0`；独立分支 `codex/account-connection-jwt`。

公开仓没有 auth-server 私有发证/组织目录实现或完整 Connection JWT claim / JWKS 合同。下面能直接移植的是客户端消费者和测试；新发证策略必须标为 OLUME 自有实现，不声称还原私有后端。

## 实施前行为映射

| 行为 | 固定上游源码 / 测试 | 当前 OLUME / 候选边界 | 状态 |
| --- | --- | --- | --- |
| 多 membership 身份 | `packages/auth-client/src/types.ts:membershipSchema`；`client.ts:getAccountMemberships/exchangeAccountMembership/refreshAccount` | 当前持久 AccountRecord 只有一个 membership；开户路径只创建 personal；没有组织成员同步/组织切换服务 | blocked：真实组织来源缺失，不能由 ownerId、邮箱域名或网关账号推断 |
| org namespace | `main/authManager.ts:decodeAccessTokenOrgSlug`、`plugin-publisher/host.ts:resolvePublisherIdentity` | 上游从 ctx=org access JWT 获取 orgSlug，旧发布通道可受 owner 代次保护地从市场 currentOrganization 补回；当前个人 JWT 没有该能力 | blocked：保持个人身份，不伪造 org claims |
| 请求 / 响应 | `cindy-brain/index.ts:getConnectionTokenProvider` | POST `/api/auth/connections/token`，body 仅 `{audience}`，响应 `{token,expiresIn,audience}`，Main 使用 authApiBaseUrl、15 秒超时并隐藏响应细节 | adapted-port：候选实现可见 wire 合同，原 provider + 实际 HTTP 通过；根接线 not-started，仅交付 patch |
| 缓存与退出 | `connectionTokenProvider.ts` 与原 4 测试；`index.ts:onAuthStateChange` | membership + audience 分桶，单飞、提前 60 秒失效、最长 1800 秒；切换/刷新通知清空全部缓存，迟到请求不得回填 | direct-port：客户端已包含原实现；本批不另造客户端缓存 |
| 插件资格 | `connectionAudienceResolver.ts` 与原 33 测试 | 组织身份 + 当前组织 Forge 来源或有效组织市场账本 + 同次读取 manifest digest + 精确非通配 host；aud=`orgSlug:pluginSlug`、长度≤64 | direct-port：保留客户端完整 provenance，候选服务仍需独立授权白名单 |
| 保留身份 | `connectionAudienceResolver.ts:RESERVED_CONNECTION_PLUGIN_SLUGS`；`plugin-publisher/host.ts` | 普通插件不能 mint `cindy-publisher` / `xd-publisher`；组织旧发布 Host 独立申请 `org:cindy-publisher`。新版个人投稿与 SkillHub 不因此获得组织身份 | direct-port：不混同三种市场渠道 |
| 注入、取消、401 | `networkSlot.ts`、原 `networkSlot.connection.test.ts` 12 项、`ghost.oidc-token.test.ts` 11 项 | token 只由 Host 注入授权精确域名；每跳重验身份，重定向重新授权；仅 GET/HEAD/OPTIONS 重试一次，非幂等仅失效缓存 | direct-port：不向插件/Worker/Renderer暴露或持久化 token |
| 组织旧发布重试 | `plugin-publisher/api.ts` 与原 5 项，`host.test.ts` 18 项 | 专用 publisher API 的 Connection 401 重试与普通插件 networkSlot 分开；禁止以此放宽任意非幂等请求 | direct-port |
| 当前账户安全事实 | `services/cloud-contract.ts`、`account-service/{sessions,cloud-authenticate,contracts,state-schema}.ts` | CloudPrincipal 只含 owner/region/session/device/期限；账户生命周期 generation 与 session 复核已存在，不能视为组织 membership/grant | adapted-port：候选复用原会话和账户状态，新增类型留在账户模块内部 |
| 最小受限签发 / 撤销 | 私有 issuer 不公开；现有独立 RS256 signer 和 HS256 login 分离 | `account-service/src/connection-tokens.ts` 仅接受现存 org membership + 受信授权源，固定短时 RS256 JWT；每次签发/消费重验当前会话、账户代次、组织和授权 revision。默认没有 signer/授权源即关闭；不生成或复用生产 keyring | intentional-divergence：候选及 28 项行为测试完成，生产组织授权源 blocked |
| 原生、真实企业接收端与平台 | 既有 Electron / Node / 服务打包链 | macOS 本地合成验证，Node API 无新平台分支；真实组织目录、接收服务的 JWKS/issuer/在线撤销接入及 Windows/Linux 运行未验 | blocked：外部事实与联调缺失 |

## 已执行的原测试

在客户端稳定工作树运行以下 6 个文件；所有测试文件与固定上游 blob 字节一致，**83/83 通过**，未启动 Electron、使用真实身份或访问实际企业服务：

```sh
pnpm --dir apps/desktop exec vitest run \
  src/main/cindy-brain/__tests__/connectionTokenProvider.test.ts \
  src/main/cindy-brain/__tests__/connectionAudienceResolver.test.ts \
  src/main/cindy-brain/__tests__/networkSlot.connection.test.ts \
  src/main/plugin-publisher/__tests__/api.test.ts \
  src/main/plugin-publisher/__tests__/host.test.ts \
  src/shared/__tests__/ghost.oidc-token.test.ts --maxWorkers=1
```

日志在客户端 `.codex-audit/connection-jwt/upstream-contract-tests.log`。六文件分别 4/33/12/5/18/11 项，执行总计 6.31 秒（包括 5.68 秒收集，测试体共 50ms）。不以这些消费者测试声称私有 issuer 已实现。

## 保留差异与实施约束

- 上游 mivo-canvas 的特定域名例外只属于客户端历史兼容，不转成 OLUME 服务端对任意企业/插件的默认发证授权。
- 新 JWT 的内部 claim、签名算法和在线撤销语义是明确的 OLUME 合同候选；公开客户端仅验证响应形状，不足以证明真实企业接收方兼容。受信接收方必须验证 issuer/audience/签名并在线重验当前权限；只做离线 JWT 验签不能承诺立即撤销。
- 任何配置都不能把现存 personal membership 转成 org。无真实组织来源、grant revision 规则、审定 audience 与接收服务信任配置时保持关闭，不提供临时超级组织或默认 allow-all。
- 不修改 `services/cloud-contract.ts`、根 runtime/server/config、版本或公开状态正本；共享路由/合同只交精确 patch。候选代码和测试只落 `apps/account-service` 及本报告。

## 候选实现与验证映射

| 实现 | 验证 | 结果与范围 |
| --- | --- | --- |
| `apps/account-service/src/connection-tokens.ts:createConnectionTokens` | `src/__tests__/connection-tokens.test.ts` | 28 项通过：默认关闭、组织和 audience 约束、请求严格字段、真实 HS256/RS256 分离、在线撤销、父会话期限、签名竞态、取消、错误脱敏、重建服务和清空会话恢复 |
| `src/__tests__/upstream-connection/connectionTokenProvider.ts` | 同目录 `__tests__/connectionTokenProvider.test.ts`；另有原 provider 消费真实签发结果的候选测试 | 实现及 4 项原测试按 tag 原字节复制，保留 Apache-2.0 来源 NOTICE；缓存、单飞和 clearAll 复用原消费者 |
| `connection-jwt-integration/route.patch` | `apps/account-service/acceptance/connection-tokens-http.test.ts` | 3 项真实 loopback HTTP 验收通过；未应用 patch 时先出现 3 项 404 失败，证明用例确实覆盖接线；修正验收的 logout 调用后全部通过 |
| 现有会话和持久账户状态 | `session-active.test.ts`、`cloud-authenticate.test.ts`、`account-status.test.ts` | 27 项回归通过；不修改 sessions、账户 schema、密码或现有身份逻辑 |

本候选的 JWT 合同是 OLUME 明确分歧：RS256、独立 `${accountIssuer}/connections` issuer、`typ=olume-connection`、`sub=membership.id`，绑定 `sid/region/org_id/org_slug/membership_role/account_generation/grant_revision`。JWT 不包含内部账户 owner UUID。TTL 为 300 秒，且不能超过父 Access JWT 或持久 session 的剩余期限；上游公开消费者允许 1–1800 秒，本候选选择更短期限，不把上限当默认期限。签名器返回的 token 还须本地验签并核对实际签出身份和期限，签名之后再次核对当前授权。

`ConnectionIdentity` 只在账户模块内部继承现有 `CloudPrincipal`，没有更改共享合同。`authorize()` 必须由宿主注入真实组织授权源：每次撤销/重新授予必须更换 revision，不能恢复旧 revision 使旧 JWT 复活。签名器由宿主显式注入；健康检查、签名或授权源异常关闭能力，不透传内部错误。没有生成任何生产密钥，也没有自动借用登录密钥或名片 keyring。

`verify()` 是在线消费检查：会话撤销、账户状态/代次改变、membership/角色改变、grant 移除或 revision 改变均拒绝旧 JWT。只携带公钥的离线接收方无法取得这一即时撤销保证。候选的重建验证只证明当前状态和同一合成公钥下的行为，不等于完成真实目录、keyring 或外部授权的冷恢复；空目录旧快照无法推断之后的撤权决定，仍需人工审阅恢复目标。

### 命令与证据

以下命令在独立账户工作树、Node 22.22.3 / pnpm 10.33.2 / Vitest 3.2.7 下运行；未安装新依赖。

```sh
pnpm exec vitest run \
  apps/account-service/src/__tests__/connection-tokens.test.ts \
  apps/account-service/src/__tests__/upstream-connection \
  apps/account-service/src/__tests__/session-active.test.ts \
  apps/account-service/src/__tests__/cloud-authenticate.test.ts \
  apps/account-service/src/__tests__/account-status.test.ts --maxWorkers=1
# 5 文件，59/59 通过：28 候选 + 4 原测试 + 27 回归。

# 下列接线验收需先应用独立 patch；交付时 service.ts 已还原。
git apply --unidiff-zero --check docs/upstream-parity/connection-jwt-integration/route.patch
git apply --unidiff-zero docs/upstream-parity/connection-jwt-integration/route.patch
pnpm exec tsc --noEmit -p apps/account-service/acceptance/tsconfig.connection.json
pnpm exec vitest run --config apps/account-service/acceptance/vitest.connection.config.ts --maxWorkers=1
# 类型检查通过，真实 HTTP 3/3 通过。
git apply --unidiff-zero --reverse docs/upstream-parity/connection-jwt-integration/route.patch
pnpm --filter @olume/account-service typecheck
# 未接线候选类型检查通过。
```

最终日志：`.codex-audit/connection-jwt/{tests-final,http-final,typecheck-integration,typecheck-final}.log`。59 项包含前述 83 项中的 4 项原 provider 测试，不能直接相加声称独立覆盖。所有密钥、账户、组织和授权均为内存合成夹具，HTTP 只监听随机 loopback 端口。

应用 code-simplifier 对新增实现做有限复核：保留 `identity/proof/verifySignature/matches` 分工，使身份读取、异步授权竞态和签出内容检查可分别审阅；未引入额外状态层或依赖，未格式化直接复制的上游文件。Node API、路径引用和测试清理无新增平台分支、Shell 或外部二进制。macOS 本地 Node/HTTP 已实测；Windows/Linux、Electron 和真实企业接收端未实测，本候选没有平台打包资源改动。

## 接线交付与未完成项

独立 patch 只为 `createAccountService` 增加可选 `connectionTokens` 和 9 行路由接线。路由复用现有认证、Origin 检查与 no-store 响应；正文限制 2048 字节，每账户 10 分钟最多 60 次。未注入时，经认证请求返回 503；未认证仍先返回 401。补丁 SHA-256 为 `0875f021cb7cb50c1daf1cd8d49827cdea0b97b07b74594facecd6270a168522`，精确基点及前后文件散列在同目录 `manifest.json`。总控串行决定接线，分支本身未更改 `service.ts`。

交付前已在根云工作树只读执行 `git apply --unidiff-zero --check` 通过；候选工作树还原后的 `service.ts` SHA-256 与 manifest 基点一致。两个复制的上游文件再次逐字节比较通过。版本继续保留基点 cloud 0.1.23 / account 0.0.23，由总控依既定分工在实际整合批次递增，专项不抢写根版本、README、AGENTS 或发布状态。

- **not-started**：根宿主启用及版本/公开状态更新由总控整合；未修改根 discovery、sessions、共享 CloudPrincipal 或登录 JWT claim。
- **blocked**：真实组织成员来源、管理与撤销规则、audience 授权目录、独立持久 Connection 签名材料和接收方 issuer/JWKS 信任合同缺失。默认关闭，没有组织产品入口可宣称可用。
- **blocked**：真实接收服务的在线撤销接入、跨平台运行、Electron 和组织实际账号联调；不把合成测试或源文件存在写成真实产品完成。
- 回退：未启用的候选可独立移除；若后续启用，应先关闭注入并使已发 token 的在线检查拒绝，再移除接线。离线接收端已认可的 JWT 需等待到期或按审定密钥撤销策略处置，不能宣称关闭路由即可立即撤回。

总控整合时将交接patch规范为零上下文，避免patch正文空白上下文触发Git空格检查；前后源码散列保持不变，原patch散列记录为manifest.sourcePatchSha256。后续应用须使用 --unidiff-zero，主线已经接线，不应重复应用。
