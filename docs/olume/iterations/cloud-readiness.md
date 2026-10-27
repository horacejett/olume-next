# 客户端云服务就绪与出站审计

工作项：S01-B / N01；日期：2026-10-27；负责人：客户端云能力专项。

本批从 `19716548c5c35fc7cfdcf6aee24cd25e70fc903c` 开始，工作树为 `cloud-capabilities`，分支为 `codex/cloud-readiness`。沿用维护者授权补齐空地址保护、可理解提示和离线集成证据；未获授权的部署、真实凭据、付费调用、应用重启不执行。公共状态、版本与 CHANGELOG 由总控串行维护；本分支仅提交，交总控推送。

## 来源与实施边界

上游锁定 Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0；核验日同上，保留 LICENSE / NOTICE。27 类服务原始入口与合同来自 [服务报告](../../upstream-parity/2026-10-27/services.md)。同名路径为上游 → OLUME 映射；本批只改客户端边界，不声称缺失后端已部署。

- `main/manifestService.ts` → 同路径：`adapted-port`。保留渠道、取消、超时和缓存逻辑；空 CDN 不创建请求。该修正属于本批已授权的出站空地址修复，未改更新器、下载/替换/重启行为。回滚只需撤销空地址短路；Windows/Linux 未真机测试。
- `main/hook-control/manager.ts` → 同路径：`adapted-port`。Slack 复用 Telegram/X 的未配置语义，在创建传输前停止；保留自定义 URL、凭证、绑定、重连协议。上游默认地址非空，OLUME 端点留空导致旧假设不成立。
- `main/authManager.ts` → 同路径及 `authServiceClient.ts`：`adapted-port`。真实 auth-client 前核对配置；内部旧 HTTP 路径也不请求空基址；未改变登录协议、凭据保存和账号归属。

## 验证记录（持续追加）

- BDD 红灯：新增 manifest 用例复现空地址仍调用 `net.request`；Slack 用例修正测试调用方法后复现传输创建。
- `pnpm --filter desktop exec vitest run src/main/__tests__/authServiceClient.test.ts src/main/__tests__/manifestService.test.ts src/main/hook-control/__tests__/transport-manager.test.ts --maxWorkers=2 --minWorkers=1`：3 文件、131 项通过。Hook 文件约 11 秒，含原有 111 项真实 loopback WS / 超时合同；新增两项不联网、不创建传输。
- 真实应用、系统浏览器授权、线上推理、ASR/IM、更新安装及跨平台真机均未执行。

## 第一阶段交付与边界

阶段提交：`86e8b867f`（DCO Signed-off-by；未推送，由总控整合）。桌面类型检查已通过；后续显示名变更仅定向验证，最终全量类型检查由总控汇合后统一执行。

本阶段已完成 27 类服务出站清单、空地址保护、三处服务不可用提示和六条离线组合链。账户服务专项随后提供仅显示名的 PATCH 合同；下一阶段按总控指令拆分显示名与头像能力，不将资料整体开关打开。

补充源码映射（均基于上述锁定上游）：

- `model-access/credentialsSync.ts`：`adapted-port`，保留上游同步器，仅将 `UNSUPPORTED_CAPABILITY` 归入无重试终态。
- `maker-ipc/chatServer.ts`：`adapted-port`，空地址不宣称启用、不建立轮询与租约定时器；保留既有 HTTP/WS、owner 切换与错误映射。
- `LoginPage`、`ProfileEditDialog`、`BillingPage` → 原组件及本次 `cloudServiceAvailability` 五语命名空间：`adapted-port`。登录保留本机模式入口，资料失败保留草稿，账单不可用不再展示支付入口。原布局和主题 token 保留；未创建并行 UI 系统。
- 登录页区域判断改用现有 `CURRENT_CINDY_REGION`，使构建身份与徽标共用默认 global 规则；不是新区域协议。
- `desktopCloudReadiness.test.ts` 通过真实 auth-client、模型同步入口、凭据 store、v5 parser、catalog 与 provider route 验证六种行为：成功、取消、离线同 owner LKG、缺端点、换号迟到响应、自配模型。authManager 登录态提交事件、Electron、存储、网络及宿主进程是合成 I/O；未启动真实 Electron 或测试 safeStorage，不能称为完整桌面 E2E。

