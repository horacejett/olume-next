# 官方生图和移动网页客户端

2026-11-22 核验上游正式版 [v0.1.143](https://github.com/makecindy/cindy/releases/tag/v0.1.143) 固定 `55d3b6ac45ea68c489122ed891148699fb55e477`，Apache-2.0，LICENSE Git blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。当时未发布 main 为 `ae959831e499db3047d0c7fbfa7c240dfa4b78f1`。固定上游阅读 `apps/desktop/src/main/model-access/mediaModels.ts`、`cindy-media/invocationService.ts`、`shared/mediaInvocation.ts` 与移动 `mobileMakerTransport.ts`、`session/newSessionCreation.ts`。上游 v143 的本地 Guide、共享图片来源及插件引擎涉及不同权限与宿主合同，现有媒体执行链可复用于本次自有网关修复。未整体升级基线。移动仓继续以现有固定 v130 Expo Web 产物和页面测试为运行底座。

## 官方生图

| 层 | 旧版和上游证据 | 当前新版及采用方式 |
| --- | --- | --- |
| 自动识别 | 旧版 `apps/electron/src/main/lib/olume-api-client.ts` 的 `getModels()` 读当前站点 `/v1/models`。先读能力/输入输出和接口声明，再对明确图像型号保守补全。`image-generation-protocol.ts` 在确认任务是生图后才映射 OpenAI Images 或 Google generateContent。 | 云 0.1.42 当前投影只发布文本，媒体项在目录中丢失。以绑定站点的授权实报为准，媒体单独声明；两种接口不混用。 |
| 请求 | 旧版 `image-generation-runtime.ts` 选区域来源，`image-generation-service.ts` 依协议调用。上游 `mediaModels.ts` 按 mode 过滤账户的 V5 媒体目录；Guide 说明请求和结果协议。 | `adapted-port`，客户端复用同账户 V5、Guide、上传和媒体入库逻辑。已发布 0.1.42 的 `/gateway` 转发白名单无 Images 路由；云专项补齐并验证。 |
| 对话 | 上游工具由 `mcp-providers.ts` 安装，`packages/cindy-tools/src/ghost/mcpServer.ts` 注册 `media`。`ghost.ts` 为当前会话登记产物引用。 | Desktop 0.0.52 将助手查询到的能力说明从退役工具名切到真实 `media` 工具，条件选择模型，按回执恢复。不改变用户自配通道。 |
| 结果 | 原 `invocationService.ts` 以完整模型 ID 提交，保存受管图片并避免二次提交。 | 现有桌面回归增加测试官方 `/gateway/v1/images/generations`、命名空间模型 ID、base64 响应与会话媒体入库。 |

`pnpm --filter @cindy/mcps exec vitest run src/__tests__/getCapabilitiesTool.test.ts` 11 项通过。`pnpm --filter desktop exec vitest run src/main/cindy-media/__tests__/invocationService.test.ts src/main/model-access/__tests__/mediaModels.test.ts` 111 项通过。涉及图片使用合成字节。真实计费额度和网关账号不作为开发测试夹具。桌面 `typecheck`、MCPS 构建类型检查、开发文档 11 项和品牌门禁均通过。

云主开发分支为 [`f6d97335`](https://github.com/horacejett/olume-next/commit/f6d9733588f471f859a622113ef16408e9aff246)。同站和异站的实际 HTTP 回环验证了授权模型、OpenAI Images JSON 生图/多段表单编辑、回执和撤权。只发布明确支持该转发合同的型号。Google 原生接口和仅返回外链的媒体协议需要继续适配，目录不以泛 `openai` 标记推断。桌面安装包仍为已公证 0.0.50，0.0.52 候选已提交 [`abfa4b40`](https://github.com/horacejett/olume-next/commit/abfa4b40f343a35544754a87635ed210f7b613ff)。

部署候选为 [`codex/olume-cloud-images-release`](https://github.com/horacejett/olume-next/tree/codex/olume-cloud-images-release) `2faa9cd8`，从线上 0.1.42 只引入生图补丁。完整开发分支还包含市场存储和客户端版本协商差异，首次从线上版本升级的烟测发现旧市场探针不可复用，故单独回植生图。回植候选类型检查、58 项账户测试，以及从线上同版本归档保留状态升级、登录、设备、中继、群、市场和冷备恢复演练通过。阿里云已接收 SHA-256 `05cee1453fae3a74e8370800b7986322ac0186f8ec9eead497d58de19bb69828` 的发布包。待管理员云助手执行预检、切换和回退检查；SSH 已核查现网仍为 0.1.42，旧两区模型网关不参与部署。付费实际出图待在经授权的测试账号验收。

第二轮已补齐有明确原生协议标记的 Gemini / Nano Banana。New API RC21 的固定 `/v1beta/models/<model>:generateContent` 接收原 Bearer 凭据，云端把参考图、参数和实际图像回执映射到同一个桌面媒体 Guide。候选保留明确的 OpenAI Images 路线。开发分支 [`d14af422`](https://github.com/horacejett/olume-next/commit/d14af422e116b517c0927c007e46c06e15beb5a1) 通过整云类型与 284 项测试。最新部署回植 0.1.45 [`0ac63120`](https://github.com/horacejett/olume-next/commit/0ac631208a983eea6f411940c40a3b53baca5d58) 同样从在线 0.1.42 的归档保留合成状态升级，85 项定向测试及原账号、设备、群、市场和冷备恢复通过。最新归档 SHA-256 `b51301226ebed9863dfb7d88a2f9a06b3b99f80ab6aae1eedfe28df74928560e`，已在云主机核对。Imagen `predict`、Gemini 原生多轮签名上下文和仅返回外链的通道仍待接入。 [固定模型接口与证据](https://github.com/horacejett/olume-next/blob/0ac631208a983eea6f411940c40a3b53baca5d58/docs/official-gemini-images-2026-11-23.md)

## 手机 H5

H5 使用现有同源登录和原设备授权。当前公开 0.1.18 的只读模式是上线基线，任务写入、BOT 资料和配置以独立仓的验收为准。原 App 普通远程任务、跨账号共享任务以及系统级远控是三类授权。H5 的产品入口按用户实际操作开放，并复用对应的设备和会话权限。未经过该路径的操作不计为完成。

| 行为 | 上游骨架 | OLUME 联调台账 |
| --- | --- | --- |
| 当前设备任务、消息、停止、首条发送 | `mobileMakerTransport.ts` 的 `createSession`、`input.enqueue`、`input.stop` 与 `newSessionCreation.ts`。 | `adapted-port`，390 × 844 Chromium 登录后创建任务、发送、停止、改名、置顶、归档和历史重载通过。 [移动能力对标](https://github.com/horacejett/olume-mobile/blob/e3498f1fb0f240e1fb326e49f3fef592e0cc011f/docs/MOBILE-PARITY.md#0119-h5-任务控制) |
| 审批和任务运行配置 | 原 `resolveInteraction`、`setModel`、档位及权限面板。范围按实际已授权的当前任务。 | `adapted-port`，合成回环浏览器通过计划、问答及权限审批，HTTPS 代理通过模型切换和撤权。 [移动认证与验收](https://github.com/horacejett/olume-mobile/blob/e3498f1fb0f240e1fb326e49f3fef592e0cc011f/docs/HTTPS-H5-AUTH.md#移动网页任务控制) |
| BOT 资料、群组与分享 | 同账号设备资源、跨账号原 App 云合同。 | 分别记录资料修改、已有会话、事件同步、群组与分享的实现和运行证据。 |
| 附件、屏幕远控、企业应用宿主 | 原移动文件/WebRTC 桥及系统能力。 | 需要浏览器实际数据通道、文件授权与页面交互验证。原生安装继续暂缓。 |

H5 0.1.19 [`e3498f1`](https://github.com/horacejett/olume-mobile/commit/e3498f1fb0f240e1fb326e49f3fef592e0cc011f) 已通过类型检查、20 项 Node 测试、50 个文本资产的域名隔离检查、Chromium 操作回环和独立 HTTPS 运行包的登录、回跳及退出烟测。原审批面板在浏览器调用原生滚动方法导致白屏，Web 分支采用浏览器滚动行为。BOT 目前为合成代理验收，原生桥接的文件和后台功能尚未开放。公网 `m.olume.cn` 仍为 0.1.18，SSH 已通过现网预检和 130 文件归档的摘要核对。任务写入候选只切换独立的 `m` 服务，失败恢复 0.1.18 的运行包和只读配置。候选沿用单实例 32 个活跃会话上限，重启后需重新登录，正式公开规模另验。真实 iPhone Safari 联合真实桌面待验收。

第二轮 H5 0.1.20 [`aa82ad7`](https://github.com/horacejett/olume-mobile/commit/aa82ad7f33a24599d122636c2c49be01f9c72e55) 补了原会话的托管图片卡片和原图查看。浏览器回环经真实 OLUME 登录、中继、存储和下载票据读取 PNG 原图，只有同源浏览器请求。21 项移动测试、类型检查、构建和独立包 HTTPS 登录复验通过，原任务写入复验也通过。当前授权普通会话最近 200 条工具结果中的 PNG、JPEG、GIF、WebP 可取件，单张 4 MiB 以内。BOT 修改还需真实桌面联调。任意文件、附件上传、群/跨人共享、调度、原生实时事件、完整屏幕远控和真机仍在独立清单。 [移动图片验收](https://github.com/horacejett/olume-mobile/blob/aa82ad7f33a24599d122636c2c49be01f9c72e55/docs/HTTPS-H5-AUTH.md#移动网页会话图片)

## 2026-11-24 实际发布

经维护者批准，在阿里云深圳专用实例上按云、再 `m` 的顺序发布。使用阿里云正式 RunCommand 提交，每次执行前核对安装器摘要，查回执确认退出码为 0。部署前后均复核服务、公开入口和独立权限。旧国内与国际模型站未参与切换。

- **10:27 云 0.1.45**，`0ac631208a983eea6f411940c40a3b53baca5d58`。云助手任务 `t-sz0741d2zc9pgqo`。已校验发布清单和冷备，保留相同云配置，更新对应 SkillHub 管理校验记录。SSH 核对 `current` 指向 `0.1.45-0ac63120`，运行用户为 `olume`，两项 SkillHub 查询通过。公网健康和登录方式返回 200，匿名调用 Guide 及生图返回 401。安装器保留校验失败时恢复 0.1.42 及其 SkillHub 校验记录的路径。
- **10:29 H5 0.1.20**，`aa82ad7f33a24599d122636c2c49be01f9c72e55`。云助手任务 `t-sz0741dbmdp1erk`。独立 `m` 服务指向 0.1.20，任务控制和会话图片均启用。公网首页及三个启动脚本与归档一致，访客会话 401，登录返回 303 并走原 `c.olume.cn` 的 PKCE 回跳。旧 H5 首页摘要与发布前一致，nginx、TURN 和旧 H5 均 active。保留 0.1.18 运行目录和管理安装器的回退入口。

本轮线上验证覆盖版本、服务、公开页面和鉴权边界。仍需用真实账户验证官方模型实际授权和出图，并用 iPhone 与已授权的真实桌面完成任务写入和会话取件的现场验收。
