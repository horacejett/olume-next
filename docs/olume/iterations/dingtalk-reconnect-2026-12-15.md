# 桌面 0.0.64 · 钉钉异常断线后恢复

## 证据和范围

- 2026-12-15 收到用户转述的自动退出记录。本机可读的 12 月主进程日志截至 12 月 11 日，其中 13 条致命异常包含 `WebSocket is not open: readyState 0 (CONNECTING)`。没有逐条核实报告中的 64 次。仅检查故障特征和栈，不记录账号、消息、机器人凭据或私有连接地址。
- 0.0.63 安装包主进程的 `bootstrap-electron-Crbsy6eq.js:9235:4545` 对应钉钉 SDK 2.1.5 的 8 秒心跳。旧 socket 关闭没有清理它的心跳，自动重连把同一实例的 socket 换成新连接。下一次心跳可能向握手中的新连接 ping 或关闭新连接。前者经 `ws/lib/websocket.js:369` 抛出未捕获异常，触发桌面关闭。日志中的 console 只是记录来源。未发现需要变更云登录或退出账号的依据。
- 两个调用入口在 [桌面 IM 宿主](../../../apps/desktop/src/main/im/host.ts) 中，分别是设置页钉钉和 BOT 自有钉钉。二者都经过 [DingTalkIM](../../../packages/lizi-im/src/dingtalk/index.ts)。没有改动账号服务、云端、其他消息通道或全局异常处理。

## 上游及修复