阶段验证：

- `.codex-audit/cloud-final-targeted.log` 对应 10 文件 **517 项通过**：LoginPage 三组、ProfileEditDialog、BillingPage、i18nCompleteness、desktopCloudReadiness、credentialsSync、CindyVoiceSessionClient、chatServer。执行方式均为 `pnpm --filter desktop exec vitest run <上述测试路径> --maxWorkers=2 --minWorkers=1`。
- `.codex-audit/cloud-boundaries.log` 对应 17 文件 **317 项通过**：authServiceClient、manifestService、hook-control/transport-manager、log-upload/gateAndTarget 与 uploadRunner、serverApiClient、appCapabilitiesIpc、heartbeatService、olumeAnalyticsDisabled、profileEdit、skillhub/hubApi、plugin-market/api、plugin-publisher/api、authLoginBack、authLoginFlowReset、authStartupGate、LoginPage.olumeAccount。两组去重为 **26 文件、830 项**；既有 React `act` 告警不影响测试结果。
- `pnpm ui:check --changed=19716548c5c35fc7cfdcf6aee24cd25e70fc903c --theme all`：**250/250 通过**，无 UNCOVERED；已查看 `artifacts/ui-check/changed-0GBlLM/overview.png`，未声称人工逐张检查全部 42 页概览。
- `pnpm ui:check --page cloud-service-availability --case all --theme all --locale all`：**30/30 通过**。五语、Light/Dark、1040×760；已查看 `artifacts/ui-check/cloud-service-availability-KXRKpw/overview*.png` 全五页，未见遮挡或裁切。使用真实三组件和译文；auth/IPC 为合成状态，未到达的支付弹窗 stub。截图是临时产物，不提交。
- `pnpm check:endpoints`、`pnpm check:i18n-glossary`、`GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs`：通过；术语表仅既有 18 项 proposed 告警，测试规范 363 文件处于基线内。
- `pnpm --filter desktop run typecheck`：通过（仓库脚本配置 12 GB heap）。首次直接调用 `tsc` 使用默认 4 GB heap 耗尽，改用仓库脚本后通过；无类型错误。
- `git diff --check`：通过。
- 按 code-simplifier 复核：短路和终态直接保留在既有边界，未另造状态机；调整 type-only import、区域注释与新增条件的排版。未扩大重构。

尚未验证：真实账户服务部署、实际登录回调与安全存储、付费推理/ASR/IM、生产容量、新旧在线身份兼容、安装升级与 Windows/Linux/Mobile 真机。旧后端未实现部分保持原状态。总控整合时更新 PROJECT-STATE/NEXT-PHASE、CHANGELOG 和 desktop patch 版本；本工作树不占用共享文件。

## 生产保护与并行运行

维护者本轮新增约束：旧 OLume 仍有真实用户，视为在用生产系统。修改仅发生在新仓及合成 fixture；没有修改旧仓配置、DNS、反向代理、生产数据库、认证密钥、额度、计费或线上更新清单，没有撤销旧客户端令牌、启停旧服务或连接真实 IM。没有读取旧用户目录/凭据，没有自动启用迁移来源的调度或 IM。新版发布与旧版切流分开。

独立 worktree 和 `.invalid` / loopback 测试地址可证明本批测试隔离，**不能证明生产容量、身份兼容和并发运行安全**。复用同一网关账户可能共享额度和限流，复用 IM Bot 可能争抢事件或重复回复，同一调度可能重复执行；本批均未实测。未来任何生产切流/迁移由总控先提交具体影响、资源隔离、灰度、验证和回退方案，经维护者批准再执行。不得以填入旧端点、旧官网或旧更新源来“启用”新版。

## 27 类出站清单

