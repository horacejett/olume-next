> 演示分支归档副本：原文描述主线核验时状态；本分支现状以 PROJECT-STATE 和 DEMO-ACCEPTANCE 为准。后续主线文件链接固定到归档提交。

# OLUME 云服务与手机连接核验

核验日期：2026-10-28，Asia/Shanghai；本地源码基线 `e293ac6e1a0c02696f5e551d62b0e97718b5d24e`（根 0.0.23，桌面 0.0.14，账户服务 0.0.7）。本文是源码、随包配置和公开页面只读核验，不是部署、实际登录、抓包或手机实测。旧仓和旧生产未修改；没有读取环境秘密、真实账户数据或运行 Electron。

## 1. 先区分配置、实现和上线

**本次新版本迁移中，尚无核心云业务可以标为“已切换到 OLUME 且线上业务验收通过”。** 已交付的是客户端边界、自有账户/模型服务源码及合成验收；生产端点尚未配置，服务没有本项目的部署与真实联调证据。

- `config/endpoint.json` 与 `config/endpoint.global.json`：除 `websiteUrl` 分别为 `https://olume.cn`、`https://olume.ai`，其余 19 个端点/服务配置字段均为空，`endpointDiscovery=bundled`。
- `config/endpoint-manifest-mirrors.json`：两区均为空数组，不自动向上游发现服务地址。
- `config/endpoint.olume-local.example.json`：只有 auth/model-access 指向 `http://127.0.0.1:8787`，这是联调样例，不是已部署环境，也不会凭样例存在自动启用。
- [appCapabilities.ts](../../apps/desktop/src/main/appCapabilities.ts) 明确“端点非空只表示配置就绪”，按登录状态和具体服务开放能力；账单、任意头像上传/清除仍明确关闭。
- 当前已安装或运行的旧预览可能是不同构建。本文不读取其私密覆盖配置，不能把新仓默认配置等同于所有在用客户端的实际出站行为。

公开页面核验（16:11 左右，仅 GET/HEAD，无认证、无推理）：

| 地址 | 实际结果 | 能说明什么 |
| --- | --- | --- |
| `https://api.olume.ai` | HTTP 200，HTML 标题 `OLume API` | 既有通道站首页可访问；不证明新版账户服务、推理、余额或登录正常 |
| `https://api.olume.cn` | HTTP 200，HTML 标题 `OLume API` | 同上；不是本次新增的服务部署成果 |
| `https://olume.ai` | 当前环境 urllib TLS 失败，curl 无法解析；网页工具也未取得页面 | 官网链接已替换，但本次没有在线可用证据；不据单环境结果断言全网故障 |
| `https://olume.cn` | 当前环境 urllib TLS 失败，curl 连接失败；网页工具也未取得页面 | 同上 |

不能将旧通道首页可访问、源码测试通过、或官网链接替换，写成新版本全部云服务已切换完成。

## 2. 已完成自有实现，但尚未上线的部分

| 能力 | 客户端与服务端实际完成范围 | 仍缺什么 |
| --- | --- | --- |
| 桌面账户登录 | 原 PKCE/系统浏览器/loopback 链路接入 `account`；已有身份可新验证原通道后设置 OLUME 独立密码，网关离线后仍登录原 owner；刷新、退出、会话撤销及 V4 加密状态恢复 | 独立部署、域名/密钥/数据卷、真实隔离账户联调；首次设置仍需原通道验证。开放注册、密码修改/找回、MFA、注销未实现 |
| 托管模型与显式网关绑定 | 账户服务适配 New API，签发 OLUME 代理凭据；支持凭据轮换、模型目录 v5、文本/embeddings 推理代理、流式取消、模型账户重新授权和换绑 | 真实网关、经过核实的模型目录、额度/容量与计费联调；不能只把旧 `api.olume.*` 填入 auth 端点 |
| 显示名与预设头像 | 桌面真实保存入口、`PATCH /api/me/profile`、固定 30 款头像素材及公开读取；已有隔离 HTTP 验证 | 部署与桌面真实保存验收；任意图片上传/清除不在此能力内 |
| 原始用量接口 | `/api/olume/usage` 可读取网关原始用量单位 | 尚未与旧 credit 账单、人民币/美元余额、充值、订阅、支付或发票等价对接；桌面账单入口关闭 |

