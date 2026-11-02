# 托管语音 v121 源码基线（2026-11-03）

状态：**部分完成**。源码基线、原测试复现及独立 HTTP/WS 模块与合成互操作已完成；未接入统一宿主、生产端点或真实 ASR。不得据此宣称完整语音能力已上线。

## 身份与复用结论

- 仓库：https://github.com/makecindy/cindy ，正式 tag `v0.1.121`，commit `727afb1ad6902176e2ec55254154b900c489a998`。
- 2026-11-03 03:52（Asia/Shanghai）GitHub `releases/latest` 与 tag ref 复核一致；发布时间 2026-10-30T06:31:54Z。
- GitHub API 身份 confirmed；当时 9009 stars、pushed_at 2026-11-02T19:26:25Z，仅为有日期的快照，不用于证明产品完整性。
- Apache-2.0，固定树 LICENSE SHA-256 `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`。测试从固定 Git tree 临时物化，保留原断言和版权，见 `services/speech-cloud/upstream/SOURCE.md`。
- 客户端提到 `cindy-server/docs/voice-server.md`，公开树不含该后端。GitHub `org:makecindy speech/voice/asr/server`、`"cindy" "voice-server"` 检索及 `makecindy/cindy-server` 读取未找到可访问的实现（后者 404）。这不能证明私有仓库不存在。当前不能直接移植私有语音服务、计费或供应商故障切换算法。
- 依赖不新增：复用本仓锁定 `ws@8.21.1`、Node 22、TypeScript 5.9.3、Vitest 3.2.7；原测试用客户端已安装依赖，未执行安装。

## 行为与源码映射

以下路径均相对上述固定上游树；本地实现状态允许保留 blocked/not-started，不把合同重建标为后端直接移植。

