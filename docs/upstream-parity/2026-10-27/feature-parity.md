# 新旧 OLUME 大功能源码盘点与实施计划

> 归档说明（2026-10-27）：本文保留该专项原始调研内容。下文“本轮”“未提交”“Git 忽略路径”等表述描述原调研批次；此副本现已纳入正式文档。调研结论不代表功能已实现或服务已部署，后续进展与决定统一更新到[项目状态与接续](../../olume/PROJECT-STATE.md)。
> 原稿：`.codex-audit/next-phase/feature-parity.md`；SHA-256：`988790541134ff09efd6e92830e91b2601dcd16d7d1f375fcf87b7b2064ff0d2`。

核验日期：2026-10-27（Asia/Shanghai）。本轮交付是源码审计和实施方案，**没有实现任何缺失功能**。只写本文件；没有修改产品代码、正式文档、依赖、分支或用户数据，没有提交、推送、重启 preview、调用付费模型或连接真实 IM。

## 1. 基线、范围与结论口径

| 对象 | 锁定来源 | 本轮用途 |
|---|---|---|
| 旧 OLume，简称 O | `/Users/horacejett/Documents/OLume开发`，commit `26227bf615c7ec290e6e65731e0e91adb3d358db` | 只读行为、实现、测试及来源参照；AGENTS 仅作线索 |
| 新 OLUME，简称 N | `/Users/horacejett/Documents/OLume-next`，`codex/olume-foundation`，起始 commit `4de7313059da358fc27962916b9a7b247635b968`（0.0.6） | 主体架构及目标产品 |
| 本轮收尾时的新仓 | `390e92f0c793091780f4475128237a8fd1e0653d`（0.0.7） | 另一会话提交 TapDB 长期禁用及专项计划；21 个文件变更未触及本报告抽查的 27 个功能文件 |
| 新仓上游 Cindy | `makecindy/cindy`，tag `v0.1.115` → commit `6e12261af3121a1fc8f56a23481f3b99bb32787c` | Apache-2.0；保留原 NOTICE。运行现有测试并校验抽样源码与上游字节一致 |

下文 `O/`、`N/` 表示上述绝对仓库根；同一行花括号表示并列文件。新仓所有命令显式指定 N 为工作目录。保留 pnpm、SQLite、原状态管理、媒体仓和多引擎运行时，不机械引入旧仓 Bun/Jotai/JSON 存储要求。

证据强度分开记录：**已有等价**表示观察到可达实现链；**部分具备**表示底层或部分行为存在；**缺失**表示检索真实入口、实现、schema 与资源后未找到对应产品链。三者均不自动代表真实服务或安装包已验收。

复用状态只用于已经存在的实现：`direct-port` 为锁定来源的直接保留，`adapted-port` 为已实现的边界适配，`intentional-divergence` 为已有且有明确依据的分歧。所有本报告提出的新工作仍为 `not-started`，有具体前置条件的为 `blocked`；“计划适配”不算已经完成移植。

主要结论：

- **完整会议听记缺失。** 新仓具备听写采集、ASR、说话人过滤、媒体存储等基础；没有旧版会议的档案、可靠录音、导入队列、时间戳/多人说话人逐字稿、会后总结及恢复闭环。
- Agent、多 Bot、定时任务、技能、本地文件和 IM 基础链已经成熟，保留新架构。需要补的是明确行为差异，不能以旧代码体量或同名页面推断重写必要性。
- 新仓伙伴待办不等于旧版日历工作清单；项目上下文 knowledge 不等于 Bisheng/GBrain 知识库管理；BotWorkbench 不等于行业规则检查工作台。
- 钉钉通用文件发送当前直接失败；企业微信机器人通道存在，但旧版官方 CLI 的扫码办公能力没有同构实现。这两项要分别验收。
- 首版建议优先会议闭环与确定要交付的 IM 文件能力。独立 Chat、完整日历、知识库图谱和专业工作台后置，除非维护者确认它们是首发核心场景。

## 2. 来源、许可证与可复用边界

已使用 `github-repo-fact-check` 核验仓库身份及许可证。2026-10-27 的未认证 GitHub API 对 `horacejett/OLume` 返回 `not_found`，因此旧仓远端可见性/元数据未证实，不能推断仓库不存在；旧仓本地 commit 已锁定。Stars 不作为成熟度或复用依据。

| 模块 | 来源证据 | 复用结论与当前状态 |
|---|---|---|
| 新仓原有通用能力 | Cindy `6e12261af3121a1fc8f56a23481f3b99bb32787c`；N/LICENSE、NOTICE；第 8 节抽样 27 文件相同 | 抽样文件为 `direct-port`。未抽样的整模块不据此宣称完全无差异；继续保留新仓架构 |
| 旧会议 | Meetily `0281737d87d26352fb0adc78c8c0975f691b23d1`；O/docs/upstream-parity/meeting/meetily-0281737d/{baseline,mapping,decisions,providers,verification}.md | 源码记录为 MIT。旧会议含 OLume 自有编排，不是整套 Meetily 直接移植；候选为边界适配，当前 `not-started`。保留 Zackriya 版权和具体来源 |
| 旧工作清单及部分调度窗口规则 | Proma `f2ddb623191bee246a1c74c2f2d0e4ed64877c4c`（该基线无 tag）；O/THIRD-PARTY-NOTICES.md；O/docs/upstream-parity/worklist/proma-f2ddb623/{baseline,mapping}.md | AGPL-3.0-only 范围包含 UI、模型、持久化、EventKit、工具及相关测试/适配。直接带入当前 Apache 分发方案的决策为 `blocked`；不能仅换变量名或重写 UI 后称独立实现 |
| 旧受管浏览器 | Proma `9415c521d00024f067122cde8be7e89d5f055379`；O/THIRD-PARTY-NOTICES.md | 部分策略与控制器为 AGPL 衍生。新仓已有浏览器实现，建议不移植；保留现有 Cindy 来源链 |
| 旧 AI 伙伴 | Cindy v0.1.104 `ebf092dc3fb9dfa3ad25b10258979c0bcd396634`；O/apps/electron/src/main/lib/bots/upstream/SOURCE.md 与 bot-companions 对标文档 | Apache-2.0，部分提示机制另有 Hermes MIT 说明；旧实现自己登记为缩减适配且曾留缺口。新仓基线更高，不用旧缩减版覆盖新运行时 |
| 旧知识库适配器 | O/apps/electron/src/main/lib/knowledge/adapters/{bisheng-rest,gbrain-mcp}.ts 注释引用 Bisheng `main` / GBrain `master` | API 来源有记录但无不可变 commit，协议对照与源码复制边界未闭合。直接复制前须锁版本、核对逐文件来源和许可证；当前 `blocked`，不武断认定协议调用本身受同一代码许可约束 |
| 旧创作工作台 | O/apps/electron/src/renderer/lib/creative-studio.ts 及相关界面；含公开产品行为参照 | 未形成完整不可变上游源码/许可映射；不声称可直接复制。可先整理用户行为规格，候选插件/技能设计 `not-started` |
| 旧专业工作台、钉钉文件、企业微信 CLI 接入胶水 | 旧根 LICENSE 为 Apache-2.0；按相应文件历史继续核对 | 可作为本地实现候选，仍须检查引入历史、第三方模块/SDK 和版权；没有给整个旧仓一揽子复用许可 |

