# 会议、外部知识库和统一连接器开发方案

2026-12-03（北京时间）。维护者已确认范围并授权开工。桌面交付参照 0.0.55 `8c609a28a542`，正式源码为 `codex/olume-foundation`。桌面三项分别作为官方插件入口，沿用当前插件安装、权限和升级机制。权限、受管文件、凭据和外部调用由现有宿主处理。自有云只承接需要官方管控的服务，单独构建和部署。

## 本版范围

- CAD 单独跟踪。本版没有 CAD 功能合并、打包或发布。
- 三个插件的安装、授权和设置均在桌面。H5 沿用现有远程任务流程，授权的桌面会话可以使用本机已配置的知识库和连接器并返回结果。H5 不新增上述插件的页面或配置。
- 会议移动入口留待后续讨论。H5 对账要走真实桌面任务队列和已有工具权限，覆盖桌面离线、连接撤销和账号切换。

## 会议

- 以现有 `plugins/olume-meetings` 为起点，沿用音频归档、历史和播放。首批补可发现、可安装的入口及升级验证。随后接旧版录音、暂停和离页续录，文件导入、转写、时间戳定位、说话人校正和纪要。由插件管理记录和界面，由宿主管理麦克风权限、媒体和转写生命周期。摘要使用现有文本模型槽。
- 将 `codex/meeting-asr-candidate` 与新上游插件 API 对照，保留可复用实现和测试。触及自研插件基座的补丁走现有 PR 确认门。使用专用文件 ASR 测试实例核对分段、说话人、取消、格式与限额。官方 ASR 单独验证 OLUME 会话、New API 授权、路由及计费。支持的火山协议、长音频及旧历史导入分别验收。
- 完成标准为从签名桌面包安装后录音或选文件、得到可定位逐字稿与纪要、重启仍可查阅和播放。并测取消、拒绝权限、换账号与计费结果未知时的恢复。[现有插件](meeting-library.md) · [ASR 候选与权限](meeting-asr-candidate.md)

## 外部知识库

- 在「知识库」插件接回旧版毕昇 REST 和 GBrain MCP 适配器，复用其协议类型、测试与错误语义，对照新正式版本。宿主按连接和账号保存授权。毕昇可能位于企业内网，GBrain 需要 MCP 流和会话。优先复用桌面受管 Node Worker 及现有 MCP 机制，经具体连接批准访问。
- 首批完成连接、目录、搜索、预览、GBrain 图谱和 Agent/BOT 带出处引用。下一批接新增文档、毕昇索引状态及 GBrain 的重名冲突约束。旧配置迁移先识别可重用的来源名称和地址，凭据重新授权。内网检索由桌面执行。H5 验收远程任务触发桌面检索并收到带出处的会话结果。
- 两个真实测试实例均须完成连接、目录和引用，禁用或撤销之后当前任务不能再调用。上传以文档可检索或可定位的失败为验证结果。[旧清单](../LEGACY-CAPABILITY-MATRIX.md) · [宿主网络](../../../apps/desktop/resources/system-skills/olume-plugin-creator/references/plugin-network.md) · [Node Worker](../../../apps/desktop/resources/system-skills/olume-plugin-creator/references/plugin-node-worker.md)

## 统一连接器