范围是桌面真实入口及服务家族，S23/S25 的 Mobile 单列静态发现；不是全应用抓包证据。`D`= `apps/desktop/src`，`M`=`apps/mobile/src`，`P`=`packages`。默认新仓清单除官网外 URL 为空，bundled discovery 不远程发现。配置地址只能表明存在目标，不能证明服务健康或合同兼容。每行源路径也是锁定上游与当前 OLUME 的对应链；改动行在上文及下文另记状态。

| ID / 功能 | 目的地与触发 | 离机的数据 | 配置存在 / 缺失时的实际行为 | 源码证据与本批覆盖 |
| --- | --- | --- | --- | --- |
| S01 登录/续期/退出 | `authApiBaseUrl`；登录页、冷启动恢复、到期刷新、显式退出 | 设备标识、PKCE code/verifier、token；浏览器表单由账户服务处理密码 | 保留 auth-client 原合同；缺失时桌面返回 UNSUPPORTED_CAPABILITY，不创建请求；内部旧 apiFetch 返回失败且不联网 | `D/main/authManager.ts` → `authServiceClient.ts` → `P/auth-client/src/client.ts`；新增配置/错误用例与组合链 |
| S02 注册/找回/MFA/SSO/删除 | 同 auth；仅服务返回可用方式或用户显式动作 | 邮箱/电话、组织、验证码、删除挑战、授权票据 | 客户端分支继承，首版账户服务没有完整这些能力；缺 auth 同 S01，不能把有登录当作已开通 | `authManager`、`auth-client/types`；本批不新增合同，服务 not-started |
| S03 资料编辑 | auth PATCH 与 OSS；点击保存 | 昵称、头像内容、账户 token | 第二阶段仅 auth 配置就绪时允许显示名；头像上传/清除恒关闭且不碰 OSS；无变更零请求。UI 分别提示，失败保留草稿 | `ProfileEditDialog` → `profileEdit` → `ossPublicUpload`；UI/main 回归 |
| S04 托管文本模型 | model-access credentials/rotate，然后服务返回的推理 endpoint；登录/重试/运行 | 账户 token；推理发送用户选择的消息/工具上下文和推理 key | 必须按 owner 配对 key+endpoint；缺服务变 unsupported，不重试空地址；无旧上游推理回退 | `model-access/index/credentialsSync/credentialsStore/effectiveEndpoint` → `maker-host/provider-route`；真实同步入口组合链 |
| S05 账户模型目录 | model-access `/models?schemaVersion=5`；凭据就绪/聚焦/显式刷新 | token、schema 和能力协商 header | v5 解析、同账号 LKG、空成功清空；换 owner 作废旧结果；无地址 API 前短路 | `index` → `modelsSyncRefresh` → `model-providers/modelAccessValidator`；组合链及原合同测试 |
| S06 公共模型 Registry | model-access `/api/model-catalog/catalog`；供应商目录刷新 | schema/媒体/本地运行时能力、ETag | 随包目录/LKG/用户覆盖保留；没有 URL 不从上游默认主机取目录 | `maker-host/createDesktopProviderService` → `P/model-providers/src/source.ts`；静态消费核验，真实网络未测 |
| S07 云 BYOK/组织号池/分享额度 | model-access、device-link；组织同步/额度查询 | 账户 token、组织/供应商 ID、配额查询 | API 空址短路；BYOK owner 不匹配不安装旧凭据；本机自配通道独立 | `model-access/byokRuntime`、`usage/organizationAccountUsage`、`device-link/providerShareQuota`；原 sync/route 回归 |
| S08 额度/消费 | model-access balance/credit-usage/quota；账单、菜单栏 | token、时间窗口/分页 | 账单 main 能力关闭；菜单栏独立 API 仍受空地址保护；不把未知单位转换成金额 | `billing/index`、`menubar/service`、`BillingPage`；unsupported 页面及原 ledger 测试 |
| S09 支付/订阅/发票 | model-access billing 路由及服务返回支付地址；用户购买 | 商品/订单/幂等键、账户 token；发票邮件草稿 | main billing 能力恒 false；UI 不展示购买入口；旧发票支持邮箱在未启用链路保留，服务启用前必须替换 | `billing/index/projection`、`BillingPage`；服务 not-started，不宣称可充值 |
| S10 SkillHub | `cindySkillHubApiBaseUrl`；市场、发布、组织自动安装 | 查询、账户、技能元数据/内容/版本、预签名上传 | capability+hubApi 双门；空址不回退 `skillhubApiBaseUrl`；本地导入/安装保留 | `skillhub/registerIpc/marketService/publishService/installService/autoSyncService` → `hubApi`；上一批及本批合同回归 |
| S11 插件市场/发布/用量 | `pluginApiBaseUrl`；目录刷新、发布、安装和用量批次 | token、插件/版本/哈希、包、使用事件；不等于 TapDB | service 层缺址跳过官方目录；publisher/api 经统一空址门；reporting 校验 owner+目标；本地/Git 来源不禁用 | `plugin-market/service/api`、`plugin-publisher/api`、`plugin-usage/reporting`；静态入口和原单测 |
| S12 设备/共享任务 | `deviceLinkApiBaseUrl`；登录启用/发现/用户远程动作 | token、设备/会话状态、授权后的任务数据与操作 | 按 endpoint capability 开闭，空址不启动 client；owner/realm 切换停旧连接 | `device-link/index/sharedTaskApi/providerShareApi` → `P/device-link`；上一批 IPC 真入口回归 |
| S13 中转/ICE/推送 | device-link presign/ICE，后续签名 URL/TURN；用户跨设备媒体/远控 | 媒体、设备/共享身份、临时 TURN 凭证；Mobile 推送 token | 桌面依赖设备 capability，API 缺址拒绝；媒体下载仍按自身授权边界 | `device-link/mediaTransfer`、`remote-desktop/iceConfig`；Mobile 通知静态，推送/远控真机未测 |
| S14 云伙伴/群聊/主力电脑 | `chatApiBaseUrl` HTTP `/v1/*` 与 WS；群列表/同步/执行轮询 | actor 资料、用户消息及最终回复、主力电脑租约/游标 | 缺址报告未启用、无轮询/租约计时器、底层报 CHAT_ENDPOINT_UNAVAILABLE，现有 UI 映射为 CHAT_UNAVAILABLE；本地伙伴不受影响 | `maker-ipc/chatServer` → `companion-cloud/runtime/homes/directRoom`；新增空址实际 service 测试 |
| S15 云聊天附件/历史 | Chat API 签名地址；用户发送附件/授权历史镜像 | 私有附件原件、可见历史、operationId、owner | 前置 S14；媒体授权/prepare→PUT→complete 原合同保留，未用公开 OSS 代替 | `chatServerMedia`、`companion-cloud/mirror`；继承合同，真实存储未测 |
| S16 官方 Slack/Telegram/X | 三个 Hook WSS（Slack 可显式 override）；登录启用/绑定/服务事件 | JWT、设备 hello、绑定、授权消息、确认/取消/附件 | Telegram/X 原有空址门；Slack 本批补齐，不创建 transport/reconnect；不改个人 Bot 路径 | `hook-control/ipc/store/manager/transport`；真实 loopback WS 合同与新增空址用例 |
| S17 用户自配 IM/MCP/SaaS/Git | 用户配置的平台、自建主机或官方授权页；用户连接/执行 | 用户提供的凭证、授权操作/消息/文件 | 不受 OLUME 托管端点总开关阻断；平台权限/白名单与 owner 隔离保留 | `main/im`、`lizi-im`、插件 runtime、SSH/Git；本批未连接真实账户，兼容只作静态确认 |
| S18 OAuth broker | `oauthBrokerApiBaseUrl`；可信插件发起授权/refresh/撤销 | OAuth code/verifier、scope、账户 token；本地 client secret 仍按原边界 | capability 与 API 空址检查；自配 OAuth/供应商订阅是另一条用户选择路径 | `cindy-brain/ghostOauthFlow/ghostOauthBroker`、`authManager`；原 broker 回归 |
| S19 托管语音 | `voiceApiBaseUrl`；用户语音输入→session ticket→WS/refine | 语言/供应商、ticket、音频；润色正文与上下文 | 缺址在票据前拒绝，不刷新 token；已配置保留 ticket/旧服务 refiner 回退 | `voice-input/CindyVoiceSessionClient` → `voice-input-core`；新增空址+原语音合同 |
| S20 自配 ASR/TTS/媒体 | 用户模型/Invocation Guide 地址；用户语音/生成 | 音频、文本、提示词、选定文件及供应商 key | 独立于 OLUME 托管语音；保留用户显式通道；文本网关不虚构音视频路由 | `LiteLlmTranscriptionProvider`、`RealtimeAsrWebSocketProvider`、`cindy-proxy-media`；本批不请求真实服务 |
| S21 公开头像 OSS | `ossApiBaseUrl` presign 后 PUT；保存头像/发布 actor | MIME/大小、头像字节、公开 key | 缺址在读取 token/发请求前拒绝；头像写入当前被 main 禁用，显示名不经过 OSS | `ossPublicUpload`、`profileEdit`、`chatServer.publishActorProfile`；上一批真实函数回归 |
| S22 桌面更新/CDN资源 | `cdnBaseUrl`（支持显式构建覆盖）；检查更新/下载运行时/用户壁纸与声纹模型 | 平台/架构/版本查询、下载 Range；不含聊天正文 | 本批 manifest 空址不请求；壁纸先用哈希校验缓存，声纹模型缺 CDN 报不可用；不恢复上游地址 | `manifestService` → `updateService/downloader/agent-binaries`；`wallpaper-video`、`speakerModelStore`；清单合同测试，未打包/安装 |
| S23 Mobile 整包/OTA | mobileUpdateBaseUrl 或原生构建注入 Expo/self-host URL；移动更新 | 平台/runtime/channel、更新元数据；下载资源 | 桌面清单关闭不等于原生 OTA 关闭；self-host 原生启动联网关闭，EAS 目标由构建注入；移动独立 blocked | `M/update/otaRequestCoordinator`、`apps/mobile/app.config.js`；仅静态，未改原生指纹 |
| S24 反馈/日志 | githubApiBaseUrl；反馈确认；日志构建期 SLS 目标 | issue 内容/诊断由用户确认；日志仅白名单与脱敏字段+版本/设备等元数据 | GitHub API 空址短路；日志没有合法构建目标或同意则不采集/发送，无其他目标回退；本地诊断保存独立 | `github-issue/index/myIssuesRuntime`、`log-upload/{index,logUploadTarget,consentGate,uploadRunner,collect,redact}`；原日志目标/runner 回归 |
| S25 官网/法律/支持 | websiteUrl/brandLinks/legalLinks；用户点击 | 浏览器导航常规元数据；本机不自动发送聊天内容 | 新桌面官网自有，缺失法律地址不伪造；Mobile 法律仍有上游 protocol.xd.* 链接，明确未完成；账单旧邮箱见 S09 | shared legalLinks/brandLinks、`M/config/legalLinks.ts`；未修改旧官网；移动对外入口 blocked |
| S26 心跳/TapDB/诊断 | heartbeatUrl；云认证周期；TapDB SDK 入口永久停用 | 心跳 uid/platform/version；TapDB 无输出 | 心跳空址不创建 client/timer，owner/realm/endpoint 切换作废旧回调；BRAND_ANALYTICS_ENABLED 固定 false，不因同意或服务部署启用 | `heartbeatService`、`P/heartbeat-client`、renderer/mobile TapDB guard；原禁用回归 |
| S27 工具/模型下载、外部浏览器 | npm/GitHub/Hugging Face/Ollama/用户指定服务；按工具安装、模型或网页操作 | 下载元数据；用户明确提交的平台凭证、网页或工具参数 | 保留必要业务网络和既有下载校验；不能声称整个应用离线；无全局阻断或改写用户 URL | `managed-tools/downloader`、`local-model-runtime`、`maker-remote-ssh`、harness/plugin outbound；静态边界，未执行外站验收 |

