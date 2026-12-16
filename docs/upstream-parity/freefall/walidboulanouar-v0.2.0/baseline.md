# Freefall 接入 OLUME Next 的可行性

> 本页保存立项调研时的结论。维护者已确定独立插件方向。当前实现、替代方案和验证范围以[0.1.0 交付记录](delivery.md)为准。

**建议先做独立的 Mac 插件，用中文指令在用户选定的应用里提供屏幕指引。** OLUME Next 已有调用本机程序和接入 MCP 的路径。首次试验无需修改客户端。让用户只安装一个插件就获得完整语音和鼠标控制，仍需验证原生组件、授权归属、输入互斥和分发。当前为调研结论，未开发、签名或发布插件。

[源码和行为矩阵](mapping.md) · [方案与风险](decisions.md) · [复验记录](verification.md)

## 仓库与版本

有两个同名项目都提到 Skydive。根据项目定位和公开正式发行，本轮主查第一个。GitHub API 返回的快照时间以 UTC 记录，星标不参与技术选型。

| 仓库 | 核验对象 | Stars | 许可 | 最后推送 UTC | 核验 UTC | 身份 |
| --- | --- | ---: | --- | --- | --- | --- |
| [walidboulanouar/freefall](https://github.com/walidboulanouar/freefall) | [正式 v0.2.0](https://github.com/walidboulanouar/freefall/releases/tag/v0.2.0) · [e92774592e0f7502c630040acdf3fe2df6da1872](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872) | 10,854 | MIT | 2026-12-16 06:35:31 | 2026-12-16 07:46:10 | 仓库已确认，按描述推断为目标 |
| [kendrekaran/freefall](https://github.com/kendrekaran/freefall) | 无正式 tag · [aaa45b7acca9bf39474c058eced381e33ce3de07](https://github.com/kendrekaran/freefall/tree/aaa45b7acca9bf39474c058eced381e33ce3de07) | 50 | MIT | 2026-12-15 20:04:22 | 2026-12-16 07:46:11 | 已确认同名，备选 |

- 主对象锁定发行树 `09f1fc176bdf908a619baa01636ce16c46faf662`，核对时 main 为 `e369e3ecf6733df6e6de389d2050f487c8f361cf`，测试限定发行树。来源为 GitHub Releases、REST Git tree 和固定提交源码。查看 [LICENSE](https://github.com/walidboulanouar/freefall/blob/e92774592e0f7502c630040acdf3fe2df6da1872/LICENSE)，对象 `87ad63f884afba7ccea1ef3dade5e8a0885d172f`，Copyright (c) 2026 Freefall contributors。根目录无独立 NOTICE。分发实质代码需随附版权与 MIT 许可，另审打包运行时、模型、图标及品牌。未将上游代码带入产品。
- OLUME Next 桌面基线 `d30a435b391779a89a8dc5918407bca9f1ec3b4d`。插件工作树 `cf50aeaf0570179c341cf6e8d56cbe9031a73a97` 用于保存研究材料。已发 0.0.63 和 0.0.64 仅对照 `d38953e5835c`、`9d35f070a2` 中 Node 入口和安装器，未实测这两个客户端。
- 同名备选为 Swift 菜单栏程序。[调试命令](https://github.com/kendrekaran/freefall/blob/aaa45b7acca9bf39474c058eced381e33ce3de07/Sources/Freefall/App/DebugCommands.swift#L109-L222)可以跑单次任务，但遇到确认时一律拒绝。[风险判断](https://github.com/kendrekaran/freefall/blob/aaa45b7acca9bf39474c058eced381e33ce3de07/Sources/FreefallCore/RiskGate.swift#L4-L10)提示控件标签匹配只覆盖英文。未发现对等的双向 MCP 接口，结论不跨项目套用。