| 行为 | 上游源码/原测试 | OLUME 位置 | 状态与差异 |
| --- | --- | --- | --- |
| 桌面入口、录音/停止/取消、权限、托管与 BYOK 分流 | `apps/desktop/src/main/voice-input/index.ts`、`apps/desktop/src/preload/preload.ts`、`apps/desktop/src/renderer/components/settings/VoiceInputSection.tsx`；`VoiceInputController.test.ts` | 只读客户端；独立云模块不改原生入口 | blocked：未实测 Electron/麦克风 |
| 手机真实入口与卸载取消 | `apps/mobile/app/sessions/[sessionId].tsx`、`app/sessions/new.tsx`、`src/session/mobileVoiceController.ts`；`mobileVoiceController/Startup/Input.test.ts` | 只读客户端 | blocked：未实测手机；产品路径只保留托管服务 |
| 配置、区域、能力门控 | 桌面 `clientEndpointsService.ts`、`appCapabilities.ts`；手机 `config/env.ts`；`packages/maker-shared/src/clientEndpointSchema.ts` | `services/speech-cloud/config.ts`、`service.test.ts` | intentional-divergence：按公开合同新建配置，缺省关闭，显式错误启动失败，无旧官方回退 |
| POST `/api/voice/sessions`、账户刷新、票据与元数据 | 桌面 `CindyVoiceSessionClient.ts`、`serverApiClient.ts`；手机 `mobileCindyVoiceSession.ts`、`api/client.ts`；同名原测试 | `index.ts`、`sessions.ts`、`service/consumer.test.ts` | intentional-divergence：公开合同重建，单次票据与会话归属；不是私有后端移植 |
| 旧服务对 auto refiner 的降级 | 桌面任意 400 重试不带 refiner；手机只对 `400 INVALID_PARAMS` 重试；成功后禁用该 run 的 refiner | 原测试复现 | direct-port（测试）；服务实现现代合同，不主动制造旧版本降级 |
| ASR 的 JSON/Binary WS、重新连接与回放 | 桌面 `RealtimeAsrWebSocketProvider.ts`、`VolcengineSaucAsrProvider.ts`、`FallbackAsrProvider.ts`；手机 `mobileRealtimeAsrProvider.ts`；同名原测试 | `websocket.ts`、`consumer/lifecycle.test.ts` | intentional-divergence：透明转发真实网关帧；原三种桌面消费者互操作通过，未真实识别 |
| 按账户 429 终止候选切换 | `voiceInputStartError.ts`、`mobileVoiceRateLimit.test.ts`、两个 Fallback 类 | `sessions.ts`、`refiner.ts`、`service/consumer.test.ts` | intentional-divergence：配置的内存次数/并发/字节限额，429 / RATE_LIMITED；持久日额度/计价 blocked |
| POST session refine、SSE、401 刷新、失败保留 ASR | 桌面 `LiteLlmTextModelClient.ts`、`CindyVoiceSessionClient.ts`；手机 `mobileVoiceController.ts`；core `DictationRefiner/VoiceInputController.ts` | `refiner.ts`、`consumer.test.ts` | intentional-divergence：单一显式网关模型、SSE/usage 透传、身份持续复验，缺失配置拒绝；服务端多模型 failover blocked |
| POST refine-warmup | 两端 CindyVoiceSession context；手机原测试 | `index.ts`、`consumer.test.ts` | blocked：鉴权后返回 503 REFINER_WARMUP_UNAVAILABLE；没有声称预热成功，也不偷偷发计费生成请求 |
| 数据持久化、迁移、诊断 | 桌面 `VoiceInputDataStore/VoiceInputSessionRecorder.ts`；手机 `mobileVoiceHistoryStore/mobileVoiceCredentialStore.ts` | 客户端只读；云票据不应落盘 | blocked：客户端本地词典/历史非云恢复；手机启动/登出清理旧 SecureStore BYOK 凭据 |
| 文件转写经设备中继 | `apps/desktop/src/main/device-link/voiceTranscribe.ts`（64 MiB、finally 清除远程对象） | 不属于本服务 | intentional-divergence：由现有设备链路执行，不伪造 hosted `/transcribe` |
| 语音对话/TTS | `apps/desktop/src/main/voice-conversation/models.ts`、`speech.ts`、`speechProtocols.ts`、`service.ts` | 本轮无 TTS 端点 | blocked：TTS 走配置的网关 `/v1/audio/speech` 或 BYOK，不是 hosted dictation API |
| 原生与跨平台打包 | 桌面 `forge.config.ts`、native voice-input、speaker worker；手机 realtime audio/Expo | 不改客户端打包 | blocked：macOS Swift/Win listener/onnx native 分支已静态定位，未构建或实机验收，Linux 同样未实测 |

## 已核实的合同细节

1. 会话请求：`{mode:'dictation',language,client:'desktop'|'mobile',clientVersion,asrProvider,refinerProvider?}`。返回 `{sessionId,ticket,expiresAt,asr:{provider,websocketUrl,protocolProfile,sampleRate,model?,resourceId?},refiner:{enabled,provider?}}`。两个消费者检查 provider 相等、非空 id/ticket 与合法 ws/wss URL。
2. ASR 使用 `Authorization: Bearer <ticket>`。润色与预热使用当前账户 access token，不能把长期供应商 key 下发。桌面拒绝过期异步会话覆盖；手机未看到同样的 generation guard，但 UI startup sequence 会清理过时 controller，不擅自改上游行为。
3. 管理的候选为 Volc SAUC（二进制 gzip，16 kHz）、Qwen server VAD（16 kHz）、OpenAI manual（桌面默认 24 kHz，手机图固定 16 kHz）。返回 metadata 不会替客户端重采样；网关须兼容实际客户端 session 配置，不伪称采样率已统一。
4. 托管候选不开并行 hedge；账户 429 停止切换。断线恢复重新申请会话/票据；没有从客户端发现服务端持久续录合同。客户端最多保留约 60 s 回放音频；服务不得把断线当成功转写。
5. 润色自动 provider 是 `auto`，服务端负责具体模型。发送 OpenAI chat completions JSON/SSE、`response_format`、`prompt_cache_key`、`stream_options.include_usage`；usage/served model 来自实际响应。失败保留已识别原文，不能编造 usage。
6. 手机旧 BYOK 类型只是内存图与迁移清理，不能把残存类型误判为仍有 BYOK UI。桌面显式 BYOK 与托管凭据严格分离。