本轮打开的不可变一手来源：[Meetily MIT LICENSE](https://raw.githubusercontent.com/Zackriya-Solutions/meetily/0281737d87d26352fb0adc78c8c0975f691b23d1/LICENSE.md)、[Meetily audioFormats.ts](https://raw.githubusercontent.com/Zackriya-Solutions/meetily/0281737d87d26352fb0adc78c8c0975f691b23d1/frontend/src/constants/audioFormats.ts)、[Proma AGPL LICENSE](https://raw.githubusercontent.com/proma-ai/Proma/f2ddb623191bee246a1c74c2f2d0e4ed64877c4c/LICENSE)。根 Apache 文件不能覆盖模块级第三方义务。后续若决定避开 AGPL 代码，应从经确认的行为规格形成可审计的独立实现，不把改写现有衍生源码当作许可消除手段。

## 3. 会议：完整调用链与逐项差异

### 3.1 已追踪的入口与生命周期

旧仓：`renderer/components/app-shell/LeftSidebar.tsx` 插件菜单 → `components/tabs/MainArea.tsx` 的 MeetingView → `atoms/meeting-atoms.ts`；`renderer/App.tsx` 全局 MeetingRuntimeProvider 保持跨页面录音 → `preload/index.ts` → `main/ipc.ts` 注册 → `main/lib/meeting/meeting-ipc.ts` → meeting-service → recording / import / final-transcription / summary / store。类型正本是 `apps/electron/src/types/meeting.ts`。前述 renderer/main/preload 路径均相对 O/apps/electron/src。

新仓：`renderer/voice-input/useVoiceInput.ts` / captureSession / WebMicAudioEngine / pcm16k-worklet → `preload/preload.ts` voiceInput → `main/voice-input/index.ts` → VoiceInputController / ASR provider / SpeakerGate / VoiceInputDataStore。路径相对 N/apps/desktop/src，Controller 与 Gate 位于 N/packages/voice-input-core/src。`renderer/router.tsx`、main schema、资源目录未发现完整会议入口；现有 Bot 语音对话亦不是会议档案服务。

| ID / 旧版行为 | 旧源码与测试 | 新版证据及差距 | 后续采用方式 / 状态 |
|---|---|---|---|
| M01 会议入口、历史、详情、跨页面胶囊 | MeetingView / FocusView / HistoryView / DetailView / Capsule / RuntimeProvider；meeting-atoms | router 无会议路由，听写 history 只有文本与时间；没有会议 ID、音频、逐字稿、总结关联 | 新增官方功能入口并复用原有状态机制；`not-started`，产品承载形式待定 |
| M02 麦克风开始、暂停、继续、结束 | RuntimeProvider：getUserMedia、ScriptProcessor、16k PCM、串行写入；meeting-recording.ts / .test.ts | WebMicAudioEngine 已有 AudioWorklet、设备释放和取消基础；听写模式的停录语义不等于长时会议 | 复用采集底层，适配独立会议生命周期；不要连带采用听写的系统静音/主人声纹过滤；`not-started` |
| M03 可靠录音落盘与损坏 WAV 修复 | meeting-recording.ts 写 WAV、回压与头修复；meeting-service.reconcileInterruptedMeetings | VoiceInputSessionRecorder 是 PCM/WS 调试记录，`isVoiceInputRecordingEnabled()` 在 app.isPackaged 时固定 false；错误日志不能替代可靠归档 | 临时录音/恢复台账 → 新媒体 ingest；先定义持久引用、崩溃修复、磁盘失败语义；`not-started` |
| M04 文件选择、格式/真实时长校验、复制 | meeting-ipc + meeting-audio-import.ts / .test.ts；一次性选择 token、1 小时 TTL、music-metadata | 听写 ASR 有文件函数，没有会议导入服务、任务归属或进度/取消闭环 | 复用 native chooser 与媒体摄取；移植经核对的输入/取消行为测试，依新仓规范适配；`not-started` |
| M05 导入取消与失败重试 | meeting-service：`.part` → rename；AbortController；取消删除新建副本，失败保留；不改源文件 | 无对应会议作业。现有 ASR 函数不能提供全部导入状态 | 采用可持久恢复、owner 隔离的作业记录；明确取消结果未知时的归档策略；`not-started` |
| M06 文件转写 | meeting-final-transcription.ts / .test.ts → olume-asr-service.ts 或 doubao-file-transcription-service.ts | LiteLlmTranscriptionProvider 的 transcribeLiteLlmAudioFile 返回 Promise<string>，只取 text；输入缓冲拼接，不宜直接承诺大文件 | 新增结构化 batch ASR 合同；复用配置/秘密存储/出站网络，适配供应商返回；`not-started`，托管服务 `blocked` |
| M07 多人说话人 | segments speakerId/speakerName/confidence；meeting-transcription-capabilities.ts / .test.ts；Doubao wire 测试 | SpeakerGate 用于“只听主人”，会过滤他人；并非多人 diarization | 按模型能力启用说话人；不支持则明确无分离；不要用声纹过滤代替；`not-started` |
| M08 时间戳逐字稿与跳转 | MeetingTranscriptList / MeetingAudioPlayer；renderer/lib/meeting-transcript.ts / .test.ts | AsrEvent 的 at、可选 audioEndMs 不构成 start/end/speaker 档案；没有会议播放器联动 | 增加 segment provenance（供应商真实时间/估算/无时间）；复用受控媒体 Range 播放；`not-started` |
| M09 总结、决定、行动项、模板 | meeting-summary.ts / .test.ts；现有 channel/model + streamChatViaAiSdk；JSON 解析与降级 | 有通用 Maker/model 能力，没有会议摘要产物及独立处理状态 | 通过新模型能力生成有版本的结构化总结；失败可单独重试，不抹除逐字稿；`not-started` |
| M10 本地保存、删除、播放定位 | meeting-store.ts / .test.ts：meeting.json + index.json；meeting-settings.ts v2；local-file 播放 | SQLite / 插件 Library、cindy-media/ingest.ts、ledger 和 cindyMediaProtocol 已有 | 保留新持久化机制；不移植第二套 meeting.json 索引和私有永久音频协议；`not-started` |
| M11 重启恢复 | meeting-service 对中断 recording/paused/processing 修复文件并标记可重试；store 基础测试 | 听写 Controller 有断线/过期运行保护；没有持久会议处理状态恢复 | 录音、转写、总结分别恢复；不宣称“恢复录音会话”或自动重发云任务；`not-started` |
| M12 UI 错误、可见性及权限 | Provider 全局挂载；写入失败/ASR失败 toast；powerSaveBlocker；mac 音频权限声明 | 现有 mic 权限桥与 forge NSMicrophoneUsageDescription；插件沙箱权限处理一律拒绝 | 插件方案需要通用 host capture 能力和协议审查，不能直接在 iframe getUserMedia；承载决策 `blocked` |

旧版可复用行为也有边界，不把已有问题设成新版验收目标：

- 旧导入允许 2 GB 只是入口上限，Doubao flash 路径还限制 100 MB；未见通用转码或超长音频分段上传。Meetily 原始格式集与旧 OLume 支持集也不同，不能把原始扩展名表当实际可用性承诺。
- 供应商只返回纯文本时，旧版按总时长估算分段时间；所读档案/UI 未见明确区分真实与估算的来源字段。新版应显式标注，避免误导精准定位。
- 完成/重新转写没有与导入同等的用户 AbortSignal 链。重转写失败保留旧逐字稿；首次完成失败则走另一状态路径，需分别验收。
- 重启恢复是保留音频、修复状态、允许重试，不是自动恢复录音。摘要处理中断是否可恢复需单独补测；旧 reconcile 主要检查整体 meeting status。
- meeting.json 与 index.json 各自原子替换，不是跨文件事务；坏索引的降级不等于自动重建。新版应走现有 SQLite/Library 一致性机制。
- 旧版也没有完整的系统音频混录、实时逐字稿、离线模型、拖拽导入、无阻塞后台导入体验。不能把这些当作必须追齐的既有完成项。

### 3.2 最小可交付范围与服务依赖

建议首版至少提供：录音/暂停/继续/结束、文件导入、可靠本地音频、历史和详情、会后转写、能力明确的说话人/时间戳、播放跳转、结构化总结、失败保留与独立重试、删除及复制文本。实时转写、系统混音、离线 ASR、跨设备同步、自动派发行动项和 Word 模板导出后置。

| 依赖 | 当前情况 | 首版处理 |
|---|---|---|
| 本地采集及保存 | 已有 mic/worklet 和媒体设施；缺会议持久流程 | 即使无网络/无模型凭据也能完成录音和保存；转写显示待配置 |
| Batch ASR | 旧版有两类适配，新版现有文件函数仅全文；config 默认 voice 服务地址为空 | 建议先支持一个明确提供真实时间戳、可选 diarization 的 BYOK 协议，provider 限制在上传前校验 |
| OLUME 托管 ASR | account-service 的 infer 白名单只有 chat/completions、responses、messages、embeddings | 当前不含 `/audio/transcriptions`；账户登录成功不代表可转写。若托管首发，服务专项另补上传/轮询/取消/限额/计费合同 |
| 总结模型 | 新仓有模型选择/引擎能力；OLUME 账户服务尚未部署 | BYOK 可独立作为接入路线；复用模型调用与秘密存储，不把 SDK/session 编排照搬旧仓 |
| 音频与档案 | cindy-media blob + ledger + refs + recycler；插件 Library 或主库可承载结构 | 录音暂存恢复与最终 ingest 分阶段；必须登记耐久引用，删除与 GC 一致；普通副本不能脱离账本长期保存 |
| 插件承载 | 产品规则倾向垂直流程进入技能/插件；当前沙箱拒绝麦克风权限 | 推荐评估“官方会议插件 + 通用宿主采集/作业桥”；涉及插件基座须按仓库白名单审查。若选原生会议页，先明确产品规则例外 |
| 发布与平台 | 现有 mic 权限文案面向 voice input；不同平台/owner/进程生命周期需补验收 | macOS 实机录音另获授权后集中验证；Windows/Linux 静态/CI 与真机结果分栏，不提前宣称通过 |

后续数据迁移专项必须等待会议档案、音频引用、时间来源、状态机合同固定；可以先保留旧原始档案，不能因“文件已导入”就宣称旧会议功能可用。

## 4. 其他大功能：行为、源码和边界

### F01 Agent 与 Chat：Agent 已有等价主链，独立 Chat 部分具备

- **旧链**：O/apps/electron/src/renderer/components/chat/{ChatView,ChatInput,ChatMessages,ParallelChatMessages}.tsx → atoms/chat-atoms.ts → preload/index.ts / main/ipc.ts 的 CHAT handlers → main/lib/chat-service.ts → Provider/AI SDK → conversation-manager.ts 的 JSONL。Agent 另走 agent-atoms、全局 IPC listener、agent-service/orchestrator、SDK/session 管理。
- **新链**：N/apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx → createSession/sendMessage → preload/preload.ts → main/maker-ipc/register.ts → maker-host → N/packages/maker-core/src/{maker,session}.ts 及 Claude/Codex/Pi 引擎 → localDb sessions/messages 与原生 transcript 恢复。取消、权限问答及后台任务仍走原运行时。
- **判断**：无工作目录的 dialogue 能满足一般问答，但仍是 Maker Agent；右侧 SideChat 也是侧边 Agent 任务。旧独立 Provider Chat、并排多模型、上下文分割不能据此判为全等价。保留新主链；独立 Chat/并排模式 `not-started`，需先确认首发需求，避免再建第二套聊天存储。相关 session close、async-user-questions、tool-loop、stall 测试存在，本轮未执行，原生续跑亦未实测。

### F02 多 Bot：本地核心链已有等价，云端可用性另计

- **旧链**：O renderer/components/bots + bot-atoms → bots:request → main/lib/bots/{controller,lifecycle-service,content-service,task-result,store}.ts → 每 Bot 本地档案/工作区/记忆/委派回执。旧对标审计保留了精简移植缺口。
- **新链**：N router 的 bots/roster/group/direct/history → BotRosterView / botStore → localDb/ipc/bots.ts 与 maker-ipc/{botLifecycleService,botCanonicalSessionRegistry,botWorkspaceRuntime,botMemoryService,botRuntimeRestore}.ts → Maker、SQLite bot_*、档案/记忆文件、委派及群聊。restore 按 owner/epoch 控制过期结果，具备分阶段恢复和重试。
- **判断**：保留新实现，不把旧简化 Bot 全量迁入。BotRuntimeRestore 本轮 5 测试通过；非全部 Bot 测试或真实恢复。云伙伴、跨机控制还依赖未部署服务，不能标成在线完成。旧档案导入归数据迁移专项，导入不能自动启动 Bot 或恢复外发。

### F03 定时任务：基本调度已有等价，旧规则部分不等价

- **旧链**：O AutomationsListView/Form + automation atoms → AUTOMATION IPC → automation-manager（JSON v4）/scheduler/runtime/retry-policy → Agent。包含每日会话、70% 上下文轮换、执行窗口、工作日、忙时跳过、失败退避及自动暂停。
- **新链**：N renderer/features/scheduler/SchedulerPage.tsx → schedulesStore → preload maker.schedule → main/maker-ipc/schedule.ts → scheduler-host/{storage,index,runner}.ts → packages/maker-scheduler 的 cron/scheduler → Maker；SQLite 保存 schedule/run。已有 cron/timezone、间隔、持久会话、启动恢复、取消/暂停/删除、排队与并发槽释放、停滞释放。
- **判断**：原调度器及恢复基础保留；197 项测试通过。旧 daily sessionMode、70% 切换、窗口/weekday interval、特定退避时间未证明等价，须逐规则定义差异；不能把普通 interval/cron 当无损替代。旧窗口相关代码含 Proma 来源，直接移植 `blocked`。导入暂存为暂停是迁移方案，不等于调度行为已补齐。

### F04 工作清单：部分具备，旧日历产品缺失

- **旧链**：O PlanningView/CalendarWorkspace/PlanningGroupManager + planning atoms → PLANNING IPC → planning-manager → SQLite、revision 冲突检查 → planning-reminder-scheduler / planning-native-sync-coordinator / EventKit 与 outbox；不是旧 AGENTS 所概括的全 JSON 存储。
- **新链**：N renderer/features/bots/botGlanceTodos.ts → maker-ipc 的 Bot Todo 访问 → botTodoStore.ts → 带版本的 todos.v1.json、锁、revision、prepare/settle 幂等；伙伴页提供概要、点击交给聊天、删除/撤销。Todo 16 项测试通过。
- **判断**：有伙伴待办能力；未发现同构通用日历/月周视图、分组管理和 EventKit 同步。优先复用伙伴待办，不用名字接近的 BotWorkbench 冒充 Planning。完整工作清单建议后置为独立插件；复制旧代码先解决 AGPL，当前 `blocked`。

### F05 技能和 MCP：本地基础已有等价，作用域/协议需逐项处理

- **旧链**：O AgentSkillsView/设置 → preload/IPC → agent-workspace-manager → 按工作区 skills、mcp.json；config-paths 对默认技能按 semver 升级。
- **新链**：N /skillhub → useSkillhub → preload → main/skillhub/registerIpc → scanner/importLocalSkill/installService/registry；具备项目/全局/引擎作用域、暂存替换、回滚和取消。设置 McpServersSection/McpServerDialog → maker IPC → maker-host/custom-mcp-store → custom-mcp-provider → 原生引擎；SQLite + safeStorage 存储配置/秘密。
- **判断**：保留本地技能安装/MCP 管理。自定义 MCP GUI 当前面向 HTTP/SSE；custom-mcp-provider 对 Codex/Pi 的 SSE 返回 null，不能承诺三引擎都能用。旧 stdio/env/workspace scope 不能直接导入为可启用项；原生 harness 与受管 MCP 是否覆盖用户的具体 stdio 需求需另查。云 skillhub/插件市场默认服务端点空，离线导入与在线商店分开验收。相关 importLocalSkill/custom-mcp 测试本轮未跑。

### F06 知识库：通用上下文部分具备，旧知识库管理产品缺失

- **旧链**：O KnowledgeView、来源表单、树/文档/搜索/图谱/导入 → knowledge atoms → KNOWLEDGE IPC → main/lib/knowledge/knowledge-service → source-store/cache → Bisheng REST / GBrain MCP。具备缓存、凭据解析、来源启停、错误及客户端清理；Bisheng 与 GBrain 的能力并不完全相同。
- **新链与缺口**：N/packages/project-context/src/knowledge.ts 组织项目知识/上下文；Bot memory、普通技能/MCP可提供查询原语；没有发现 Bisheng/GBrain 来源管理、文档导入、图谱产品闭环。接入远程 MCP 不等于完整知识库 UI 已对齐。
- **采用方式**：建议按来源做官方插件，先查询/文档，再写入/导入/图谱。旧 adapter 的不可变来源尚未固定，直接复制 `blocked`。旧 source-store 在 safeStorage 不可用时的明文降级不可直接带入新秘密存储规范。认证、服务版本、权限、分页、缓存失效均需合成合同测试及另行授权的测试环境验证。

### F07 创作工作台：生成基础部分具备，场景流程缺失

- **旧链**：O CreativeStudioPopover / creative-studio atoms → renderer/lib/creative-studio.ts 的工作流提示与 dispatcher → ensureAgentSession、附件与 sendAgentMessage → 既有图像/视频能力；主图、A+、自由创作、反推、视频和历史是应用层场景，并非另一套模型后端。
- **新链**：N 已有 Maker、技能/插件、cindy-brain 的 imageChannelRegistry/byokImageChannel/customImageChannel/customMediaConnection 以及媒体仓；没有发现完整的旧电商预设工作流。
- **采用方式**：优先技能模板 + 可选官方插件，保留现有生成/媒体调用链，`not-started`。账户服务当前也未代理图片/视频接口，托管生成不可据普通 Chat 网关可用推定。预设产品参照的来源/许可和真实生成服务另核，不承诺一次补完全部场景。

### F08 专业工作台：缺失行业规则流程

- **旧链**：O WorkbenchView/SceneEditor/检查与改进审核 + workbench-atoms → workbench:request → main/lib/workbench/{ipc,service,model,documents,composition,validation,store,export}.ts → 发布规则快照、证据定位、复核、改进建议、JSON 本地档案及 DOCX/XLSX 导出；执行含 AbortController 协调。
- **新链与缺口**：N/apps/desktop/src/shared/botWorkbench.ts 及对应 Bot UI 表达伙伴职责/待办状态；通用 reviewer 表达代码/任务成果复核。这些都不等于旧行业规则发布、检查取证、复核签认及报告流程。
- **采用方式**：建议官方业务插件 + 技能 + Library，独立于 Bot 身份模型；先锁定一个行业场景再迁测试。`not-started`；规则版本不可变、来源证据和人工复核不应简化成一段 prompt。直接采用旧文件前补来源核验；业务规则正确性也需领域维护者验收。

### F09 飞书、钉钉、企业微信：消息主链已有，办公扩展与富输出有缺口

- **旧链**：O Settings 对应配置 → preload/IPC → feishu-bridge / dingtalk-bridge / wecom-bridge-manager → 各桥接的连接、访问规则、会话绑定、Agent 调用、文件回传及本地配置。企业微信另有 wecom-cli-binary/runtime：每 Bot 扫码授权、CLI/MCP、平台二进制与打包。
- **新共用链**：N Settings 的 ImBotSection/FeishuBotSection/DingTalkBotSection/WecomBotSection → preload → main/im/index.ts + host/ownerScopedImSecrets → packages/lizi-im 的各 channel → im/shared/{orchestrator,sessionRepo,turnRunner,messageHandler,cardActionHandler,slashCommands} → Maker。个人与 Bot 实例按 identity/owner 分离；任务与绑定持久化，连接恢复、交互最终决定和停止走共用流程。
- **飞书**：有 WS、文本/卡片/媒体及 Agent 桥接；不能由 bot 通道推定旧飞书 CLI/用户 OAuth/全部办公工具都已包含。具体办公 skill/API 清单未逐一闭合，保留未验证项。
- **钉钉**：Stream 文本/图片链存在；`N/packages/lizi-im/src/dingtalk/index.ts` 的 sendFile 忽略参数并返回 `{ok:false, reason:"SEND_FAIL"}`，sendInteractiveCard 也显式不支持。旧 `O/apps/electron/src/main/lib/dingtalk-bridge.ts` 的 uploadOutputFile/sendOutputFile + dingtalk-file-delivery.ts 已处理上传、单聊/群聊文件模板。文件回传为明确缺口，`not-started`；18 项现有测试通过不能说明缺失方法可用。
- **企业微信**：官方机器人长连接、流式回复/回退与媒体已有新实现。新仓未发现同构 @wecom/cli 扫码办公接入；该能力 `not-started`，依赖独立授权作用域、CLI 版本/许可与平台包验证。不要为了办公 CLI 重写现有机器人通道。
- **验收边界**：本轮没有连接三个真实平台。白名单/远程权限细节、全部附件格式、平台限流与重连、跨账号切换、真实文件回执需未来各自验收。账号服务上线不能代替平台机器人配置。

### F10 文件、浏览器和导出：本地基础已有，格式/引擎范围部分等价

- **旧链**：O FileBrowser → preload/IPC → 本地文件/工作区服务；附件与 document-parser；受管浏览器单独工具链；专业工作台提供 DOCX/XLSX。
- **新链**：N 右侧 FileBrowserBody → preload FILE_BROWSER → main/file-browser/index.ts / dir-export → packages/file-browser-core；支持目录扫描、上传/导出取消、预览/媒体协议。浏览器使用现有 webview、mcp-integrations/browser-managed-config 与 packages/browser-control-runtime，保留其原有授权边界。
- **会话导出**：N SessionShareExportDialog → maker IPC → main/session-share/sessionShareExport.ts → 白名单 DB/消息/原生 transcript/媒体打包为 `.xdtshare`，有大小限制、临时文件原子发布、缺媒体提示与导入对应链。它不是旧 `.olume-backup` 格式；运行中最后一轮可能尚未完整，不能宣传为所有外部状态的完整备份。
- **HTML/业务文档**：maker-ipc/register.ts 的 exportHtml 依赖 `sessionHtmlExport` capability，当前注释标明 Pi 支持、CC/Codex 不支持；不可承诺全引擎 HTML 导出。通用文件能力也不等于专业报告 DOCX/XLSX 已实现。相关导出测试/真实 Office 渲染本轮未运行；保留格式级验收缺口。

## 5. 保留差异与回退方案

以下是建议的设计取舍，尚未批准或实现为新的 `intentional-divergence`；不能用建议替代现状登记。

| 差异 | 原因及影响 | 回退/兼容方式 |
|---|---|---|
| 新仓继续原状态管理、SQLite/Library | 保留成熟恢复与 owner 隔离；旧组件不能直接依赖 Jotai/JSON 管理器 | 在模块边界转换 DTO，旧仓及旧数据保持独立，不双写 |
| 会议采用新媒体仓 | 避免孤儿音频、重复回收和自建协议 | 录音暂存只承担恢复；最终摄取失败保留可对账暂存，成功后凭账本清理 |
| 首版 BYOK、托管服务后接 | 当前没有可用 OLUME ASR 服务；离线录音可先交付 | provider 合同隔离传输，服务补齐后新增适配，不改变历史 segment/音频 ID |
| 时间戳明确真实/估算 | 旧纯文本兜底时间不能用于精确证据定位 | 保留纯文本；估算模式标注，允许重转写而不覆盖历史成功版本 |
| 旧完整 Planning/独立 Chat 后置 | 新待办和 Agent 已满足部分场景，避免第二套运行时；Planning 许可尚未决定 | 保留旧应用使用；迁移为只读档案需另行明确，不能悄悄丢规则 |
| 保留新浏览器、Bot、scheduler | 新实现更完整且来源已锁，旧模块不能无证据覆盖 | 只针对明确缺口做独立适配，可按模块禁用新增入口，不替换核心引擎 |
| 行业工作流进入插件/技能 | 遵循当前产品边界，减少通用客户端耦合 | 不更改现有插件批准/安装合同；若宿主能力不足，先扩通用能力，暂缓该插件 |

任何新增路径都不得恢复 TapDB 初始化、绑定用户、活跃事件或上报。旧配置中“已同意统计”、新服务部署、插件安装和模型授权均不能绕过固定禁用。

## 6. 首版范围与可独立推进批次

建议 P0：会议完整最小闭环、其必需的本地/服务合同、明确支持平台的验收；若首版承诺“钉钉办公交付”，钉钉文件回传也列 P0。已有 Agent/Bot/调度/技能基础做定向回归，不另建替代实现。工作清单、知识库、创作和专业工作台列 P1/P2，按目标用户的实际场景调整。

估算单位为熟悉当前代码的一名工程师净人日，包含定向测试与评审修改，不含服务部署、维护者决策、平台凭据/设备等待、签名发布及付费模型实测。本表不是承诺排期；本轮所有批次均未启动。

| 批次 | 可审查交付 | 前置依赖 | 粗略工作量 | 验收出口 |
|---|---|---|---|---|
| A 会议合同 | Meeting/segment/job 状态、时间来源、存储归属、provider 能力/限制、取消/恢复行为及来源清单 | 可先独立起草；承载与服务决策用于冻结合同 | 1–2 人日 | 每条 M01–M12 对应数据/行为/测试；不侵入现有听写 |
| B 可靠采集与音频归档 | 通用采集桥、录音暂停/排空、暂存修复、ingest/ref、导入与删除 | A；若修改插件基座需白名单审查 | 4–6 人日 | 权限拒绝/磁盘满/崩溃/切 owner 测试；无凭据仍能保存 |
| C Batch ASR 与恢复 | 结构化结果、能力检测、上传限制、可取消作业、失败与重启恢复 | A；选定 BYOK 协议，测试 mock 可先做 | 3–5 人日 | 时间戳/说话人真实性；取消晚回包不覆盖；大文件不无限缓冲 |
| D 会议 UI 与总结 | 历史/详情/胶囊、播放/跳转、状态反馈、结构化总结独立重试、复制 | A 的合同后可开发假数据 UI，集成依 B/C | 3–5 人日 | 用户入口闭环，页面切换不中断；Light/Dark；摘要失败不毁逐字稿 |
| E 集成/平台验收 | 合成 E2E、迁移/媒体引用回放、macOS 集中实机、Win/Linux 静态与 CI、打包资源 | B–D；实机须维护者授权 | 3–5 人日 | 第 7 节 BDD 逐项有结果，平台未实测明确列出 |
| F 钉钉文件回传 | 上传 + 单聊/群聊 sendFile、真实成功/失败回执 | 平台 API/旧文件来源核验；可与 A–D 独立推进 | 2–4 人日 | 文件类型/大小/过期会话/上传失败/重试，避免重复外发 |
| G 企业微信 CLI 办公 | per Bot 授权隔离、扫码、进程/工具注入、平台包验证 | 版本和来源核验；授权产品设计 | 3–6 人日 | 多 Bot 不串权；取消/登出清理；各目标架构二进制可定位 |
| H 知识库第一来源 | 来源配置、检索/文档、凭据/缓存、错误；再扩第二来源 | 固定服务版本/来源许可；可独立起草只读合同 | 5–8 人日/首个来源 | 认证失效、分页、空数据、服务错误、换 owner/凭据均有行为测试；写入与图谱另估 |
| I 创作最小场景 | 一套经确认的技能 + 输入/产物历史 | 来源审核、已有生成 provider；可先设计模板 | 3–5 人日 | 附件与产物持久、取消可见、失败不伪造成功；不含全套电商流程 |
| J 独立工作清单 | 日历/分组/提醒基本功能 | AGPL 处理方案和产品优先级决定 | 7–12 人日；EventKit 另 3–5 | 时区/DST、并发 revision、提醒恢复、系统拒绝授权；非一比一整模块工期 |
| K 专业工作台首场景 | 规则快照、取证、复核、报告、人工改进闭环 | 业务规格、来源审核、插件/文档导出边界 | 10–20 人日 | 不可变规则版本、证据可追溯、取消重试、DOCX/XLSX 渲染检查及领域验收 |

会议 A–E 合计约 **14–23 人日**。可并行的候选是 C 的 provider/mock、D 的假数据界面、F 的钉钉适配；并行不等于省去集成验收。承载插件需要的新协议范围若超出预期，应先做 A 的设计评审再重估。会议与服务专项接口以 batch ASR 合同对接；与迁移专项以档案 schema/媒体 ref/状态导入合同对接。旧数据批量导入不包含在上述会议工期。

未来实施完成批次后再按新仓约定更新 CHANGELOG、源码映射、受影响 patch 和 DCO commit/push。本轮没有取得实施结论，不以先提交占位代码代替方案审查。

## 7. 行为驱动验收合同（待实现后执行）

| Given / When | Then：可观察结果 |
|---|---|
| 无 ASR 凭据/离线，用户开始并结束会议 | 本地音频和会议记录可读，转写为待配置；不丢录音、不循环重试联网 |
| 麦克风拒绝/设备移除；权限请求中取消 | 不创建虚假的成功录音；设备/流被释放，可恢复重试，无悬挂作业 |
| 录音中暂停、页面切换、继续、停止 | 暂停片段不进入音频；时长、时间戳一致；停止等待写入排空后完成；重复停止幂等 |
| 录音写入时磁盘满/权限变化/进程中断 | 保留可恢复数据，明确失败点；重启修复暂存容器，不生成成功但不可播放的记录 |
| 导入文件被删除/修改、伪扩展名、symlink/越界路径 | 不越权读取；校验真实格式与大小/时长；源字节和 mtime 不被修改；拒绝原因可读 |
| 大文件超过 provider 限制、错误 MIME、未知时长 | 上传前可判定的限制先拒绝；未知情况明确处理；内存开销受控，不整文件多次复制承诺 2 GB |
| 导入/转写取消后服务晚返回，或同一按钮重复点击 | 过期结果不覆盖新作业；不重复创建/计费提交；取消含义及远端是否已受理可见 |
| 转写超时/429/服务错误/重启时仍 processing | 原音频与已成功逐字稿保留；作业转为可解释的待重试/中断状态；无无限后台重发 |
| 供应商只返回 text，或不支持 diarization | 不伪造真实时间/说话人；估算明确标注；说话人能力开关与实际 provider 一致 |
| 实际 segment 有多人、重叠、空文本、越界时间 | UI 展示一致；跳转约束在音频范围；不把 “只听主人” Gate 接入多人录音 |
| 总结模型返回坏 JSON/超时，用户重试总结 | 逐字稿与音频不变；摘要有独立状态/版本；行动项引用有来源，不无依据判定完成 |
| 转写或媒体摄取中切 owner/登出，再返回原 owner | 新 owner 看不到旧作业内容或秘密；晚回包受 epoch 限制；恢复在原归属下可对账 |
| 删除会议、重复删除、媒体被其他记录引用 | 记录/ref 一致，共享 blob 不被误删；摄取/DB 写入失败可补偿；回收可测试 |
| 同一音频版本重转写、来源文件导入两次 | 音频去重和会议身份规则明确；历史成功版本可追踪；没有隐式覆盖 |
| 新插件/宿主能力升级 | 旧已安装/批准插件无需重装或重新确认即可继续；没有扩大通用沙箱麦克风权限 |
| 钉钉单聊/群聊发文件，上传成功但发送失败 | 失败回执真实、可重试且避免重复消息；不退化为把服务器路径当下载链接 |
| 复杂旧调度规则、DST、启动恢复、取消与重试 | 明确同/异语义，不能把 unsupported 静默改写；导入为暂停时重启零执行 |
| 新模型/平台配置、旧统计同意被导入、服务恢复 | TapDB mock 调用数仍为零，任何新增路径不得触达真实采集 |

UI 使用同尺寸、可重复的历史/录音/导入/错误/播放验收，包含 Light/Dark 和长文本。真实桌面与安装包操作需按现有规则另获授权；不以本轮 mock 测试代替。跨平台必须检查路径/Unicode、临时目录、权限、Shell、进程取消、音频 native 依赖、图标/资源与打包分支；Windows/Linux 没有真机时仅记录静态/CI结果。

## 8. 本轮实际验证与可复现命令

### 8.1 执行边界

使用现成依赖，未安装包。新仓采用缓存内的 Node `v22.22.3` 与 pnpm `10.33.2`，绕开全局版本差异；旧仓仅在 O 中用 Bun `1.3.14` 运行旧测试。检查过所选测试使用 mock、内存状态或系统临时目录，没有借测试读取真实 ~/.olume 配置或调用付费/IM 服务。

| 验证 | 文件数 / 通过测试数 | 范围与不能证明的事情 |
|---|---|---|
| 旧会议 recording/import/final-transcription/summary/capabilities/Doubao wire/store/transcript | 8 / 29，0 失败，65 assertions | 旧实现行为基线；不是新会议完成，也不是原始 Meetily 全应用测试 |
| 新 VoiceInputController + SpeakerGate | 2 / 54 | 听写连接/状态与过滤；不是多人会议分离 |
| 新 scheduler + cron | 2 / 197 | 调度/时间/恢复等 mock 行为；不是全部旧规则已等价 |
| 新 LiteLlmTranscriptionProvider + VoiceInputSessionRecorder | 2 / 7 | 结构/凭据/调试门禁；不是可靠长时会议录音 |
| 新 botTodoStore + botRuntimeRestore | 2 / 21 | 待办 16 + 恢复 5；不是完整 Bot/云平台 E2E |
| 新 DingTalk IM | 1 / 18 | 现有 mock SDK/消息行为；sendFile 仍缺失 |
| 合计 | **17 文件 / 326 测试通过**（新 297 + 旧 29） | 没有真实平台或模型调用 |

新仓命令（工作目录 N；`task_node` 与 `task_pnpm` 是本次复现辅助变量，不修改用户环境配置）：

```sh
task_node=/Users/horacejett/.cache/olume-next-tools/node-v22.22.3-darwin-arm64/bin/node
task_pnpm=/Users/horacejett/.cache/olume-next-tools/pnpm-10.33.2/package/bin/pnpm.cjs
export PATH=/Users/horacejett/.cache/olume-next-tools/node-v22.22.3-darwin-arm64/bin:$PATH

"$task_node" "$task_pnpm" --filter @cindy/voice-input-core exec vitest run --cache=false src/__tests__/VoiceInputController.test.ts src/__tests__/SpeakerGate.test.ts
"$task_node" "$task_pnpm" --filter @cindy/maker-scheduler exec vitest run --cache=false src/__tests__/scheduler.test.ts src/__tests__/cron.test.ts
"$task_node" "$task_pnpm" --filter desktop exec vitest run --cache=false src/main/voice-input/__tests__/LiteLlmTranscriptionProvider.test.ts src/main/voice-input/__tests__/VoiceInputSessionRecorder.test.ts
"$task_node" "$task_pnpm" --filter desktop exec vitest run --cache=false src/main/maker-ipc/__tests__/botTodoStore.test.ts src/main/maker-ipc/__tests__/botRuntimeRestore.test.ts
"$task_node" "$task_pnpm" --filter @cindy/im exec vitest run --cache=false src/dingtalk/__tests__/dingtalkIM.test.ts
```

旧仓命令（工作目录 O）：

```sh
bun test \
  apps/electron/src/main/lib/meeting/meeting-recording.test.ts \
  apps/electron/src/main/lib/meeting/meeting-audio-import.test.ts \
  apps/electron/src/main/lib/meeting/meeting-final-transcription.test.ts \
  apps/electron/src/main/lib/meeting/meeting-summary.test.ts \
  apps/electron/src/main/lib/meeting/meeting-transcription-capabilities.test.ts \
  apps/electron/src/main/lib/meeting/doubao-file-transcription-wire.test.ts \
  apps/electron/src/main/lib/meeting/meeting-store.test.ts \
  apps/electron/src/renderer/lib/meeting-transcript.test.ts
```

### 8.2 锁定上游的源码复现

对以下 N 文件逐个比较 `git rev-parse 6e12261af3121a1fc8f56a23481f3b99bb32787c:<path>` 与 `git hash-object <path>`，**27/27 相同**。其中本轮运行的 9 个新仓测试文件均在此列，能够把测试证据对应到锁定 Cindy 源码；不能据抽样结果宣称整仓完全未改。

```text
apps/desktop/src/renderer/router.tsx
apps/desktop/src/main/voice-input/VoiceInputSessionRecorder.ts
apps/desktop/src/main/voice-input/LiteLlmTranscriptionProvider.ts
packages/voice-input-core/src/VoiceInputController.ts
packages/voice-input-core/src/SpeakerGate.ts
packages/voice-input-core/src/__tests__/VoiceInputController.test.ts
packages/voice-input-core/src/__tests__/SpeakerGate.test.ts
apps/desktop/src/main/voice-input/__tests__/LiteLlmTranscriptionProvider.test.ts
apps/desktop/src/main/voice-input/__tests__/VoiceInputSessionRecorder.test.ts
packages/maker-scheduler/src/engine/scheduler.ts
packages/maker-scheduler/src/__tests__/scheduler.test.ts
packages/maker-scheduler/src/__tests__/cron.test.ts
apps/desktop/src/main/maker-ipc/botRuntimeRestore.ts
apps/desktop/src/main/maker-ipc/botTodoStore.ts
packages/lizi-im/src/dingtalk/index.ts
packages/lizi-im/src/wecom/index.ts
apps/desktop/src/main/im/index.ts
apps/desktop/src/main/maker-host/custom-mcp-store.ts
apps/desktop/src/main/skillhub/registerIpc.ts
apps/desktop/src/main/cindy-media/ingest.ts
apps/desktop/src/main/cindy-brain/runtime/electronSandboxAdapter.ts
apps/desktop/src/main/localDb/schema.ts
packages/project-context/src/knowledge.ts
apps/desktop/src/main/session-share/sessionShareExport.ts
apps/desktop/src/main/maker-ipc/__tests__/botTodoStore.test.ts
apps/desktop/src/main/maker-ipc/__tests__/botRuntimeRestore.test.ts
packages/lizi-im/src/dingtalk/__tests__/dingtalkIM.test.ts
```

Meetily 原始本地 checkout 在旧审计路径下已不可用，本轮只核对锁定远端 LICENSE/格式源码、旧映射文档并运行旧适配测试，没有运行原始 Meetily 全应用。旧 verification.md 的历史截图、双说话人转写、模型总结、播放验收属于历史记录，不计入本轮 326 项，也不当作新仓实测。

### 8.3 保留的验证缺口

- 未运行真实桌面、麦克风录音、安装包、Keychain/生产凭据、任何真实 ASR/总结/IM 服务；没有新增截图或安装包结果。
- 未跑整仓 typecheck/build；本轮无产品代码变化。未来实施按模块执行相关类型检查、schema validate/replay、UI 检查与打包验证，不靠整仓测试数量掩盖关键缺口。
- Windows/Linux 平台分支、打包资源只完成定位，尚未完成全面静态/CI复核，更未真机实测；不能标记跨平台验收通过。macOS 本轮仅运行源码测试。
- F01–F10 为关键链盘点，不是全部模型/第三方平台/API 的完整等价证明；未验证细项已分别留在对应条目。任何上线结论必须关闭选定范围的行为矩阵。
- 已读取 code-simplifier 的行为保留、遵循本仓惯例与限定范围原则，用于方案边界复核：复用现有模块，只新增必要合同；本轮未改代码，没有进行或声称完成代码重构。
- 本文件位于 Git 忽略路径。收尾核对新仓跟踪工作树干净；另一会话 v0.0.7 提交属于外部进展，本轮未生成 commit。旧仓原有未跟踪审计目录未被修改。

## 9. 需要维护者决定的事项

这些是下一轮实施前的产品/合同选择，本轮不会因时间经过而自动视为批准。

1. **首版范围**：是否接受“会议闭环优先、保留现有 Agent/Bot/调度/技能；钉钉文件按承诺范围纳入；日历/知识库/行业工作台后置”的顺序。若首发对象是特定政企行业，需指出必须同时上线的那个工作台场景。
2. **会议承载**：建议先评估官方插件 + 通用宿主采集/作业桥；或明确批准原生会议页面的产品边界例外。插件基座变更仍遵循现有维护者白名单门禁。
3. **转写服务**：首版 BYOK 还是必须 OLUME 托管；若托管，需服务专项补音频接口。是否要求所有支持 provider 都有真实时间戳/多人分离，还是允许能力明确的纯文本降级。
4. **旧代码复用**：工作清单的 AGPL 义务如何处理，是否另取许可或采用独立行为实现；知识库/创作来源未锁的部分先补证据，不默认可复制。
5. **数据与验收**：会议新模型确定后再启动真实导入；何时允许隔离 macOS 录音/真实测试服务和 Windows/Linux 验收。当前 preview 和生产数据继续保持原状。

建议下一轮最小动作是 **A：冻结会议行为/数据/provider 合同**，配合服务专项确认 BYOK/托管边界；F 的钉钉文件适配可作为另一独立实施批次。此文仅提供可审查依据，没有启动这些批次。