实施状态：S01/S03/S04/S05/S08/S09/S12/S14/S16/S19/S21/S22/S26 的本批或上一批边界为 `adapted-port`；头像/账单禁用、TapDB 永久关闭为 `intentional-divergence`。其他原客户端行为保留 `direct-port`（不代表后端已实现）；尚无后端的服务保持 `not-started`，真实部署、Mobile/跨平台验收保持 `blocked`。原始服务报告是历史快照，本记录只更新本次边界结论。


## 第二阶段：显示名与头像独立能力

阶段提交：`121b431da`（DCO Signed-off-by），依赖第一阶段 `86e8b867f`。两批提交均留在 `codex/cloud-readiness`，未推送；总控审阅后整合和推送。

2026-10-27 总控追加授权：接通账户服务专项的个人显示名 PATCH，头像不随之开放。合同只读自账户专项 commit `7997733db7cabdcbd730e1cf7a3fee17329e7163`，`apps/account-service/src/service.ts` 的 `PATCH /api/me/profile` 与 `sessions.ts:updateDisplayName`。请求严格 `{ displayName }`，返回 `{ membership }`；显示名由独立账户持久化，不能直接把网关昵称或头像接口当成该合同。未 cherry-pick 账户服务代码，也未连接任何线上服务。

### 实际实施和源码映射

