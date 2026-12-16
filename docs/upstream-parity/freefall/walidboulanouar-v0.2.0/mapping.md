# Freefall 与 OLUME Next 行为和源码映射

> 本页保存立项调研时的结论。维护者已确定独立插件方向。当前实现、替代方案和验证范围以[0.1.0 交付记录](delivery.md)为准。

基线见[仓库身份](baseline.md)。上游路径相对 [Freefall v0.2.0](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872)，桌面路径相对 OLUME Next `d30a435b3917`。简写 F 为 `src/freefall/`，S 为 `app/Sources/`，D 为 `apps/desktop/src/main/`。状态指 Freefall 产品接入进度，已有宿主能力与实验单独记录。

| 行为 | 上游入口与测试 | OLUME 可用入口和缺口 | 状态 |
| --- | --- | --- | --- |
| 打开工作台，选择目标与模式 | S `FreefallApp/AppState.swift:662–681`，`FreefallCore/Protocol.swift:120–132`，`ProtocolTests.swift` | 插件 `mainView`、`panel`、`tools` 可承载中文入口。Mac 客户端只声明当前模式及 dry-run，不能假设支持任意切换 | not-started |
| 截取指定应用并在屏幕上标位置 | S `FreefallCore/CapturePlan.swift`、`FreefallClient/Capture.swift`、`AX.swift`、`UI/DrawOverlay.swift`，`CapturePlanTests.swift`、`GuideParserTests.swift` | D `maker-host/plugins/builtin-plugins.ts:34,104` 已注册电脑操作。普通插件无法直接调用该内置驱动。原生指引及目标身份须由 Mac 端负责 | not-started |
| 中文语音或文字驱动 | S `FreefallCore/BrainLaunch.swift:211–240`，F `instant.py:105–215`、`server/session.py:734–768`、`brain/loop.py` | 优先由 OLUME 提交文本并让本机程序处理语音。中文快捷口令需本地适配。两端不共享模型凭据 | not-started |
| 发现工具、查询进度和结果 | F `cli.py:1238–1240,1553–1556`、`mcp/__init__.py:56–211`、`server/__init__.py:94–116`，`protocol/README.md` | D `maker-host/custom-mcp-store.ts:80–136`、`mcp-integrations/custom-mcp-provider.ts:89–117`、`mcp-apps/connection.ts:83–114,159–178`。已用合成回环验证 HTTP，正式插件采用受限方法 | not-started |
| 启动已装程序，随任务取消 | S `FreefallClient/BrainProcess.swift:85–154`，F `server/session.py:1059–1087`，`tests/test_disconnect_cleanup.py` | D `cindy-brain/nodeRuntimeBroker.ts:97–101,547–559,901–946` 和同目录 `__tests__/nodeRuntimeBroker.test.ts`。`plugins/olume-antigravity/resolve-agy.js:551` 是已装 CLI 先例。子进程清理和插件退出须实测 | not-started |
| 任务隔离、异常与恢复 | F `server/session.py:160–205,602–619,1089–1166`、`tasks/__init__.py:43`、`config.py:240–244` | 服务端任务 ID 为会话内数字，插件须额外绑定 OLUME 账号、安装实例与本次会话。切换用户、断连或超时须失效，不自动重发。不导入 Freefall 配置、历史或密钥 | not-started |
| 确认、停止和手动接管 | F `safety/gate.py`、`server/dispatch.py:176–202`，S `FreefallClient/ClientSession.swift:141–147,227–249,726–733`、`InputTap.swift`，`SafetyTests.swift` | D `mcp-integrations/computer.ts:3490–3554`、`packages/lizi-mcps/src/computer/server.ts:485–499` 有输入权和安全字段检查。Freefall 外部执行不经过这些检查。原 MCP 缺任务归属证明，不能直接开放共享会话控制 | blocked |
| 独立安装及跨平台分发 | `app/Package.swift:39–81`、`scripts/build_dmg.sh`、`scripts/dmg_brain.py`、`clients/{windows,linux}/src/main.rs` | `packages/plugin-protocol/src/manifest.ts:3074–3087`、`memberUpload.ts:24–28`，D `cindy-brain/{GhostManager,ghostZipPermissions}.ts`。原 DMG 不能直接装为插件。Windows/Linux 仅预览 | blocked |

[技术选择及回退](decisions.md) · [验证范围](verification.md)