## 原测试证据

```sh
PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH \
 OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next \
 ./apps/account-service/node_modules/.bin/tsx services/speech-cloud/verify-upstream.ts
PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH \
 OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next \
 pnpm exec vitest run --config .codex-audit/speech-upstream.config.mjs --maxWorkers=2
```

2026-11-03 03:57：**30 files / 487 tests passed**，10.45 s。日志 `.codex-audit/speech-upstream-test.log`。只替换原 Electron stub 临时目录、未登录 auth 外部边界；手机沿用原 expo stubs、测试 URL 与 `__DEV__:false`。原断言未修改。覆盖两个托管会话消费者、3 种 ASR、回放/停止/失败、核心 dictation、润色、账户限流和本地历史迁移等。不是客户端构建、真实语音、手机或生产服务验收。


## 独立服务实施与宿主合同

仅新增 `services/speech-cloud/**` 及本报告；SkillHub 已冻结，根版本、共享身份、运行时、公共 README/AGENTS、客户端和旧会议服务均未修改。

- `createSpeechCloud({authenticate, config?})` 返回 `enabled`、`handleHttp(req,res,url?)`、`handleUpgrade(req,socket,head,url?)`、幂等 `close()`。统一宿主须将 `/api/voice/` HTTP/upgrade 分发给它；返回 false 的其他路径继续原路由。
- `authenticate` 注入现有 `CloudAuthenticate`，不能用 JWT decode 替代签名与撤销校验。验证 region、owner、device、account session 与 expiry；ASR 心跳和润色中持续复验，关闭/注销不保留活跃供应商调用。
- `config` 省略为明确禁用（503）。显式配置必须含 `enabled:true`、独立源 `publicBaseUrl`、`region`、至少一个 `asr[providerId]` 的固定 `url/headers`、全部 `limits`；`refiner:{url,headers,model}` 可省略并明确不可用。只允许 TLS，合成 loopback 需显式 `allowLoopback:true`。不从用户输入、Host 或未审查的 env 推导供应商 URL。
- `limits` 必填：`maxSessions/maxSessionsPerAccount/sessionsPerMinute/ticketTtlMs/sessionTtlMs/maxAudioBytes/maxFrameBytes/maxBufferedBytes/maxRefinesPerSession/maxRefinerBytes/gatewayTimeoutMs/authCheckMs`，有硬上限校验，无默默采用的生产预算。
- 网关握手依据固定源码补入 Volc 的 `x-api-resource-id/x-api-connect-id` 与 OpenAI/LiteLLM 的 `x-litellm-model`；客户端任意请求头不转发，配置头大小写统一并拒绝重复。原消费者测试断言了这些路由头。
- HTTP 配置的 key 不出现在客户端票据响应；ASR ticket 不能用于 refine。单次随机 256-bit ticket 只保存 SHA-256，消费在 await 前完成，禁止并发重放。供应商 redirect 禁止跟随，错误不回显上游 body/close reason。
- 无 JSON/数据库/音频持久化目录，备份中无本服务业务文件。内存仅保留短时账户令牌以做撤销复验；关闭清空。冷启动旧 session/ticket 返回无效，原消费者应重新申请，不能宣称恢复录音。
- `config.ts` 的三个协议描述来自固定上游 `voiceInputAsrProfiles.ts`，为 **adapted-port**；测试消费者的 51 个固定模块为 **direct-port**（临时 bundle），完整源文件 SHA-256 与外部环境替换清单在 `upstream/consumer-source.json`。新后端各行为为 **intentional-divergence**（公开合同重建），不是虚构的 cindy-server 直接移植。

