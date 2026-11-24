# OLUME 官方 Gemini 原生生图

2026-11-23，云源码 0.1.45，账户服务 0.0.39。本轮补齐 Gemini 原生协议，可使用现有桌面媒体入口发起生图和参考图编辑。2026-11-24 使用独立回植包上线。

## 固定来源

- 旧版 OLUME 核验点 `26227bf615c7ec290e6e65731e0e91adb3d358db`。`olume-api-client.ts:getModels` 读取当前官方令牌的目录。`image-generation-protocol.ts:shouldInferOfficialImageGenerationCapability` 根据显式端点判定 Gemini/Nano Banana，`image-generation-service.ts:buildGoogleImageGenerationRequest` 组装参考图和原生请求，`generateGoogleImages` 提取首个候选的图像并丢弃思考图像。
- Cindy `makecindy/cindy` 正式版 v0.1.143，`55d3b6ac45ea68c489122ed891148699fb55e477`，Apache-2.0，2026-11-23 核对。本次只复用当前 OLUME 已有的 V5 目录和媒体调用协议。桌面主进程 `apps/desktop/src/main/model-access/mediaModels.ts` 查询 `image_generation` 模型与调用说明，继续根据图像字节判定文件类型。 [固定上游发行版](https://github.com/makecindy/cindy/releases/tag/v0.1.143)
- New API 固定 RC21 `bde9b2f44887d34ec54799ae191d50f97914359e`。路由器接收 `/v1beta/models/*path`，分发器从 `:generateContent` 前提取完整模型 ID，认证支持原有 Bearer 令牌。Gemini adapter 原生转发 `generateContent`，该 adapter 中的 OpenAI Images 转换用于 Imagen。数据结构明确支持 `imageConfig`、`responseModalities` 和 `inlineData`。 [路由](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/router/relay-router.go#L172) · [模型 ID 提取](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/middleware/distributor.go#L485) · [认证](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/middleware/auth.go#L324) · [原生转换](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/relay/channel/gemini/adaptor.go#L153) · [请求结构](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/dto/gemini.go#L323)

## 行为映射

| 能力 | 源码和行为 | 状态 |
| --- | --- | --- |
| 自动发现和模型授权 | [V5 目录](../apps/account-service/src/gateway-model-catalog.ts) 按账户当前绑定读取 `/v1/models`。要求 Gemini 原生端点且模型型号识别或明确声明生图。仅 `openai` 的 Gemini 不因名称自动开放。既有明确 OpenAI Images 的路线继续沿用。 | adapted-port |
| 现有客户端生图 | [媒体 Guide](../apps/account-service/src/gateway-images.ts) 继续用 `xd`、`openai-images-v1` 和原路径。由 [New API 适配器](../apps/account-service/src/new-api.ts) 以服务器内当前绑定的网关令牌，请求固定 `/v1beta/models/<完整模型 ID>:generateContent`。 | adapted-port |
| 参考图编辑与参数 | [Gemini 适配](../apps/account-service/src/gateway-gemini-images.ts) 传入 `contents`、`inlineData` 和 `generationConfig`。已知可改图型号支持最多四张 PNG、JPEG 或 WebP 参考图。继承 32 MiB 上限并校验 Base64 扩大后的请求。可按模型支持传宽高比和分辨率，一次请求一个候选。 | adapted-port |
| 现有对话收图 | 校验上游 JSON，响应仍限 48 MiB。取首候选实际图像字节并保留 Base64。上游 Cookie、文本及思考片段不进入结果。无图像时返回 `IMAGE_UPSTREAM_RESPONSE_INVALID`。 | adapted-port |
| 原生模型转接边界 | 仅固定模型、动作和绑定主机，提交前复核授权。模型不可指定上游 URL、查询参数、历史 thought signature 或凭据。异常时无本地自动重提，同一部署继续支持原聊天。 | intentional-divergence |
| Google Imagen `predict` 与 Gemini 多轮图像历史 | Imagen 的 `predict` 和旧版依赖供应商思考签名的多轮历史仍需各自适配。当前改图传本轮参考图。 | not-started |

## 验收及发布

- [HTTP 双区回归](../apps/account-service/src/__tests__/http.test.ts) 使用独立回环网关和合成账号。验证带区域命名空间的完整模型 ID、单项与批量 Guide、生成 JPEG、PNG 参考图编辑、拒绝直接调用原生路径、他人模型授权、撤权、无图像回执及原聊天。
- [目录回归](../apps/account-service/src/__tests__/new-api.test.ts) 验证明确原生模型、仅有通用 OpenAI 标签的 Gemini、Gemini 聊天、原生 Imagen 和无效模型 ID 的边界。云根 `pnpm typecheck` 通过，`pnpm exec vitest run --maxWorkers=2 --reporter=dot apps/account-service/src` 通过 21 个文件 284 项。
- 自有站点的真实模型标签、图片账单和端到端出图随正式发布独立验收。部署可复用现有账户状态与配置，回退至已审版本。0.1.44 固定发布包及分支保持原样。

## 线上发布

2026-11-24 10:27（北京时间），深圳 `c.olume.cn` 从 0.1.42 升级到 0.1.45 `0ac631208a983eea6f411940c40a3b53baca5d58`，使用 [独立发布分支](https://github.com/horacejett/olume-next/commit/0ac631208a983eea6f411940c40a3b53baca5d58)。云助手任务 `t-sz0741d2zc9pgqo` 退出码 0，回执确认冷备、发布清单及精确 SHA。实际 `current` 正确且服务由 `olume` 运行。公网健康和登录入口返回 200，匿名生图和 Guide 返回 401，SkillHub 两项受限管理查询通过。保留 0.1.42 归档和原配置，真实账户的出图及费用待验收。
