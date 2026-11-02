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

## 无账本 transport 拆分（2026-11-03）

本批分支为 `codex/cloud-speech-liveness`，直接基于 `fa2227b0ec70cb64300cdb55aeba6c7d2d3fc5c4`。从原 transport 候选 `4b10596b650e20cc6fc6053fb9ebe1c3cddd523a` 拆出心跳、帧数保护、取消及外部依赖等待时限，供宿主独立整合。原 `codex/cloud-speech-transport` 的 reserve/settle 接口、生产构造器门禁及说明提交 `e4ff959f0c0dfeef91e240eea5e3363b8b05b4d3` 原样保留；没有改写其已推送历史。

### 启用合同与边界

`config.ts` 与 fa2227 完全相同，`SpeechOptions`、`config/asr/limits` 和缺省关闭行为不变。显式配置的有限试用仍按原有准入策略启用；本补丁没有 `SpeechAdmission`、reserve/settle、operationId、外部账本依赖或新增构造器门禁。`dependency.test.ts` 使用公共 HTTPS、`wss://asr.invalid/realtime` 和显式 enabled 验证独立构造成功，且构造过程不调用身份或供应商。这是配置合同测试，不向 `.invalid` 地址联网，也不表示已开生产服务。

### 固定来源与行为映射

本轮复核正式上游仍为 `makecindy/cindy` v0.1.121、commit `727afb1ad6902176e2ec55254154b900c489a998`（2026-11-03 核验）；Apache-2.0 / XD Inc. 许可证原文及 SHA-256 与固定树一致。新增 `upstream/transport-source.json` 记录两个原 provider 文件哈希，`upstream/SOURCE.md` 记录适配边界。原消费者与原测试仍从固定 Git tree 读取，未更改业务断言。

| 行为 | 上游来源 | OLUME 实现与证据 | 状态 |
| --- | --- | --- | --- |
| 25 秒 ping、8 秒 pong 时限及清理 | `RealtimeAsrWebSocketProvider.ts`、`VolcengineSaucAsrProvider.ts` 的 startKeepAlive/stopKeepAlive/armPongTimeout/clearPongTimeout；同名原测试 | `upstream/keepAlive.ts`、`websocket.ts`；`transport.test.ts` 检查两端不回 pong、正常多周期传输 | adapted-port：实例字段改为每连接闭包；代理两端独立检查 |
| 故障停止整条代理链路 | 原 provider 的超时 terminate 与 error/close 清理 | `websocket.ts` 的 finish；供应商拒绝升级、永不升级及心跳失败均结束两端 | intentional-divergence：代理不能用自身自动 pong 掩盖供应商失活；ping 抛错立即结束，原 provider 此处只记日志 |
| 空帧资源上限 | 原消费者的帧/回放队列提示代理资源边界，公开树无服务端实现 | `websocket.ts`；`transport.test.ts` 的握手排队空帧、`frames.test.ts` 的双向活动空帧边界 | intentional-divergence：最多排队 1024 个数据帧，每方向最多 250000 个数据帧；包括零字节帧，不改变既有字节/单帧限制 |
| 身份与业务准入的有界等待 | 原客户端取消及过期会话保护；私有服务端依赖策略不可见 | `deadline.ts`、`sessions.ts`；`dependency.test.ts` 的挂起验证/准入、异常、停机和迟到回调 | intentional-divergence：每次外部调用沿用 gatewayTimeoutMs；超时为 503/DEPENDENCY_TIMEOUT，准入异常为 503/AUTHORIZATION_UNAVAILABLE，false 仍为 403 |
| HTTP、upgrade、活跃 ASR 与润色取消 | 原客户端断开/停止及 refiner AbortSignal 路径 | `index.ts`、`websocket.ts`、`refiner.ts`、`sessions.ts`；取消/停机与原 fa2227 注销竞态测试 | intentional-divergence：合并请求与服务生命周期；已完成 SSE 的 response.close 不误判为取消 |
| 真实账户日额度、成本及结算 | 私有 `cindy-server` 不可访问 | 本分支没有账本接口或实现；原 transport 候选独立保留 | blocked：不能把内存限额或接口草案当作真实账本 |

差异影响：空帧超限的客户端收到 1013（握手排队）或 1008（累计帧数）；故障关闭时供应商立即 terminate，客户端关闭握手最多等待 1 秒。正常音频编码、供应商参数及用户侧重试仍由原消费者负责。外部身份/准入回调的签名保持原样，无法强行终止其内部工作；本服务会停止等待并忽略迟到结果，不让迟到允许继续分配会话或打开供应商。依赖超时不会被误报为需要刷新登录的 401。

### 验收与回退

```sh
export PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
./apps/account-service/node_modules/.bin/tsx services/speech-cloud/verify-consumer.ts
./apps/account-service/node_modules/.bin/tsx services/speech-cloud/verify-upstream.ts
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/speech-cloud --maxWorkers=2
pnpm exec vitest run --config .codex-audit/speech-upstream.config.mjs --maxWorkers=2
git diff --check
```

本批服务验收 **7 文件 / 63 项通过**，包括原消费者 6 项真实 loopback HTTP/WS 互操作；固定上游 **30 文件 / 487 项通过**；TypeScript 检查通过。心跳测试只把时钟缩短至 60/25 ms，仍使用真实 socket/ping/pong；双向空帧测试各发送 250000 帧并确认仍然连通，第 250001 帧关闭。没有调用真实 ASR/模型、麦克风、Electron 或手机。日志为 ignored `.codex-audit/speech-liveness-{test,typecheck,upstream-test,frames-test}.log`。

已按 code-simplifier 审查变更：依赖时限集中在单一 helper，连接清理集中在 finish，HTTP 与 upgrade 保留各自明确生命周期，不引入账本抽象或额外依赖。现有分层足够直接，没有为压缩行数进行无关重构。所有变化限于语音服务及本专项报告，根运行时、配置、备份、版本和公共文档由总控维护。

回退可以只撤销本批独立提交，恢复 fa2227 的启用合同和原代理行为，不需要数据迁移。真实账本、供应商配置、成本保护与实机音频兼容仍待专项实施；本次只验证 macOS Node 22 合成服务路径，未实测 Windows/Linux 或原生应用。完整托管语音仍是**部分完成**，本拆分不构成上线或切换端点的依据。