[正式版 v0.1.180](https://github.com/makecindy/cindy/releases/tag/v0.1.180) 的提交为 `21acff9a35e687a93d02b7a228807e8199fbf7a2`。GitHub API 在 2026-12-15 14:26 北京时间确认仓库 makecindy/cindy，Apache-2.0，11,233 stars，最近推送 14:26:03。固定版本的 LICENSE 与 NOTICE 与当前桌面树同对象。预发行 v0.1.182-beta 和当时 main `916ae9c11d05` 仅观察。

本次采用[上游连接恢复补丁](https://github.com/makecindy/cindy/commit/9c5771d22f9b0ca2524c2beaa45f424cc854ba5c) 的钉钉部分、对应 6 个回归场景、正式版 [ConnectionRetry](https://github.com/makecindy/cindy/blob/21acff9a35e687a93d02b7a228807e8199fbf7a2/packages/lizi-im/src/connectionRetry.ts) 及[账号检查和迟到连接保护](https://github.com/makecindy/cindy/blob/21acff9a35e687a93d02b7a228807e8199fbf7a2/packages/lizi-im/src/dingtalk/index.ts)。保留依赖版本、现有附件投递与权限边界。严格交接所需的独立 Host 所有权与完整传输退出协议未随本补丁移植。此次仅对齐该故障处理链，未做整版合并。

每个连接实例保留正常心跳，关闭 SDK 自行重连。应用发现断线后注销旧实例并逐步延长失败重试间隔，同时只允许一次待执行重试。同一账号的临时重连保留去重、队列和待回复状态。账号失效、停用、认证被拒时不再重试。旧回调在确认消息前先检查连接及账号归属。对已停用但迟到返回地址的 SDK 实例，在握手入口直接取消。

## 回归记录

1. 仅引入上游测试时，原实现 6 项中失败 4 项。加入账号切换和地址查询期间停用两个本地测试后，最初补丁还未覆盖这两个场景。引入后续保护后全部通过。测试在 [dingtalkIM.test.ts](../../../packages/lizi-im/src/dingtalk/__tests__/dingtalkIM.test.ts) 的 `DingTalk connection recovery` 组。
2. 真实 SDK 回环对照使用 Node 22、原始 `dingtalk-stream`、`ws` 和默认工厂，从 `DingTalkIM.init()` 进入。合成凭据、模拟验证响应和本机随机端口替代真实钉钉服务。首连后关闭服务端连接，延迟第二次升级握手，保留 SDK 原始定时器。0.0.63 出现相同栈并以 1 退出。补丁发行树第二次握手等待 8,812 毫秒，成功恢复，收到一条合成回调、一个成功回执和一个心跳。停用后再等 4 秒没有新增握手。停用期间迟到的网关地址也未触发连接。未接入真实 IM 或修改现有绑定。
3. 补丁基于 0.0.63 `d38953e5835c`，发行分支 `codex/desktop-dingtalk-064`。保留数据库最高序号 0129。沿用原版 SDK，不依赖运行时替换 node_modules 或手动修改已安装应用。
4. 候选分支通过消息通道包与桌面类型检查、钉钉 111 项和桌面相关 60 项测试，品牌、国区端点和文档检查通过。[发行源码](https://github.com/horacejett/olume-next/commit/9d35f070a25ea7f3f408b469e82a5ef79d48bd59)。
5. 开发主线通过消息通道包及桌面类型检查、IM 包全部 865 项和桌面相关 60 项，涉及钉钉、BOT 会话、连接生命周期及禁用统计。主线与发行源的 3 个 IM 文件逐字节一致，两个工作树的同组测试不累加。定向 ESLint、品牌与端点检查通过。

复验入口为工作区根的 `pnpm --filter @cindy/im build`、`pnpm --filter @cindy/im test`、`pnpm --filter desktop typecheck`，以及桌面目录下的 `vitest run src/main/im/dingtalk/__tests__ src/main/im/__tests__/connectionLifecycle.test.ts src/main/im/shared/__tests__/botImConnectionRuntime.test.ts src/main/im/shared/__tests__/botImConnectionStore.test.ts src/main/__tests__/olumeAnalyticsDisabled.test.ts src/renderer/__tests__/olumeTapdbDisabled.test.ts`。

### 用同一套输入复验

在已装好工作区依赖的主线根目录运行 `node --import tsx scripts/dingtalk-reconnect-smoke.mjs`。这条[独立测试](../../../scripts/dingtalk-reconnect-smoke.mjs)约需 30 秒，使用合成凭据和本地随机端口，保留 SDK 的 8 秒真实心跳，适合修改重连、升级依赖或发布前复验。测试先关闭首个连接并延迟第二次握手 8.8 秒，收到心跳和回执后再强制断开，连续两次模拟网关地址获取失败。恢复后重放首条消息并另投一条，须有 3 次成功回执、2 条唯一消息，停用后无连接。

将同一脚本的入口指向各版本源码。0.0.63 `d38953e5835c` 以 1 退出，栈指向 `ws/lib/websocket.js:369:13`。修复版 `9d35f070a25e` 与开发主线 `e943f35dc7dd` 都以 0 退出。另对补丁做了 4 次连续断线的回环压力测试，含 2 次寻址失败，共 5 次握手，7 次投递全部确认，4 条唯一消息仅各处理一次，停用后无残留连接。

## 安装包状态

发行源码 [9d35f070a25e](https://github.com/horacejett/olume-next/commit/9d35f070a25ea7f3f408b469e82a5ef79d48bd59) 与[主线修复](https://github.com/horacejett/olume-next/commit/e943f35dc7dd9dea27e3ec477c6079010acc36ca) 已同步。0.0.64 国内 macOS arm64 应用已完成 Developer ID 签名、严格验签、国区服务地址检查和隔离空目录启动测试。启动返回数据库版本 129，0 个会话、0 条消息。检查 `app.asar` 内 56 份主进程构建脚本的 6 处直接 `.ping()` 调用，2 处为 HTTP/2，3 处语音 WebSocket 均检查 OPEN 并捕获异常，剩余 1 处来自钉钉 SDK。已在打包代码中确认钉钉关闭实例内自动重连并按连接重新创建客户端。

### 2026-12-15 16:44 北京时间，已交付手动安装包

- `olume-next-0.0.64-arm64.dmg`，534,358,651 字节。制品目录为发行工作树 `apps/desktop/release/artifacts/cn/0.0.64/darwin-arm64/`，交付副本位于本机 `~/Downloads/`。只适用于 Apple 芯片 Mac。退出应用后从 DMG 拖入「应用程序」替换旧版，重开后在「关于」确认 0.0.64。未更新线上下载或自动更新，也未覆盖已安装的应用。
- Apple 公证 `3b6f9afd-1de2-4268-8f65-f7ed279a8527`，`Accepted`，0 项问题。回执及提交前 DMG 的 SHA-256 均为 `4c2ae080377289792abc4c16c978afaac8c16a41d13dcf074e4ae306e733b408`。首次上传在 48 个分片后连接超时，未取得完整上传回执。复用相同签名文件，临时只对 Apple 公证上传地址直连，成功后已恢复并复核原代理例外列表。
- 票据装订在 DMG 上。镜像通过 `stapler validate`、严格验签、`hdiutil verify` 和 Gatekeeper 检查。只读挂载后核对应用版本、标识、应用程序目录链接、深度验签及 Gatekeeper，两项 Gatekeeper 评估均为 `Notarized Developer ID`。应用 CDHash `52adc02c639062b9b991c2afdcf0df08bce55b2c` 与签名后启动测试的应用一致。应用本身没有单独装订，分发时使用完整 DMG。
- 装订后交付文件 SHA-256 为 `0d9a8badbe51ae9920c4fd79333f6f664ee52923fc758163a6a4ff25dd3c448d`。与构建清单和「下载」副本一致，副本另经逐字节比对、验签、票据和 Gatekeeper 检查。
- 后续观察 0.0.64 在实际钉钉网络切换时的自动重连与消息收发。如再次退出，按新版本栈定位，不能将不同来源的主进程异常一并判为本次问题。
