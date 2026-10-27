# 下一代 OLUME 远端服务盘点与实施计划

> 归档说明（2026-10-27）：本文保留该专项原始调研内容。下文“本轮”“未提交”“Git 忽略路径”等表述描述原调研批次；此副本现已纳入正式文档。调研结论不代表功能已实现或服务已部署，后续进展与决定统一更新到[项目状态与接续](../../olume/PROJECT-STATE.md)。
> 原稿：`.codex-audit/next-phase/services.md`；SHA-256：`c2c876dd768c9cf439d8d1898a122cd1ee3348d1c878ad1355f8a77af9fb05fd`。

核验日期：2026-10-27（Asia/Shanghai）。本轮性质：源码盘点与可审查计划；**没有实施下列待办，没有部署或真实联调**。

## 1. 结论与范围

首批应完成「测试环境已有账户 → OLUME 独立会话 → 核实后的模型目录 → 推理代理 → 流式取消 → 续期/退出撤销」。账户服务已有可复用实现，尚缺真实测试网关合同验证、服务可用性分项控制和桌面端到端证据。建议首批按 **7–12 人日**规划；账单支付、市场、跨设备、云伙伴不并入首批。

现有 OLUME 通道是模型网关基础，官网是展示前端；两者都不能通过替换域名承接原客户端的全部后端合同。当前已能确认的是“源代码支持什么”，不能确认“生产当前部署了什么”。

本轮约束：

- 所有产品源码读取显式使用 `/Users/horacejett/Documents/OLume-next`。旧仓 `/Users/horacejett/Documents/OLume开发` 未写入。
- 唯一写入文件是本文件；不改 README、AGENTS、CHANGELOG、版本、端点、代码或测试。
- 不切分支，不 commit/push，不操作用户数据，不重启现存 macOS preview，不运行模型、不连接生产网关、不读取生产凭据、环境文件、数据库或备份。
- 只请求公开 GitHub 仓库元数据与版本源码；未探测 OLUME 生产域名。没有派生子代理或给原会话发消息。
- 保留 pnpm、SQLite、当前状态管理、IPC 与成熟客户端生命周期；不搬入旧仓 Bun/Jotai 规则。
- TapDB 永久排除在服务启用计划之外；保留 SDK/内部实现，真实初始化、绑定与上报均须持续为零。

### 基线与来源

| 对象 | 固定来源/证据 | 本轮核实边界 |
| --- | --- | --- |
| Cindy 客户端 | `makecindy/cindy`，tag `v0.1.115`，commit `6e12261af3121a1fc8f56a23481f3b99bb32787c` | 本地 Git 对象存在；读取该对象 LICENSE 和两区原始端点；Apache-2.0，保留 LICENSE/NOTICE |
| OLUME 开始快照 | `4de7313059da358fc27962916b9a7b247635b968`，0.0.6 | 开始时工作树干净 |
| 总控并发提交 | `390e92f0c793091780f4475128237a8fd1e0653d`，0.0.7 | 盘点期间出现，由其他会话完成；TapDB 长期禁用与专项规则已更新，本会话没有提交 |
| 现有通道资料 | `/Users/horacejett/Documents/Olume通道/README.md`、`DEPLOYMENT.md`、`deploy/compose.yaml` | 是部署工程，非完整网关源码仓；资料记录两区 New API `v1.0.0-rc.21`、PostgreSQL/Redis/Caddy、注册关闭；不等于当前线上实况 |
| 网关协议参照 | `QuantumNous/new-api`，tag `v1.0.0-rc.21`，commit `bde9b2f44887d34ec54799ae191d50f97914359e` | 公开 GitHub tag 解析与 `router/api-router.go`、`controller/token.go`；未复制实现，不能证明生产镜像 digest 与该提交一致 |
| 官网 | `/Users/horacejett/Documents/olume官网`，HEAD `a9b051c48d33bcc7deac48092f2376e5464a9fe0` | React/Vite；`src/App.jsx:1875` 咨询表单仅改本地 submitted 状态，未接服务；未发现本仓登录、额度、文件、反馈工单或法律页面后端 |

按 github-repo-fact-check 技能核验公开仓库元数据（2026-10-27；不以星数给本方案评分）：

| 仓库 | Stars 快照 | GitHub license | pushed_at（UTC） | 身份/来源 |
| --- | ---: | --- | --- | --- |
| makecindy/cindy | 6732 | Apache-2.0 | 2026-10-27T04:38:48Z | confirmed；GitHub API；12:40 上海时间核验 |
| QuantumNous/new-api | 50758 | AGPL-3.0 | 2026-10-25T13:29:23Z | confirmed；GitHub API；本次盘点核验 |

