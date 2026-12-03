# 会议、外部知识库和统一连接器开发方案

2026-12-03（北京时间）。本轮仅规划。桌面交付参照 0.0.55 `8c609a28a542`，正式源码为 `codex/olume-foundation`。桌面三项分别作为官方插件入口，沿用当前插件安装、权限和升级机制。权限、受管文件、凭据和外部调用由现有宿主处理。自有云只承接需要官方管控的服务，单独构建和部署。

## 会议

- 以现有 `plugins/olume-meetings` 为起点，沿用音频归档、历史和播放。首批补可发现、可安装的入口及升级验证。随后接旧版录音、暂停和离页续录，文件导入、转写、时间戳定位、说话人校正和纪要。由插件管理记录和界面，由宿主管理麦克风权限、媒体和转写生命周期。摘要使用现有文本模型槽。
- 将 `codex/meeting-asr-candidate` 与新上游插件 API 对照，保留可复用实现和测试。触及自研插件基座的补丁走现有 PR 确认门。使用专用文件 ASR 测试实例核对分段、说话人、取消、格式与限额。官方 ASR 单独验证 OLUME 会话、New API 授权、路由及计费。支持的火山协议、长音频及旧历史导入分别验收。
- 完成标准为从签名桌面包安装后录音或选文件、得到可定位逐字稿与纪要、重启仍可查阅和播放。并测取消、拒绝权限、换账号与计费结果未知时的恢复。[现有插件](meeting-library.md) · [ASR 候选与权限](meeting-asr-candidate.md)

## 外部知识库

- 在「知识库」插件接回旧版毕昇 REST 和 GBrain MCP 适配器，复用其协议类型、测试与错误语义，对照新正式版本。宿主按连接和账号保存授权。毕昇可能位于企业内网，GBrain 需要 MCP 流和会话。优先复用桌面受管 Node Worker 及现有 MCP 机制，经具体连接批准访问。
- 首批完成连接、目录、搜索、预览、GBrain 图谱和 Agent/BOT 带出处引用。下一批接新增文档、毕昇索引状态及 GBrain 的重名冲突约束。旧配置迁移先识别可重用的来源名称和地址，凭据重新授权。桌面内网、远程 H5 与外部数据进入模型分别按实际权限验收。
- 两个真实测试实例均须完成连接、目录和引用，禁用或撤销之后当前任务不能再调用。上传以文档可检索或可定位的失败为验证结果。[旧清单](../LEGACY-CAPABILITY-MATRIX.md) · [宿主网络](../../../apps/desktop/resources/system-skills/olume-plugin-creator/references/plugin-network.md) · [Node Worker](../../../apps/desktop/resources/system-skills/olume-plugin-creator/references/plugin-node-worker.md)

## 统一连接器

- 旧桌面锁定 OpenConnector `v1.0.3`，通过桌面 sidecar 与 HTTP MCP 接到 Agent。新版用「连接器」插件管理目录、连接状态、多账号、解绑和工具授权。优先移植最新版可嵌入的 provider、认证与 Actions，用当前 Node Worker、保险库及插件工具调用协议。生产 Worker 需要编译后的入口和平台包验证。旧数据库和加密凭据留供旧版使用，新版按申请者和连接重新授权。
- 首批分别跑通一个真实 API Key 连接和一个真实 OAuth 连接，包括用户授权、回跳、工具发现、Agent/BOT 实际只读调用、撤销和账号隔离。自建 OAuth 与 API Key 优先走本地连接。需要 OLUME 托管的 OAuth 使用现有飞书/Jira broker，必须有正式平台注册、私有凭据、固定回调、准入和客户端端点。平台目录的项目与实际通过验收的项目分别登记。
- `v1.11.0` 的许可允许将连接器嵌入主体价值另有用途的产品。以连接器为主要价值向第三方提供独立托管服务需要授权；`v1.9.4` 及更早原版本仍适用未修改的 Apache-2.0。按最终引入内容核对条款和 NOTICE。[固定版本许可](https://github.com/oomol-lab/open-connector/blob/v1.11.0/LICENSE.txt) · [宿主接线](../../plugin-setup-runtime.md)

## 上游版本与 3D/CAD

北京时间 2026-12-03 11:01 左右经 GitHub API 和正式发布页核对。版本以上游 formal release 为准，开工再核一次，并固定 commit 和该版本 LICENSE。

| 项目 | 正式版本 | 许可证 |
| --- | --- | --- |
| Cindy 桌面和移动同源 | [v0.1.155](https://github.com/makecindy/cindy/releases/tag/v0.1.155)，`9e17d5bb9f61e85b27a743747276e4b1ffdcc319` | [Apache-2.0](https://github.com/makecindy/cindy/blob/v0.1.155/LICENSE) |
| 毕昇 | [v3.0.2](https://github.com/dataelement/bisheng/releases/tag/v3.0.2) | [Apache-2.0](https://github.com/dataelement/bisheng/blob/v3.0.2/LICENSE) |
| GBrain | [v0.60.794.0](https://github.com/garrytan/gbrain/releases/tag/v0.60.794.0) | [MIT](https://github.com/garrytan/gbrain/blob/v0.60.794.0/LICENSE) |
| OpenConnector | [v1.11.0](https://github.com/oomol-lab/open-connector/releases/tag/v1.11.0) | [含附加条款的 Apache-2.0](https://github.com/oomol-lab/open-connector/blob/v1.11.0/LICENSE.txt) |

Cindy v0.1.155 带跨设备插件管理和移动调整。先锁定可直接引入的源码和原测试，重点核对插件开发涉及的宿主合同。桌面和 H5 分别吸收可复用改动，验证 OLUME 登录、品牌、自有端点、远控、媒体及统计禁用。共享协议、权限与自有功能的实质冲突单独审阅。

若 3D 指旧 OLUME CAD 专项，GitHub 已核到 [claude/cad-dual@5e7b6ad4fc](https://github.com/horacejett/OLume/commit/5e7b6ad4fc3995f36d705f9b066da8f2ff7f6568) 高于本地旧引用，还有 [claude/cad-extension@8086f7d7c0](https://github.com/horacejett/OLume/commit/8086f7d7c0111f756d82980fa8cd1af535f55de6)。这两条证据分别指图集和 CAD 收口，不足以确认独立 3D 正式版本。另有 3D 引擎时须先匹配其仓库、发行版本和实际功能，再纳入专项追平。

## 并行与合并顺序

1. 会议、知识库、连接器用独立工作树和同模型子线程。各先做自己的页面、适配器和测试。上游对照同时开始，父任务先确定插件和移动共享合同的基准。
2. 总控串行整合插件宿主、共享 IPC/网络、根版本和锁文件。云端 ASR/OAuth 作为独立服务侧工作，在确认协议和接入材料时并行准备。兼容的 UI、归档、本地适配先交，外部配置不堵住别的专项。
3. 每批集中 typecheck、定向测试、实际插件安装与旧插件升级回归。测试账户走真实接线后再标可用。需发布的桌面签名、公证及 H5/云联验分别留证，代码批次 DCO 提交并同步 GitHub，更新 HANDOVER 和 CHANGELOG。既有国内、国际 New API 生产配置保留。
