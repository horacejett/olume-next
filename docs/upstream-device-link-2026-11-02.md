# 设备协议 v0.1.121 引入证据

核验日期：2026-11-02。上游 [makecindy/cindy v0.1.121](https://github.com/makecindy/cindy/releases/tag/v0.1.121)，固定提交 `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；此前设备包基线为 v0.1.115 `6e12261af3121a1fc8f56a23481f3b99bb32787c`。根 LICENSE、NOTICE 和包作者信息保留。本次只升级服务端必需协议包，不能据此宣称客户端或全部云服务已经对齐 v121。

## 行为、源码与采用方式

| 上游行为 | 固定上游源码/测试 | OLUME 源码/验证 | 状态 |
| --- | --- | --- | --- |
| 独立 relay 凭证、设备证书、签名认证 | `packages/device-link/src/selfHostedRelay{,Auth}.ts`、`nodeRelayCrypto.ts`、`__tests__/selfHostedRelay.test.ts` | 同路径直接引入；原测试执行 | direct-port |
| WebSocket 重连、拥塞、帧认证、请求配对 | `packages/device-link/src/client.ts`、`__tests__/client.test.ts` | 同路径，既有账户中继 174 项服务回归另行通过 | direct-port |
| 远控、文件访问、远端 Agent、共享任务轮询 | `packages/device-link/src/{remoteDesktop,remoteDesktopViewerSession,fileAccess,remoteAgent,sharedTaskListPoller}.ts` 及原测试 | 同路径完整保留，未将模块可测试写成手机已验收 | direct-port |
| 直连协商及 WebView 运行时 | `directNegotiation.ts`、`directRtcRuntime.ts`、`directRuntimeBridge.ts`、`directWebViewRuntime.ts`、生成的 `directRuntimeSource.ts` | 同路径；原生成一致性测试通过 | direct-port |
| provider share wire type | `packages/device-link-protocol/src/providerShare.ts` | 同路径 | direct-port |
| OLUME 自有邀请 scheme 的可选允许列表 | `providerShareInvitation.ts`、`sharedTaskInvitation.ts`、`__tests__/sharedTaskInvitation.test.ts` | 保留既有 OLUME 适配；上游默认值及原语义不改，额外 4 项回归 | adapted-port |
| 源文件生成校验所需构建脚本 | `scripts/{file-peer-runtime,direct-link-runtime}.mjs` | 仅将 esbuild 解析起点从桌面 package.json 改成独立服务根 package.json | adapted-port |
| 独立服务依赖解析 | 两个包的 `package.json` | 保留已锁依赖、内部包名和原作者，包版本分别递增为 0.0.2 / 0.0.1 | adapted-port |

只读账户资料注入合同新增在 `services/cloud-contract.ts`，供账户与伙伴专项整合；它本身不是已接通的资料同步功能。独立 relay 服务包及桌面接入正在各专项实施，尚未包含在本批次。

## 验证与保留边界

- `pnpm typecheck`：根、账户、模型及认证/设备协议包通过；恢复既有邀请适配后单独重跑 `pnpm --filter @cindy/device-link build`。
- `pnpm test:device-link`：54 文件 / 1114 项，通过固定上游完整设备包测试与 4 项 OLUME 邀请适配回归。
- `OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test`：13 文件 / 174 项通过，覆盖现有账户、设备及伙伴宿主；其中外部消费者仍取当前正式客户端 v115 来源，不冒称 v121 全客户端联调。
- 首轮 1110 项中两项生成一致性检查因独立服务缺构建脚本而失败；补入原脚本并仅适配解析起点，重跑全部 1114 项通过，未跳过或删除测试。
- 按 code-simplifier 原则复核：直接移植源码不做偏好性重写；只添加必要的包边界、来源和测试命令。
- 未安装新依赖；未启动 Electron、手机或调用模型；尚无 Linux/TLS/Nginx/真实 NAT、平台权限和手机交互证据。服务部署与这些真实验收仍需逐项完成。
- 新旧账户 relay 与上游独立设备证书 relay 可以并存，但必须分离端点/数据及凭证，不能把账号 Bearer 发送给只接受独立设备证书的 relay。后续服务集成再验收此边界。

回退：回滚本批次即可恢复 v115 设备包；没有持久化数据迁移、生产路由切换或旧账户变更。
