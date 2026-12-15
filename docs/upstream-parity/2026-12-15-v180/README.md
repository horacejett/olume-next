# OLUME 桌面上游复核 · 2026-12-15

**结论**　钉钉崩溃修复已经在 0.0.64 中。此前只摘取了上游连接恢复改动的一部分，漏掉其他渠道和配套测试。反查还复现了数据库迁移失败可能覆盖新消息、过期写请求出队、群里误派任务等独立问题。本轮修复均在开发主线，已交付的 DMG 未变。整体对齐基线维持原记录。

后续进展见[第二批上游对照与跨项目联验](wave-2.md)。本页数字固定在第一轮对应的 Git 提交。

## 取证范围

| 对象 | 固定点 | 用途 |
|---|---|---|
| [公开上游](https://github.com/makecindy/cindy) | [v0.1.180](https://github.com/makecindy/cindy/releases/tag/v0.1.180) · [21acff9a35e6](https://github.com/makecindy/cindy/tree/21acff9a35e687a93d02b7a228807e8199fbf7a2) | 正式发布于北京时间 12 月 14 日 10:09。15 日 17:36 再查仍为最新正式版 |
| 追溯起点及上次复核 | v0.1.115 · `6e12261af3`，v0.1.174 · `3e89db93f0` | [31 个正式发布点](stable-refs.tsv)，含落在支线的正式版，按版本逐对取快照 |
| OLUME 实际发行树 | `codex/desktop-dingtalk-064` · `9d35f070a2` | [0.0.64 公证与手动交付记录](../../olume/iterations/dingtalk-reconnect-2026-12-15.md)，本次比源码，未重签或重装 |
| 开发主线 | `codex/olume-foundation` · 原 `fd4657b00c` | 与发行源码有 332 个路径不同。版本字段仍为开发值 0.0.55，不能按数字判断已发内容 |
| 独立 H5 | `OLume-mobile` · `5d8d3dc7` | 检查实际构建覆盖和生成树。仅隔离试验，无发布 |

北京时间 17:17 查 GitHub 仓库快照为 11,236 stars。`LICENSE` 与 `NOTICE` 对象分别为 `d645695673349e3947e8e5ae42332d0ac3164cd7`、`8a0a725caa23a95d89f25fdd6475d847c12501f3`，主线保留相同文件。[许可证](https://github.com/makecindy/cindy/blob/21acff9a35e687a93d02b7a228807e8199fbf7a2/LICENSE)为 Apache-2.0。另见 v0.1.182-beta 与查询时的 main `aecdd5ced978`，均未混入正式版统计。

### 清单能证明什么

- 起点至末版有 18,276 个可达提交差集。沿第一父链取得 6,333 次合入，按合并后实际变更回放，逐项校验旧对象、权限和变更结果。与末版 Git 树核对后，再与 GitHub Trees API 逐项核对 28,935 个路径、模式及对象 ID。完整历史内容下载中断后改用提交和树对象，具体补丁另取原文，未宣称逐行阅读全库。
- [最近两版的公开差异](https://github.com/makecindy/cindy/compare/v0.1.174...v0.1.180)按 GitHub Compare API 8 页核对，786 个提交 ID 与本地集合一致。按标题归类，414 fix、174 feat、60 perf、57 refactor、49 test、15 docs、15 chore、2 ci。净变化 5,927 个路径，桌面 3,444、移动 794、Host 694，其余含共享包、工具等。
- 查询范围中全部路径并集包含短暂添加又删除的文件。[#16487](https://github.com/makecindy/cindy/pull/16487) 一次清理注释就触及 17,224 个路径，12,005 个路径最后一次改动来自这次提交。同路径、对象相等可以证明该文件相同，无法证明调用方启用。路径不同也可能来自改名、成套重构、平台差异或本地适配。**不能把文件相等率或测试通过率换算为产品完成度。**

## 现场风险与开发主线处理结果

以下为开发分支代码与本地验证。数据库只使用临时合成库。旧用户是否实际碰到过丢消息，现有证据无法确认。除钉钉外，未在其他 IM 复现同一条 WebSocket 心跳崩溃。

| 优先级与上游来源 | 旧行为及证据 | 本次接线和保留边界 |
|---|---|---|
| 数据安全 · [#17360](https://github.com/makecindy/cindy/commit/793216db853e1b03755c393eaf5d49ca173c2f54) | `localDb/index.ts → migrate.ts → migrationRunner.ts`。另一连接在备份后写入第二条消息，随后迁移失败。WAL 和 DELETE 模式旧实现都从两条变回一条 | 备份后取得写锁，重验版本与待执行文件，一次事务执行迁移、历史和标签。失败回滚本次事务并保留快照，关闭跳过优化。两种模式均保留两条，另测 0129→本地 0130 失败与重试。保留原有租约与 SQL，0176 只在测试目录 |
| 数据一致性 · [#18878](https://github.com/makecindy/cindy/commit/fd64f8f24e7d44132f1cefa3f4ccc6abc4959a79) | `WorkerThreadTransport` 单并发堵塞后，前项回执和前项超时两种时序都能把已过期的 exec 发给 Worker。此证据止于发送 | 出队时再次核对剩余预算，保留休眠后计时逻辑。未引入该分支没有的 preSend 接口。补齐旧测试数据的 agent_device_id |
| IM 恢复 · [#7291](https://github.com/makecindy/cindy/commit/9c5771d22f9b0ca2524c2beaa45f424cc854ba5c) 及[后续分类修复](https://github.com/makecindy/cindy/commit/9ecd3eac77f7fbe3b1cf4cc5c6a24962e2c3d77f) | #7291 涉及 63 个路径。回放选定 33 项，修前飞书 10、Discord 4、Telegram 3、企微 1 项失败，钉钉 5 项均过。个人微信另测延迟断线后空轮询成功仍显示重连 | 详见下表。仅恢复相关部分，自动模型和跨宿主移交仍待接入 |
| 群任务 · [#17846](https://github.com/makecindy/cindy/commit/718c240b3ef8bb1936884cf8925cc07b388ce3b6) | 桌面 `maker-ipc/chatServer.ts` 的模拟派发实际调用 A 和 B，6 条原例中 4 条失败 | 引用 A 且明确 @B 只派 B。普通群无点名可回复引用作者，话题群不隐式派给根作者。复用现有群快照校验。365 项通过。旧群实现、H5 及真实跨账号未据此验收 |
| 远程读取 · [#18736](https://github.com/makecindy/cindy/commit/52ea19d51a4e355f837fee1d8acbf29313a60524) | 4 个刷新和 8 个文件操作占满队列后，会话与消息读被挤压，原调度测试两项失败 | `DeviceLinkClient.invoke` 传通道类型，受压时为交互读留出容量。用真实调度器和模拟 WebSocket 验证文件拥塞下的会话、消息、发送帧。只接控制端调度，未移植完整 Agent-Net 停顿恢复 |
| 远程文件 · [#18318](https://github.com/makecindy/cindy/commit/4822630875486ab5e88d9fa1a6736056ffd9d7bb) | SSH 分片反复扫描整行 | 复用 `remote-file-service/src/codec.ts` 及原测试，分片有界合并，未连接真实 SSH 主机 |
| 长消息 · [#18488](https://github.com/makecindy/cindy/commit/620141101ab6a2e3beb7f0fbaf34986537e98565) | 二分切分遇到空白或首个代理对无法推进，共享算法与钉钉发送三项失败。原钉钉可能转纯文本 | 复用切分补丁，验证 Markdown 各段拼接与原文相同。调用方是钉钉 `commitFinal`。飞书当前另走 `fitCardToLimit`，仍需单独处理超长结果 |
| 语音 · [#18720](https://github.com/makecindy/cindy/commit/1a6380e320c9c0094772cd4d591fbe1f05ead842) | 数字和时间的波浪号会被格式清理吞掉，3 条回归失败 | 复用到当前 `SpeechTextBuffer` 和 `VoiceReplyTracker`，覆盖一次和流式朗读的输入。未调用真实语音供应商 |

### IM 实际恢复入口

| 通道 | 处理 | 还需验证 |
|---|---|---|
| 钉钉 | 保留已发 0.0.64 的 SDK 重建和停用清理。本次再跑真实 SDK 本地回环，3 次回执、2 条唯一消息、停用后无连接 | 真实弱网收发，双宿主 ACK 归属 |
| 飞书 | `wsClient.ts` 捕获异步启动失败，识别短暂故障，重试群 open_id。IPC 保留失败原因，设置页重连防止旧结果覆盖最新状态 | 自动表情、进度卡、多卡和附件的组合 |
| Discord | 启动与断线退避，4004、4013、4014 终止保护。设置→hook→preload→主进程重连，无需重输凭据 | [凭据原子保存](https://github.com/makecindy/cindy/commit/f56ae92b277f25dca237973e07f4545d4217eb36)仍需适配本地 SecretStore |
| Telegram | 启动与轮询处理临时故障和 429，错误凭据终止 | getWebhookInfo 预检及已有 webhook 的处理 |
| 企业微信 | 认证成功后清除过期的认证失败原因 | PDF、收图和流式收尾不属于这条回归 |
| 个人微信 | `WechatIM` 增加初始化完成后才断线的用例，恢复轮询即使无新消息也恢复连接状态 | 实际手机网络切换和长期空轮询 |

两个设置组件另有隔离 DOM 点击检查，IPC 用模拟实现。修复换号测试缺失的读取依赖后 `remoteInvokeSendGuard` 11 项通过，原失败来自测试桩，不能据此推断曾有真实串号。

## 从源文件反查补丁

对最近 414 条标题为 fix 的合入，检查上游修改前那一版源码是否仍原样存在于开发基线，且末版已不再是该内容。命中 11 条，以下全部列出。这是高精度筛选，识别不了改名、改过注释、独立 H5 构建或已经接入一部分逻辑的情况。同一条补丁多个文件中只要有一个命中就会入选，入口必须再查。

| PR | 代码追踪与处理 |
|---|---|
| [#18678](https://github.com/makecindy/cindy/pull/18678) | 已引入 `project-context` 查询、CLI 测试及工作区测试配置。`./`、多个点段和 Windows 分隔符的相对路径现在能命中项目知识，原测试修前失败、修后通过 |
| [#18805](https://github.com/makecindy/cindy/pull/18805) | 接入 `filterFiles` 和审查跳转 `fileTree` 及原测。旧入口 `FileBrowserBody.tsx` 已直接调用筛选函数，未移植不存在的 DirectoryContents 视图。回查后续 [#18862](https://github.com/makecindy/cindy/pull/18862) 又复现目录挤掉同名文件，补齐先排序后取 200 项，合计 25 项通过 |
| [#18663](https://github.com/makecindy/cindy/pull/18663) | 本仓独立评测工具的 `plan --output --scheduled` 曾在临时目录把同名的 5 字节文件覆盖为 522 字节。引入 CLI 与 eval-cli 校验，真实临时打包后两入口均拒绝缺失的输出路径。未发现桌面调用此命令 |
| [#18685](https://github.com/makecindy/cindy/pull/18685) | 同一评测工具，已引入已知组编号、缺编号及含冒号 ID 的配对统计修复与原测试。本次连同后续补丁共 41 项通过 |
| [#18101](https://github.com/makecindy/cindy/pull/18101) | 工作区撤销。现有 `turn-change-set/store.ts` 有目录及 OwnerScope 校验。仍缺 workspaceHistoryWriteCore、turnChangeApplyCore、sessionRewindCommitCore、Worker 发出前检查和 Host 锚点协议。与租约及并发撤销测试成组处理 |
| [#16723](https://github.com/makecindy/cindy/pull/16723) | macOS 浏览器 Dock。当前 `htmlPdfRenderer.ts` 使用隐藏窗口。需对照离屏截图、shell、MCP 和浏览器 runtime 后再迁，不以单个文件判定整个问题相同 |
| [#18243](https://github.com/makecindy/cindy/pull/18243) | Windows 文件句柄。`feishu/outbound.ts` 仍在用 PowerShell。上游动态加载 koffi，缺失时也会回退。需验证原生绑定、Windows ARM64 打包、WorktreeManager 与 IM 发送 |
| [#18851](https://github.com/makecindy/cindy/pull/18851) | `RolePillDropdown.tsx` 直接呈现角色名。需配套团队模板、追加和归档功能，单换 workerLabel 转导不闭合 |
| [#18812](https://github.com/makecindy/cindy/pull/18812) | 私聊话题新窗口。依赖新 useSessionBinding 和独立窗口恢复流程，还需验证从群和私聊开启、返回、关闭及重开 |
| [#17825](https://github.com/makecindy/cindy/pull/17825) | 手机显示实际电脑名。桌面仓移动快照缺 useResolvedDeviceName 和新版会话头部，需在独立 H5 生成树复核远程设备名，未判为线上复现 |
| [#18537](https://github.com/makecindy/cindy/pull/18537) | Duo 键盘避让。移动快照缺 keyboardOverlap。H5 还要检验 Safari 视觉视口、分屏和键盘状态，原生测试不能覆盖这些路径 |

**二次回放**　第一次修复后，再次比对命中 [#18748](https://github.com/makecindy/cindy/pull/18748)。顺查同一组文件余下的 [#18824](https://github.com/makecindy/cindy/pull/18824)、[#18860](https://github.com/makecindy/cindy/pull/18860)、[#18861](https://github.com/makecindy/cindy/pull/18861)，原回归出现 5 项失败。四份补丁与测试已原样引入，覆盖 UTF-8 BOM、能力清单缺参、生成配置时误把选项当文件、任务编号重复和缺失。全部为独立评测工具范围。

## 正式版十组变化的验收边界

| 范围 | 本轮结果与下一次入口 |
|---|---|
| BOT 头像与删除 | [#17365](https://github.com/makecindy/cindy/pull/17365) 的 26 套视觉资产与既定办公风格冲突，保留 OLUME 头像，另评估状态驱动。[#18026](https://github.com/makecindy/cindy/pull/18026) 的免手输本地已实现，`BotDeleteDialog` 固定保留任务与工作目录。可选清理、离线云删除及重连一致性仍需桌面和自有云共同验收 |
| 智能路由和模型 | [#18577](https://github.com/makecindy/cindy/pull/18577) 的 provider-account-usage 与订阅投影不完整。匹配账户用量、路由和隐藏信息时保持 OLUME 登录与独立官方通道。#7291 自动模型隔离回放 13 项有 10 项失败，含结构断言。先做实时可用列表、权限过滤、空目录、重置及显式路由优先，未判定存在真实越权 |
| Orca 协作 | [#18572](https://github.com/makecindy/cindy/pull/18572)、[#18779](https://github.com/makecindy/cindy/pull/18779)、[#18831](https://github.com/makecindy/cindy/pull/18831) 的追加、归档、后台空闲回收仍需成员状态、权限和 Host 一起接，缺 WorkerTeamView、workerArchive、idle-release 等同路径实现 |
| 语音 | #18720 已接。#18690 涉及上游词表，当前 `RealtimeAsrWebSocketProvider` 此处只送语言，没发现相同词表触发条件。远程通话分段音质未验 |
| 移动端 | 独立 H5 脚本固定 `999f7b8b415b` 后应用 product、pilot 覆盖再导出 Web。正式版移动端性能、发热、键盘、媒体和长回复都需按这个构建入口验。两组确切失败见下文 |
| 远程设备 | #18318 已接，#18736 部分接入。远端列表合并、Agent-Net 直连与中继、远控多屏输入、共享任务取消和 [#17829](https://github.com/makecindy/cindy/pull/17829) 退避尚未完成 |
| 插件与计费 | [#18936](https://github.com/makecindy/cindy/pull/18936) 的 BYOK 思考强度涉及 `acpHostCore`、`byokModelRelay`、插件模型代理及选择器，当前路径不全。视频计费、订阅限额须核对自有服务合同，未切流 |
| 对话和长回复 | [#18795](https://github.com/makecindy/cindy/pull/18795) 涉及 `sessionMessageText` 的 trim 与工作区复制入口。需区分复制、展示和检索，保留图片路径和品牌处理，另验手动展开与跟随滚动 |
| 飞书与群通知 | 连接恢复已接。[#18669](https://github.com/makecindy/cindy/pull/18669) 涉及 48 个文件，缺 FeishuReplySettings 及 Host 传输等。关进度卡仍能收结果、引用通知、附件收尾需成组接入，不能用卡片切分的单测替代 |
| 桌面稳定性 | 本次优先覆盖数据库安全、断线恢复、群点名和文件操作。启动、长会话和升级链仍有高优先项 |

### 必须继续追的调用链

1. **启动与存储**　[#17961](https://github.com/makecindy/cindy/pull/17961) 中 `bootstrap-electron.ts` 在单实例锁之前启动诊断，退出分支仍可能注册 ready。应用上游 singleInstanceStartupGate 时保留协议唤起和隔离启动。并查 [#17348](https://github.com/makecindy/cindy/pull/17348) 中 `ipc/sessions.ts → interruptedResumeCandidates` 未区分待答、已答和撤回卡片。数据库瘦身 [#18440](https://github.com/makecindy/cindy/pull/18440) 需要先核对 displaced 暂存、恢复和取消的前置版本。本地 0130 是插件授权键，上游 0130 是 parallel_devos，禁止按序号覆盖。两条历史分别做升级和重试。
2. **大文件**　[#18551](https://github.com/makecindy/cindy/pull/18551) 的 `claudeTranscriptAnchors`、`usageIndexer`、`usageAnalyzer`、`fork-jsonl-repair`、`jsonl-tool-id-normalize` 仍有整文件处理。整组复用流式读取与跨块、坏行、超长行和取消测试。未制造 OOM，也没有把历史云服务故障归因到这些桌面路径。
3. **IM 和宿主**　[#18844](https://github.com/makecindy/cindy/pull/18844) 和 [#18934](https://github.com/makecindy/cindy/pull/18934) 涉及独占、退出证明和 ACK 代次，不能只看 dispose。另核对 [#18158](https://github.com/makecindy/cindy/pull/18158) 引擎热更新。当前 `updateService` 仍经 relaunch 更新，需保留自有渠道。#17983 macOS 窗口接续、#18083 Windows 管道和回滚均待发行演练。
4. **BOT 归属**　#18005、#18007、#18071 要联审。`botRemoteSessionAccess`、`remoteBotSessionBoundary` 还需区分活动列表、历史可见、插件观察与迁回刷新。屏蔽全部历史会让用户失去查阅能力。
5. **H5 两组已复现**　[#18951](https://github.com/makecindy/cindy/commit/f96266595feb24936f75c443e0e6f22f5c266bad) 的重连快照测试在生成树 27 项中 3 项失败，隔离替换模块后通过。实际 `DeviceLinkContext → rehydrateDeviceLinkPeer` 仍须传入 hasTopic。[#15312](https://github.com/makecindy/cindy/pull/15312) 私聊话题队列 17 项中 6 项失败，隔离替换后通过。含合法话题误拒和提前拒绝，不能解读成六次越权。桌面 `readRemoteBotProfile` 未公布 dmThreadsSupported，list/ensure 限本地调用。必须一并核验 BOT 归属、话题标识持久化、发件箱恢复和远程授权。独立 H5 未改，未真机验证。

## 本轮验证与复验

| 套件 | 本地主线通过数 | 范围 |
|---|---:|---|
| IM | 896 | 包内全量，含真实通道入口的模拟传输 |
| Device Link | 1,138 | 包内全量，含并发与跨设备调用 |
| 远程文件服务 | 18 | 包内全量 |
| 桌面专项 | 696 | 32 个文件 649 项，另有内置技能 47 项 |
| 项目知识与评测命令 | 42 | 前者 CLI 1 项，后者 41 项 |
| 工作区及回放脚本 | 108 | 覆盖真实 Git 合并、修改权限、短暂文件和未带入测试 |
| **合计** | **2,898** | 同批重复运行只计一次，未加上隔离副本和 H5 试验 |

- 桌面 `pnpm --filter desktop typecheck`、评测和项目知识 typecheck、三个共享包的 `tsc --noEmit` 均通过。本次未做所有工作区的全量测试。`check:dev-docs`、`check:endpoints`、`check:brand-terminology` 通过，另验 TapDB 禁用及改动中的文字。单一品牌检查脚本的既有覆盖缺口仍在。
- 工作区检查首次有 1 项失败，原因是旧名技能升级测试跳过全部 Windows。已按现有生产逻辑给 Windows 使用 junction，去掉整平台跳过，当前 macOS 复跑通过。未在 Windows 实机运行。
- 比较同一批改动的 TypeScript 文件，桌面 ESLint 修前、修后均报 22 个相同旧问题，分布在微信测试、WorkerThreadTransport、chatServer 及其测试。未新增该类错误，仍不能称桌面 lint 全绿。Device Link 没有单包 lint 配置，借用共享层规则作增量复核。隔离试验中一次 4 GiB 内存上限的临时 TypeScript Program 未完成，以项目正式类型检查结果为准。
- 真实 SDK 回环可用 `node --import tsx scripts/dingtalk-reconnect-smoke.mjs` 复验。没有真实账号、外部消息、用户库、供应商请求、正式服务切换、新安装包或自动更新。实际终端验收仍需模拟网络切换、切号停用、双客户端引用派单、升级中断和长消息送达。

## 可复跑的 Git 清单

[首批修复 321a8e9782](https://github.com/horacejett/olume-next/commit/321a8e9782d4342df8fcc6b59308fd78f9318880) 和[评测复核 e06f77dad3](https://github.com/horacejett/olume-next/commit/e06f77dad3d73a1c20d1bbaf940be4dc339a576c)是本轮代码提交。本清单固定后者，后附报告和表格不会被计为又一次产品变更。复扫剩余七项同路径旧源码信号为 #17825、#18101、#16723、#18243、#18537、#18812、#18851。仍有跨文件、重构和端侧差异需要按上文追踪。

| 清单 | 用法 |
|---|---|
| [汇总](summary.json)、[正式发布快照](versions.tsv) | 查看全部 SHA、每版净变化和三个目标树的同版路径数 |
| [最近 786 个提交](recent.tsv) | 按 PR、标题、范围和测试数筛选。筛选“类型 = fix”及“原主线为补丁前源码 > 0”可复算 11 条，改用“仍为补丁前源码 > 0”可复算 7 条 |
| [全量变更](patches.tsv.gz) | 解压为 TSV，每次合入一行，含 6,333 条记录。末列 JSON 是全部变更类型与路径，改名以删除和新增表示。当次匹配按合入后的文件状态计算，末版匹配对比 v0.1.180，同时缺失的已删除文件也会匹配。测试数按路径识别测试文件，执行结果以上文为准 |
| [逐路径比较](paths.tsv.gz) | 解压后有 31,522 条记录，可按变更频率、末次合入、原主线与发行包差异、本轮变更筛选。历史同版指第一父链回放中出现过相同对象和模式，未见同路径不排除功能在其他路径实现 |

比对 `apps/cindy-headless/src` 中此次修改的五个文件，四个与正式版完全相同，`cli.ts` 唯一剩余区别是 `persistent` 推理档位。需合并审阅 [#18152](https://github.com/makecindy/cindy/pull/18152) 的 119 个路径和 [#18564](https://github.com/makecindy/cindy/pull/18564) 的订阅能力判断，不单独开放参数。SSH 解码器及测试、项目知识查询源文件均与末版对象一致。

在 OLUME 主仓运行下列命令。`UPSTREAM` 指向已获取完整提交和树对象的上游 Git 仓库，支持裸仓。使用 Node 22、Git 2.54，输出到新建临时目录。脚本只读 Git 对象，无需切换分支、凭据或运行应用。

```sh
dir=docs/upstream-parity/2026-12-15-v180
out=$(mktemp -d)
node --test scripts/__tests__/audit-upstream-patches.test.mjs
node scripts/audit-upstream-patches.mjs "$UPSTREAM" "$dir/stable-refs.tsv" \
  fd4657b00c13d3036bed71464bb6346013746a7a \
  9d35f070a25ea7f3f408b469e82a5ef79d48bd59 \
  e06f77dad3d73a1c20d1bbaf940be4dc339a576c "$out"
for f in summary.json versions.tsv recent.tsv patches.tsv.gz paths.tsv.gz
do
  cmp "$dir/$f" "$out/$f" || exit 1
done
```

下次把新正式版与核实后的提交加入新的发布点清单，保留未解决记录。先复查可能造成退出、数据损坏、越权和静默漏发的问题，再按各端入口更新验收状态。