## 本批新增验证

```sh
PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH \
 OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next \
 ./apps/account-service/node_modules/.bin/tsx services/speech-cloud/verify-consumer.ts
PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH \
 OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next \
 pnpm exec vitest run services/speech-cloud --maxWorkers=2
PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH \
 pnpm exec tsc -p tsconfig.json
```

2026-11-03 04:07：**3 files / 38 tests passed**，1.60 s；root services TypeScript 通过。日志 `.codex-audit/speech-service-test.log`、`.codex-audit/speech-typecheck.log`。包括 24 项服务行为、8 项生命周期/资源界限、6 项原消费者互操作。消费者 suite 在未提供 `OLUME_CLIENT_SOURCE` 时显式 skip，不能把默认跳过写成通过。

互操作覆盖：原桌面 Qwen/OpenAI 的实际 HTTP session + WS 帧与恢复；原桌面 Volc 压缩二进制解析；原桌面/手机 session HTTP、原桌面 LiteLlm 润色 SSE/usage、原手机 ApiError 429。只有 Electron/登录/端点/本地持久化/诊断环境边界是合成；原业务响应解析与网络请求未改写。假网关返回内容均为合成测试数据，不能作为真实转写准确率或时延证据。

补充测试覆盖冷启动票据失效、过期回收、正文取消、正在润色取消、并发拒绝、停机、累计字节/单帧/响应上限和 redirect 认证隔离。最初累计字节测试先触发了排队缓冲限额 1013；改为逐帧等待回显后单独验证累计上限 1008。没有因此放宽实现限制。

已应用 code-simplifier 复核：配置/会话/HTTP/WS/润色分模块，取消与限额逻辑集中，无不必要框架、依赖安装或额外存储。未发现需另开行为保持重构的代码，故不为减少行数做改写。

## 保留差异、回退与未验证项

1. **blocked：私有后端、持久账户额度/计费/套餐、服务端模型 failover**。当前内存预算重启重置，不是财务额度账本；会话窗口计数保留到 TTL，润色尝试含失败/取消，不能当作原上游按时长的额度扣减。供应商必须提供限制在目标 ASR 路由的凭据；透明帧代理不替供应商实施模型计费策略。接线后仍须默认禁用，直到宿主给出明确配置与额度策略。
2. **intentional-divergence：短时单次票据、身份到期上限、冷启动失效**。上游消费者未公开后端真实 TTL/存储策略，本服务显式配置并不落盘。影响：会话/令牌到期须原客户端重新申请，不保证跨进程持续录音。回退：禁用模块，客户端显示不可用，不切旧官方服务。
3. **intentional-divergence：单模型 refiner、1024 输出 token 上限、总请求 deadline**。客户端注释提及 1024，但不能证明私有计费实现；本服务将其作为明确保护策略。流中断销毁连接，不生成空文本或伪 usage；具体网关必须验证支持参数。`prompt_cache_key` 按 region/owner 哈希隔离。
4. **blocked：refine-warmup**。返回明确 503；客户端 warmup 为 best-effort，正常 refine 可继续。需要真实无额外额度消费的网关预热合同才可实施，不能用普通 completion 偷换。
5. **blocked：统一宿主、真实账户、打包发布、加密全量恢复、生产配置**，由总控整合。本服务没有持久化目录，根备份不应虚构本服务数据恢复结果。
6. **blocked：真实 ASR/麦克风、Electron/手机交互、采样率与供应商兼容、macOS/Windows/Linux 原生包**。当前 macOS Node loopback 实测不等于 macOS 应用验收；未启动原生程序或消耗真实模型。手机本轮仅 HTTP 会话消费者互操作，手机原 ASR 回放/停止由上述原单测覆盖，未在设备跑 WS。
7. **blocked：TTS、语音词典云同步、音频文件/会议转写**。它们属于其他明确链路；本轮没有补全或公开这些能力。

