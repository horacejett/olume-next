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

## 手机 H5

H5 使用现有同源登录和原设备授权。当前公开 0.1.18 的只读模式是上线基线，任务写入、BOT 资料和配置以独立仓的验收为准。原 App 普通远程任务、跨账号共享任务以及系统级远控是三类授权。H5 的产品入口按用户实际操作开放，并复用对应的设备和会话权限。未经过该路径的操作不计为完成。

| 行为 | 上游骨架 | OLUME 联调台账 |
| --- | --- | --- |
| 当前设备任务、消息、停止、首条发送 | `mobileMakerTransport.ts` 的 `createSession`、`input.enqueue`、`input.stop` 与 `newSessionCreation.ts`。 | [移动能力对标](https://github.com/horacejett/olume-mobile/blob/main/docs/MOBILE-PARITY.md) |
| 审批和任务运行配置 | 原 `resolveInteraction`、`setModel`、档位及权限面板。范围按实际已授权的当前任务。 | [移动认证与验收](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md) |
| BOT 资料、群组与分享 | 同账号设备资源、跨账号原 App 云合同。 | 分别记录资料修改、已有会话、事件同步、群组与分享的实现和运行证据。 |
| 附件、屏幕远控、企业应用宿主 | 原移动文件/WebRTC 桥及系统能力。 | 需要浏览器实际数据通道、文件授权与页面交互验证。原生安装继续暂缓。 |