证据：[账户说明](ACCOUNT-SERVICE.md)、[独立密码](https://github.com/horacejett/olume-next/blob/05155655af71e2d232a56453d6a8d82d417f1fd9/docs/olume/iterations/account-independent-login.md)、[头像](https://github.com/horacejett/olume-next/blob/05155655af71e2d232a56453d6a8d82d417f1fd9/docs/olume/iterations/avatar-presets.md)、[客户端绑定](https://github.com/horacejett/olume-next/blob/05155655af71e2d232a56453d6a8d82d417f1fd9/docs/olume/iterations/gateway-binding-ui.md)。主线最终账户 119 项及类型检查是此前 0.0.22 的结果，本次未重新执行账户业务测试。

## 3. 完整服务清单

下表沿用此前 27 类出站清单编号，更新为当前源码事实。**“待后端”一般表示保留了上游客户端协议、改为自有配置入口且目前关闭，并不表示已填入一个可用的 OLUME URL，也不表示仍偷偷回退连接 Cindy。** 原始源码矩阵见 [27 类入口](https://github.com/horacejett/olume-next/blob/05155655af71e2d232a56453d6a8d82d417f1fd9/docs/olume/iterations/cloud-readiness.md#27-类出站清单)，补充链路在本报告后文。

| ID / 能力 | 当前状态与对功能的影响 |
| --- | --- |
| S01 登录/续期/退出 | 自有桌面账户服务已实现、未部署；随包 auth 为空，不能在线登录新服务 |
| S02 注册/找回/MFA/SSO/注销 | 客户端保留原分支；自有完整后端未实现。独立密码不等于开放注册/找回体系 |
| S03 资料编辑 | 名称与固定预设头像前后端已实现未上线；任意头像上传/清除未开通 |
| S04 托管模型推理 | 自有代理已实现未部署；用户自行配置的模型是另一条路径 |
| S05 账户授权模型目录 | v5 目录/凭据客户端和自有接口已实现未部署，需要真实目录配置 |
| S06 公共模型 Registry | 随包目录、缓存与用户覆盖保留；公共 `/api/model-catalog/catalog` 不在自有服务已实现路由中，未提供独立在线 Registry |
| S07 云 BYOK/组织号池/分享额度 | 本机自配模型不依赖此服务；组织托管、跨用户分享与额度后台尚未承接 |
| S08 余额/消费账单 | 自有原始 usage 不等价于旧 credit 账单；桌面账单关闭，后端及单位合同待补 |
| S09 支付/订阅/发票 | 自有服务未实现，支付入口关闭；旧发票邮箱残留见第 4 节 |
| S10 SkillHub 云市场/发布/组织同步 | `cindySkillHubApiBaseUrl` 为空，不回退旧地址；本地技能仍可用，在线目录、发布、下载授权服务待实现 |
| S11 插件市场/发布/用量 | `pluginApiBaseUrl` 为空；客户端与插件本地运行框架保留，自有市场/发布后台待实现 |
| S12 设备发现/跨设备任务/供应商分享 | `deviceLinkApiBaseUrl` 为空，桌面不启动连接；设备目录、JWT 鉴权、在线状态、WS 中继及分享授权后端待实现 |
| S13 ICE/TURN/跨设备文件/推送 | 客户端有相关协议；TURN 凭据签发、对象签名/传输后端、推送后端未承接。iOS 推送有客户端，Android 推送在当前源码中尚未实现 |
| S14 云伙伴/群聊/主力电脑 | `chatApiBaseUrl` 为空；服务端对话/成员/执行租约/主力电脑协调待实现，本地 Bot 不受此端点关闭影响 |
| S15 云对话附件/历史同步 | 依赖 Chat 后端和私有对象存储签名合同；目前未实现，不等于本地历史丢失 |
| S16 官方 Slack/Telegram/X 桥 | 三个 Hook WSS 为空，不启动官方桥；自有机器人代接、绑定、消息/文件中转服务待实现 |
| S17 用户自配 IM/MCP/SaaS/Git | 可走用户自己的平台/服务端，属于第三方业务网络，不是必须承接的 Cindy 云服务；本次未做真实账号验收 |
| S18 插件 OAuth broker | `oauthBrokerApiBaseUrl` 为空；第三方应用注册、回调、令牌托管/刷新/撤销后台待实现；用户自配授权另算 |
| S19 托管语音输入/润色 | `voiceApiBaseUrl` 为空；票据、ASR WS 和润色后端待实现。移动端当前语音输入采用该托管路径，不能据桌面有 BYOK 就宣称手机语音可用 |
| S20 自配 ASR/TTS/媒体 | 用户提供的模型和业务端点另行工作；不依赖 Cindy 托管服务。会议统一 ASR 候选仍未合入，不计作本次上线能力 |
| S21 公共图片/OSS | `ossApiBaseUrl` 为空，任意头像上传关闭；固定 30 款头像由账户服务静态提供，不代表通用 OSS 已完成 |
| S22 桌面更新/CDN资源 | `cdnBaseUrl` 为空；没有自有在线更新清单、安装包分发和资源 CDN 闭环。已有随包/缓存资源可保留，不保证所有按需下载能力可用 |
| S23 手机整包/OTA | `mobileUpdateBaseUrl` 为空；EAS projectId/更新 URL 由构建注入，不能以源码空端点证明任何已发行手机包都不联网。自有签名、发布与 OTA 待完成 |
| S24 反馈/日志上传 | `githubApiBaseUrl` 为空，无自有反馈代理；日志需构建目标与用户同意，无目标不发送。本地诊断与 GitHub 来源声明不等于反馈后台 |
| S25 官网/法律/支持 | 桌面官网指向 OLUME，本次官网可达性未证实；手机法律链接仍是上游，其他残留见第 4 节 |
| S26 在线心跳/TapDB | 心跳端点空，后台在线状态服务未承接；TapDB 已永久禁用，不是待补的云能力 |
| S27 工具/模型下载/外部浏览器 | npm/GitHub/Hugging Face/Ollama 等及用户指定地址仍是必要第三方网络，不能称整个应用离线，也不应统一替换为 OLUME |

## 4. 仍未切换的真实残留与边界

| 项目 | 源码事实 | 当前可达性判断 |
| --- | --- | --- |
| 手机法律页面 | [legalLinks.ts](../../apps/mobile/src/config/legalLinks.ts) 仍有 `protocol.xd.cn/cindy/*` 和 `protocol.xd.com/cindy/*` | 手机相应法律入口仍面向上游，需改成实际发布的自有条款，不能伪造 URL |
| Android 原生设备身份目录 | [CredentialDirectory.kt](../../apps/mobile/modules/cindy-remote-credentials/android/src/main/java/app/cindy/credentials/CredentialDirectory.kt) 第 91 行起按 region 写死 `https://device-link.cindy.app` / `https://device-link.cindy.com.cn`；访问 `/api/device-link/identities`，携带传入 bearer | **未迁移的原生网络实现**，绕过统一 endpoint 配置。当前自动解锁还受 `savedUnlockSettings/beginUnlock` 等能力门控制，Android 模块未导出这些新方法，故不能据这段代码宣称当前必然在后台请求。应在手机启用前统一改造并验收，本次未触发该网络路径 |
| 发票支持邮箱 | [shared/billing.ts](../../apps/desktop/src/shared/billing.ts) 为 `xd-billing@xd.com` | 当前账单能力关闭，不是已可用的 OLUME 客服；重新启用发票流程前需替换 |
| 手机应用身份/回调 | [app.config.js](../../apps/mobile/app.config.js) 与 app.json 仍含 `com.xd.cindy*`、`cindy*` scheme；原生登录/OTA由构建配置补充 | 说明手机独立发行迁移未完成，不能把它与已改造桌面一并称为“品牌切换完成”；scheme/package 名本身不等于云请求 |
| 上游名称与归属信息 | 包作用域 `@cindy/*`、协议标识、源码仓库链接、package author 邮箱等仍存在 | 不直接代表调用上游云；合法来源声明和内部协议不应仅为消除字符串而改写 |

Android 原生项是本次扩展核验的新发现。已有 `check:endpoints` 仅覆盖脚本内列举的关键 JS/TS 配置文件，未覆盖该 Kotlin 文件；因此该门禁通过不能推导“整个仓库没有上游地址”。iOS/Swift 当前 configure 使用本地身份描述，不可把 Android 的目录实现泛化为两平台行为相同。

## 5. 手机连接电脑：云辅助，数据可以直连

当前架构既不是纯云端执行，也不是完全脱离云服务的 P2P 产品。**电脑执行 Agent、读写本地项目；手机是控制端。云端负责身份、设备发现、在线状态、授权和建连协调。**

```mermaid
flowchart LR
  M[手机客户端] --> A[账户服务：登录身份]
  P[电脑客户端] --> A
  M <-->|设备目录、授权、信令及中继| D[Device Link 服务]
  D <--> P
  M <-->|建立后可用的 WebRTC 数据通道/桌面媒体| P
  M <-->|网络需要时的媒体转发| T[TURN]
  T <--> P
  M <-->|签名文件上传与下载| O[对象存储]
  P <--> O
```

这几条路径不能混称为一条“端到端连接”：

1. **登录与找设备需要服务端。** 手机 [DeviceLinkContext.tsx](../../apps/mobile/src/device-link/DeviceLinkContext.tsx) 请求 `/api/device-link/devices`，用 token 建 `/api/device-link/ws`。电脑的 [device-link/index.ts](../../apps/desktop/src/main/device-link/index.ts) 接入相同服务；不是手机扫描局域网即可完成配对。
2. **存在直连优化，但控制面仍在云端。** [directPath.ts](../../packages/device-link/src/directPath.ts) 明确 login/presence/link-open/accept/close/授权只走 relay；同账号建立可靠链路后，invoke/result/push/ACK 可走直连，失败回退中继。跨账号共享任务与供应商分享仍由 relay 逐帧授权，不走此直连。断云后不能承诺新连接、重连或完整使用，处于同一 Wi-Fi 也不等于绕过这些条件。
3. **远程桌面采用 WebRTC，但仍需信令与穿透配置。** [RemoteDesktopScreen.tsx](../../apps/mobile/src/remote-desktop/RemoteDesktopScreen.tsx) 经 Device Link 发送桌面请求，读取 `/api/device-link/ice-servers`；[viewerRuntime.js](../../packages/maker-shared/src/remote-desktop/viewerRuntime.js) 创建 RTCPeerConnection 和 input-v1 通道。默认公共 STUN 为 Cloudflare/Google；自有 TURN 可按需返回短期凭据。能直连时不要求媒体绕经 TURN，受限 NAT/防火墙时 TURN 提高可达性并产生带宽成本；本次没有实际测试任何网络组合。
4. **文件有直连和对象存储路线。** [peerFileTransport.tsx](../../apps/mobile/src/device-link/peerFileTransport.tsx) 经云信令协商 WebRTC；[mediaTransfer.ts](../../apps/desktop/src/main/device-link/mediaTransfer.ts) 保留 presign-put/get 与对象存储上传下载。项目留在电脑，不代表远程传输的附件从不经过云存储。
5. **后台通知独立依赖推送。** iOS 客户端注册 APNs token 到 Device Link 后端；Android 当前使用未实现推送的替身模块。不能把前台能控制等同于后台通知已完成。

“端到端协议”也不自动等于“全量端到端加密”。通用 [client.ts:sendEnvelope](../../packages/device-link/src/client.ts) 将信封序列化成 JSON 交 WebSocket；“哑中继不解析业务 payload”不能证明服务端无法读取 payload。远程密码与插件 OAuth 等专用通道有额外加密设计，应逐通道核验，不从局部加密推导所有聊天/文件/操作都对中继不可见。本次不是独立密码学审计。

### 当前 OLUME 手机连接的具体阻断

- 自有账户服务 [service.ts](../../apps/account-service/src/service.ts) 只接受 `client_type=desktop` 与 `http://127.0.0.1:<port>/auth/callback`；手机 AuthContext 使用 `clientType=mobile`。**已做桌面独立密码不代表手机登录可用。**
- 自有 Device Link 服务尚无实现/部署：目录、JWT 身份、在线路由、WS 中继、权限/撤销、重连及分享接口都需要对应后端。
- 远控还需要 ICE/TURN 配置合同；大文件/附件需相应对象签名或可验证的直传路线；后台通知需推送服务。
- 手机端的原生身份、回调、法律链接、Android 凭据残留与独立签名/发布尚未收尾，未进行 iOS/Android 与新桌面实测。

因此，仅把 phone/desktop 同时指向 `api.olume.ai` 或 `.cn` 不能让远控正常工作；旧模型网关不提供这些协议。

## 6. 手机 App 是否开源

**是。** 本次通过 GitHub 公开仓库和固定 ref 核验，`makecindy/cindy` 包含 `apps/mobile`，采用 Expo / React Native，含 app/src、原生 modules、plugins、脚本及测试；不是只有文档。根 LICENSE 和 mobile/package.json 声明 Apache-2.0。我们的仓库也已经带有该目录，但它还不是完成迁移和验收的 OLUME 手机发行版。

| repo_slug | stars（仅快照） | license | pushed_at | verified_at | identity/source |
| --- | ---: | --- | --- | --- | --- |
| makecindy/cindy | 7722 | Apache-2.0 | 2026-10-28T07:40:06Z | 2026-10-28T08:11:19Z | confirmed / GitHub API；未以星数推断成熟度 |

本次只读查看的上游 main ref 为 `2ef024d78443011b2fbf7e4b601d3c703a5b3ceb`；项目已采用的源码基线仍为 `6e12261af3121a1fc8f56a23481f3b99bb32787c`，没有升级或合并。

官方证据：[根 README 的源码范围](https://github.com/makecindy/cindy/blob/2ef024d78443011b2fbf7e4b601d3c703a5b3ceb/README.md#for-developers)、[手机目录](https://github.com/makecindy/cindy/tree/2ef024d78443011b2fbf7e4b601d3c703a5b3ceb/apps/mobile)、[手机说明](https://github.com/makecindy/cindy/blob/2ef024d78443011b2fbf7e4b601d3c703a5b3ceb/apps/mobile/README.md)、[LICENSE](https://github.com/makecindy/cindy/blob/2ef024d78443011b2fbf7e4b601d3c703a5b3ceb/LICENSE)。官方明确后端位于另一仓库，不包含在该 monorepo；本次没有核实一个可直接获得并部署的公开后端仓库，不能把客户端开源当作全部云服务源码已取得。

## 7. 核验与后续范围

本次运行：`pnpm --filter @cindy/maker-shared exec vitest run src/__tests__/olumeBundledEndpoints.test.ts --maxWorkers=1 --minWorkers=1`，**3/3 通过**（122 ms）；证明当前随包无 CDN 不发起发现/旧缓存读取，旧品牌/跨区 auth 缓存被拒。`pnpm check:endpoints` 通过，覆盖范围限制见第 4 节。公开网址只读请求结果见第 1 节。

未修改产品源码、类型、依赖、服务配置或上游基线，因此不重复完整 typecheck/构建/应用验收；本次文档检查另记 ACCEPTANCE。没有读取真实用户资料、认证到旧服务、使用模型/ASR/IM或部署。此前 27 类桌面清单是源码审计，仍不能替代当前安装包的全量出站抓包。

若后续决定先完成手机控制，应依次明确并实现：移动账户合同 → Device Link 目录/鉴权/中继 → 手机身份及回调适配 → 前台任务闭环 → TURN/文件/通知与原生验收。云伙伴 Chat、市场、支付等可按产品范围分开承接，不能误当作完成手机控制的全部前置条件。本次只提交分析，不启动这些开发或生产动作。
