# OLUME 主线与 Cindy v0.1.172 源码对照

核验日期 2026-12-11（北京时间）。本轮核对源码、提交及发行材料，用于在现有主线逐批复用上游源码。

## 固定比较对象

| 对象 | 固定版本与依据 |
| --- | --- |
| 原始上游来源 | `6e12261af3121a1fc8f56a23481f3b99bb32787c`，由项目原始来源台账证明。与 OLUME 根提交 `21d8dbd3d6cbbfcf21a3f9d3c599f9983d28ba74` 只差 15 个路径，涉及说明、Git 属性和 SQLite 原生资源。 [来源台账](BASELINE.md) |
| OLUME 开发主线 | `codex/olume-foundation@d867174295e77a14e31a84f787b6de49c6a18a70`。最新已签名整包维护在独立发行分支，国内桌面 0.0.63 发行源固定为 `d38953e5835ce4f8b96d9786122093bed210be28`。 [已发桌面](../olume/iterations/live-bot-group-invitation-2026-12-08.md#0063-补丁包验收) |
| Cindy 最新正式发布 | `v0.1.172@ebc9832cef81527a140ef719c3285d9f2ddf51d4`，2026-12-10 17:25:54 北京时间发布。主线曾选取 v0.1.168 的完整子链移植；这两份正式上游提交之间有 513 个 Git 提交，v0.1.170 至 v0.1.172 有 323 个。提交数包含合并、文档与测试。 [官方发行](https://github.com/makecindy/cindy/releases/tag/v0.1.172) · [官方提交对照](https://github.com/makecindy/cindy/compare/v0.1.168...v0.1.172) |
| 未发布上游 | `main@91bcba1faabfdd4faaa2e5e62b821878e67665df`，最近预发行 `v0.1.173-beta`。两者只供观察。 [官方 main](https://github.com/makecindy/cindy/commit/91bcba1faabfdd4faaa2e5e62b821878e67665df) · [预发行](https://github.com/makecindy/cindy/releases/tag/v0.1.173-beta) |
| 官方插件专项 | PR #4 草稿 `bb19664cd739d9b90e22a4799c3b037ca8dbdbc9`，独立候选，含业务插件与少量共享宿主改动。 [候选 PR](https://github.com/horacejett/olume-next/pull/4) |
| 独立端与服务 | 移动 H5 源码 `5d8d3dc`，正式构建 0.1.31 来自 `a8669e7`，固定 Expo v0.1.130 后按 Web 合同补丁。云的正式源码分支停在 `0a36d511be`。客户端里的 `apps/account-service` 只是来源快照。独立端点行为按各仓验收。 [H5 发布](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md#0131-取消待发消息) · [云源码](https://github.com/horacejett/olume-next/tree/codex/olume-cloud) |

GitHub API 在 10:23 北京时间确认 `makecindy/cindy` 仓库、Apache-2.0、11,166 stars，最后推送时间 10:19:26。完整 Git 树与 GitHub Tree API 的 27,052 个叶条目逐项一致。固定两边 `LICENSE` blob `d645695673349e3947e8e5ae42332d0ac3164cd7` 和 `NOTICE` blob `8a0a725caa23a95d89f25fdd6475d847c12501f3` 一致。发布时须继续核对具体第三方组件声明和商标素材的权利。 [GitHub 仓库](https://github.com/makecindy/cindy) · [固定 LICENSE](https://github.com/makecindy/cindy/blob/ebc9832cef81527a140ef719c3285d9f2ddf51d4/LICENSE) · [固定 NOTICE](https://github.com/makecindy/cindy/blob/ebc9832cef81527a140ef719c3285d9f2ddf51d4/NOTICE)

## 全树路径统计

正式 OLUME 根提交是源码快照，`git merge-base` 与官方历史没有共同祖先。以原始来源 `6e12261af3` 为三方比较基准，按同路径的文件模式、Git 对象类型和 SHA 比较两边，包括新增、删除和修改。文件清单按范围排序和筛选即可定位每条变化。相同源码迁入其他路径在表中仍表现为增删。不同对象可能来自品牌、生成物、锁文件、测试、重命名或同一功能的独立改法。数字只用于定位审查工作量。

| 范围 | 同源原样 | 双方同树变更 | 仅上游变更 | 仅 OLUME 变更 | 双方不同变更 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 桌面 `apps/desktop` | 1,446 | 114 | 12,987 | 727 | 995 |
| 共享包 `packages` | 578 | 6 | 4,874 | 13 | 312 |
| 仓内原生移动参照 | 431 | 0 | 3,437 | 1 | 12 |
| 云适配快照和中继 | 0 | 1 | 96 | 61 | 22 |
| 独立插件 | 0 | 0 | 0 | 139 | 0 |
| 构建与配置 | 41 | 1 | 321 | 6 | 35 |
| 文档与设计 | 283 | 0 | 499 | 117 | 15 |
| 其他（含新增 Host、Web、远程守护进程） | 50 | 0 | 1,025 | 0 | 0 |
| 合计 | 2,829 | 122 | 23,239 | 1,064 | 1,391 |

比较基准 15,209 路径，OLUME 主线 16,208 路径，上游 27,052 路径，三树并集 28,645 路径。用 Git 的不识别重命名比较交叉核对，当前两端有 25,694 条对象差异，另有 122 条同样变化（含双方共同删除）。归档含所有 25,816 条发生变化的路径，列出范围、比较结果和每端相对原始源码的状态。状态 `=` 保持，`+` 新增，`-` 删除，`~` 修改。 [完整路径清单（TSV gzip）](mainline-v172-paths-2026-12-11.tsv.gz)

## 主线对照裁决

### 符合原则，继续保留

| 范围 | 源码证据与处理 |
| --- | --- |
| 品牌、应用身份 | `packages/maker-shared/src/{branding,brandIdentity}.ts` 集中显示名、`olume-next://`、`com.olume.next*`、`OLUMENext*` 用户资料目录。保留这组独立身份，沿用上游对身份的隔离设计。头像、办公背景、文案、图标、官网链接和独立更新入口用 OLUME 资产。上游版权及明确用于协议和旧资料兼容的内部标识须保留。 |
| 统计禁用 | `BRAND_ANALYTICS_ENABLED=false` 被 Desktop analytics store / renderer 及 mobile `mobileTapdb.ts` 消费。保持采集调用入口短路，保留上游 SDK 和回归，业务在线状态继续按原合同。 |
| 自有身份、模型、媒体和市场 | 保留国区与国际独立端点、服务端 New API 适配、稳定 owner 和现有会话。自有余额由 `/api/olume/balance` 读取。上游 DeepSeek 自带 Key 余额缓存改进适用于 BYOK 项，和 OLUME 官方通道余额分开组装。自建市场、技能市场、分享、BOT 后端按真实云合同接入。 [账户与通道](../olume/ACCOUNT-SERVICE.md) · [云适配源码](https://github.com/horacejett/olume-next/tree/codex/olume-cloud) |
| 用户数据升级与旧站并存 | `apps/desktop/src/main/legacy-olume-import` 是旧 OLUME 的格式、历史接续与定时任务迁移入口。上游的 Cindy 数据迁移与此来源不同。保留原历史资料、防止迁移任务自动执行，以及旧站与旧资料目录的隔离。 |
| 群邀请品牌修复 | 当前 `66bc3cc031` 复用 `buildDeepLink` 生成实际 OLUME URL，解决已经发给用户的邀请点开后报无效。若最新上游同一入口能按注入品牌直接端到端通过，可移除等效的额外本地接线。把 0.0.63 冷启、热启、预览、确认入群及撤销回归保留。 |
| 企微附件与语音 | `7332e3cbd5` 和 0.0.60 发行已有原图/文件、显式 PDF 投递与 H5 BOT 原声读取的自有路径。对照上游原协议逐项替代。核对原会话投递、任务路径归属和流结束帧，任何一项有缺口时只保留那一项补丁。 |
| 已独立官方插件 | 会议、知识库、连接器的业务按插件会话维护。主线负责通用权限、IPC、任务资源引用及市场选择。PR #4 与 v168→v172 的变更有 29 个桌面/共享路径交集，涉及安装收据、`GhostManager`、市场 API、Manifest 和 Forge。新旧宿主需要按真实能力选择插件包。 [插件交接](../olume/HANDOVER.md#2026-12-11-工作台主线与插件会话) |

### 已经采用的上游实现

| 子链 | 上游来源 → OLUME 核对 |
| --- | --- |
| 群聊已知会话的忙时领取 | v168 #16405 → `73ccabd0ca`，确有群 ID 路由及原有权限接线。v172 对漏通知的其他群补扫是另一条待补。 |
| 提问历史的原始 JSON 文本和富回答 | v168 #16391 → `bf939c7b70`，#16408 → `e7e91b7a67`。0.0.63 已包含提问历史补丁，富回答现行源码与实际包要分别核对。 |
| Antigravity | 已沿正式 ACP 支持本地安装、任务入口、会话接续，且将 v168 #16350 的工具目录与异步提问接入 `85069d9c44`。下一步保留同一引擎 ID、权限、旧会话数据，沿上游补齐后续异常恢复及 MCP 参数。 |
| IM 和远程设备小批次 | 原卡更新飞书终稿 `b71bd34538`、钉钉原生 Markdown `502799095e`、自建中继和握手已有分批移植。重新基线时按完整源码和原测试核对，将行为相同的回植折叠到上游树。 |

### 尚未达成代码级对标

以下为逐入口核实的差距。首批以数据完整性、故障恢复、现有产品入口及与插件宿主共享的链路为先。

| 优先级 | 上游能力与源码证据 | OLUME 差异与下一步 |
| --- | --- | --- |
| 首批 | 数据库迁移失败保留已提交写入 `793216db853e`，本机恢复等待回答 `9e78ed68a5a0` | 当前 `localDb/migrate.ts` 迁移失败后仍可能从先前快照覆盖整库，且 `interruptedResumeCandidates.ts` 缺等待回答判别。采用原始锁内再读、事务、故障注入及任务恢复测试。启动迁移进度 `53d02a96c8f3` 涉及新 Host 界面，另验。 [迁移修复](https://github.com/makecindy/cindy/commit/793216db853e) · [任务恢复](https://github.com/makecindy/cindy/commit/9e78ed68a5a0) |
| 首批 | 群漏通知兜底 `c9149d773c` #16514 与隐藏群恢复 `0b0f106564` | 当前 `chatServer.ts` 忙时仅扫收到的提示和当前工作所在群，群列表只有隐藏入口。上游 30 秒补扫依赖 `/executions/availability`，自有云有领取、缺该只读接口，须接两端并保留群任务授权。隐藏群恢复已有云端个人列表及 `hidden=false` 合同，可单独采用上游桌面入口。 [群补扫](https://github.com/makecindy/cindy/commit/c9149d773c) · [隐藏群恢复](https://github.com/makecindy/cindy/commit/0b0f106564) |
| 首批 | 插件市场并发账本 `86ae21ee7f`，客户端模式安装确认 `247da9117e`，Library 绑定锁 `dc37a2cbcf`，同插件数据槽锁 `15121a92dc3` | 主线缺对应完整链路。应采用上游事务与原测试，并在共享 `GhostManager`、安装收据、注册入口合入 OLUME 现有 owner、市场与安装授权。 |
| 首批 | 飞书任务的安全失败可见诊断 `6e980c3b4f`，ACP 字符串参数恢复 `d180e8c3ce`、重试原生会话 `cc4b8a0b16` | 现有飞书消息持久化和原卡更新行为均已核实，诊断接口缺失。已接 ACP 的任务流程需复用后续修正和原测试。 |
| 第二批 | 账号级记忆、仓库归并及访客写入确认 `4f8bf69fbf`，可编辑的跨设备回执 `9c23701a66` | 当前 BOT 记忆设置和本地能力覆盖部分用途。主线缺 `makerMemoryRemoteResource.ts`、`MemoryEntryInspectorDialog.tsx` 和相应的跨端协议。用上游存储、抽取、UI 和访客测试作底座，映射 OLUME 的 owner 和旧已有记忆数据。 |
| 第二批 | 跨端输入草稿与设备重连 `6a2397d965`、`1964c6929e`、`0fe9c15a65b` | 本地草稿和 H5 待发取消已各自可用，当前缺 `composerDraftSyncBridge.ts`、`useComposerDraftHost.ts` 和 `packages/device-link/src/composerDraft.ts`。直接以正式协议、读写代次、去重、输入法组字和断网重连回归补齐。 |
| 第二批 | 定时任务过期记录分批清理 `23a315f6ca`、远端已读断路 `cd7d3c6a0a`、调度把结果发送到群 `59e8e9baa5` | 旧 OLUME 的暂存任务迁移、当前定时任务执行和上游上述修复属于不同入口。适用上游补丁连原测试吸收，保留旧任务导入为暂停的约定。 |
| 第二批 | BOT 待处理、进行中与完成分组 `f12f580ba8`，远端目录排除在本机浏览器设置外 `5683206e2c` | 主线缺 `BotSidebarNestedTasks.tsx`，远端 cwd 仍写入本机 `lastWorkingDir`。按各自上游入口和测试导入。 |
| 第二批 | 插件导航 SVG `9438222d9c`、解析器依赖 `6b1abb4ede`、动画 `9ea4e63a29`、市场缩略图 `a6b1aa64be` / `a51ecfedf5` | 主线有部分基础市场分类。按完整图标、解析器及测试组合接入。更新时验证中文菜单、资源来源、SVG 安全清洗和深浅主题。 |
| 专项适配 | 统一 IM 主动外发 `19a2e29ec4`、独立跨端互动视图 `d7afa4c8ed` / `d8c48aeb5` / `d805377a3` / `92cf51256` | IM 缺 `imOutboundAdapters.ts` 和 `imOutboundMcpServer.ts`。复用工具协议与平台适配，保留独立主动通知仅推绑定用户和群内按原会话回复的规则。上游钉钉主动发送适配声明 `sendFile:false`，已有会话内 PDF 回传和企微原流结束帧需作为补差继续保留。互动视图需一起验代码包、授权、限速、远端和 H5，保持三个桌面插件的配置入口归属。 |
| 专项适配 | 大群话题模式与发帖权限 `c096c60547`，共享任务扩容 `001c828602` / `d586c7349c` | 当前有话题索引，缺模式和发帖准入合同。共享任务桌面解析上限 3，独立云已有实现限制 2 名活跃访客。先协商真实服务能力和旧端投影，保持单任务的授权范围。 |
| 架构组 | 官方 `apps/host`、`apps/web`、`apps/remote-daemon`，例如 Host 停止/关闭/丢弃 `a9087dd991`、项目内搜索 `e59531b7ba`、零 Electron 守护 `9d3eabee0c` | 当前缺这三个应用，既有无桌面模式路径仍在 `apps/cindy-headless`。新版 Host 已经承接任务、设备、插件安装、搜索与启动等行为。需要整链择版本导入，连同本地应用模式、已发布设备协议和自建服务边界验收。原生 Android 锁屏实时活动等按平台明确归属。H5 复用适用的 UI 和协议，Web 平台适配要保留。 |

### 应优先消除的重复实现

先做可验证的覆盖证明，再删除代码。当前能直接指认的是已引用正式上游的回植，以及其在原上游树上的重复补丁。重建时继续运行原有操作路径和本地回归，源码只保留相对最新上游的差异。

- 群聊忙时领取、提问历史原文、富回答、定向钉钉终稿与 ACP 工具目录有正式上游来源。以最新源文件和原测试为起点，将现有回植留下的 OLUME 权限、品牌、任务入口差异重新应用。
- 现存“余额”“旧会话切换”“插件宿主”有多个实现层。产品官方余额与上游 BYOK 缓存职责不同，旧 OLUME 历史接续与新引擎的普通会话切换也不同。按调用者、存量数据与最终回执比较，两者行为完全覆盖的代码才删除。
- 新版 Host 项目搜索、停止、任务状态写入与老桌面服务重叠。采用新 Host 的入口、执行路径和原测试。当地账号适配、公网固定端点及 Electron 主进程所需的宿主桥按实际调用差异保留。避免在两套链路继续堆同一业务补丁。

## 现有主线的移植路线

2026-12-11 维护者确认继续在 `codex/olume-foundation` 迭代，已累计验证的 OLUME 品牌、应用身份、自有端点及用户升级链继续作为产品基线。上游正式版是逐模块复用的源码参照。此前从上游全树建立候选的建议已由此次决定更新。

1. 先移植不依赖新 Host 或云端的完整修复。Antigravity 工具参数、远端项目目录与本机设置隔离、故障恢复等采用上游实现和对应行为测试，按当前公开入口接入。
2. 上游整组已经覆盖现有自研的模块，以其源文件和原测试为主体替换。若存在 OLUME 行为差异，沿现有的品牌身份、端点和用户数据边界补齐。安装身份、用户资料、深链、统计禁用及自有服务连接继续回归。
3. 依赖服务端的项目由云线按公开协议和可核实行为完成。比如群聊漏通知补扫需要自有云提供有权限边界的 `/executions/availability`，客户端按实际服务能力启用。发布状态与源码状态分别记录。

数据库迁移仍有一处明确的整合边界。开发主线有 `0130_plugin_engine_approval_key.sql`，上游同序位为 `0130_parallel_devos.sql`，已发 0.0.63 结束于 `0129_chemical_thor.sql`。先移植可独立验证的事务恢复保护，触及迁移历史时分别验证这两种 OLUME 输入，保留各自已应用记录。涉及共享宿主的 PR #4 需要验证现有安装收据、权限和市场包分流。

### 首项已移植

Antigravity `run_tool` 直接接入上游 v0.1.172 的 `d180e8c3ced3` 桌面实现。一次解析 JSON 对象，拒绝数组、标量、坏 JSON 和二次编码，原对象、缺省空参数和后端错误维持原路径。沿用当前 OLUME 主进程认证及收据接口，移植原 HTTP 回归并保留参数内容、并发、输入精确匹配及回执断言。上游同提交另外两处 Host 测试维护属于尚未采用的独立 Host。 [上游补丁](https://github.com/makecindy/cindy/commit/d180e8c3ced358eac0bf52eda7cbc9e16cac66fe)

定向通过 `codexHttpBridge.test.ts`、`antigravityToolCatalog.test.ts`、`piEnvironment.test.ts` 共 56 项。桌面 typecheck、品牌术语检查和 11 项开发文档合同检查通过。发布验证仍按实际桌面安装包记录。下一项已核实可沿现有入口移植的是远程任务的目录与本机浏览器默认设置隔离。 [上游设置补丁](https://github.com/makecindy/cindy/commit/5683206e2ce5cb19d2df2a1b6fd814f9a336faf0)

## 核验范围

本次使用固定 Git 树与 GitHub API 相互校验，运行对象和路径级对照，并逐入口核查表中的最高影响项。其余路径可在完整清单定位，仍需按实际功能验收。试算完整合并时部分克隆的远端对象回补未完成，未得出冲突总数，文中硬冲突来自逐路径核查。本轮审计为后续逐批移植提供源码证据，各次移植的构建、升级、真实桌面及部署按实际交付单独登记。
