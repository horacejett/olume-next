# OLUME 官方图像能力

2026-11-22，云 0.1.44、账户 0.0.38。此候选修复官方通道自动识别与调用图像模型。已部署的基线是云 0.1.42（`54db85f6124ed251d9d6a58094e8991d45174ce7`）。发布分支仅移植正式开发分支的账户与模型补丁，固定来源 `f6d9733588f471f859a622113ef16408e9aff246`。0.1.43 的 BOT 与市场存储候选单独保留，避免本次引入插件存储回退差异。 [0.1.42 发布记录](cloud40-dual-gateway-login-2026-11-16.md#官方模型随-new-api-授权刷新)

旧版工作树 `OLume开发` 的只读核验点为 `26227bf615c7ec290e6e65731e0e91adb3d358db`。旧版 `olume-api-client.ts:getModels` 使用用户令牌调用 `/v1/models`，从 `capabilities`、`modalities`、`supported_endpoint_types` 判别图像能力，`image-generation-protocol.ts` 与 `model-capabilities.ts` 仅对已知专用模型补型号识别。通用 `openai` 描述传输协议。它单独出现时不足以确认模型能生成图片。旧版 `image-generation-runtime.ts` 按识别出的协议走 OpenAI Images 或 Google generateContent，`openai-image-generation.ts` 直接提交 JSON 或 multipart。新版此前只把文本能力投影到 V5，官方代理只放行聊天、Responses、Messages 和嵌入，两处共同导致官方生图不可达。

上游正式版本核验为 Cindy v0.1.143（`55d3b6ac45ea68c489122ed891148699fb55e477`，Apache-2.0，2026-11-22 核验）。本轮采用已集成的 OLUME 客户端 V5 与媒体 Guide 消费合同。New API 固定核验 RC21 `bde9b2f44887d34ec54799ae191d50f97914359e`，其 `/v1/models` 基于账户或令牌所获模型授权，图片 relay 接受 `image` 或 `image[]` 文件。 [上游发布](https://github.com/makecindy/cindy/releases/tag/v0.1.143) · [New API 目录](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/controller/model.go#L196) · [New API 图片路由](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/router/relay-router.go#L99) · [New API 编辑文件适配](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/relay/channel/openai/adaptor.go#L471)

| 能力 | 源码与实际约束 | 状态 |
| --- | --- | --- |
| 官方模型自动识别 | [V5 目录](../apps/account-service/src/gateway-model-catalog.ts) 按当前绑定站点返回的模型列表识别。明确 Images 协议优先，保守补全族名，图像模型单列 `image_generation`，完整 ID 保留，聊天模型继续沿用既有元数据和授权。 | adapted-port |
| 媒体调用说明 | [账户服务](../apps/account-service/src/service.ts) 实现单项与批量 Guide。单项按现有客户端传入的唯一 basename 返回，批量按完整 ID。重名歧义拒绝发布。仅查当前账户绑定下的可用图像模型。 | adapted-port |
| 图片生成和编辑 | [请求与 Guide](../apps/account-service/src/gateway-images.ts) 与 [网关适配](../apps/account-service/src/new-api.ts) 使用固定 `/gateway/v1/images/generations`、`/gateway/v1/images/edits`。编辑仅为明确声明或已识别可编辑模型提供。JSON 和 multipart 分开校验，限制正文、文件数、响应和超时，不接受参考图 URL。提交前重新查询账户网关授权和验证当前会话、绑定。 | adapted-port |
| 对话内交付 | Guide 使用现有 `xd` 媒体连接和 `data.*.b64_json` 提取器。现有桌面落库按实际图像字节检测 MIME。只返回 URL 的通道需要安全的明确返回合同及独立验证。 | adapted-port，Base64 路径 |
| Google 原生图片 | Google-only `generateContent` 需要受限的独立适配。只有通用 `openai` 标签的 Gemini / Nano Banana 不自动冒作 Images 可执行模型。若上游另有明确 Images 能力，以现有 Images 路径接入。2026-11-16 公网记录中确有两个媒体授权，测试夹具使用 gpt-image-2 与 gemini-3.1-flash-image，生产返回的精确型号与能力标签尚未复核。 | not-started，等待明确协议证据 |

旧版 `openai-image-generation.ts:parseImages` 同时消费 Base64 和下载 URL。新版 Guide 当前只消费 Base64。遇到现有通道中的 DALL·E 2、3 兼容型号，云端在支持的生成和编辑操作中明确请求 `b64_json`。GPT Image 原生返回 Base64，兼容客户端传入旧格式参数时会移去该参数。DALL·E 改图只重组表单边界与格式参数，保持参考文件字节。仅能返回远程 URL 或忽略返回格式的通道仍需独立适配。 [OpenAI 生图格式](https://developers.openai.com/api/reference/resources/images/methods/generate) · [New API 转发表单字段](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/relay/channel/openai/adaptor.go#L432)

客户端只收到 OLUME 凭据与能力目录。实际 New API API Key 仍留在云端，以当前绑定的国内或国际站点执行。原账号与绑定存储格式维持 V5。此候选未部署，公共模型目录、原 New API 登录及额度策略延续既有合同。

定向回归使用真实回环 HTTP、合成账户及两个独立合成网关，无付费调用。验证国内和国际的带命名空间完整模型 ID、单项和批量 Guide、生成与编辑字节、跨账号拒绝、授权撤回、恶意参考图地址拒绝、代理令牌与账户令牌隔离，以及原聊天流。真实账户授权、各实际供应商返回格式与安装包验收交给独立发布步骤。

云根 `pnpm typecheck` 通过，账户服务 21 个测试文件共 281 项通过，补齐 DALL·E 回执格式后，账户类型检查及 New API 和真实 HTTP 两个文件共 58 项通过。