| 行为 | 锁定上游 → OLUME 源码 | 状态与验证 |
| --- | --- | --- |
| 字段独立能力 | `main/appCapabilities.ts` → 同文件 | `adapted-port`。新增 `canEditCloudDisplayName`（cloud、owner 稳定、auth 端点非空）；`canEditCloudAvatar=false`；原 `canEditCloudProfile` 保持 false，不作为总开关启用 |
| 读取资料/保存显示名/拒绝头像 | `main/profileEdit.ts` → 同文件 | `adapted-port`。读取结果带两个能力；文件选择、上传和 PATCH 前按字段检查；控制字符/40 码点约束；头像混入改名整次拒绝，不部分保存；等待 PATCH 后再查 owner |
| auth 请求与会话更新 | `main/authManager.ts:apiFetch/updateServerProfile` → 同函数 | `adapted-port`。仅允许支持的字段；复用真实 HTTP 入口与 membership schema；缺省头像保持原值；先持久化再广播，等待前后校验 scope/epoch；旧 401 不使新账号失效；无效/跨账户响应不冒充保存成功 |
| UI 主路径 | `ProfileEditDialog` → 同组件 | `adapted-port`。显示名可用则可编辑/保存；头像选择、头像库、清除禁用并说明；无服务关闭写入；失败保留草稿，可重试；五语仅新增在 `cloudServiceAvailability` |
| 历史头像支持 | 原头像裁剪/上传测试 → 原测试保留 | `intentional-divergence`。生产不开放头像；上游测试通过注入支持能力保留未来复用合同，没有删上传/取消/尺寸/恢复测试 |