回退边界：宿主不挂载或移除 `config` 即关闭；卸载独立模块不迁移用户数据。根文档/版本更新由总控处理，不在本专项越界修改。


## 04:24 独立名单准入补丁

`SpeechOptions.authorize?(principal): boolean | Promise<boolean>` 新增为可选业务准入钩子，缺省不限制原行为。它只在 `CloudAuthenticate` 与区域/到期验证后执行；false 返回 **403/FORBIDDEN**，不作为 401 触发客户端刷新。ASR claim、定期复验和 refine 继续通过同一个 `identity()`，因此移出名单会拒绝未用票据并关闭活跃供应商调用。传入 principal 为副本，准入回调不能更改已验证身份。

仅此钩子及专用 5 项 BDD 测试作为独立提交供根先集成；不包含后续心跳/外部额度接口工作。`config/asr/limits` 数据结构未变。验证在提交树的独立临时镜像执行，避免用尚未提交的 transport 改动证明本补丁。


## 异步准入竞态独立补丁（在 3c48 之后）

根复核发现 authorize 等待期间的注销未被 expiresAt 检查识别；本专项红测复现为 1 failed / 5 passed（`.codex-audit/speech-authorize-logout-before.log`）。本补丁在准入允许后再次调用真实 authenticate，并校验 owner/region/session/device 一致及当前 expiry。false 仍为 403/FORBIDDEN；等待期间注销为 401/UNAUTHORIZED。另在 readBody 开始前拒绝已取消请求，防止迟到允许重新等待已断开的旧正文。

本补丁只包含身份复验、取消边界与 2 项回归测试。**没有外部 ledger 接口、生产启动门禁、心跳或 config/asr/limits 变更**；它们保留在下一独立候选，不能阻塞根30当前的配置合同验收。真实生产供应商与账本仍未启用。


## 04:28 传输、异步撤权与外部账本接口收口

**下一候选，仅供后续审查，不应混入根30的名单/配置合同验收。** 分支 `codex/cloud-speech-transport` 基于已独立交付的竞态补丁 `fa2227b0ec70cb64300cdb55aeba6c7d2d3fc5c4`；根30可停在 fa2227，不依赖此候选。

独立名单提交 `3c48a7d3149fcd8fbb2a0202dd5e2dc623a23c73` 镜像 37 项 + TypeScript 通过；竞态提交 fa2227 镜像 **45 项（原43+2）+ TypeScript 通过**，日志 `.codex-audit/speech-race-commit-test.log`、`speech-race-commit-types.log`。本候选继续只修改独立语音模块与本报告，不改变根 runtime、私有配置 reader、公共版本或备份。

### 再核验与实现状态

本轮重新读取 GitHub 最新正式 release、tag ref，仍为 v121 / `727afb1ad6902176e2ec55254154b900c489a998`；公开固定 commit 的 LICENSE 与本目录全文逐字相同，SHA-256 保持上述值。真实供应商私有后端仍不可公开获取。