公开来源：[Cindy 固定提交](https://github.com/makecindy/cindy/tree/6e12261af3121a1fc8f56a23481f3b99bb32787c)、[New API 固定路由](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/router/api-router.go)、[Token 控制器](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/controller/token.go)。网关按外部协议适配；若以后复制其代码或复用其他服务端，应另核对相应版本的许可与来源，不能按 Cindy 客户端 Apache-2.0 一概处理。

## 2. 端点与共同调用边界

源码简写：`D = apps/desktop/src`，`M = apps/mobile/src`，`P = packages`；除新增 `apps/account-service` 外，下文源文件在上游与 OLUME 中通常为同一路径。这里只把客户端实际消费的合同列为已知；上游独立服务端不在本仓，服务端数据模型与部署实现均不能宣称已审完。

桌面共同链：Renderer 的 feature/context/hook → `D/preload/preload.ts` 固定方法 → shared IPC 常量 → main 服务 → `D/main/serverApiClient.ts` 或模块专有 transport → 区域端点。公共 API 客户端在 401 时刷新一次、重读区域 base，按身份边界丢弃迟到结果；不是任意 URL 的 Renderer 代理。

端点装配：`P/maker-shared/src/clientEndpointSchema.ts` → `D/main/endpointManifestLoader.ts` / `endpointManifestCache.ts` / `clientEndpointsService.ts` → 消费服务。保留完整快照、区域校验、缓存可信域、回退与启动错误语义，不逐字段拼接不同部署。

当前 `config/endpoint.json` / `endpoint.global.json` 仅 `websiteUrl` 分别为 `https://olume.cn` / `https://olume.ai`，其他 18 个 URL 字段为空；`endpointDiscovery=bundled`。本地样例仅将 auth/model-access 指向 `http://127.0.0.1:8787`。`api.olume.ai` / `api.olume.cn` 是已知网关地址，**不能直接填入 authApiBaseUrl**。

| 清单字段 | 锁定上游 Global 值 | CN 差异 | OLUME 下一步 |
| --- | --- | --- | --- |
| authApiBaseUrl | `https://auth.cindy.app` | 域尾为 `cindy.com.cn` | 测试账户服务；正式域名待定 |
| authDesktopCallbackUrl | `https://auth.cindy.app/api/auth/desktop/callback` | CN auth 域 | 首版留空，复用 loopback；当前服务没有托管轮询回调 |
| modelAccessApiBaseUrl | `https://model-access.cindy.app` | CN 域 | 与 OLUME 账户服务同基址，内部调用网关 |
| chatApiBaseUrl | `https://chat.cindy.app` | 两区同值 | 新 Chat Server，暂缓 |
| deviceLinkApiBaseUrl | `https://device-link.cindy.app` | CN 域 | 新 relay/目录/权限服务，暂缓 |
| oauthBrokerApiBaseUrl | `https://oauth-broker.cindy.app` | CN 域 | 自有 OAuth broker，暂缓 |
| ossApiBaseUrl | `https://oss.cindy.app` | CN 域 | 公开头像预签名服务，需新开发 |
| heartbeatUrl | `https://heartbeat.cindy.app` | CN 域 | 暂缓，不是 device-link 在线协议 |
| telegramHookWsUrl / xHookWsUrl / slackHookWsUrl | `wss://telegram-hook.cindy.app` / `wss://x-hook.cindy.app` / `wss://slack-hook.cindy.app` | 两区同值 | 每个官方 hook 独立建设，暂缓 |
| voiceApiBaseUrl | `https://voice.cindy.app` | CN 域 | ASR 会话票据/WS/润色服务，暂缓 |
| githubApiBaseUrl | `https://github.cindy.app` | CN 域 | 反馈代理，需新开发 |
| cindySkillHubApiBaseUrl | `https://skill-hub.cindy.app` | CN 域 | 新 SkillHub，先保留本地能力 |
| skillhubApiBaseUrl | `https://xd-skillhub.cindy.app` | CN 域 | 遗留字段；新客户端不回退该地址，不建设同名兼容服务 |
| pluginApiBaseUrl | `https://plugin.cindy.app` | CN 域 | 市场/发布/权限/用量，先保留本地来源 |
| cdnBaseUrl | `https://hotfix.cindy.app/cindy` | CN 域 | OLUME 独立签名发行与资源分发，需适配 |
| mobileUpdateBaseUrl | `https://mobile-update.cindy.app` | CN 域 | 移动端整包发现；原生 Expo OTA 是另一条构建配置链 |
| websiteUrl | `https://cindy.app` | `https://cindy.com.cn` | 官网已有本地工程；法律/支持/下载仍要逐页验收 |

上表是历史源码证据，不是应启用的地址清单。除清单外，还存在构建期日志目标、TapDB、原生 OTA、用户配置的模型/IM/MCP/Git 服务、工具与模型资源下载，见第 3 节末。

## 3. 服务、产品入口与合同矩阵

分类：**A 已有 OLUME 基础可接入**（仍需测试部署）；**B 需适配**（协议或语义不同）；**C 需新开发**（未在给定资料找到对应后端）；**D 可本地化/暂缓**。

状态分两层：客户端 `direct-port` 仅表示继承原实现；`adapted-port` 表示已作边界适配；新 OLUME 服务或关闭行为为 `intentional-divergence`。每行另记服务交付状态 `not-started/blocked`，不把继承 UI 视为云服务完成。本轮没有推进这些实施状态。

| ID / 能力与可达入口 | 调用 → IPC/main → 客户端/状态 | 端点与必要服务端合同 | 分类、当前状态与首版处理 |
| --- | --- | --- | --- |
| S01 已有账户登录、续期、退出；登录页/账号切换 | `D/renderer/components/login/LoginPage.tsx`、AuthContext → `D/shared/authIpc.ts` → `D/main/authManager.ts` → `P/auth-client/src/{client,types}.ts`；safeStorage、owner/realm 隔离 | auth：providers、account/authorize/submit、token、refresh、me、logout；PKCE、CSRF、单次 code、设备绑定、撤销 | **A/B**；客户端 adapted-port；新服务 intentional-divergence、本地已实现；部署/真实闭环 **blocked**。只提供已有通道账户 |
| S02 注册/找回/MFA/社会登录/组织 SSO/账号注销/移动登录 | 同上；Mobile `M/auth/AuthContext.tsx` + SecureStore + `M/api/client.ts`；原 social/discovery/account/deletion 等合同 | 邮件/手机验证码、SSO、账号切换 token、删除挑战及凭据回收、移动回调；当前服务只接受 `client_type=desktop` 和 127.0.0.1 loopback | **C/D**；客户端分支保留、服务 **not-started**。账户服务返回注销 unavailable；不能宣称已是完整身份体系或移动登录可用 |
| S03 个人昵称/头像；资料编辑弹窗 | `ProfileEditDialog.tsx` → `profile:get-state/choose-avatar/update` → `main/profileEdit.ts` → `authManager.updateServerProfile` + `ossPublicUpload` | auth `PATCH /api/me/profile`；OSS 预签名/PUT/publicUrl；保存后广播、取消、失败不覆盖旧资料 | **B/C**；客户端继承/头像 UI 已适配；服务 **not-started**。仅有 `/api/me` 不够；先禁用不可保存操作或明确服务未开通 |
| S04 托管模型凭据与文本推理；模型设置/聊天/伙伴 | Provider UI → `model-access:get-status/retry/rotate` → `main/model-access/{index,credentialsSync,credentialsStore,effectiveEndpoint}.ts` → serverApiClient → maker-host 各引擎/桥接 | `/api/model-access/credentials`、`/rotate` 下发 endpoint+key；`/gateway/v1/{messages,responses,chat/completions,embeddings}`；流式、工具回合、取消、错误与凭据轮换 | **A/B**；客户端 direct-port，新服务 intentional-divergence；真实接入 **blocked**。保留内部 provider id `xd`，不为外观改协议 |
| S05 帐号可用模型目录；模型选择器/详情 | `main/model-access/index.ts` → `modelsSyncRefresh.ts` → `P/model-providers/src/{modelAccessBean,modelAccessValidator}.ts` → 活动目录与本地缓存 | `GET /api/model-access/models?schemaVersion=5`；引擎/能力/价格/可用性；模型清单与网关授权交集；失败留 LKG、成功空列表清空 | **A/B**；客户端 direct-port；服务可读取核实目录，实际目录与联调 **blocked**。`/v1/models` 只有 ID，不能代替目录 |
| S06 公共供应商 Registry、默认模板、本地模型目录 | `main/maker-host/createDesktopProviderService.ts` → `P/model-providers/src/source.ts` → bundled/远程/LKG 合并 | `/api/model-catalog/catalog?registrySchemaVersion=5&registryMedia=1&registryLocalRuntimes=1`，版本/ETag/覆盖顺序 | **B/D**；direct-port；服务 **not-started**。与 S05 两套合同；首版用随包目录，保留用户覆盖，不为补后端重写 catalog |
| S07 云 BYOK、组织号池/分享用量 | `main/model-access/byokRuntime.ts`、`usage/organizationAccountUsage.ts`、`device-link/providerShareQuota.ts` → serverApiClient | `/api/model-access/byok/providers`、`byok/credentials`、`quota`；组织身份、可见性、独立凭据 | **C/D**；direct-port；服务 **not-started**。用户本机自填 API/订阅通道可另用；不等同云 BYOK |
| S08 剩余额度/消费/账单；账单页、顶部/菜单栏用量 | `renderer/features/billing/BillingPage.tsx`/TodaySpendChip → preload billing → `shared/billing.ts` → `main/billing/index.ts`/menubar | `/api/model-access/balance`、`credit-usage`、`quota`；原 UI 需明确账户等级、币种、分项额度/消费；现服务仅 `/api/olume/usage` 原始单位 | **B**；客户端 direct-port；适配 **not-started**。先独立只读用量，不能把 quota 当人民币或 USD |
| S09 充值、订阅、订单、发票 | BillingPage → billing IPC → `main/billing/{index,projection}.ts` | `/api/billing/catalog`、orders（查询/refresh/cancel/retry）、credit-topup/orders、subscriptions、subscription/portal、plan-change-quotes/confirm 等；幂等支付、异步履约、对账 | **B/C/D**；客户端 direct-port；服务 **not-started**。New API 有自己的充值/订阅路由但非该合同，商户开通也未核实。首版不启用支付 |
| S10 SkillHub 云市场、发布、团队可见性/自动安装 | `renderer/features/skillhub/SkillhubHomeView.tsx` 等 → `skillhub:*` → `main/skillhub/{registerIpc,marketService,publishService,installService,autoSyncService,organizationAutoInstall}.ts` → hubApi | `cindySkillHubApiBaseUrl` `/api/skills-hub/skills`（list/detail/files/versions/download/batch-detail）、publish/init/commit、scan、visibility、categories、users/teams/departments、auto-install | **C/D**；direct-port；服务 **not-started**。需目录/版本、上传预签名、扫描与提交状态机、组织授权；本地导入/编辑/扫描/安装保留；空端点已明确拒绝且不回旧 hub |
| S11 插件市场、发布、组织下架、用量 | `renderer/features/plugin/MarketPluginDetailView.tsx`/MarketplaceSourcesDialog → preload.pluginMarket → `main/plugin-market/{service,api}.ts`、plugin-publisher/api、plugin-usage/reporting → `P/plugin-protocol` v2 parser | `/api/plugins` 分页、detail、releases/:id/download、usage-events；`/api/publisher/uploads`、commit/status、releases/mine；命名空间/删除通知/内容哈希/权限/安装原子性 | **C/D**；direct-port；服务 **not-started**。优先保留本地目录/Git 市场来源；Git 依然会联网。不要用简单静态 JSON 伪装完整发布/撤销系统 |
| S12 跨设备发现、远程任务、共享与远程桌面 | `useControllableDevices`/device-link UI → `device-link:*` → `main/device-link/index.ts` → `P/device-link/src/client.ts`、protocol/allowlist；手机共享包 | `/api/device-link/ws` Bearer；`devices`、`shared-tasks`、`provider-shares`；presence、重连/重放、relay envelope、同账号隔离、跨账号授权与撤销 | **C/D**；direct-port；服务 **not-started**。新 relay 不只是 WS 转发；SSH 远程工作可保留但不是同一体验 |
| S13 跨设备附件、录音中转、ICE/TURN、手机推送 | `main/device-link/mediaTransfer.ts`、voiceTranscribe、remote-desktop/iceConfig；`M/notifications/pushNotifications.ts` | device-link `media/presign-put`、`presign-get`、DELETE media；`ice-servers`；`push-token`；同账号/成员访问控制、TTL、清理、TURN 临时凭据、APNs/FCM/Expo 下游 | **C/D**；direct-port；服务 **not-started**。与公开头像 OSS 区分；传文件与远控公网带宽另计，移动推送证书待定 |
| S14 云伙伴、群聊、1:1、主力电脑/接管 | `BotGroupChatView.tsx`、companionCloudStore、CloudCompanionOfflineView → maker IPC → `main/maker-ipc/chatServer.ts` → `main/companion-cloud/{runtime,homes,mirror,directRoom}.ts` | `chatApiBaseUrl` `/v1/me`（capabilities/deviceId）、actors/profile、conversations/messages/plans/executions、invite-links/preferences；`/v1/ws` auth/subscribe/cursor；lease/epoch/revision/idempotency | **C/D**；direct-port；服务 **not-started**。独立 Chat Server 是消息/租约权威，网关无替代；本地伙伴可用不证明云群聊可用；无端点报 CHAT_ENDPOINT_UNAVAILABLE |
| S15 云聊天私有附件与历史镜像 | `maker-ipc/chatServerMedia.ts`、companion-cloud/mirror → chat 专有 HTTP + 签名 URL | `/v1/conversations/:id/media` prepare→PUT→complete→授权读；历史 import operationId、分页/重试；不能用公开头像 URL 作聊天附件 | **C/D**；direct-port；服务 **not-started**。依赖 S14 与私有存储、删除/保留策略 |
| S16 官方 Slack/Telegram/X hook | 设置官方连接 → `main/hook-control/ipc.ts`/manager → transport → 外部 `@cindy/slack-hook-protocol` | 三个 WSS 字段；Bearer upgrade、hello/welcome/features、dispatch/ack/交互回答/停止/文件、绑定与重连。服务还要平台 App、Webhook/签名/事件去重 | **C/D**；direct-port；服务 **not-started**。每个平台单独验收；不能将个人 Bot 凭据路径当作官方 hook 已开通 |
| S17 用户自配 IM、MCP、SaaS、Git 连接 | 设置各 Bot/插件连接 → `main/im/*`、`P/lizi-im`、`P/wechat-ilink`、github/gitlab-client、plugin runtime | 直连用户选择的平台/远程机器；平台 token/OAuth/API、自建 MCP；不经过 OLUME 账户网关 | **D（保留本地管理）**；成熟客户端继承，真实平台未测。允许用户自配不表示平台免账户或免成本，不迁移为 OLUME 托管服务 |
| S18 OAuth broker / 插件授权 / feature flags | 插件连接设置 → `main/cindy-brain/ghostOauth{Accounts,Flow,Broker}.ts`，authManager fetchFeatureFlags | oauthBroker `/api/integrations/{slug}/oauth/{exchange,refresh}` 与弹跳回调，`/api/user/feature-flags`；可信插件资格、secret 保管、scope/撤销；源码 broker 支持 feishu/jira | **C/D**；direct-port；服务 **not-started**。本地自配 OAuth 与供应商订阅登录是其他现有路径；不向账户服务无差别塞全部第三方授权 |
| S19 托管语音输入/转写/润色 | renderer/voice-input/useVoiceInput → preload.voiceInput → `main/voice-input/CindyVoiceSessionClient.ts` → `P/voice-input-core` 状态机及 ASR 适配器 | voice `/api/voice/sessions` 发一次性 ticket/WS/profile/sampleRate；session/:id/refine、refine-warmup；流式音频、语言、供应商回退、取消、额度 | **C/D**；direct-port；服务 **not-started**。现推理代理不支持 WS/音频路由；默认托管免费语音不能宣称可用 |
| S20 自配 ASR、语音朗读/媒体生成 | 语音设置/语音会话/插件媒体 → voice-input/LiteLlmTranscriptionProvider、RealtimeAsrWebSocketProvider、voice-conversation/models、cindy-proxy-media → provider 模型/Invocation Guide | OpenAI 音频/厂商实时协议，`/v1/audio/speech`，模型 Guide 与图/视频异步任务；动态 URL 来自用户配置或服务目录 | **B/D**；direct-port；托管后端 **not-started**。本机自配通道可先保留；现服务只允许四条文本/embedding 路径，不能下发“可执行”音视频型号 |
| S21 公开对象存储/头像 | profileEdit、chatServer.publishActorProfile → `main/ossPublicUpload.ts` | `ossApiBaseUrl` `POST /api/oss/presign-put` → `PUT putUrl`（仅返回的 headers）→ `publicUrl/key`；文件类型/大小/来源/TTL，公开资源生命周期 | **C**；direct-port；服务 **not-started**。给定资料没有对应服务；可复用将来选定对象存储基础设施，不能把 bucket 当鉴权 API |
| S22 桌面更新/热更/Agent 工具资源 | 关于/更新 UI → updateService → manifestService → downloader/agent-binaries → cindy-updater/Forge 资源与平台脚本 | CDN `manifest-{platform}[-beta/-canary].json`，installer/hotfix/runtime 文件 + size/sha256；签名、通道、回滚和架构选择 | **B/D**；身份已 adapted-port；自有发布链 **blocked**。可先人工受控测试包；不能恢复上游更新源；不以源码 build 通过替代安装验证 |
| S23 手机整包与原生 OTA | `M/update/otaRequestCoordinator.ts`、env.ts；Expo 原生配置 | mobileUpdate `/latest`；另一条原生 updates.url/runtime fingerprint/channel；整包签名/APNs 等 | **B/C/D**；发行适配 **not-started**，真机 **blocked**。桌面更新接通不覆盖移动端 |
| S24 反馈/我的 Issue/日志 | 反馈工具及列表 → github-issue/index、myIssuesRuntime → serverApiClient；日志页面 → `log-upload:*` → collect/redact/uploadRunner | github `/api/github/issues`、`/mine`；另有用户 GitHub 身份路径。日志目标是构建注入 SLS `/logstores/:name/track`，不是 endpoint manifest | **C/D**；反馈入口部分 adapted-port，后端 **not-started**。保留提交确认、归属、脱敏/同意；官网咨询表单不能替代反馈服务 |
| S25 官网/帮助/法律/客服 | AboutSection、LoginPage → shared/legalLinks、brandLinks → shell:open-external；Mobile config/legalLinks | 静态网站、正式条款/隐私版本、支持邮箱/下载页；不需要把所有页面做成 API | **A/B/D**；官网基础已有，法律/支持 **blocked**。桌面法律 URL 空；Mobile 仍指向上游，账单发票邮箱亦待替换/禁用 |
| S26 心跳、TapDB、诊断 | auth → main/heartbeatService → `P/heartbeat-client`；renderer/analytics/tapdbClient、Mobile mobileTapdb；log-upload 独立 | heartbeat POST `/heartbeat` {uid,platform,version}；TapDB SDK 事件；日志白名单/脱敏/同意与构建目标 | 心跳/诊断 **D，not-started**；TapDB **intentional-divergence，长期禁止**，不能因任何其他服务部署而恢复 |
| S27 清单外下载与第三方连接 | managed-tools/downloader、local-model-runtime、maker-remote-ssh、agent harness、provider catalog、用户浏览器/插件网络 | npm/GitHub/模型与工具发行、Hugging Face/Ollama 等；供应商地址/官方认证/订阅用量；浏览器页面自己的网络 | **D（保留原边界）**；这是按功能/用户选择发生的外部依赖，不属于 OLUME 全部托管。清空 manifest 不会让应用整体离线；本轮没有逐个执行或验证外站可用性 |

## 4. 现有账户服务：已具备什么、仍缺什么

已读完整入口 `apps/account-service/src/{server,service,new-api,sessions,config}.ts`，以及存储合同/既有测试；桌面关键链见 S01/S04/S05。

已有：

- 系统浏览器表单/CSRF/Cookie/Origin、S256 PKCE、60 秒单次 code、设备绑定；用户名密码只经服务端适配器到网关。
- HS256 访问 JWT（audience `olume-desktop`，1 小时）、30 天会话、刷新轮换/短期重试、退出撤销；网关 Cookie/Key 保存在单实例 AES-GCM 文件中，客户端仅拿 OLUME inference token。
- 原始网关额度读取、已核实 v5 模型目录与账号授权交集、四条推理代理路径、流式响应/取消/超时、路径允许清单和上游错误正文隔离。
- 加密持久化、独占锁、写盘失败回滚、错误密钥拒绝；各区域独立密钥与数据目录；支持测试替身。

关键缺口与原因：

1. **服务可用性不能等同登录状态。** `D/main/appCapabilities.ts:25` 仅按 cloud/切换状态将多个能力置真；不同模块空端点防护不一致。SkillHub 和 Chat 已明确拒绝，但 `heartbeat-client/src/client.ts:29` 空基址仍拼出 `/heartbeat` 并启动定时器；billing/serverApiClient 也不统一短路。首批应使用现有能力边界逐项判断端点/已支持合同，保留未部署状态；不能只让 Renderer 隐藏按钮。没有证据表明这些相对 URL 实际向上游成功发送。
2. **只读用量不等于账单。** `/api/olume/usage` 的 `remainingUnits/usedUnits/requestCount` 与旧余额/信用额/订阅模型不等价。建议首版展示明确单位的只读用量；支付、信用额分桶及发票留关，不补猜测汇率/免费额度/订阅等级。
3. **资料保存缺两端。** 昵称需要 `PATCH /api/me/profile`；头像还要 S21。现服务没有两者。30 款本地头像选择器存在，不代表个人头像云保存能成功。
4. **模型合同至少有三块。** 托管账号模型列表、公共 Registry、媒体 Invocation Guide 不可混同。首批仅发经核实的文本/embedding 模型和实际支持引擎；公共 Registry 用随包，媒体 Guide/执行后端未就绪时不得宣称媒体可运行。还需用测试样本验证工具调用/多模态输入/最大正文和长 SSE 行为。
5. **网关凭证恢复未闭环。** `/credentials/rotate` 只轮换 OLUME inference token；`new-api.ts` 仅登录时查询/创建产品 token。网关 token 被撤销后，客户端重新取 OLUME 凭据不一定恢复底层 Key；须定向验证并给出重新授权或服务端恢复策略，不能无界重试。管理 Cookie 到期会影响 usage/self，但模型调用走 Key；不能把 OLUME 会话 30 天当成网关 Cookie 同寿命。
6. **额度/错误语义需保真。** 当前网关代理保留状态、对非 429 失败统一 `INFERENCE_FAILED`，丢弃上游正文；不能靠公开上游错误体修复。需将网关余额不足、模型无权限、token 撤销、限流、超时映射为稳定白名单错误，并检验现有 UI/自动重试的行为。当前 429 返回统一重试提示，未证明对应网关限流窗口。
7. **认证后端只是一种验证来源。** New API tag 源码确认存在登录/2FA、用户 self、token 查询/创建/提取 key 的路由；生产是否有 Turnstile/MFA、Cookie 策略、网关定制未实测。公开注册在本地部署资料中关闭。首批独立测试用户需无真实资料且不依赖管理员身份；不能为接入关闭生产 MFA。
8. **扩展云服务前需要服务间身份合同。** 当前没有独立的 JWKS/内部 introspection/服务级 audience 与设备声明接口，`/api/me` 也不是完整设备鉴权合同。S12/S14/S16 不能仅共用 auth 域名；优先定义受控内部鉴权/会话撤销边界，避免把 HS256 签名密钥分发给每个业务服务。具体方案在这些服务启动前决策，不强塞首批。
9. **身份来源仍绑定网关数字 ID。** 会话的 accountId 是 `region:gatewayId`，membership/passport UUID 首次生成后稳定保存；未来更换网关或加入自有身份源，需要显式绑定表/迁移合同，不应按用户名自动合并。首批保持当前设计和区域隔离。
10. **测试部署仍是单实例。** 加密文件是账户服务当前实现，不改客户端 SQLite；不支持多副本共写。应先做边缘限流、备份/密钥分离、重启与锁恢复演练、可观测错误统计；不在日志中加入密码、token、音频或提示词。未做负载/断电耐久性验收。
11. **移动端不能复用桌面回调配置宣称接入。** Mobile auth client 发 `clientType=mobile`；账户服务 authorize 限 desktop。需要移动回调/浏览器返回/安全存储/退出解绑的独立批次。
12. **遗留外链有真实消费者。** `D/shared/billing.ts:10` 仍有上游支持邮箱，`BillingPage.tsx:1962` 的发票流程会消费；`M/config/legalLinks.ts:20` 仍是上游法律域。账单无订单时该发票路径并非当前已实测可触发，但后端启用前必须处理。来源链接、历史注释及 `.invalid` 测试 origin 不应被当作外链泄漏机械删除。

## 5. 建设顺序、依赖和粗略工作量

估算假设：1 名熟悉 TypeScript/Electron 的开发者，1 人日=8 小时；复用现有客户端，测试服务首批单区域、约 10 位测试者、目标不超过 5 条并发 SSE；不迁移存量账号，不启用支付/MFA/组织/云伙伴，不新造 Agent Loop。工时含定向测试和文档，不含采购、平台审核、生产变更等待及全面跨平台真机。服务端源码若能合法复用，须重新估时；当前缺源码的 C 类按新建合同实现估算，范围不确定性较大。

### 首批 P0：测试账户/模型闭环（合计约 7–12 人日）

| 批次 | 具体可审查产物 | 依赖/是否现在可独立准备 | 人日 | 退出标准 |
| --- | --- | --- | ---: | --- |
| P0-A | New API rc.21 脱敏合成 fixture、HTTP/错误/重放/取消合同补测；明确重授权语义 | 可离线独立推进；只改 account-service 专属文件，准备工作无需生产账号 | 2–3 | 假网关经真实 HTTP/auth-client/model parser 入口覆盖失败与恢复；不复制凭据/生产报文 |
| P0-B | 未部署能力状态、只开账户/文本模型的桌面入口矩阵、固定回退到本地模式 | 可离线准备；修改 appCapabilities/preload/renderer 之前与同树专项约定文件所有权 | 1–2 | 登录后其他服务不误显示为已开通、不发送空基址请求；本地 Bot/插件/自配通道保持 |
| P0-C | 1–2 个经核实文本模型的目录候选、路由/工具/流式 fixture；部署参数和回滚方案 | 核实模型窗口/协议等资料；测试环境和账号由维护者确认；暂不安装依赖或上线 | 1–2 | schema v5 与许可模型交集正确；无虚构价格/Auto；缺目录明确失败 |
| P0-D | 单区域测试服务 + 独立测试网关集成；备份/重启/锁与隔离演练 | 需要确认测试主机/域名/账号与部署范围；不修改当前生产通道 | 1–2 | HTTPS、密钥/数据独立；新进程可恢复；CN/Global 越区失败；同设备重新登录撤旧会话 |
| P0-E | 桌面系统浏览器闭环与模型代理端到端验收；最终记录 | 需维护者另行允许测试版重启/真实浏览器；付费调用单独限额授权；先假推理/录制流 | 2–3 | 下节 BDD 全部关闭；实际使用哪种网关/模型/宿主明确；macOS 实测后才写通过 |

首批可立即独立开工的代码范围是 P0-A；P0-C 可先准备纯合成目录、验证器输入和部署说明。P0-B 与其他专项共享桌面文件，必须先约定实施归属。本轮只提供计划，尚未开始这些修改。

### 其余批次（各项增量估算，非全部可直接相加）

| 优先级/模块 | 依赖 | 范围与建议 | 人日 |
| --- | --- | --- | ---: |
| P1 只读用量 | P0、确认 quota 单位/结算来源 | 先余额与累计请求/用量；不实现支付；必要时轻量投影到原 UI，禁止伪造订阅 | 2–4 |
| P1 昵称+头像 | P0、对象存储选型/权限、保留与删除规则 | profile PATCH + 公开头像预签名 + UI 保存/取消/失败；也可先仅昵称分批 | 3–6 |
| P1 法律/支持/未开通入口 | 正式文案与联系方 | 官网静态页、链接/同意版本、Mobile 遗留地址、账单联系入口；不含撰写法律文本 | 1–3 |
| P1 测试分发/更新 | 签名、目标平台和渠道；发行专项协作 | 独立 CDN/manifest/资源校验/回退；先 macOS 测试发行，Windows/Linux 静态与 CI 独立列出 | 4–7 |
| P1 本地 Skill/插件体验 | 无云依赖 | 验证随包/本地/Git 来源、云入口降级；不改插件运行时与持久化架构 | 2–4 |
| P2 公共目录服务 | P0、目录维护责任/版本源 | 保留 source.ts 客户端合同，服务端下发 registry/ETag、LKG 验收 | 2–4 |
| P2 官方反馈 | P0、公开反馈仓或工单系统、服务账号 | 可先本地诊断导出+人工提交入口；代理需确认/去重/限流/我的反馈 | 3–5 |
| P2 独立身份注册/找回/MFA | 身份产品策略、邮件/SMS/二次验证方案 | 单独身份源与网关绑定；不以转发登录冒充完成 | 15–25 |
| P2 充值订单 | P1用量、商户/套餐/币种/对账策略 | 一次性充值先于订阅；签名回调、幂等入账、取消/超时/退款、对账 | 12–20；订阅另 10–18 |
| P2 SkillHub 第一版 | 身份/存储/发布审核与组织范围 | 公共目录+版本+下载先行；个人发布/扫描/可见性后续；全矩阵更大 | 12–20；完整发布/组织另 10–20 |
| P2 插件市场第一版 | 身份/存储/namespace/发布与撤销策略 | 只读目录/下载先行；发布、组织移除通知和用量后续；保留本地市场 | 12–20；发布/组织另 10–20 |
| P2 托管语音 | P0、ASR/润色供应商、时长/并发预算 | 一供应商票据与 WS、取消、耗时计费；以后补多供应商回退 | 7–12；更多供应商另 3–5/个 |
| P2 OAuth broker | 服务间身份、平台 App/回调域 | 逐个平台 exchange/refresh/revoke；不影响本地用户自配路径 | 4–7/平台 |
| P3 同账号跨设备 | 服务间身份、relay、私有附件；可先两桌面 | device directory+WS/replay+owner 隔离+权限撤销；随后手机/推送/远控 | 15–25；TURN/推送/远控验收另 5–10 |
| P3 云伙伴/群聊 | Chat Server、私有媒体、账号设备关系 | actor/home、消息与事件序列、执行 lease/epoch、接管/取消/恢复/邀请；不只同步 JSON 文件 | 25–40；跨账号协作范围另估 |
| P3 官方 IM hook | 账户服务间鉴权、平台机器人/事件服务 | 一平台起步、消息去重/绑定/回复/权限确认与停止；与个人 Bot 分开 | 7–12/平台 |
| P3 Mobile 接入/发行 | 移动授权回调、relay/chat、原生身份/证书 | 另设专项；桌面合同测试不算 iOS/Android 实测 | 8–15（不含新后端/商店等待） |
| 持续约束 TapDB | 无可解除依赖 | 长期禁用、入口回归；不得作为“后续可启用服务”排期 | 常规回归内 |

建议依赖顺序：P0 → 只读用量/个人资料/发布与支持 → 按业务收益选择市场或语音 → 服务间身份 → 同账号跨设备 → 云伙伴与官方 hook。账单支付是独立商业化分支，不阻塞免费测试或自配模型。

### 成本口径

- 人工预算用假设单价 `R` 计算：首批 `7R–12R`。若仅作内部排期演算取 `R=2,000 元/人日`，为 **1.4–2.4 万元**；这是算例，不是外包报价或市场工资数据。
- 本轮调用成本为零：未运行任何模型/ASR；公开源码查询不产生模型网关用量。
- 测试环境拟先一台单实例应用主机（容量候选 2 vCPU / 4 GB），单独测试网关和测试账号，不能仅复用生产账号“节省费用”。容量是假设，未压测。
- 月成本公式：应用/测试网关主机 `S` + 独立备份 `B` + 观测 `L` + 出网流量 `E×每GB单价` + 模型/ASR实用量。示例内部预算若假设 `S=300、B=50、L=0、E费用=50 元/月`，基础设施 **400 元/月**，再单列模型试验预算上限；没有核实供应商现价，不据此采购。
- 扩到两区至少分开身份/数据/密钥，不能简单认为只有一份主机费；云聊天/对象存储按保存时长、备份、下载量估；远控 TURN 按中继带宽估；语音按分钟+润色 token 估。支付通道手续费/短信/邮件/签名/商店费均不包含在上例。
- 在测试网关尚不能保证零费用上游时，P0-E 先用录制/合成流完成链路；真实推理的金额上限由维护者另行决定，不能由本报告自动授权。

## 6. 验收标准与失败/恢复证据

以下是下一批应执行的 BDD，不是本轮通过结果。优先补到现有测试文件，沿生产入口验证；不新建仅镜像源码常量的测试。

| Given / When | Then（可观察验收） | 对应证据/现有测试位置 |
| --- | --- | --- |
| 仅 auth/model-access 已配置；启动/登录 | 账户/模型可用；其他云入口准确显示未开通或关闭；不得向空 URL、上游服务或 TapDB 发请求；本地模式保持 | appCapabilities、endpointManifestLoader、skillhub/hubApi、heartbeatService；需补“部分部署”组合回归 |
| 有效测试账户经系统浏览器授权 | 回调只认当前 state/PKCE/device；一次性交换；本地不出现网关 Cookie/Key；错误账户/CSRF/过期/重放失败 | account-service `service.test.ts`；auth-client `client.test.ts`；desktop 登录与 authIpc 测试；后续 macOS 独立沙箱 |
| 用户取消/关闭授权或发起第二轮 | 旧回调不登录、不覆盖当前账户；可重新开始；不遗留永久忙状态 | authBrowserLaunch/authLoginFlowReset 与 LoginPage 既有测试；浏览器验收 |
| 登录后服务重启/令牌过期/并发刷新/退出 | 已完成会话恢复；短重试返回同一新 token；旧刷新重放按合同撤销；退出后身份/推理令牌失效；换账号无旧数据写入 | account-service store/service 测试；CredentialsSync owner/realm 回归 |
| 网关 Key 被撤销、Cookie 过期、账号禁用/要求 MFA | 明确拒绝或引导重授权；有限重试；不能仅换 OLUME token 后假报恢复；不同会话/区域不串号 | new-api/service 补失败 fixture；main/model-access/gatewayKeyRejection |
| 目录缺失、非法、空、部分无权限、请求迟到 | 缺目录返回明确未配置；非法/失败保留当前身份 LKG；成功空列表清空；仅实际授权模型可选；旧账号迟到结果丢弃 | modelsSyncRefresh/credentialsSync 测试；实际 parser 检查 |
| 已核实文本模型发起流式请求/工具回合/中途取消 | tokens 与工具消息按原引擎协议显示；取消关闭上游；错误不会重放已执行工具；响应头/正文不泄露内部配置 | new-api 流/取消单测 + 至少一个真实引擎完整回合；假推理先行 |
| 429、余额不足、401、无模型权限、超时 | 稳定可读错误、正确重试/重授权语义；不误退有效 OLUME 会话、不伪造余额；不中途无限刷新 | adapter 白名单错误合同 + 真实 host 行为回归 |
| 暂不启用音视频/云 BYOK/组织/支付 | 不能在对应入口以“可用”身份下发；文本模型正常 | model directory/媒体 Guide/账单能力边界测试 |
| 后续启用资料或 OSS；取消/上传成功但 profile 保存失败 | 旧头像保留，重试可达；孤儿对象可清理；公开头像和私有附件分别鉴权；签名过期不泄漏 | profileEdit、ossPublicUpload、device-link/mediaTransfer、chatServerMedia 既有测试 |
| 后续启用 relay/chat；断线重连/主力切换/退出/访客撤权 | 序列/幂等/租约正确，不能双执行；停止与撤权到达实际执行端；按 owner 隔离恢复 | device-link/companionCloud、chatServerCompanion/Parity/Invitations/Membership 等既有测试 |
| 部署新服务、开用户统计开关、设置 dev 环境或非空 TapDB 项目 | TapDB 的 init/user/event 均不执行，原 SDK/内部实现仍保留 | `olumeAnalyticsDisabled` 等 0.0.7 禁用回归；真实抓包仅在获批后另验 |

建议下批命令（**本轮未运行**，均在新仓，按改动选取并禁用测试外网；不要同其他专项争抢共享缓存/原生模块）：

```sh
pnpm --filter @olume/account-service test
pnpm --filter @olume/account-service typecheck
pnpm --filter @cindy/auth-client test
pnpm --filter desktop exec vitest run src/main/model-access/__tests__/credentialsSync.test.ts src/main/model-access/__tests__/modelsSyncRefresh.test.ts
pnpm --filter desktop exec vitest run src/main/billing/__tests__/index.test.ts src/main/billing/__tests__/projection.test.ts
pnpm --filter desktop exec vitest run src/main/skillhub/__tests__/hubApi.test.ts src/main/__tests__/heartbeatService.test.ts
pnpm --filter desktop typecheck
node scripts/check-endpoint-literals.mjs
```

账户/登录已有历史记录：服务 34、auth-client 131、桌面登录/IPC 268 项自动测试通过（见仓库 `docs/olume/ACCOUNT-SERVICE.md`、`BASELINE.md`）。这些是先前批次记录；本轮只阅读测试和源码，不把它们复述为本次运行结果。macOS 0.0.6 preview 也只证明先前本地预览，不证明线上闭环。Windows/Linux、iOS/Android、安装包/签名、真实第三方连接、备份恢复负载与跨区均未在本轮实测。

## 7. 需要维护者决定的事项

仅影响相应实施阶段，不阻塞离线 fixture 和合同准备：

1. **测试环境**：首批 CN 还是 Global；独立测试主机/测试网关和域名、运维负责人；不要默认借当前生产通道登录。
2. **身份范围**：首批是否明确只接已有通道账户；后续注册/找回/MFA 的身份来源和老账号绑定策略。推荐先已有账户测试闭环。
3. **模型清单与费用**：批准首批 1–2 个模型/引擎、真实窗口/协议来源；真实推理允许的次数和金额。无需在聊天提供密码/Key。
4. **用量口径**：首版是否只读原始额度单位；商业化时的币种、定价/折扣、套餐、支付和发票主体另定。
5. **云能力优先级与源码**：市场、语音、跨设备三者先做哪项；是否有可授权读取/复用的上游服务端仓库及固定版本。没有服务端源码时按本报告的合同实现估算，不宣称直接移植完成。
6. **对外与发行**：法律文本、支持邮箱、公开反馈入口、测试包平台/签名；Mobile 的身份/分发独立安排。
7. **下一批操作边界**：何时允许新的测试服务部署、测试账号授权、preview 重启/真实浏览器验收。当前运行窗口继续保持；本报告不申请生产上线或使用现有凭据。

## 8. 本轮验证、差异和交接

已完成只读核验：

- 根与 account-service AGENTS、README、PLAN、ACCEPTANCE、ACCOUNT-SERVICE、BASELINE；仓库地图、模型目录维护、产品原则；服务源代码与关键既有测试。
- 从锁定 Cindy Git 对象读取原始 endpoint 两区清单、LICENSE；对 19 个关键文件做 `git diff --quiet <upstream> -- <path>`：认证三个文件有适配，其余 16 个所选服务/协议核心文件与上游相同。这是文件级静态证据，不能推导全部功能已验收。
- 源码搜索所有 manifest 字段消费方、主要 `/api/*` 族、硬编码远端域；额外识别日志目标/原生 OTA/用户自配与工具下载等清单外路径。
- 只读核对给定通道部署资料和官网提交；公开 GitHub 元数据/固定 tag 源码验证。网页工具读取 New API 页面失败后使用公开 raw/API 只读读取成功；未使用登录 token。
- 未运行应用测试/类型检查/构建，避免只读盘点轮次写测试缓存或影响共享 preview；本轮没有“测试全通过”结论。
- `.codex-audit/next-phase/services.md` 已确认由 Git ignore 覆盖。写入后检查了文内可直接解析的 32 个源码路径，均存在；再次 `git status --short` 为空，`git diff --check` 通过。HEAD 为上述 0.0.7 总控提交；本会话没有修改产品文件。

保留差异：自有身份/端点、单实例账户服务、已有网关账户接入、未部署云能力关闭、TapDB 永久禁用；原协议名/状态/SQLite/授权与生命周期沿用。未完成服务可回退为空端点和本地模式，不能回连上游。未来代码批次按维护者既定流程更新版本/CHANGELOG/源码映射，DCO commit 与及时 push；本轮的禁止提交要求优先。

已阅读 code-simplifier 的范围原则；本轮没有代码修改，不进行额外重构。

本会话可接续 P0-A 与 P0-C 离线准备；任何产品代码实施需先结束当前只读盘点范围，并协调共享文件归属。没有向原总控会话发送消息。