`authProfileUpdate.test.ts` 从当前生产源 AST 装载 `apiFetch/getServerProfile/updateServerProfile`（沿用既有 authPostCommitStartup 的隔离方式），与真实 `profileEdit.updateProfile` 组合；仅网络、会话内存、持久化/通知边界 fake。最小红灯是 A 请求悬挂→切 B→A 成功或 401；修复前新增 12 项中 11 项失败、修复后全过。原资料单测只注入 PATCH 返回值，未覆盖这里的真实响应与迟到副作用，故新增单独的生命周期测试文件。单文件约 1.0 秒，执行约 60 ms。它不是完整 authManager 冷启动、真实安全存储或桌面 E2E。

### 需要总控串行应用的整合补丁

`bootstrap-electron.ts`、preload 及聚合声明属迁移 B/总控，本分支没有写入这些文件。已准备 [cloud-profile-integration.patch](cloud-profile-integration.patch)，`git apply --check docs/olume/iterations/cloud-profile-integration.patch` 在本分支通过。总控合并 B 后核对并应用：

1. `preload/preload.ts` 和 `renderer/vite-env.d.ts` 的 `profileGetState` 返回类型补 `canEditDisplayName: boolean` / `canEditAvatar: boolean`。现有 IPC 透传运行时已经携带这两个字段；renderer 将缺字段视为关闭写入。
2. `bootstrap-electron.ts:requireCloudProfile` 改为检查稳定的 cloud 会话，具体字段权限留给 profileEdit。这样缺端点的已登录用户仍能读取原资料并看到禁用说明；当前本分支的旧 bootstrap 会提前拒绝，UI 现已给出未配置 toast，**完整只读弹窗需要整合此补丁**。
3. 配置了新版 auth 端点的改名调用链已经可达：现有 `profile:update` → `profileEdit.updateProfile` → `authManager.updateServerProfile`。未新增 IPC 名称、网络绕行或假后端。

