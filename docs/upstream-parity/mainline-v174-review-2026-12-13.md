# OLUME 客户端增量对标复核 · v0.1.174

2026-12-13，北京时间。延续[上一轮决定与已移植项目](mainline-v172-audit-2026-12-11.md#现有主线的移植路线)。本次只有评估、隔离试验和文档，以下批次顺序为建议。没有变更业务代码、发布包、用户数据、生产服务或会话归属。

## 结论与调整

保留 `codex/olume-foundation`，已发桌面 0.0.63 是升级和用户行为的验收依据。正式上游用于确定可直接复用的实现。每轮先检查整版增删改，再按功能依赖引入原包、调用方和原测试。同类能力覆盖现有行为时去掉本地重复实现，有尚未覆盖的用户场景时只留必要的适配。继续清理过去缺口的同时独立处理新增差异。仅移植过少数补丁的版本不得记为全仓已对齐。

1. 首先把已发包相对主线的差异和品牌检查盲区纳入回归。数据库迁移先验证已应用历史与故障恢复。这些检查用于开发和发布验证，不新增用户使用限制。
2. 同时从文件浏览等边界清楚的包做完整接入，逐个核实调用方、依赖、构建和回退。可以独立移植的远程目录隔离与任务恢复仍可推进。独立 Host 无需成为所有桌面改动的前置。
3. 需要服务端的能力从客户端请求追到响应、重连、异常处理和旧版兼容。客户端线负责最终联验，云和插件沿已有专项分开交付。每项标明源码、合成测试、实际操作、上线四种状态，留存最后完整采用的上游提交及仍须保留的 OLUME 差异。

## 证据范围

| 对象 | 版本和用途 |
| --- | --- |
| 上游 | [正式版 v0.1.174](https://github.com/makecindy/cindy/releases/tag/v0.1.174) 于 12 月 11 日 13:03 北京时间发布，提交 `3e89db93f0de7f7400e54e945eeb07fbd4836e9a`。最新预发 [v0.1.178-beta](https://github.com/makecindy/cindy/releases/tag/v0.1.178-beta) 仅观察。 |
| OLUME | 开发主线 `e98770347fe0bb7f1913ec4f510313e5899ee104`，已发 0.0.63 的[发行源](https://github.com/horacejett/olume-next/tree/d38953e5835ce4f8b96d9786122093bed210be28)。两者与原始上游的关系沿用[来源台账](BASELINE.md)。 |
| 专项 | 自有云 `0a36d511be`，独立 H5 `5d8d3dc`，插件 [PR #4](https://github.com/horacejett/olume-next/pull/4) `78fbc6671a`。均为核对时的源码。 |

| 候选 | GitHub 仓库 | Stars | 许可 | 最近推送 UTC | 核验时间 UTC | 身份 |
| --- | --- | ---: | --- | --- | --- | --- |
| Cindy | [makecindy/cindy](https://github.com/makecindy/cindy) | 11,205 | Apache-2.0 | 2026-12-13 04:53:36 | 2026-12-13 04:54:26 | GitHub API 已确认 |

固定树的 [LICENSE](https://github.com/makecindy/cindy/blob/3e89db93f0de7f7400e54e945eeb07fbd4836e9a/LICENSE) 和 [NOTICE](https://github.com/makecindy/cindy/blob/3e89db93f0de7f7400e54e945eeb07fbd4836e9a/NOTICE) 与本地主线对象一致。保留来源、变更说明和必要声明，具体第三方组件另查。技术判断依据为源码及验证结果。

### 全树与最近增量

[逐路径清单，TSV gzip](mainline-v174-paths-2026-12-13.tsv.gz) 含 26,092 行数据。以原始来源 v0.1.115 `6e12261af3`、主线和 v0.1.174 三树比较，同列记录 v0.1.172 至 v0.1.174 及 0.0.63 至主线的变化。符号 `+` 新增、`-` 删除、`~` 修改、`=` 相同。省略三个比较中始终不变的路径。重命名按增删计算。使用 `git ls-tree -rz` 与 [GitHub 递归树](https://api.github.com/repos/makecindy/cindy/git/trees/5cfff083497e1ac3e1d1a7ec67bc0dc1f602d26e?recursive=1) 核对同路径 mode、类型和 SHA。上游树未截断，共 27,311 个叶条目。

| 范围 | 同源原样 | 双方同样变化，含共同删除 | 仅上游 | 仅 OLUME | 双方不同变化 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 全部 | 2,820 | 122 | 23,507 | 1,065 | 1,392 |
| 桌面 | 1,441 | 114 | 13,136 | 726 | 996 |
| 共享包 | 577 | 7 | 4,898 | 13 | 334 |

[两次正式版之间](https://github.com/makecindy/cindy/compare/v0.1.172...v0.1.174) 共 146 个提交，逐树核实 1,541 个路径变化，含新增 265、删除 6、修改 1,270。其间 196 个路径位于三方比较的双方不同变化范围。优先查这 196 个交集，同时查不同文件间的协议、编号和调用关系。全量 25,964 条路径差异含生成物、测试、资料和目录迁移，不能换算成功能缺口比例、合并冲突数或工期。

## 保留现有起点的三个条件

### 已发版本的行为可复验

0.0.63 与主线的共同提交为 `8c609a28a5`。相对共同提交，发行侧共改动 120 个路径，108 个在主线内容和模式完全相同，含群邀请、企微 PDF 和钉钉相关文件。直接比较两个分支头有 328 个路径不同，包含了主线新增工作。剩余 12 个发行侧路径逐一核对如下。

| 路径与数量 | 差异及处理 |
| --- | --- |
| 桌面 package.json（1） | 版本字段分别为 0.0.63 和 0.0.55。发行脚本另取显式版本。下一包核对更新清单、实包版本、源提交和从 0.0.63 升级的行为。 |
| device-link 的 remoteInvokeSendGuard.test.ts（1） | 主线缺发行侧的一行 `parseProviderSharePeer` 测试依赖。实际运行 8 过 3 失败。临时目录保持主线的 index.ts、linkRecovery.ts 及依赖不变，分别使用两版测试文件，重现 8/11 与 11/11。应恢复发行侧测试依赖。失败涉及开链、等上线、可靠重连三个阶段的测试，未证明实际串号。 |
| device-link/dispatch.ts（1） | 主线减少重发失败重复日志，保留授权复核与真实回执测试。 |
| maker-ipc/register.ts、preload.ts、MainLayout.tsx、五种语言 common.json（8） | 主线扩展了插件引擎任务、会话绑定、账号和导航。保留这些改动，分别回归普通会话和插件会话。 |
| 根 CHANGELOG.md（1） | 分支说明分开维护，统一交接串行汇总。 |

复验入口为桌面目录的 `vitest run src/main/device-link/__tests__/remoteInvokeSendGuard.test.ts`。本次未改工作树中的测试文件，原失败待处理。相同的源文件不能证明跨端行为仍完全相同。

### 保护品牌、端点与历史兼容

在临时 Git 仓库逐个放入 7 个模拟样例，用主线 `node scripts/brand-terminology-guard.mjs` 检查。桌面简体 common.json 的旧品牌被拒绝。硬编码 TSX 标题、工具运行提示、旧深链、旧站 URL、导出后缀、移动标题 6 个样例均通过。这是单项脚本覆盖范围试验，实际仓库另有端点、身份和显示测试。样例不代表线上存在 6 处残留。

建议先将上述样例加入相应的自动检查。区分许可声明、内部依赖标识、旧文件只读兼容与用户可见内容。新增链接、文件名、系统注册、通知、错误和运行状态均用 OLUME，实际安装包需检查图标、资源与网络请求。保留 TapDB 禁用。以 v0.1.174 的发起对话深链和双击插件或主题包为首个验证案例，核验生成、冷启动、热启动、安装确认与历史文件导入。当前桌面 `src/main/deepLink.ts` 尚未接入 ask 路由。

### 升级历史与迁移恢复

0.0.63 止于 `0129_chemical_thor`，开发主线已增加 `0130_plugin_engine_approval_key`，上游同号为 `0130_parallel_devos`。两项文件路径不同，单查双方同路径修改发现不了。主线 [migrationRunner.ts](../../apps/desktop/src/main/localDb/migrationRunner.ts) 按序号验证已应用身份和筛选 `seq > currentVersion`，直接覆盖可能触发身份不符或漏执行。保留已用身份，将确需引入的后续迁移按依赖分配新序号，保留来源对应关系。先验证[官方事务恢复修复](https://github.com/makecindy/cindy/commit/793216db853e)，用空库、模拟 0129 和已应用本地 0130 的库分别验证升级、失败恢复、已提交写入保留和重开。禁止让旧程序直接读不兼容的新库。

## 整包采用试验

按 `packages/` 的 41 个一级目录分组，13 个两端都有 package.json、存在上游变化且没有 OLUME 独有差异的包是首轮候选。其余 21 个目录有本地差异，另 7 个为新目录或原生工程。即使包内没有本地差异，外部调用、端点和构建仍需核验。

- 文件与项目有 `file-browser-core`、`remote-file-service`、`project-context`、`browser-control-runtime`。
- 模型与检索有 `model-compat`、`embedding-client`、`anthropic-responses-bridge`、`responses-anthropic-bridge`。
- 其他有 `github-client`、`gitlab-client`、`orca-workflow`、`slack-hook-protocol`、`design-tokens`。视觉常量仍需核对 OLUME 品牌。

试验复制正式上游 [file-browser-core](https://github.com/makecindy/cindy/tree/3e89db93f0de7f7400e54e945eeb07fbd4836e9a/packages/file-browser-core) 全部 19 个文件到临时目录，用现有锁定依赖执行 `tsc --noEmit` 及 `vitest run`，类型检查与 68 项原测试通过。用临时 Vitest 别名指向该包，核对实际加载路径，桌面 `deviceOp`、`watcher`、`html-preview` 三个测试文件共 74 项通过。临时 tsconfig 继承主线配置并将该包路径指向同一副本，运行桌面与 remote-file-service 的 `tsc --noEmit --allowImportingTsExtensions --listFiles`，两者通过，文件清单均命中临时副本。

该试验支持把文件浏览列为首个整包候选。正式引入还需验收远程文件服务构建、实际文件操作、权限与版本配合。新增导出如 `writeFileBytes` 需在真实调用方接通才算提供功能，其他 12 包尚未做相同试验。

## 分工按实际依赖决定

| 入口 | 复核结果和责任 |
| --- | --- |
| 桌面与独立 Host | [上游桌面](https://github.com/makecindy/cindy/blob/3e89db93f0de7f7400e54e945eeb07fbd4836e9a/apps/desktop/src/main/hostDelegationEnv.ts) 默认 embedded，配置后才启用 client。[独立 Host](https://github.com/makecindy/cindy/blob/3e89db93f0de7f7400e54e945eeb07fbd4836e9a/apps/host/src/main.ts) 仍依赖桌面实现。修正上一轮将三个目录合并为一项架构缺口的判断。[apps/web](https://github.com/makecindy/cindy/tree/3e89db93f0de7f7400e54e945eeb07fbd4836e9a/apps/web) 只有两个脚本。独立 Host、远程守护与 Agent-Net 按各自所需能力和平台打包验证，整套 H5 仍在独立移动仓验收。 |
| 共享模型短时离线 | [上游发送检查修正](https://github.com/makecindy/cindy/commit/0a7add0aa79e5d42241300e284de2f7ccc1f2bc1) 修改桌面来源状态判断及测试。主线核对 useVendorAuthGate、已有队列与授权撤销。不能据此承诺所有离线 BOT 消息均有云端队列。 |
| 手机与桌面草稿 | H5 已验收清空后重新聚焦。[上游修复](https://github.com/makecindy/cindy/commit/5401ceb686513985b66790b92b412851ed0f08b8) 还处理跨端迟到回执。当前缺对应的四个 composer-draft 设备通道。客户端线负责桌面、H5、设备转发和断网重连回归，避免在登录服务另存草稿。 |
| 群消息编辑并重跑 | [上游编辑实现](https://github.com/makecindy/cindy/commit/6df22135a4de0de46c840547aea14979afb56ff6) 依赖消息 PATCH 及 operationId、expectedRevision。自有云尚缺对应消息编辑合同。云线先补权限、重复请求、版本冲突及旧端兼容，主线验证任务重跑与回显。漏通知补扫所需的 availability 接口仍单列。 |
| 插件与宿主 | 插件草稿 PR #4 在核验时涉及 209 个文件，含 80 个桌面 src 路径。相对共同提交 `583f074948`，与主线共同修改的路径仅根 CHANGELOG，临时三方文本合并复现一处冲突。尚需按能力拆出宿主部分验证旧包与市场分流。插件业务独立交付，宿主、共享文档和集成验收由主线串行处理。 |

沿用[已有云、插件会话及源码根](../olume/HANDOVER.md#2026-12-11-工作台主线与插件会话)。云线按公开客户端协议实现未公开的后端，公开的中继与协议优先直接采用。会话分工与是否正在执行分别记录。本次没有启动专项或访问生产。

文档验收通过 `pnpm check:dev-docs` 11 项。解压清单并复核路径唯一性、分组计数和两组增量数。