- 旧桌面锁定 OpenConnector `v1.0.3`，通过桌面 sidecar 与 HTTP MCP 接到 Agent。新版用「连接器」插件管理目录、连接状态、多账号、解绑和工具授权。优先移植最新版可嵌入的 provider、认证与 Actions，用当前 Node Worker、保险库及插件工具调用协议。生产 Worker 需要编译后的入口和平台包验证。旧数据库和加密凭据留供旧版使用，新版按申请者和连接重新授权。
- 首批分别跑通一个真实 API Key 连接和一个真实 OAuth 连接，包括用户授权、回跳、工具发现、Agent/BOT 实际只读调用、撤销和账号隔离。自建 OAuth 与 API Key 优先走本地连接。需要 OLUME 托管的 OAuth 使用现有飞书/Jira broker，必须有正式平台注册、私有凭据、固定回调、准入和客户端端点。平台目录的项目与实际通过验收的项目分别登记。
- `v1.11.0` 的许可允许将连接器嵌入主体价值另有用途的产品。以连接器为主要价值向第三方提供独立托管服务需要授权；`v1.9.4` 及更早原版本仍适用未修改的 Apache-2.0。按最终引入内容核对条款和 NOTICE。[固定版本许可](https://github.com/oomol-lab/open-connector/blob/v1.11.0/LICENSE.txt) · [宿主接线](../../plugin-setup-runtime.md)

## 上游版本与 CAD

北京时间 2026-12-03 11:01 左右经 GitHub API 和正式发布页核对。版本以正式发布为准，开工时已复核 Cindy v0.1.155，实施固定 commit 和该版本 LICENSE。

| 项目 | 正式版本 | 许可证 |
| --- | --- | --- |
| Cindy 桌面和移动同源 | [v0.1.155](https://github.com/makecindy/cindy/releases/tag/v0.1.155)，`9e17d5bb9f61e85b27a743747276e4b1ffdcc319` | [Apache-2.0](https://github.com/makecindy/cindy/blob/v0.1.155/LICENSE) |
| 毕昇 | [v3.0.2](https://github.com/dataelement/bisheng/releases/tag/v3.0.2) | [Apache-2.0](https://github.com/dataelement/bisheng/blob/v3.0.2/LICENSE) |
| GBrain | [v0.60.794.0](https://github.com/garrytan/gbrain/releases/tag/v0.60.794.0) | [MIT](https://github.com/garrytan/gbrain/blob/v0.60.794.0/LICENSE) |
| OpenConnector | [v1.11.0](https://github.com/oomol-lab/open-connector/releases/tag/v1.11.0) | [含附加条款的 Apache-2.0](https://github.com/oomol-lab/open-connector/blob/v1.11.0/LICENSE.txt) |

Cindy v0.1.155 带跨设备插件管理和移动调整。本版对照可直接引入的桌面宿主改动及原测试。H5 沿用现有远程任务和结果显示，不移植跨设备插件安装、升级或设置入口。沿用 OLUME 登录、品牌、自有端点和统计禁用规则。

旧 OLUME CAD 专项的远端参考为 [claude/cad-dual@5e7b6ad4fc](https://github.com/horacejett/OLume/commit/5e7b6ad4fc3995f36d705f9b066da8f2ff7f6568) 和 [claude/cad-extension@8086f7d7c0](https://github.com/horacejett/OLume/commit/8086f7d7c0111f756d82980fa8cd1af535f55de6)。这些版本证据留给后续 CAD 专项。

## 并行与合并顺序

1. 会议、知识库、连接器用独立工作树和同模型子线程。各先做自己的页面、适配器和测试。上游对照同时开始，父任务先确定桌面插件宿主与既有远程任务合同的基准。
2. 总控串行整合插件宿主、共享 IPC/网络、根版本和锁文件。云端 ASR/OAuth 作为独立服务侧工作，在确认协议和接入材料时并行准备。兼容的 UI、归档、本地适配先交，外部配置不堵住别的专项。
3. 每批集中 typecheck、定向测试、实际插件安装与旧插件升级回归。测试账户走真实接线后再标可用。需发布的桌面签名、公证、H5 远程任务和云接线分别留证，代码批次 DCO 提交并同步 GitHub，更新 HANDOVER 和 CHANGELOG。既有国内、国际 New API 生产配置保留。

## 开工核对

- 桌面现有远程入队走 `maker:input:enqueue`，主进程由可信设备链进入原任务队列。H5 沿该边界发送并读取会话结果。桌面工具发现仍按账号、安装批准和工作目录约束。没有新增从 H5 直接调用插件、管理连接或传入凭据的 API。
- H5 0.1.23 基线通过 typecheck 与 22 项现有回归。这批证据只覆盖原远程任务、鉴权和历史路径。新知识库和连接器的实际桌面执行由候选整合后另验。
- 上游 `6dcdfb98c481` 的插件回环 iframe 修复依赖当前正式线没有启用的回环嵌入面。`444b746aa0d9` 依赖本线没有的虚拟网格。跨设备插件管理 `06d767752b34` 含本版明确排除的 H5 插件安装和配置。三组都不属于可直接引入的本轮补丁。适用的桌面能力和测试继续逐组核对。

## 首批整合

| 桌面插件 | 主线结果 | 实际验证与缺项 |
| --- | --- | --- |
| 会议 0.1.1 | 音频导入、历史、播放、改名和删除 | Node 22 环境整合 25 项，含 Forge 生成包、隔离安装和 Chromium。文件 ASR 在 [审阅分支](https://github.com/horacejett/olume-next/tree/codex/desktop-meeting-asr-review) 的 `fb161c657f`，宿主 323 项、插件 35 项及桌面类型检查通过，自研宿主补丁仍待明确审批。录音、纪要、旧历史迁移待补。 [安装与复验](meeting-installation-2026-12-03.md) |
| 知识库 0.1.0 | 毕昇/GBrain 只读目录、检索和带出处节选，连接修改时按完整代次拒绝旧结果 | 9 项合成和实际安装器测试通过，安装目录的 Worker 可启动。当前只支持公网 HTTPS；真实服务账号、内网路径、图谱、写入和远程任务实测待补。 [知识库验收](desktop-external-knowledge-2026-12-03.md) |
| 连接器 0.1.1 | OpenConnector v1.11.0 的 Hacker News 公开读取与 Abstract API Key 邮箱检查 | 59 项包括原测试、实际 Worker、隔离安装、合成密钥和撤销回归。真实 Abstract 账户、OAuth、旧连接迁移和签名应用待验。 [连接器验收](../../../plugins/olume-connectors/README.md) |

主线桌面 typecheck、三个插件的类型检查、341 项桌面工具权限/远程发送/工具消息、107 项网络槽回归通过。H5 保持 0.1.23，源码只增边界回归 [`5a689fb`](https://github.com/horacejett/olume-mobile/commit/5a689fbe79c3d582031874ef61aeff3450143ddb)。typecheck 和 22 项测试通过，覆盖插件目录及状态查询在 H5 受拒。合成验收和公开站点读取不代表从真实 H5 驱动已授权桌面插件通过。

会议插件最低客户端声明已改为实测的 0.0.55。现行市场请求使用独立的宿主兼容标识 0.1.121，再由服务端按包的最低版本筛选，因此此前 0.1.64 的声明在该市场比较中会通过。归档复验使用 Node 22.22.3；系统 Node 26 与本机 SQLite 构建不兼容时出现的存储失败已在正确运行时重测通过。

## 2026-12-10 签名 0.0.63 交付核对

本机 `/Applications/OLUMENextCN.app` 为 0.0.63，包内 ASAR 与发行工作树一致，SHA-256 为 `b4fcfa25f09f96dcae92c036501d733613cc740d4ce175aa702108307a2d0869`。发行固定 `d38953e5835ce4f8b96d9786122093bed210be28`，以 0.0.62 为补丁基线。该源码树仅有会议 0.1.0 源码。已安装应用的 ASAR 与 Resources 均无会议、外部知识库或连接器插件的随包产物。三个插件迄今仅有本地导入候选及对应隔离安装记录，未发现正式上架记录。 [发行源码](https://github.com/horacejett/olume-next/commit/d38953e5835ce4f8b96d9786122093bed210be28)

- 三个候选包通过 ZIP 完整性核对。桌面「插件 → 导入本地插件」可选会议 0.1.1、知识库 0.1.0 或连接器 0.1.1 的 `.olume` 包。会议仍是音频归档，知识库支持毕昇/GBrain 公网 HTTPS 只读，连接器仅有 Hacker News 和 Abstract。录音、文件转写、纪要、内网知识库、图谱、写入和通用 OAuth 等按首批整合表跟踪。未在用户配置安装或启动插件。
- 0.0.63 的「设置 → 任务导入 → 导入旧版 OLume 数据」包含默认目录读取和手动选目录。支持的历史为只读归档，模型及符合条件的绘画配置为草稿，受支持的定时任务可重建为暂停。主线 `51daf8df28` 的「带着历史继续」未进入该 DMG。 [历史接续](legacy-agent-history.md#chat-与-agent-带历史接续)
- 后续签名发行先用实际产物验收四个独立入口，分别验证历史首次接续、会议音频归档、外部知识库连接及连接器。正式安装或市场可见需各自查验。完整会议和现有候选尚缺的业务能力另按同节接续。

## 2026-12-10 正式云插件市场

维护者允许官方提供的插件作为独立文件随包交付，并要求本次优先上架云插件市场。现有 0.0.63 登录后，从桌面「插件 → 概览 → 搜索插件」查找 `Meetings`（会议归档 0.1.1）、`Knowledge Bases`（外部知识库 0.1.0）和「连接器」0.1.1。各项安装权限走现有确认。三项也集中保存在本机「下载 → OLUME-桌面插件」，可通过「导入本地插件」选择。

使用独立普通账号按 0.0.63 的正式兼容头请求公网目录、详情与下载，逐字节对比三份本地包均一致。三包沿公开插件审核与上架合同发布，保留上节的能力范围，签名 App 的插件业务交互仍单独验收。旧任务「带着历史继续」的随桌面包交付不属于插件市场。 [生产上架、回退和完整哈希](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/plugin-market-integration-2026-11-03.md#2026-12-10-桌面插件正式上架)