| 可观察行为/差异 | 固定上游来源 | 本轮实现与证据 | 状态 |
| --- | --- | --- | --- |
| 25s ping / 8s pong，失联 terminate | 两个桌面 provider 的 startKeepAlive/stopKeepAlive/armPongTimeout/clearPongTimeout | `upstream/keepAlive.ts`、`websocket.ts`；`transport.test.ts` 两端失联、持续活跃 | adapted-port；双代理连接分别检测，避免代理代答掩盖供应商断线 |
| 原三种 ASR 编码/解析/恢复 | 上述完整 provider、固定消费者 51 模块 | 原消费者互操作继续通过，协议帧仍透明转发 | direct-port（消费者）；代理生命周期为边界适配 |
| 异步业务准入后注销 | 客户端仅有账户错误消费合同，服务端身份库不公开 | `sessions.ts` 在 authorize 返回允许后再调用真实 authenticate 并核对 owner/region/session/device；`authorize.test.ts` | intentional-divergence：关闭公开 async 接口的竞态，不靠 expiresAt 猜测撤销 |
| 取消、迟到允许、挂起依赖 | 原 provider 停止/恢复语义 | `deadline.ts`、`http.ts`、`sessions.ts`、`refiner.ts`；取消/超时/停机测试 | intentional-divergence：外部调用使用既有 gatewayTimeoutMs 限时；已断开的正文立即取消 |
| WebSocket 资源上限 | 原客户端有限回放，不存在公开服务端资源策略 | 既有字节/帧上限之外，握手前最多 1024 待发帧，每方向最多 250000 数据帧；`transport.test.ts` 零字节洪泛 | intentional-divergence：防止零字节帧绕过字节预算无限占用队列；不改变 config/asr/limits 字段 |
| 生产预算、准入与真实网关关联 | 私有账本/计费缺失 | `admission.ts` 的真实注入接口、operationId 网关头、预留期限、幂等结算/失败重试边界；`admission.test.ts` | intentional-divergence（接口与生命周期）；真实持久账本实现仍 blocked |

### 保持的宿主 API 与新增接口

`SpeechConfig`、`asr`、`limits` 字段结构保持不变。心跳使用上述上游固定常量，没有新增私有配置字段。配置校验现在要求至少存在真正的凭据头（Authorization/api-key/x-api-key/x-api-access-key）；只有资源标识或模型头不算认证。

`SpeechOptions.authorize?(principal)` 保持可选，缺省不施加业务名单限制；false 始终 **403/FORBIDDEN**。异步准入前后都验证真实账户会话，准入后身份不一致/已撤销为 **401/UNAUTHORIZED**，身份或准入依赖挂起明确 **503**。传入身份为副本，既有 claim、周期校验、refine 均经过该链。

新增可选 `SpeechOptions.admission: SpeechAdmission`，与名单独立：

- `reserve(request, signal)`：携带 server-generated `operationId`、voiceSessionId、已验证 principal、asr/refine、固定 provider/model、期限、最大传输字节及润色最大输出 1024 token。适配器必须在真实账本原子、持久地预留，返回不超过请求期限的 `expiresAt`；拒绝额度用 `SpeechError(429,'RATE_LIMITED')`。ASR 在分配 ticket 前预留，refine 在发送供应商请求前独立预留。
- `check(operationId, signal)`：供应商开始前与活跃期间复验。明确期限另有计时器，不能仅等下一次轮询才截止。名单/真实会话在外部额度检查等异步边界后再次复验，迟到成功不能复活已注销或取消的传输。
- `settle(result, signal)`：按 operationId 幂等；结果只有 completed/cancelled/failed/expired 和**传输诊断** receivedBytes/sentBytes/elapsedMs。这些不是音频时长、token 或费用。`x-olume-speech-operation-id` 同时注入供应商请求，真实网关必须用此 ID 与独立计量对账。
- `admissionStatus()` 返回 configured/reservingOperations/pendingSettlements/unsettledOperationIds；失败结算保留为未完成并阻止新预留，`retrySettlements()` 显式幂等重试。挂起预留、活跃操作及待结算总量限制为 `2 * maxSessions`；适配器忽略取消也不能无限堆积。停机不将失败结算伪称成功。

**生产启用门禁**：非本地合成端点的显式配置没有 `admission` 时启动拒绝。只有 `allowLoopback:true` 且 public URL、全部 ASR/refiner 端点都是 loopback，才允许测试无账本；flag 单独存在不能放行远端。这是代码边界，不是“已实现账本”的声明。根可继续接默认关闭配置；真实计量适配器、持久账本与供应商凭据仍未具备，不得通过 no-op 适配器启用真实模型。

