# 旧 OLume → 下一代 OLUME 数据迁移：源码盘点与实施计划

> 归档说明（2026-10-27）：本文保留该专项原始调研内容。下文“本轮”“未提交”“Git 忽略路径”等表述描述原调研批次；此副本现已纳入正式文档。调研结论不代表功能已实现或服务已部署，后续进展与决定统一更新到[项目状态与接续](../../olume/PROJECT-STATE.md)。
> 原稿：`.codex-audit/next-phase/data-migration.md`；SHA-256：`b901bfaceba84f90f0ae19776e727c09695fb212b850eb6a2c96a7f5363b5f26`。

日期：2026-10-27（Asia/Shanghai）。本轮交付是设计与源码证据；**导入器尚未实现，未迁移任何用户数据**。

## 1. 基线、范围与结论

| 项目 | 锁定值 / 边界 |
|---|---|
| 新仓 | `/Users/horacejett/Documents/OLume-next`，`horacejett/olume-next`，分支 `codex/olume-foundation` |
| 新仓分析起点 | `0.0.6`，`4de7313059da358fc27962916b9a7b247635b968` |
| 客户端上游 | `makecindy/cindy`，tag `v0.1.115`，commit `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0 |
| 旧仓只读参照 | `/Users/horacejett/Documents/OLume开发`，HEAD `26227bf615c7ec290e6e65731e0e91adb3d358db`；根 LICENSE 为 Apache-2.0，不据此省略逐文件来源复核 |
| 新仓当前 schema | `apps/desktop/src/main/localDb/schema.ts`；journal 尾项 `0129_chemical_thor`；保留全部历史迁移 |
| 本轮允许写入 | 仅本文件；`.gitignore:204` 已忽略 `.codex-audit/` |
| 未执行 | 用户目录扫描、Keychain/DPAPI 调用、旧版导出、SQLite 用户库读写、应用启动/重启、模型调用、生产登录、提交、推送、部署 |

已读新仓 AGENTS、README、PLAN、ACCEPTANCE、ACCOUNT-SERVICE、BASELINE，以及数据库、凭证、媒体、仓库地图和模型目录相关规则。新仓继续使用 pnpm、SQLite、现有状态管理与 IPC；不引入旧仓 Bun/Jotai 存储架构。

分析期间共享工作树出现总控批次的 TapDB、品牌及文档改动，收尾时 HEAD 已由其他会话推进至 `390e92f0c793091780f4475128237a8fd1e0653d`（固定下一代 OLUME 统计禁用原则与专项计划）；本会话未改写、回退或提交这些文件。下述数据核心文件与锁定上游对象进行了逐字节比较，10 个文件均相同：schema、worker `opHandlers/tx.ts`、`sessionShareImport.ts`、`migrationNativeContext.ts`、`task-migration/journal.ts`、custom provider/MCP store、provider secret store、scheduler engine、memory storage。它们属于已存在的 `direct-port` 基础设施，**不代表旧 OLume 导入能力已完成**。

结论：可以先独立实现只读扫描、迁移预演和历史可读导入。API Key 可优先研究已有密码备份格式；定时任务需要显式时区与暂停策略；Bot 需转换身份及关系。原生会话续跑、部分调度语义、知识库与会议的功能恢复不能承诺无损。

## 2. 可审查源码映射

以下 `O/` = 旧仓根，`N/` = 新仓根。路径指向源码，不指向真实用户文件。上游代码均以第 1 节 commit 固定；表中描述是已读实现事实。

| 证据 | 旧版入口、类型与存储 | 新版对应链路 / 测试 |
|---|---|---|
| E01 身份与数据根 | `O/apps/electron/src/main/lib/config-paths.ts`；`O/apps/electron/electron-builder.yml` | `N/packages/maker-shared/src/brandIdentity.ts` → `main/appSessionState.ts` → `main/localDb/modelDefaultsProfile.ts` / `index.ts` / `client/current.ts`（后续 main 均在 `apps/desktop/src/` 下） |
| E02 Chat | `O/packages/shared/src/types/chat.ts` → `O/apps/electron/src/main/lib/conversation-manager.ts`、`attachment-service.ts` | `N/apps/desktop/src/main/localDb/schema.ts` 的 sessions/messages → `localDb/worker/opHandlers/tx.ts` 的 `session.importShare`；`worker/__tests__/sessionImportShareTx.test.ts` |
| E03 Agent 展示历史 | `O/packages/shared/src/types/agent.ts` → `agent-session-manager.ts` 的 `normalizePersistedSDKMessage`、`appendSDKMessages`、`sanitizeOversizedMessage`（旧 main/lib 下） | `N/apps/desktop/src/main/maker-host/claude-local-sessions.ts` 的分块投影 → messages；`session-share/sessionShareImport.ts` / `__tests__/sessionShareImport.test.ts` |
| E04 原生续跑 | `O/apps/electron/src/main/lib/agent-orchestrator.ts` 的 `CLAUDE_CONFIG_DIR`、resume/error fallback；`adapters/claude-agent-adapter.ts`；`adapters/pi-session-store.ts` | `N/apps/desktop/src/main/session-share/{sessionShareImport,migrationNativeContext,migrationTranscriptWriter}.ts`；`maker-orchestration/claudeTranscriptAnchors.ts`；`N/packages/maker-core/src/agents/pi/{index,session-jsonl-scan,session-tree}.ts`；上述 migration 的同目录测试 |
| E05 定时任务 | `O/packages/shared/src/types/automation.ts`、`utils/automation-schedule.ts`；`O/apps/electron/src/main/lib/{automation-manager,automation-scheduler,automation-runtime,automation-execution-profile}.ts` | `N/packages/maker-scheduler/src/{types,engine/cron,engine/scheduler}.ts` → `N/apps/desktop/src/main/scheduler-host/{storage,index,runner}.ts` → schema schedules/schedule_runs；`packages/maker-scheduler/src/__tests__/{cron,scheduler}.test.ts` |
| E06 模型与秘密 | `O/packages/shared/src/types/{channel,channel-wire}.ts`；`O/apps/electron/src/main/lib/{channel-config-migrations,channel-manager,secure-storage}.ts` | `N/packages/model-providers/src/types.ts`；`main/provider-import/providerImport.ts` → `maker-host/custom-provider-store.ts`、`custom-provider-header-secrets.ts` → `secrets/providerSecretStore.ts`；对应 `__tests__/providerImport.test.ts`、`custom-provider-store.test.ts`、`providerSecretStore.test.ts` |
| E07 工作区/技能/MCP | `O/packages/shared/src/types/agent.ts`；`O/apps/electron/src/main/lib/agent-workspace-manager.ts`、`config-paths.ts` | `N/apps/desktop/src/main/localDb/dialogueWorkspace.ts`；`main/skillhub/importLocalSkill.ts` / `.pure.ts` / 同目录测试；`main/maker-host/{shared-global-skills,custom-mcp-store}.ts` → `mcp-integrations/custom-mcp-provider.ts`；`shared/customMcp.ts` |
| E08 Bot | `O/packages/shared/src/types/bot.ts`；`O/apps/electron/src/main/lib/bots/{store,controller,service,content-service}.ts`、`upstream/botProfileFolder.ts` | `N/apps/desktop/src/main/localDb/schema.ts` 的 bot_*；`main/localDb/ipc/bots.ts` → `main/maker-ipc/{botLifecycleService,botProfileRuntime,botWorkspaceRuntime,botProfileFolder}.ts`；`main/bot-import/`；`main/localDb/ipc/__tests__/botCanonicalSession.test.ts` |
| E09 记忆 | 旧 `bots/content-service.ts`、`bots/upstream/{botMemoryImport,memory/storage}.ts`；`agent-workspace-manager.ts` 的 `.claude/memory`；`agent-prompt-builder.ts` 的 CLAUDE.md / `.context` | `N/packages/maker-core/src/memory/storage.ts` / `storage.concurrency.test.ts`；`N/apps/desktop/src/main/maker-ipc/botMemoryService.ts` / `__tests__/botMemoryService.test.ts` |
| E10 知识库 | `O/packages/shared/src/types/knowledge.ts`；`O/apps/electron/src/main/lib/knowledge/{knowledge-source-store,knowledge-cache,knowledge-service}.ts`、`adapters/{bisheng-rest,gbrain-mcp}.ts` | 未在新版 schema、shared 类型及桌面源码文件名中发现同构 Bisheng/GBrain 知识源管理入口；`packages/project-context/src/knowledge.ts` 与帮助知识文件不能据名称认作同一功能 |
| E11 会议 | `O/apps/electron/src/types/meeting.ts`；`O/apps/electron/src/main/lib/meeting/{meeting-store,meeting-service,meeting-settings,meeting-recording}.ts` | 未找到同构会议记录表/会议入口；新版 `shared/voiceInputAsrProfiles.ts` 是语音输入配置，不能等同会议记录/播放器/总结服务 |
| E12 已有备份 | `O/apps/electron/src/main/lib/migration-service.ts`、`migration-crypto.ts`、`migration-portable-secrets.ts`、`migration-archive-security.ts`、`migration-json-secrets.ts` 及测试 | `N/apps/desktop/src/main/session-share/` 是另一种 `.xdtshare` 合同；不能把 `.olume-backup` 改扩展名交给它。可在解析后复用新版内部服务 |
| E13 一致性与恢复 | 旧 `safe-file.ts`（读也可能写）；索引 version：Chat 1、Agent 2、workspace 2、channels 3、automations 4；Bot/meeting/knowledge 也有独立版本 | `N/apps/desktop/src/main/localDb/{backup,migrationRunner,registerCjkSeg}.ts`；`localDb/worker` 命名事务；`task-migration/journal.ts`；`cindy-media/{ingest,ledger,refCompensationJournal}.ts`；`localDb/__tests__/{migrationReplay,backup,cjkTempTriggersSurvival}.test.ts` |

历史迁移说明：`0000_init` 建消息基础；`0001_add_agent_meta` 补原生元信息；`0015_add_schedule_interval_ms` 引入完成后间隔；`0017_add_messages_fts` 与 `0100_segment_messages_fts_cjk` 演进搜索；`0070_woozy_harpoon` 建媒体表；`0103_bot_mode` 建 Bot 图；`0116`/`0118`/`0120` 演进群关系、计划、附件；`0129` 增加 scheduled model baseline。旧 OLume 导入是运行期业务导入，不能通过改写这些历史 SQL 实现。

用户可达链路补核：旧 `main/ipc.ts` 的 Chat/Agent GET_MESSAGES → `preload/index.ts` → `ChatView.tsx` / `AgentMessages.tsx`（后者用 `SDKMessageRenderer` 分组）；新版 `renderer/components/settings/SessionImportSection.tsx` → `window.electronAPI.localDb.sessionImport` → `main/localDb/ipc/session-import.ts` → 原生 reader / worker。现有 Settings 扫描来源只包含 Claude/Codex，不支持旧 OLume；不能将它作为本专项已完成入口。

## 3. 迁移矩阵

“直接导入”仅指经校验后字节/字段可以保留，仍必须走目标服务登记引用和归属；不是复制整个数据根。一个类别可同时“需转换”和“需重新授权”。**以下导入行为全部 `not-started`，标 `blocked` 的行另有产品/运行验证依赖。**

| 数据 | 判断 | 目标与转换 | 保真边界 / 状态 / 证据 |
|---|---|---|---|
| Chat 会话元数据 | 需转换 | `conversations.json` → 新 sessions；生成新 ID，保留 title/time/pinned/archived、旧 channel/model 引用 | Chat 的 system/contextDividers/contextLength 没有完整同构语义；保留原值，首期只读历史，继续时显式新建任务；`not-started`；E02 |
| Chat 消息、reasoning、停止/错误 | 需转换 | 字符串与工具活动拆为新消息角色；content 按目标 JSON 契约编码；原始 message ID → 多个目标 block ID | 新 messages 没有 `system` role，禁止伪造成人类 user 消息；系统提示作为历史元数据/说明，原始 JSON 保留；`not-started`；E02/E03 |
| Agent 新旧两种 JSONL | 需转换 | 分辨有 role 的旧 AgentMessage 与有 type 的 SDKMessage；按消息/块稳定序号投影为 user/assistant/thinking/tool_use/tool_result/error | 不以 SDKMessage 外形断言就是 CLI 原生 transcript；未知 type、synthetic/replay、子代理 parent_tool_use_id 独立登记；`not-started`；E03 |
| 工具结果、图片、usage | 需转换，部分不能无损 | 保留 tool id/参数/结果/错误和可用 usage；映射多条目标行，不执行工具 | 旧存储超过 256K chars 可截断文本与 tool_result、去掉图片 base64；丢失不可逆。缺时间采用明确标注的推断顺序，不伪造实际时刻；`not-started`；E03 |
| Chat/Agent 附件 | 字节可直接导入，引用需转换 | `attachments/{id}/...`、合法内嵌图片 → `ingestMedia` + media_refs；普通文档 → 新建受管工作目录中的普通文件与历史引用 | 总媒体仓只接纳支持媒体；不塞 PDF/任意 JSON。缺失/被截断媒体有占位与报告；同内容复用 blob，引用独立；`not-started`；E02/E13 |
| Claude 原生续跑 | 有条件转换，不能承诺无损 | 另选 `sdk-config/projects/.../*.jsonl` 及所需文件，验证 UUID/父链/cwd/截点后，研究新 ID 的复制与新版 resume 链 | 旧 SDK 0.3.201，新 pin CLI 2.1.296；仅复制 sdkSessionId 不足。首期不设置可续跑指针；`blocked`（专门兼容实验/实机批准）；E04 |
| Pi 原生续跑 | 有条件转换，不能承诺无损 | 旧 `agent-pi-sessions/{id}/...` 与 UI JSONL 分别解析；新版 Pi 保存原生 sessionFile/ID | 旧 pi-agent-core 0.84.4、v4 文件及 v3 自清逻辑；新 runtime pin 1.0.2，不能按同名判兼容；`blocked`；E04 |
| 定时任务 | 需转换 | 名称/prompt/model/workspace/触发器 → schedules；**一律 status=paused，nextFireAt 空，不恢复队列/运行中状态** | 时区未记录；daily/reuse/maxRuns/窗口/月末等逐项裁决。运行历史可单独读，不能成为重跑依据；基础 `not-started`，不等价项 `blocked`；E05 |
| 外部 Provider 与模型 | 需转换 | channel → 独立 custom provider；按实际 wire 配置 runtimes；保留手填模型、enabled 与明确能力 | 不从模型名猜窗口/价格/协议；managed/官方 OLUME 通道不当作私人 BYOM；`not-started`；E06 |
| API Key / 静态秘密 | 需重新授权或口令包转换 | 原始安全存储密文不直接写入新 secret store；首期重新填写，或解开已选个人备份后在 Main 内按目标 owner 重新加密 | macOS 身份、系统账号、跨机器不能默认互解；安全后端不可用不降明文；`not-started`，真实钥匙串验证 `blocked`；E01/E06/E12 |
| OAuth/订阅/OLUME 登录 | 需重新授权 | 只保留非秘密连接说明，调用现有登录/绑定流程 | 不复制 refresh token、CLI auth 目录、Cookie、device/session identity；旧账户不是新 dataOwnerId；账户服务未部署仍可导入本地 owner；E06 |
| 工作区、会话文件 | 字节可直接导入，关系需转换 | workspace ID/slug → 新 dialogue/project 目录与来源标签；拷贝选定 session 文件和 workspace-files，旧外部目录单独映射 | 一个旧 workspace 是共享 MCP/技能边界，并非一个新 project。不能只替换 Home 前缀；关联文件不自动扩大授权；`not-started`；E01/E07 |
| Bot 档案/头像/内容 | 需转换 | record profile + SOUL.md/USER.md/内容快照 → bot_profiles、版本、Home；旧 sessions 挂 history；新 canonical 待显式启用 | 旧 archived 是旧生命周期语义，不能盲等同新 archived；首期 paused，无 hook、IM、云端登记；保留修订/停用事实；`not-started`；E08 |
| Bot 委派、群、回执 | 需转换，部分不能无损 | 完成回执和关联消息作为历史；parent/root/delegation/group ID 统一映射 | 旧 parentSessionId 是委派，新 sessions.parentSessionId 是 fork，禁止直接填；运行中归 interrupted。群路由/云 actor/实时恢复另议；`blocked`；E08 |
| Skills | 内容可直接导入，作用域需转换 | SKILL.md + 资源保留版本/哈希/来源；经 local skill importer 或 Bot skill 服务写入指定目标作用域 | 不自动覆盖新版内置技能；默认保留 inactive 状态；不安装依赖、不跑脚本、不触发模型。不得自动同步到全局 `.agents/.claude/.codex`；`not-started`；E07 |
| HTTP/SSE MCP | 需转换/重新授权 | 将名字改为合法且不碰内置的 ID；URL/config 与 secret 分离 | 新 custom MCP 是账号级且“存在即注入”，旧为 workspace scoped、可 disabled；首期仅待激活草稿，用户确认作用域后登记；`not-started`；E07 |
| stdio MCP / 内置工具 | 不能直接无损迁移 | 保留 command/args/timeout/env 名称与旧启用状态，秘密另行管理 | 新 customMcp 仅 http/sse；引擎原生支持 stdio 不等于产品已有同等管理入口。禁止为导入偷偷写 CLI config 或执行命令；`blocked`；E07 |
| Bot 记忆 | 内容可直接导入，索引需重建 | Markdown shards/frontmatter → 新 Bot MemoryStorage；MEMORY.md/FTS 由目标重建 | 读取旧文件而不调用会触发迁移的 content service。legacyMemoryMigration/sourceHash 用于避免把 profile.memory 再复制一份；`not-started`；E09 |
| 工作区记忆与上下文 | 需转换，部分只归档 | `.claude/memory`、CLAUDE.md、`.context`、scratch-pad.md → 选定项目/历史附件；可以选择纳入新 memory scope | 旧文档提及的 memory-service/Memos 在此 HEAD 未找到对应实现；更早版本只能检测后报告 unsupported，不能假装不存在或覆盖到全局；`not-started`；E09 |
| 知识库配置/缓存 | 需重新授权；内容不能无损搬迁 | Bisheng/GBrain URL/类型/名称可保存连接草稿；既有缓存只作为带时间的离线快照 | 旧版本身是远程接口，缓存为树/详情、5 分钟 TTL、每源最多 200 项，不是全部文档/向量库；新入口尚未找到；`blocked`；E10 |
| 会议 | 文件可保留，产品功能不能无损迁移 | meeting.json、录音原字节、时间戳/说话人/总结/待办保留；可生成 Markdown/JSON 阅读件 | 没有同构目标服务，不自动转写、总结或复活 recording/processing；麦克风 ID 不搬。是否建新会议模块由维护者决定；`blocked`；E11 |
| 其他数据 | 清点并明确未纳入 | planning.json/planning.db、Bot routines/groups、video jobs、IM 绑定、工具配置、外观等单列 | 源码有 planning.db，不能将全部旧数据概括成 JSON。仅归档/清点不等于恢复功能；TapDB、统计同意/缓存、更新源、登录票据绝不导入激活；`not-started`；E01/E12 |

## 4. 三个必须说清的行为边界

### 4.1 历史可读、带上下文新任务、原生续跑

建议结果报告拆成 `historyReadable`、`contextRebuildAvailable`、`nativeResumeVerified` 三个独立字段，均有原因码和验证级别。禁止用一个“迁移成功”遮蔽差异。

1. **历史可读**：完整投影可识别消息、附件与工具结果；保留截断/缺失事实。无 SDK resume 指针、不恢复未决权限、队列、后台进程或目标循环。`archived` 只是列表状态，不是禁止执行的门：需在发送、fork/rewind、Agent 工具、远程入口与 scheduler 的统一任务准入边界识别“仅导入历史”。单靠 UI 禁用发送不够。
2. **带上下文新建任务**：用户选择目标路径/Provider/权限并确认后，创建新的原生 session，把可理解的历史作为显式上下文。不得把工具结果再作为待执行 tool call；不宣称保留旧工具能力、缓存 token、签名 thinking、文件回退链或上下文分隔策略。
3. **原生续跑**：独立实验阶段。必须确认引擎版本、原生 transcript 结构、分支和压缩链、SDK ID 与 UUID、cwd 编码、权限/模型路由、文件存在性。旧 `agentBackend` 缺失仅按旧启发式得到“候选”，不能据此启用续跑；旧 OpenCode 兼容记录也只读保留。

`sessionShareImport` 已有媒体、原生 transcript、路径和事务机制，但其输入是可信度受控的分享合同。旧 OLume JSONL 要先适配，不套一个假 manifest 冒充原生分享包。`migrationNativeContext` 重写结构字段，不重写任意消息正文；正文中的历史路径保留，另给可点击映射。旧回退快照只归档，不能在新版直接恢复到外部路径。

现有 Claude 外部 importer 还会移除 IDE context block、按自己的规则识别 synthetic 文本，并有导入图片缓存/工具结果截断策略。旧 OLume 适配器只复用已确认等价的分块与目标结构，不整体调用后静默丢内容；正文和不能等价映射的字段在私有来源档案保留。新增媒体走当前 `ingestMedia`，不新增旧缓存目录写入。

首批具体字段合同：

| 来源字段 | 目标 / 保留方式 |
|---|---|
| Chat/Agent `id`、消息 `id/uuid` | 独立目标 UUID + 持久映射；`client_id` 用来源身份/稳定行锚点/块序号，禁止与原生 reconcile ID 碰撞 |
| `createdAt/updatedAt` | 保留合法 epoch ms；无消息时刻时记录推断依据，不能全部设置为导入时间 |
| `pinned: true` | 新 `pinned_at` 需时间戳；旧版无置顶时间，使用确定性合成值并标注，不谎称真实置顶时刻 |
| `archived` | 投影 active/archived 列表状态，同时独立保留 imported-history 的执行限制 |
| `channelId + modelId` | 查导入 provider/model 映射；缺失则未解析，不能落空 provider 触发现有 fallback 后调用另一通道 |
| `permissionMode / thinking / effort` | 旧值原样记档；执行前重新选择并验证支持范围，不直接继承 bypass 或猜 thinking budget 对应关系 |
| `parentSessionId/rootSessionId/sourceDelegationId` | 旧委派关系进来源图；只有证据确认为 fork 的关系才写新 fork 列 |
| `workspaceId/slug/attachedFiles/attachedDirectories` | 来源标签 + 明确路径映射；extra_dirs 只包含用户重新选定的可访问目录 |
| `toolCallId/tool_use_id` | 带会话命名空间映射到 `tool_use_id`；结果只有展示权，不重放副作用 |
| `reasoning/error/stopped/usage` | 拆块保留；已知 usage 原值保留并标来源，不触发账单/统计补记；原生 agent_meta 不伪造 |

这些合同适用于历史路径；原生可执行路径还须满足原生协议自己的 ID/parent/branch 规则，不能直接拿历史 client_id 替代原生 UUID。

最小续跑验收须同时证明：新进程读到了迁移前已知事实；工具调用与结果仍配对；无重复工具执行；原生 ID 不与旧应用共享；重启后仍可继续；停止、重试、路径缺失和错误签名有明确行为。自动测试通过只能标“合成格式兼容”，真实引擎未批准前 `nativeResumeVerified=false`。

### 4.2 调度与时区

旧 Automation 没有 IANA timezone 字段，使用 JS 本地 Date；`nextRunAt` 时间戳只能确定一次绝对时刻，不能还原原时区。导入向导要求用户为来源选择时区（可整批选择并逐项覆盖）；当前系统时区仅作候选，不默默采用。绝对 `scheduledAt` 单独保留。

| 旧行为 | 新版候选 | 结论 |
|---|---|---|
| daily `HH:mm` | 5 字段 cron + IANA timezone | 需确认时区，DST 跳时/重时要用固定时钟验证 |
| weekly，0=周日 | minute/hour + DOW cron | 可转换；同样验证 DST 与原始星期含义 |
| monthly，29/30/31，短月夹到月末 | 新普通 cron 的 DOM 匹配 | **不等价**，如 31 号不能直接填 cron 31；首期仅导入草稿，后续扩兼容调度或由用户选择新规则 |
| 无窗口 interval | `intervalMs`，完成后 + N | 两边核心计算均有完成后推进；保留旧锚点为历史，启用时重算，不补发漏次 |
| interval + activeWindow / weekdays | 目标 interval 字段无同构窗口 | 不能用 cron 步进冒充任意分钟间隔；暂停并要求兼容实现/确认改义 |
| once 绝对时间 | recurring=false 的一次性机制候选 | 校验是否真能表达该绝对时刻；已过期或已完成不得改成未来自动执行 |
| maxRuns/runCount/completedAt | schema 无同构次数合同 | 保存原事实与剩余次数，不降格成无限循环；未实现前禁止启用 |
| sessionMode=daily | 每个自然日新子任务 | 新 persistentSession 仅复用与否，不能直接表示每日换任务；需兼容或明确分歧 |
| sessionMode=reuse | persistentSession=true | 新建绑定任务；旧 lastSessionId 只保留来源，不自动在历史任务注入 |
| failure/retry/通知 | 新 scheduler 策略、notify 字段 | 不复制旧失败次数激活重试；旧飞书 bot/chat 收件对象待重新绑定，禁止发送 |

导入不调用 scheduler.create 的默认 active 路径，不触发 runNow。暂停结果经重启/账号切换恢复后仍应有 **0 次触发**。恢复启用是后续明确动作，提示用户先关闭旧端对应任务；本工具不修改旧端 active。旧权限 `auto`/`bypassPermissions` 原值存历史，新任务默认现有交互权限并重新确认无人值守范围。

### 4.3 凭证、系统账号与可移植备份

旧 `Channel.apiKey` 通常是 `safeStorage` 密文；部分 provider 把 OAuth JSON 放入同一字段，所以“解出字符串”不等于可当 API Key。旧知识源 store 存在加密不可用时明文降级分支，MCP env/headers 也可能有秘密。扫描必须将这些字段视为敏感，不通过字段名/可打印性就认定安全可展示。

| 场景 | 可作出的判断 | 实证要求 / 首期策略 |
|---|---|---|
| macOS 同机同系统账号 | 旧 productName 为 `OLume`，新品牌/隔离 dev 的 app.name 身份不同；safeStorage 与 app 身份及钥匙串条目有关 | 未做真实解密，不能承诺互通；不改新进程 app.name、不冒用旧 Keychain 身份。重新输入或用已导出的口令包 |
| macOS 同机不同账号 / 跨机器 | 文件复制不包含原账号可用的 Keychain 权限/主密钥 | 默认重新授权；需验证口令包在目标 safeStorage 重加密成功 |
| Windows 同账号 | DPAPI 保护与系统登录凭据有关，不能把 macOS 的 app.name 结论套用成 Windows 保证 | 不宣称因改名必坏，也不假定必可解；只支持经过平台 fixture/实机验证的流程 |
| Linux | Secret Service/kwallet 后端不同，`basic_text` 不满足目标安全边界 | 无安全后端只导入非秘密配置，不降明文 |
| 跨平台 | safeStorage 密文不是通用交换格式 | 使用已有口令加密的 portable secret envelope 或重新填写；不复制 OS 凭证库 |

外部核对：[Electron safeStorage 官方说明](https://www.electronjs.org/docs/latest/api/safe-storage)确认 macOS Keychain、Windows DPAPI、Linux 后端及 basic_text 差异；该文档是当前版本说明，不能替代本仓锁定 Electron 的实机验收。源码依据为 E01/E06 与 `devKeychainName.ts`。本轮没有读取系统钥匙串。

旧 `.olume-backup` 已有 scrypt + AES-256-GCM 秘密信封（`security/secrets.enc.json`），其 `contentIntegrity` 对普通文件哈希作口令认证；普通数据本体不是整包加密。`.olume-share` 剥离凭据。建议：

- 支持显式选择旧备份 v1/v2/v3 的**版本化解析器**，未知版本拒绝执行并报告；先核实每版实际布局，不能把所有版本都当 v3。
- 密码只驻留 Main 的短期 draft；GCM/认证清单验证成功后，秘密直接写新版 owner-scoped secret store；不恢复进旧 JSON、不经日志/报告/Agent/普通 Renderer 状态。不复制 OAuth 登录态。
- 公共 SHA-256 校验只有损坏检测能力，不能证明发送者身份；解压前后都检查大小/数量/路径/重复条目/压缩炸弹/符号链接，保留现有 archive 测试案例。
- 从已有导出函数确认：会话/附件、Pi runtime、file snapshots、workspace-files、automations 等可随包；未见顶层 Bot 档案、会议、Claude sdk-config 的完整导出。缺项按实际 manifest/文件计数呈现，不把“个人全量备份”名称当覆盖证据。
- 不在扫描器里调用旧导出服务：它会访问凭证、创建路径，personal 导出还会 checkpoint planning.db。本轮及第一批扫描都不做这类动作。

## 5. 实施架构与导入流程

### 5.1 模块边界

拟新增 `apps/desktop/src/main/legacy-olume-import/`（**尚不存在**）：只承载来源解析、映射、计划与协调。按 reader / plan / commit 三个职责起步；各数据转换按类别分文件，不搭通用插件式迁移引擎。

共享请求/报告类型放现有 `src/shared`；preload 只暴露选择来源、扫描、预演、提交、取消、查询、撤销。Settings 可沿现有 SessionImportSection 邻近提供“导入旧 OLume”，但**不能复用其进入页面自动扫描 CLI home 的行为**；旧数据只有用户选中来源后才扫描。Renderer 只展示安全摘要，使用新仓既有状态方案。

复用点：DbClient/命名事务、session-share 的消息与媒体映射、media ingest/补偿账本、provider validator/secret store、Bot 生命周期服务、skill importer/锁、MemoryStorage。不要直接在主进程同步打开 SQLite，也不要从新仓 import 旧仓业务服务。

### 5.2 只读扫描与 dry-run

1. 用户选择目录或备份文件，捕获目标 `dataOwnerId + generation + DbClient epoch`、区域、源码/解析器版本；未选择时不访问 `~/.olume`。来源不是同名账户，绝不自动认领。
2. reader 仅使用无副作用的文件读取 API。不能复用旧 `getConfigDir` 的 mkdir/历史目录迁移、`readJsonFileSafe` 的 tmp/bak 提升，或 list/readIndex 的版本回写。恢复候选 `.tmp/.bak` 只报告并在内存解析，原文件不变。
3. 先枚举受支持清单，逐文件记录相对路径、类型、大小、版本、摘要。流式读取 JSONL，限制单行/总量/嵌套；部分坏行不静默消失，记录行号与原因码。未知版本、重复 ID、断引用、截断、孤儿文件分别计数。
4. `lstat`/无跟随打开/句柄前后校验，拒绝逃逸、symlink/junction、特殊设备、大小写/Unicode 路径冲突；在 `stat/realpath` 前识别 UNC/WebDAV/设备路径，避免“检查路径”触发联网。外部附件与目录只登记，不跨根自动遍历。
5. 读取前后复验元数据和内容摘要，发现源变动报 `SOURCE_CHANGED` 并使计划失效；这只能检测竞态，**不构成多文件一致快照**。提交前要求来源是用户提供的稳定副本/导出包，或旧应用已由用户退出并完成再次校验；工具不自行停旧进程。
6. dry-run 不创建目录、SQLite、secret、技能注册、MCP、Bot、计划任务；不调用模型、网络、授权探针。返回数量、依赖、冲突、空间估算、保真分类、时区与路径待选项。报告可在用户选择导出后另存，但导出不属于只读扫描。
7. 用户选实体、依赖、目标 owner、路径和时区。未选 Provider/工作区时会话仍能导入为历史，相关执行能力禁用；不默默拉全量依赖。无序集合生成稳定 selection hash，确认后计划不可被 Renderer 替换路径。

### 5.3 备份、提交与中断恢复

导入前备份源选中数据与目标受影响数据到仓库外的私有目录；密钥、内容、路径不写遥测。空间预检计入源快照、目标增量、SQLite/WAL、暂存、媒体和备份；不足时先停止，不做半批强行写入。含秘密配置的原样备份按敏感备份处理；可分享报告仅白名单元数据。

目标 SQLite 使用现有 backup API 的**一致快照语义**，由 worker/受控 DB 层扩展调用；不能 `copyFile(.db)` 漏掉 WAL。备份也包含本批可能受影响的非 DB 文件与加密秘密；数据库备份不能代替媒体/技能/Bot Home 备份。默认 create/skip，不覆盖既有资源，降低回滚面。

建议持久记录最少两类事实（具体 schema 在实施批次评审后生成）：

- import run：runId、sourceNamespace、sourceSnapshotHash、parserVersion、selectionHash、目标 owner、状态、备份/计划文件引用。
- import item mapping：来源类别/ID/版本/内容 hash、目标 ID、导入后 revision/hash、原生能力状态、已创建资源/引用标识与损失原因。唯一约束保证并发重复提交只有一个结果。

这是运行期导入台账，不挤进 `migration_history`（后者用于 schema 历史）。新增表必须经 Drizzle 追加 migration，不手写 journal、不预占固定序号。大原始记录放 owner 私有的导入档案，DB 只存必要索引；不另造第二套会话数据库。

提交采用 `prepared → staging → committing → committed / partial / cancelled / failed → rolled-back`，并区分批次与实体状态：

1. 持久化计划/资源意图后再写暂存。复制文件以目标私有目录创建，拒绝覆盖，校验 hash 后原子发布；媒体经现有 ingest/ref compensation，不自建 blob 仓。
2. 每个最小关联图作为事务单元（会话+消息+映射回执；Bot 及需要同时可见的链接），文件准备完成后通过命名 worker transaction 写业务行与导入回执。禁止先宣布完成再写映射。
3. 沿用 per-owner/route/skill 现有锁，并加最小的同源导入互斥。每次异步边界和提交前后核对 owner/generation；换账号时取消，补偿绑定原 DbClient，不能向新账户清理。
4. 新定时任务始终 paused；Bot paused；MCP/技能先待激活；不入自动恢复队列。消息导入需注册 cjk_seg 与 TEMP triggers，验证中文搜索结果，而非只看 SQL 插入数量。
5. SQLite 事务与文件系统/secret store **不是一个原子事务**。媒体引用、秘密写入与文件发布用持久资源意图及既有补偿机制协调；不能把普通 try/catch rollback 宣称跨崩溃原子。优先独立 Provider ID，密钥写入不覆盖已有 secret。
6. 取消发生在提交前则清理本批未发布资源；已提交实体保留并报告 partial。进程异常重启后按回执对账：无业务提交才补偿；有提交则补全报告；worker 回包丢失/提交结果未知时先查询同一 run/item 的提交记录，未能确认则保留文件/引用，绝不误删。
7. 资源清理只删除本 run 拥有且未被后续编辑/引用的副本；共享 blob 只移除本次引用，交现有 recycler 回收。失败遗留标为待清理，不承诺已回滚。

### 5.4 幂等、更新与撤销

- 第一次扫描在目标端分配 sourceNamespace；以后可选择沿用该来源。身份不能只依赖机器路径或全量包 hash：换路径不能重复建记录，追加一个消息不能把整库变成“新来源”。跨副本身份不确定时显式选择“同一来源/独立副本”，不猜测合并。
- 唯一映射建议 `(sourceNamespace, entityType, sourceId)`；同一 target owner 内持久。源无稳定消息 ID 时用记录序号/结构锚点与 hash，旧文件重写/重排导致身份不确定就冲突，不以内容 hash 合并两条相同文字消息。
- 重复导入同版本同内容默认 skip；来源变化默认报 diff，目标有用户编辑或已续跑则禁止静默覆盖。增量追加只在前缀摘要与顺序都匹配时允许；源删除不是目标删除命令。
- 撤销预览列出本批创建行、引用、文件与后续编辑。无后续修改的可以逆序撤销；已编辑/运行/被新对象引用的保留，报告冲突。即使部分撤销，也保留去重墓碑/回执，避免下次重复导入复活用户已删历史。
- 整库备份恢复只作为用户明确选定的离线灾备方式，不能覆盖导入后其他正常工作。日常撤销按实体处理，不清旧目录、不批量回退其他批次。

### 5.5 报告合同

人类报告与机器报告同源：source baseline/version、目标 owner 的匿名标识、各类 selected/imported/skipped/conflicted/blocked/failed、旧 ID→新 ID、消息/块数量、附件 hash/缺失、时区/路径映射、调度旧状态与暂停结果、凭证待授权计数、保真损失、测试/实机验证级别、恢复/撤销结果。转换造成一条消息变多行时分别计 source messages 与 target blocks。

机器完整映射仅保存在本机 owner 私有目录；可分享报告不含消息正文、工具输入输出、API Key、密文、密码、Token、headers/env 值、用户名绝对路径或有凭据的 URL。错误日志用原因码/匿名 item ID，不转储 JSON.parse 原文、网络响应或整个配置。对正文可能包含秘密不承诺自动完全脱敏，正文只进用户选定的历史库与私有档案。

TapDB 永久保持零真实调用；导入进度/完成/错误均不触发统计；导入 settings 时禁止恢复旧统计开关、TapDB project/配置、服务缓存、更新源。服务上线或合上游不改变此约束。

## 6. 合成 fixture 与验收方案

本轮未生成 fixture、未运行测试。以下是下一轮可落地的 BDD 验收合同；只使用人工构造的 `.invalid` URL 与明显无效凭据、临时 HOME/userData、临时 SQLite。所有 I/O 通过注入的 source root/target owner；网络、模型、child_process 默认拒绝，计数必须为零。不得从真实目录脱敏取样。

| 场景（Given / When） | 必须观察到的 Then |
|---|---|
| v1 Chat、v2 Agent 与旧 role/type 混合 JSONL，包含同毫秒、多 block | 角色/顺序/中文搜索/推理/错误可读，source→block 映射稳定；无 system 伪装 user |
| tool_use/result、孤立结果、子代理、replay、unknown type、截断图片 | 工具链配对；未识别/原已损坏数据报告保留；无工具执行；0 虚构修复 |
| index 损坏但 tmp/bak 有效；尾行半截；缺索引的 JSONL | 给出可选恢复候选/损失行号；源文件内容/名称/mtime 不变；不创建或提升 tmp/bak |
| 缺附件、重复媒体、普通 PDF、图片伪扩展名、超限 base64 | 按真实字节分类；重复引用同 blob；普通文档留普通文件；缺失占位；失败无错误媒体账本 |
| 未选来源、dry-run、取消确认 | 源/目标目录均零写入；safeStorage/联网/进程启动次数=0 |
| 源在读取或确认后追加消息/改索引 | SOURCE_CHANGED；提交不使用过期计划；不报告一致快照 |
| Windows `C:\\`、UNC、`..`、URL 编码穿越、symlink、junction、Unicode/大小写冲突 | 在访问边界前拒绝/提示；不访问共享网络或根外文件；跨平台映射仅结构字段改变 |
| 同一输入提交两次、双窗口同时提交、提交后回包丢失 | 只有一组目标实体；第二次 skip/查询已提交回执；不删除已提交文件 |
| 源新增/修改/删除，目标已被用户改动或续跑 | 明确 conflict；不会覆盖编辑、复制重复消息或自动删除目标 |
| 每个文件发布/secret 写入/DB 提交点注入 ENOSPC、EACCES、中断 | 原数据保持；未提交图不可见或可对账；已提交图可读；结果未知保留；重启后确定恢复路径 |
| 切 owner/登出发生在媒体落盘后、commit 前后 | 只影响原 owner；新 owner 无记录/secret/引用；恢复需要回到原 owner |
| UTC、Asia/Shanghai、America/New_York DST 固定时钟 | daily/weekly 时间按选定时区；未知时区不启用；DST 输出与约定一致 |
| monthly=31 + 二月；90 分钟窗口；maxRuns 已耗尽；过期 once；daily sessionMode | 不误转普通 cron、不无限续跑、不补触发；unsupported 原因清楚；导入及重启 0 次 run |
| Provider 同 ID 不同 URL；自定义 headers；chat vs Responses；模型 disabled | 新 ID 映射正确，协议不猜测，未启用模型不会自动可见；secret 不进 runtimes JSON/报告 |
| 口令包正确/错误密码、篡改数据但重算公共 hash、非法 KDF 参数 | 只接受认证清单一致的数据；失败无写入；资源上限可控；错误不含密码/秘密 |
| 口令包 Key + OAuth JSON；safeStorage 锁定/basic_text/写失败 | Key 仅进目标私有存储；OAuth 转待重授权；失败不降明文；所有日志/IPC 报告通过 secret-canary 检查 |
| Bot 已暂停、历史 session、委派 parent、旧 memory 字段+shard | 新 Bot 不自启；canonical/history 区分；委派不冒充 fork；记忆不重复、索引可重建 |
| 同名技能/新版内置 skill、旧 inactive、workspace MCP disabled、stdio env | 不覆盖新版/全局目录、不扩大作用域、不自动运行；stdio 保留 blocked |
| 知识缓存缺正文/过期，会议 processing/缺音频 | 标注离线快照/缺件；不重转写、无网络；未有产品入口时不标功能迁移成功 |
| 撤销时新用户消息/其他媒体引用/文件编辑已产生 | 保留后续工作，报告不能撤销项；无共享 blob 误删；旧源始终可用 |
| 旧设置声称同意统计，导入失败/重试/登录服务后来配置 | TapDB mock 调用仍为零，配置合并不恢复统计 |

原生续跑另用纯合成 CC/Pi transcript fixture（含 fork/compact/已回退 UUID/工具结果）。解析与复制通过后再申请隔离 macOS 原生进程验收；付费模型调用需要另行授权。Windows/Linux 静态/CI 与真机分别记录，不能把 POSIX 用例通过记作 Windows 通过。

实施后定向命令（**本轮未执行**）：

```sh
# 先按新增文件的真实路径运行 importer 单元/集成测试；暂不预设不存在的文件名。
pnpm --filter desktop exec vitest run src/main/session-share/__tests__/migrationNativeContext.test.ts src/main/session-share/__tests__/migrationTranscriptWriter.test.ts src/main/localDb/worker/__tests__/sessionImportShareTx.test.ts
pnpm --filter desktop exec vitest run src/main/provider-import/__tests__/providerImport.test.ts src/main/maker-host/__tests__/custom-provider-store.test.ts src/main/maker-host/__tests__/custom-mcp-store.test.ts
pnpm --filter @cindy/maker-scheduler exec vitest run src/__tests__/cron.test.ts src/__tests__/scheduler.test.ts
pnpm --filter desktop typecheck
# 只有新增 schema 的批次需要以下两项；通过不代表真实用户迁移通过。
pnpm --filter desktop db:validate
pnpm --filter desktop test:migration-replay
```

UI 接入后按仓库规则追加 `pnpm ui:check --changed --theme all`、相关五语与术语检查；真实桌面、安装包、OS secret store 测试仍需维护者批准。先读取工程测试价值门槛，用生产入口验证可观察行为，避免复制实现常量的测试。

## 7. 可独立推进批次、依赖与工作量

估算为一位熟悉仓库的工程师净工作日，包含定向测试与评审修改，不含等待维护者、签名证书、服务上线、真实模型/设备验证。共享核心文件的修改需与其他专项约好批次，本轮没有这些修改。

| 批次 | 内容 | 依赖 | 粗略工作量 | 完成标准 |
|---|---|---|---|---|
| A | 只读 reader、版本检测、消息/调度/Provider 迁移矩阵、dry-run 报告 | 可立即独立开发，不需后端、不读生产 | 3–4 天 | 合成源不变；零外部调用；全部类别有数量/保真/阻塞原因 |
| B | 导入台账、备份/恢复、Chat/Agent 历史、附件/路径、只读准入、撤销 | A；确认只读历史首期；schema 批次协调 | 5–7 天 | 历史可读/可搜；幂等/断电故障点/回包丢失/换账号隔离；不会自动续跑 |
| C | Provider 映射、重新填写秘密、旧口令包解析 | A/B；密钥交付范围决定 | 3–4 天 | 协议/模型不改义，密钥仅 Main/secret store；OAuth 重授权；无模型调用 |
| D | 基础定时任务导入为暂停、时区与启用预演 | A/B/C；复杂触发规则决策 | 3–5 天 | 暂停重启零触发；所有不等价规则有明确处理；不借机重写 scheduler |
| E | Bot 档案、历史链接、记忆、项目/伙伴技能、MCP 草稿 | B/C；Bot 专项能力/生命周期合同稳定 | 4–6 天 | 不自动启动或外发；scope 不扩大；记忆不重复；群/委派保留缺口 |
| F | 会议/知识库等保留档案与缺口阅读入口、批量报告 | B；确定归档产品形式 | 2–4 天 | 原字节可追溯、缺件清楚；不把归档当原功能完成 |
| G | 整体向导、跨平台静态/CI、恢复/撤销演练 | A–F | 3–5 天 | 显式选择与报告闭环；平台差异/未实测逐项登记 |

首期完整范围约 **23–35 人日**；A 可先交付。若先只做 A+B+C，约 **11–15 人日**。原生 CC/Pi 兼容实验另计 **4–7 天**，实验可能给出“不支持该版本续跑”的结论；复杂调度兼容、完整会议/知识库功能新建不包含在总量中。

所有后续实施行为都需更新源码映射：沿用现成服务为 `adapted-port` 的边界适配；历史只读、暂停任务等为明确 `intentional-divergence`，记录原因/影响/撤销；未完成继续 `not-started` / `blocked`。完成批次按维护者约定更新 CHANGELOG、受影响包 patch、DCO commit 与 push，**本轮只读分析不执行这些操作**。

## 8. 需维护者决定的事项（不阻塞 A）

1. **首期交付边界**：建议先交付可读历史与配置迁移，原生续跑独立实验；是否接受会议/知识库先保留档案、后做产品功能。
2. **默认归属**：建议默认导入用户当前选择的本地 owner；云账号须明确选择已验证身份，不自动与旧用户名/账户绑定，CN/Global 不混用。
3. **秘密导入**：建议提供“重新填写”与“已有个人口令包”两条入口；暂不为新应用开发冒用旧身份的 Keychain 解密桥。若未来需要旧版导出补强，应另开经批准的旧仓变更批次。
4. **调度不等价项**：月末夹日、窗口/weekday interval、maxRuns、daily sessionMode 是先暂停待编辑，还是补兼容语义；任何改义须在确认页面逐项可见。
5. **工作区及技能作用域**：建议默认复制到新私有目录，旧外部项目路径显式选；不写共享全局技能目录、不自动授予附加目录或启用 MCP。
6. **验证授权**：未来是否允许隔离 macOS 数据/测试 Keychain/原生引擎实验，以及 Windows/Linux CI/真机矩阵。现有 preview 不作为迁移目标，不自动重启。

## 9. 本轮验证与保留项

- 完成两仓 Git HEAD/状态和新仓分支只读核对；指定证据路径确认被忽略。
- 完成第 1 节 10 个数据核心文件与上游 commit 的字节比较，全部一致；读取 schema/journal 及相关迁移，末项为 0129。
- 完成旧存储格式、备份覆盖、密钥链、时间计算和两类 Pi/UI JSONL 的源码审查；官方 safeStorage 文档仅用于平台边界补充。
- 使用 code-simplifier 技能做设计收敛复核：复用现有业务服务；保留必要恢复台账；不搭通用迁移框架，不重构当前运行时。没有代码变更，因此没有声称完成代码简化测试。
- 未运行上游应用或测试；维护者本轮限定只读分析。上游测试文件提供下一轮复现入口，本轮没有运行证据，不能据此宣称迁移已实现。
- 未验证：任何真实 Keychain 解密/跨账号跨机迁移、任何 SDK 原生续跑、Windows/Linux 真机、备份故障恢复实测、真实会议/知识库功能承接。它们在相应矩阵中仍保留 `blocked` 或未验证。
- 没有对真实用户数据作任何扫描或内容判断；此文只描述锁定源码可表达的格式，不能证明某用户实际持有的数据版本/完整性。