应用补丁后由总控统一做合并后的 desktop 类型检查/IPC 验收；本批按最新指令不再另起全量类型检查。阶段一类型检查通过不能当作第二阶段合并后类型检查证据。

### 第二阶段验证

```bash
pnpm --filter desktop exec vitest run \
  src/main/__tests__/authProfileUpdate.test.ts \
  src/main/__tests__/profileEdit.test.ts \
  src/main/__tests__/appCapabilitiesIpc.test.ts \
  src/main/__tests__/appSessionPolicy.test.ts \
  src/main/__tests__/authAccountMetadata.test.ts \
  src/main/__tests__/authLoginFlowReset.contract.test.ts \
  src/main/__tests__/authSessionExpiredDetection.test.ts \
  src/main/model-access/__tests__/desktopCloudReadiness.test.ts \
  src/renderer/components/settings/__tests__/ProfileEditDialog.avatarCrop.test.tsx \
  src/renderer/__tests__/i18nCompleteness.test.ts \
  --maxWorkers=2 --minWorkers=1
```

- **10 文件 / 132 项通过**，3.3 秒。新增显示名/禁用头像/失败重试 UI 3 项；原头像测试仍保留。jsdom 原有 Canvas 未实现告警不代表真实图片渲染验收。
- 顺带修正一个既有静态断言：`authLoginFlowReset.contract` 仍只匹配 social，基线 `19716548` 已含 social/account；已比较生产前言与起点完全一致。更新断言到现有身份分区合同，没有改这段登录行为。
- `pnpm ui:check --page cloud-service-availability --case all --theme all --locale all`：**50/50 通过**。新增“仅显示名”和“全部不可用”两场景；断言头像按钮禁用、改名仅提交 `{name, avatar:keep}`、保存成功请求关闭。
- `pnpm ui:check --changed=86e8b867f --theme all`：**254/254 通过**，无 UNCOVERED。已查看 `artifacts/ui-check/changed-qsn8n0/overview.png`；专项 `cloud-service-availability-fiaO4E` 的 overview-4/5 和中文浅色改名、英文深色不可用原尺寸截图已人工检查，无遮挡/裁切。其余语言由自动用例验证，未声称全部逐张人工检查。
- `pnpm check:endpoints`、`pnpm check:i18n-glossary`、`GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs`：再次通过；仅原有 18 项 proposed 术语告警，363 文件仍在基线内。
- 再次按 code-simplifier 复核字段闸门、状态提交顺序和 UI 条件：复用原组件、原 schema、原 auth/vault 与 scope；保留单一保存流程，没有另建 profile 服务/状态机。

未验证项延续第一阶段：真实账户服务 HTTP 部署与跨设备同步、完整桌面冷启动/安全存储、生产旧新版并行、跨平台真机。这里的“可用”表示配置和客户端合同就绪，不是生产服务健康。总控需更新根状态/CHANGELOG/desktop patch，注明显示名与头像的差异并应用上面的串行补丁。旧生产系统及凭据没有触碰。
