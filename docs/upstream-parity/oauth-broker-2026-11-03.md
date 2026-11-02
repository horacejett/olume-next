# OAuth broker v121 基线与候选合同（2026-11-03）

基线：makecindy/cindy v0.1.121，`727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。2026-11-03 03:19:41 +08:00 通过 GitHub API 技能核验仓库身份 confirmed、许可证 Apache-2.0；最后 push 为 2026-11-02 17:39:16Z。本任务按要求固定 v121，不以最新分支代替。

公开树没有 `apps/server` 的 broker 路由，也没有独立 oauth-broker 服务源码。客户端注释指向历史私有 `routes/jiraOAuth.ts`，不是公开实现。可以直接运行公开消费者与测试；新增云 HTTP 宿主必须标为自有协议实现，不能宣称移植了私有后端。

## 实施前完整链路映射

| 链路 | v121 公开源码 | 服务侧对应及初始状态 |
| --- | --- | --- |
| 插件详情/设置页 | renderer/features/plugin/GhostPluginDetailView.tsx；插件 settingsHtml；main/cindy-brain/runtime/electronSandboxAdapter.ts 的分区协议；index.ts 的 setGhostOauthHandler | UI 留客户端；服务不接收设置页原始凭据。not-started（本轮不修改 UI） |
| 入口与资格 | runtime/ghostOauthEndpoint.ts 的 GET /oauth、POST /oauth/key/connect；ghostFirstPartyPrivilege.ts；ghostBrokerRedirectPort.ts；shared/ghost.ts 校验 | 当前安装事实/组织/已批准包字节由 Host 核验，不把名称前缀当授权；wire 不携带安装证明，服务不能伪造证明。自有授权策略须显式注入。not-started |
| 授权、callback | ghostOauthFlow.ts：32-byte state、PKCE S256、127.0.0.1 listener、固定/随机端口、HTTPS provider、可选 brokerBounce；错误 state 不结束当前单；取消/超时收尾 | 保留原消费者完整函数并运行原测试；服务只处理 exchange/refresh，不接管本地 state。not-started |
| broker HTTP | ghostOauthBroker.ts；index.ts:5668；serverApiClient.ts；clientEndpointsService.ts | /api/integrations/{feishu,jira}/oauth/{exchange,refresh}，独立 oauthBrokerApiBaseUrl，不回落主 server；未配置返回 503。not-started |
| 凭据与恢复 | ghostOauthAccounts.ts；providerSecretStore 真正保险库；ghostOauthMutationLock.ts / ghostOauthOwnerReconciliation.ts | refresh token 留客户端保险库；access token 内存缓存/单飞，轮换写回；重启按 refresh 恢复。候选 broker 无账户 token 持久化。not-started |
| 刷新错误/撤销 | broker 的 FEISHU_OAUTH_FAILED/JIRA_OAUTH_FAILED 401 白名单；accounts 的 compare-and-delete、共库轮换复读；disconnectAccount | 登录层401/未知401/503不能触发第三方 refresh token 删除。DELETE本地账号仅清本地，不存在公开 broker revoke wire；不得声称已撤销服务商授权。not-started |
| 插件凭据隔离 | runtime/ghostOauthEndpoint.ts 只返回元数据；networkSlot.ts:getFreshAccessToken→注入/401重试；安装/owner mutation guards | 服务返回仅限已鉴权 Host，body/错误不回显 provider 原文；不向插件提供读 token 接口。not-started |
| 移动/远程与打包 | plugin-oauth/context、transactions、controller、device link；mobile pluginOauthSession/Loopback/native；clientEndpoints manifest | 远程授权和原生包装不纳入首批候选，不开启真实授权。blocked（无实机验收） |

初始实现范围：独占 services/oauth-broker 与本专项 docs；依赖现有 CloudAuthenticate，不改共享合同/runtime/account/market/根版本。显式注入服务商适配器和账户准入策略，缺省关闭；固定 provider 与精确 redirect URI 白名单；保留原 exchange/refresh 成功与错误合同。先跑原消费者测试，再补真实本地 HTTP 合成行为。provider app/clientId/secret、公开 bounce 运营地址、真实第三方撤销合同缺失，均不猜测、不接生产。

## 本轮完成与证据

总状态：**部分完成，独立候选可交付；没有接入共享 runtime，没有真实服务商适配器，没有打开正式客户端端点。**

- `services/oauth-broker/build-consumers.ts` / `upstream.integration.ts`：`direct-port`（仅测试执行），按固定 Git tree 编译原 `ghostOauthBroker`、`ghostOauthFlow`、`ghostOauthAccounts` 及原测试，不改任何原断言。原测试 **155/155** 通过。原 LICENSE 仍为 Apache-2.0，指纹见 [sources.json](oauth-broker/sources.json)，编译输出不入 Git。
- `services/oauth-broker/index.ts`：`intentional-divergence`（自有 HTTP 合同实现，非私有后端移植）。适配现有 `CloudAuthenticate`，仅 POST `/api/integrations/{feishu,jira}/oauth/{exchange,refresh}`。显式注入 provider 与账户准入策略才可处理；缺少配置返回 503；已撤销/过期会话返回 401。root 尚未接线，所以不存在正式用户可达路径。
- `service.integration.ts`：`adapted-port`（原消费者接自有 HTTP），8/8 通过。实际本地 Node HTTP，合成签名 JWT 及可撤销会话验证器，合成 provider，无真实第三方请求。
- 原客户端 UI、系统保险库、分区隔离、安装证明、owner 迁移没有被新服务替换；本轮为源码映射。实际原生入口仍 `not-started`；远程/手机/native 和生产平台验证仍 `blocked`，不据此声称可用。

8 项集成覆盖：

1. 原设置协议 POST connect → 原 manager → 原 flow 的真实 loopback callback。错误 state 被拒但不结束当前单，正确 state/PKCE 才交换；codeVerifier 的 SHA-256 与实际授权 URL challenge 相等。
2. 真实候选 broker HTTP 返回 token 后，原 manager 在合成 vault 轮换 refresh token；重建 manager 后使用已轮换值继续刷新。GET /oauth 不含 access/refresh/code；broker 模式不能自填 client secret；本地断开后无账号/无 refresh token。vault 是内存合成夹具，不能称系统保险库持久恢复已实测。
3. 登录层 401 与明确 provider invalid_grant 401 分开；只有 `BrokerGrantRejected` 映射原白名单错误码。503/未知错误不销毁第三方授权；异常原文不返回。
4. provider 执行期间或返回后的异步准入策略 await 内会话撤销，即使上游成功或拒绝 grant，都以登录 401 收尾，不回 token、不误报 invalidGrant。
5. 未配置保持关闭，无登录拒绝；slack/revoke 没有虚构成功路由。
6. 精确 redirect URI、PKCE 43–128 位约束和请求字段白名单在 provider 前验证；请求不得自报 clientSecret/tokenUrl；账户准入撤回后拒绝。
7. 单账户最多一个在途调用（全局最多 16），重复刷新返回 429；关闭服务取消在途 provider，测试只发生一次刷新。每次操作有 15 秒信号预算，adapter 必须遵守取消，不内置自动重试。
8. provider 响应逐字段投影，不回附加 secret；超大 body 返回 413、坏签名 401、空 accessToken 502，均不伪造成功。

测试依赖的客户端 tree 由 `OLUME_CLIENT_SOURCE` 显式指定，不扫描真实账户目录；仅复用已安装 esbuild/Vitest/TypeScript/jose。选择专用 `.integration.ts` 和配置，使根普通套件不暗中依赖外部 checkout；专用命令缺固定源码/依赖即失败，没有默认 skip。

```sh
export OLUME_CLIENT_SOURCE=/absolute/path/to/client-with-v121
node node_modules/vitest/vitest.mjs run --config services/oauth-broker/vitest.config.ts
node node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler --allowImportingTsExtensions --esModuleInterop --types node services/oauth-broker/*.ts
```

2026-11-03 03:30，macOS arm64 / Node 22.22.3 / Vitest 3.2.7：**2 文件 / 163 项通过（155 原测试 + 8 HTTP 集成），0 失败，0 跳过**，2.08 秒；专项严格 tsc exit 0。原始日志 `.codex-audit/oauth-broker/candidate-final.log`；生成 bundle 与消费者清单在同目录 `consumers/`。初次 HTTP 正向失败是合成安装器未提供原 manager 要求的 captureConnectTarget，补齐合成批准安装边界后通过，未绕过该原检查。原生应用、生产凭据或真实 OAuth 授权均未触及。

## 有依据的分歧及下一步接线条件

| 分歧/缺口 | 原因和影响 | 回退/后续 |
| --- | --- | --- |
| 服务端使用自有合同，不复制未知私有路由 | 公开 Git tree 不含 server/broker 实现；只能对已公开 wire 兼容 | 候选独立模块；未接线随时移除，不涉及迁移或账户库 |
| 默认关闭，provider/准入需显式注入 | 没有真实 app/clientId/secret，也未确定 OLUME 的 broker 账户政策 | root 可挂载默认503；真实启用须提供可信适配器与明确政策，不能拿普通 JWT 假装已证明安装资格 |
| 不实现服务商 transport、回调 bounce、revoke | 这些私有实现/真实 app 注册参数不可从客户端推断；原公开 client 只支持 exchange/refresh | 各服务商对照其官方公开 API 单独适配并验证；本地 disconnect 只表示遗忘，不能称已上游撤权 |
| 客户端可选 clientId，但 broker wire 不传 clientId | 无法从请求可靠推导某个第三方 app；不能尝试未知 secret 或静默沿用上游 app | root 先确定单一受控 provider profile/区域与插件声明的一致性；多 app 选择语义保留缺口 |
| 服务器不保存用户第三方 token | 原消费者自己持有 refresh token；候选只是受控交换 | 不扩账户 V5、不添加数据库或备份范围；服务 app secret 后续采用根现有安全配置合同 |
| 限流/有界输入/复核会话为 OLUME 自有边界 | 原客户端不能代替服务器验证会话与准入；所有错误采用静态文案防回显 code/secret | 429/503 均不触发 invalidGrant；适配器不得把普通上游401直接转换成 BrokerGrantRejected |

完整产品链仍缺：根 runtime/端点与生命周期接线、受控 provider 配置加载、真实上游传输、配套 app 注册/回调/平台政策、原生保险库与 UI 验收、Linux/Windows 运行和发布包资源检查。当前服务只依赖 Node HTTP/类型合同，不调用 Shell/原生二进制、没有自定义平台路径；这些静态事实不替代平台实测。

按 code-simplifier 完成本轮局部复核：保留纯请求解析/令牌投影/取消小函数及单一 handler；固定候选目录，无通用服务框架、无数据库、无默认重试。ROOT README/AGENTS/版本和共享 runtime 由总控维护，本轮没有修改。


## 根宿主整合（0.1.27候选，尚未部署）

原候选7b178f100已串行合入d71bcee12；0b7f32f82登录页纠正合为a19bf8cb6。根services/runtime.ts显式构建broker并注入同一createCloudAuthenticate，在账户正文解析前处理其固定路由，正常关闭和构造失败均取消在途操作。可选oauthBroker只接服务商与准入，不能替换根authenticate；server.ts没有注入真实provider，因此缺配置仍503，正式客户端端点不变。

根新BDD先证明统一入口404（1失败，其余15项因定向过滤未运行），接线后runtime16/16通过：默认关闭、真实PKCE登录和token rotation响应、服务商等待中logout拒绝返回、关闭取消并释放账户锁。专用原消费者155+HTTP8复跑163/163，全pnpm typecheck通过。日志cloud27-runtime-red/green、cloud27-consumers、cloud27-typecheck；未运行真实第三方请求、Electron或手机。按code-simplifier复核只复用既有宿主生命周期与fixture，没有新框架或持久化。

独立发布演练新增实际bundle在冷恢复前后返回503的检查：干净源码 c0c0015d20662acafb02be854e3cac1c3062feb4 的127文件发布包在macOS完整通过既有账户/设备/媒体/群/市场及全冷恢复，两个broker路由在恢复前后均保持鉴权拒绝和配置缺失503。sourceDirty=false；日志cloud27-release-build/smoke。未做本批Ubuntu验证或实际部署，不把macOS合成结果写成上线。真实provider transport与受控配置仍在A专项后续开发；默认关闭入口不能冒称云OAuth完成。当前市场系统安装器固定26，实际服务器不切换；以后部署任何新release须同步核对管理批准记录。