尚无任何生产账本实现。预留/结算接口测试使用明确的 synthetic adapter；没有创建余额、单价、账单或推断实际用量。外部真实账本必须独立实现预留自动到期回收、网关真实计量、幂等结算和崩溃对账；模块的失败重试记录只有内存，不能替代账本恢复，主机崩溃不会保存或恢复录音。

### 红测、修复与最终验证

根指出的异步准入竞态已在本专项复现：`.codex-audit/speech-authorize-logout-before.log` 为 **1 failed / 5 passed**，旧代码返回已注销 principal。增加准入后的 authenticate 复验后通过。另修复正常 SSE 响应 close 误触发取消：现在只在 `!response.writableFinished` 时按客户端取消处理，完整传输正确记 completed。

2026-11-03 04:28：以下验证 **6 files / 70 tests passed**，4.21 s；TypeScript 通过。日志 `.codex-audit/speech-transport-test.log`、`.codex-audit/speech-typecheck.log`。

```sh
PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH \
 OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next \
 pnpm exec vitest run services/speech-cloud --maxWorkers=2
PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH \
 pnpm exec tsc -p tsconfig.json
```

新 70 项包含原 38 项，勿相加当作 108 项。原上游 487 项首轮已通过，根本轮也复跑通过；本增量未修改原消费者 bundle/断言。真实会员宿主、私有配置、完整冷备由根另验，不用专项 synthetic 身份代替。

code-simplifier 复核：身份复验抽为单一 authenticatedPrincipal，心跳闭包管理单条连接，额度接口集中在 admission gate，取消/超时共用 deadline。未引入额外依赖、持久存储或供应商协议重写。只保留与本轮生命周期直接相关的抽象；config/asr/limits 未扩张。

回退：回退本候选到 fa2227 仍保留已验收的独立名单与异步准入注销/取消修复，只移除本候选的外部账本接口、心跳及新增资源边界。生产语音仍应关闭。真实 ASR、手机/桌面原生应用、真实供应商采样/模型兼容、warmup、持久计费和跨平台打包仍为 blocked。

### 相对根30/fa2227 的构造器行为差异（破坏性启用变化）

| 输入与运行条件 | fa2227 / 根30名单补丁 | 本 transport 候选 |
| --- | --- | --- |
| `config` 缺省 | 构造成功，语音 disabled | 相同，无账本调用 |
| 合法启用配置，非 loopback，无 `admission` | 可构造服务；根以有限个人名单约束测试/试点合同，不代表真实账本完成 | **在 createSpeechCloud 构造阶段直接抛错**，不是收到语音请求后才返回 503；宿主必须处理该异常 |
| `allowLoopback:true`，但任一 URL 为 `asr.invalid` 或公共 HTTPS | flag 只影响 TLS/本机地址验证 | 仍属于非纯 loopback，缺 adapter 同样构造失败，即使 `.invalid` 永远不会实际访问 |
| public、ASR、refiner 全部为 loopback，且显式允许 | 可构造本机合成服务 | 保留无 adapter 的测试例外，不代表具备账本 |
| 非 loopback 且提供 adapter | 无该接口 | 构造可通过，但仍需真实持久实现与供应商验证；签名正确的 no-op 并不能证明实现了账本 |

因此“config/asr/limits 字段未变”**不等于兼容原启用行为**。根30当前私有 reader 不能从 JSON 变出 `reserve/check/settle` 函数；不得直接取本候选替换 fa2227 后宣称原配置链无需改变。候选独立保留，根30冷备/发布只接已固定的名单与竞态补丁。

实际接入门槛：根新增受控 adapter 注入位置；实现并验证可原子预留的持久额度账本、预留超时回收与崩溃恢复；真实模型网关接受 operationId 关联、输出权威计量并完成幂等对账；运维接入未结算状态与重试；完成真实身份/取消/撤权/冷启动的宿主测试，再在已获授权且有真实供应商凭据的环境验证协议兼容。当前专项只实现接口和生命周期，未实现这些后端，也未访问真实供应商。
