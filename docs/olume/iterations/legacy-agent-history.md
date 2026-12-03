# M02：旧 Agent 历史只读归档

核验日期：2026-10-28。旧 OLume `26227bf615c7ec290e6e65731e0e91adb3d358db`（[仓库](https://github.com/horacejett/OLume)，该 commit 无 tag）；目标 Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`（[仓库](https://github.com/makecindy/cindy)）。两者 Apache-2.0，保留 LICENSE/NOTICE。本批工作起点 `d4d165d46cadb108c422388bac09ea1fed0634da`。

## 实施前源码映射

| 行为 | 旧 OLume 文件 / 证据 | 目标文件 / 实施决定 |
|---|---|---|
| 索引与 JSONL | `main/lib/agent-session-manager.ts`：v1/v2 index、appendAgentMessage、appendSDKMessages、getAgentSessionSDKMessages | `legacy-olume-import/reader.ts`、`plan.ts`：沿用有界只读副本，不调用会归一化写回、设置 SDK 环境的旧 manager |
| 用户入口与存储 | AgentView / AgentMessages → atoms → preload GET_SDK_MESSAGES → main IPC → manager | 既有 Legacy 设置 / IPC / controller → 显式本机副本选择和 owner/window token → 同一 session.importShare 事务 |
| 早期消息 | shared `types/agent.ts:AgentMessage/AgentEvent`；旧 convertLegacyMessage 丢弃 events、tool role | 独立解析 role/content/events；保留文本、工具、状态的类别，无法确定事件语义时整任务拒绝，不能借旧有损转换宣称无损 |
| SDK 消息 | shared SDKMessage、orchestrator persistSDKMessages/persistUserMessage | 原始文件顺序映射现有 thinking/tool_use/tool_result，状态/错误/取消以具名字面记录展示，不写可执行元数据 |
| 工具配对 | SDKMessageRenderer groupIntoTurns、toolUseId | maker-shared messageNormalize / toolUseDescriptor、makerChatStore、MessageStream、AgentActionRow / ToolCallCard；归档工具前缀仅走 generic，结果固定文本前缀防止 JSON 媒体解析；孤立/重复结果拒绝 |
| 思考 | thinking / redacted_thinking | ThinkingCard / ThinkingText 仅窄行内语法，不解释图片、链接或 HTML；被遮蔽内容不能恢复 |
| 错误与取消 | assistant.error、result.errors/terminal_reason、早期 status/error、meta.stoppedByUser | 明确历史记录；不导入 error 重试卡、权限请求、后台任务注册、cron、模型或 SDK resume |
| 附件 | attachment-service 的 attachments/{id}/{uuid}；SDKMessageRenderer parseAttachedFiles 会读取旧绝对路径 | 只复制经过 reader 校验的源副本内相对附件；文本标签/绝对路径只展示，绝不读取外部文件；复用现有媒体账本 |
| 已截断与上下文 | manager sanitizeOversizedMessage、_partial、parent_tool_use_id、isReplay/isSynthetic | 不声称恢复截断；截断、无法忠实确定的嵌套/重放/增量记录保留具体拒绝原因 |
| 顺序与恢复 | JSONL append 顺序；旧记录可能没有时间或时间倒退 | 目标采用文件顺序，原记录时间保留在归档来源元数据；不推算工具耗时；owner 摘要身份、原子回执、重启对账、CAS 撤销复用 jobs |
| 执行边界 | orchestrator / permission / workspace / background / SDK | 既有 legacy-olume- ID 宿主 send/prewarm/queue/retry 防线和只读任务 UI；不导入旧目录、渠道、权限、凭据或活动工作状态 |

实施前复现：旧纯函数 `agent-session-storage.test.ts` 与 `tool-result-summary.test.ts` 8/8（175 ms），只用合成数据和内存回调；未导入旧 manager 或启动旧应用。目标运行和最终矩阵在实施后补充。

## 实施状态与分歧

| 行为 | OLUME 实现 / 测试 | 状态 |
|---|---|---|
| 显式副本、v1/v2 Agent 索引、具名预演 | `agent-plan.ts` → `plan.ts` / `controller.ts` → `LegacyOlumeAgentHistory`；`agents.test.ts` | `adapted-port`：沿用只读 reader、原生选择、owner/window token、30 分钟有效期、取消、匿名报告；不调用旧服务读取器 |
| 早期 role/content/events | `agent-records.ts:append/event` | `adapted-port`：正文先展示、随后按保存顺序展示事件；tool_start/result 保留配对，其他已识别事件明确标为 legacy event；早期无配对 ID 的 tool/status 保留具名 JSON 记录，不伪造 SDK 工具调用 |
| SDK 文本、工具和思考 | `agent-records.ts:block/result` → `jobs.ts` → 现有 Message 行 | `adapted-port`：原生 user/assistant/thinking/tool_use/tool_result 类别；同一工具 ID 唯一且有结果，结果 is_error 保留；只生成本地配对 ID，不继承 SDK UUID/parent/runtime 元数据 |
| redacted thinking / 已截断存储 | `hasStoredTruncation`、ThinkingCard；解析 BDD | `adapted-port`：遮蔽思考保持遮蔽，签名只在原 JSONL；旧版截断标记直接阻止整任务，不把缺失内容当空白成功 |
| 错误、取消、后台状态与建议 | SDK assistant.error、result/system/progress/summary/suggestion；早期 error/typed_error/complete/retry 等 | `intentional-divergence`：具名静态 JSON 片段，保留记录信息；不生成活动错误重试按钮、权限交互、调度/后台任务、提示词建议动作。meta.stoppedByUser 只表述任务级停止，不臆造每一轮的停止状态 |
| 安全显示与真实可达入口 | `LegacyOlumeImportSection` / MessageStream / AgentActionRow / UserMessage / AssistantMessage / ThinkingCard；真实 Chromium fixture 和组件 BDD | `intentional-divergence`：`legacy:` 工具名走既有 generic 展示；结果固定归档前缀防止 xdt JSON 解包；文本以字面方式展示，用户正文不解析路径/深链/插件指令；隐藏推算耗时及修改/分叉/回退按钮 |
| 附件与本地原始证据 | `agent-plan.ts` → 原 jobs 原子归档目录 / `scope.ingest` 媒体账本 | `adapted-port`：只接收 `{sessionId}/{safeFilename}`、声明大小与实际字节一致的顶层附件元数据，检测符号链接/路径碰撞/来源变化。正文旧路径不解析、不读取；原 JSONL 保存作审查证据，不成为新 SDK 历史 |
| 原子导入、幂等、重启和撤销 | 同一 `session.importShare` 事务、`jobs.ts` 回执及 CAS；`import.db.test.ts` | `adapted-port`：Agent 身份摘要包含类别，避免与同 ID/createdAt 的 Chat 碰撞；真实磁盘 SQLite 关闭重开、提交回执丢失、重复、撤销 tombstone、来源变化、取消、目标修改、owner/window 均有证据 |
| 宿主执行拒绝 | 原 send/prewarm/queue/retry/fork/share 守卫；本批补 `messages.ts`、`messageDeleteHandler.ts`、rewind IPC/业务服务 | `intentional-divergence`：不能在归档任务上发起模型/工具或恢复运行时；消息创建、正文/元数据修改、删除和回退在 DB 或运行时访问前拒绝。UI 隐藏不是唯一边界 |
| 清空与任务整理 | 目标 `maker-ipc/register.ts:INPUT_CLEAR_SESSION`、`sessions.ts:clearSessionContextInDb/updateSessionInDb`、`sessionTaskSummary.ts`；真实 SQLite `sessionsUpdate.test.ts` 与 `summary.test.ts` | `intentional-divergence`：清空和通用元数据里的 clearedAt 写入在 DB/运行时访问前拒绝；标题和置顶仍可修改，原消息及可见边界不变。归档置顶/启动回填跳过模型摘要，不因整理操作自动派发历史 |
| 子任务、重放、合成、增量流 | `AGENT_CONTEXT_REVIEW_REQUIRED` | `blocked`：尚无忠实的上下文/来源映射；整任务拒绝并保留行号与原因 |
| 内嵌图片、工具媒体、未配对工具和未知记录 | `AGENT_ATTACHMENT_UNVERIFIED` / `AGENT_TOOL_SEQUENCE` / `UNSUPPORTED_MESSAGE` | `blocked`：不丢掉这些片段再冒充完整任务；SDK image（含 base64）、工具结果非 text 块/截图路径、缺失或重复结果需要后续映射 |
| SDK 原生恢复 / 可执行上下文重建 | 无执行入口 | `not-started`：本批明确不继承渠道、模型、权限、旧工作区、凭据、SDK session、自动化或后台任务，不属于运行迁移 |

正常历史的类型和工具输入/结果不因安全处理而被丢弃。通用工具卡的勾选仅表示已有结果；原始 `is_error` 在展开结果中明确保留，不冒充目标运行时的成功结果。错误/取消片段按源标签可读，不解释为可恢复交互。

时间按 JSONL 顺序展示：有缺失/倒退时沿用前一时间（首条用任务创建时间），同毫秒由已有数据库 rowid 定序；原始时间在 source.jsonl 中保留。归档工作分组不展示目标组件由时间戳推算的工作耗时，独立思考卡标为“历史思考”，不声称恢复真实耗时。早期汇总正文与 events 的细粒度穿插顺序不可从旧字段推导，所以按“正文→事件列表”展示并明确保留原始文件。

来源 metadata.json 仅保留类别、旧 ID、标题、创建时间、停止标志和顺序说明，不复制旧配置。source.jsonl 本身可能包含用户当年输入的文件路径、工具参数或敏感文本；这些是用户显式选择的本地历史证据，不注入配置/环境/SDK，不出现在匿名导出报告中。

## 验证

BDD 先让真实 prepareSource 场景因缺少 agents 候选失败，再实现闭环。首次 fixture 使用 macOS `/var` 别名时被既有符号链接防线拒绝，已改为 realpath 后确认预期 RED；没有绕过来源校验。

- 旧版纯函数：`bun test apps/electron/src/main/lib/agent-session-storage.test.ts apps/electron/src/renderer/components/agent/tool-result-summary.test.ts`，8/8，175 ms。没有启动旧应用、调用 manager 或写入旧配置。
- 主流程和组件曾完成 119/119；主进程写入/回退边界定向 84/84；服务回退与新增导入场景定向 99/99。这些有重叠，不相加；最终合并运行结果见下方收尾。
- 生产 controller → 真实 `session.importShare` / SQLite / 媒体账本：检查消息角色、工具配对 ID、空 agentMeta、无旧 provider/sdkSession/权限、源 index/JSONL/附件字节和 mtime 不变；同旧 ID 的 Chat/Agent 身份隔离；磁盘重开及撤销不复活。
- 对真实消息写入 IPC 和服务、消息删除 handler、rewind IPC 和业务服务直接调用归档 ID。DB getter/事务、关闭/预览/回退运行时没有被调用；既有正常任务测试一同回归。原有 send/prewarm/enqueue/resume/retry 拒绝路径以 forbidden dependency 证明没有先访问运行时。
- `pnpm exec tsc -p .codex-audit/legacy-tsconfig.json --pretty false`：本批相关 Main、Shared、Renderer、测试和 fixture 通过。包含既有 model-viewer JSX 声明，不改产品声明；全 Desktop 类型检查留给总控。
- `pnpm check:i18n`：五语言 13461 keys 一致，存量 1369 警告；`pnpm check:i18n-glossary` 无新增违规，18 条存量待裁决提示。
- `pnpm ui:check --changed=d4d165d46 --case legacy-agent-flow,legacy-agent-narrow --theme all --locale all --engine chromium --output .codex-audit/agent-ui-reviewed`：20/20，26.2 秒；五语言 × 明暗 × 900/390 px。实际 importer、生产历史投影和完整 MessageStream，展开工作分组及 generic 工具行；分别滚动检查工具结果和取消记录。源码中的 `![x](https://…)`、`cindy-media://`、任务深链、绝对文件路径、嵌套 `xdt_*` JSON 都保持文本；请求监听观察到相关外部媒体请求 **0**，没有对应链接、图片、iframe 或操作卡片。目检中文窄窗深色和英文深色截图。

UI 证据在 `.codex-audit/agent-ui-reviewed/changed-s2pjZr/`；前一轮 20/20 与最终轮是重复验收，不累计为 40 个独立场景。实际 engine 始终显式 **Chromium**，没有启动 Electron 或产品应用。原生目录对话框、真实安装包与生产数据未实机验收。

## 共享改动与保留边界

`scripts/ui-page/build.mjs` 仅规范化 esbuild metafile 输入路径末尾的 `?inline` / `?raw`，使依赖范围与摘要读取真实文件；不替换组件、不改生产 Vite 构建或样式内容。原先加载真实 MessageStream 的依赖图后因尝试读取 `slider.css?inline` 失败，这个最小修复已通过实际 UI 构建；原有正常任务分叉 fixture 另做回归。

没有新增依赖、schema/migration、新消息系统或新调度器。`history.ts` 只提取 Chat/Agent 共用的归档类型、摘要和字面文本包装，仍使用原 jobs 事务和媒体账本。按 code-simplifier 复核仅改本批代码：解析与来源读取分开、索引摘要计算一次、消息投影使用明确分支、组件独立且不复制事务逻辑。

未修改 bootstrap/preload/SettingsView，无需 integration.patch；根版本、AGENTS、README、CHANGELOG 与总状态由总控维护。本分支没有修改调度专用源码、测试或 schedules 翻译键；合并主线时保留 D 的 intervalWindow 修正。

macOS 合成文件、SQLite 和 Chromium 实测通过；Windows/Linux 仅静态核对路径、大小写碰撞、符号链接/特殊文件、既有原子替换与 fsync、无新增 Shell/子进程/图标/打包资源。Windows/Linux、Electron 打包运行、真实旧历史与复杂 SDK 上下文未验证，不能写成跨平台实测通过。远端工作目录和移动端不提供本地副本导入入口，沿用现有授权边界。

回退可停用 Agent 导入入口并保留原文件与回执；已导入的未修改任务可由同一撤销入口移入回收站。回退时应保留 `legacy-olume-` 执行/消息写入/字面显示防线；旧客户端缺少新增字面显示约束，不能在回退后宣称所有旧路径仍不可交互。不需要数据库降级或停止旧版 Agent。

交付范围为**支持类型的 Agent 只读归档完成，完整 Agent 历史/执行迁移仍部分完成**，上述 blocked / not-started 项明确保留。本地 DCO 提交，不 push。

## 收尾与交接

2026-10-28（Asia/Shanghai）清空交叉复核前合并定向回归：14 个文件、**250/250** 通过，10.11 秒。可复现命令（下述清空补充后测试目录新增 summary.test.ts，不再将旧总数当作最新目录用例数）：

```bash
pnpm --dir apps/desktop exec vitest run \
  src/main/legacy-olume-import/__tests__ \
  src/renderer/components/settings/__tests__/LegacyOlumeAgentHistory.test.tsx \
  src/renderer/components/settings/__tests__/LegacyOlumeProviderDrafts.test.tsx \
  src/renderer/components/settings/__tests__/LegacyOlumeScheduleDrafts.test.tsx \
  src/main/localDb/ipc/__tests__/messagesListCursor.test.ts \
  src/main/maker-ipc/__tests__/rewind-ipc.test.ts \
  src/main/maker-ipc/__tests__/messageDeleteHandler.test.ts \
  src/main/__tests__/rewind.test.ts --maxWorkers=2
```

普通任务回归：`pnpm ui:check --page chat-fork --case default --theme light --locale zh-CN --engine chromium --output .codex-audit/agent-ui-regression`，1/1 通过，4.0 秒。实际 UserMessage / AssistantMessage 仍有正常分叉入口和确认交互；证据 `.codex-audit/agent-ui-regression/chat-fork-k4Zyw6/summary.json`。此项只验界面，不执行原生分叉。Agent 最终 UI 仍为上述 20/20；临时日志 `.codex-audit/agent-final-tests.log` 仅辅助追查，关键命令与结果已写入本文件。

提交前 `git diff --check` 通过；再次核对旧仓 HEAD 仍为锁定版本，只存在开工前已有的 `docs/upstream-parity/cad-research-20260916/` 未跟踪目录。没有读取真实用户历史或改动旧仓。总控合并时集中完成 Desktop 类型检查、版本/CHANGELOG/项目状态同步，并保留主线调度 `intervalWindow` 翻译修正。后续可继续对 blocked 的图片与复杂 SDK 上下文补做来源映射；本批不将这些行为标记为完成。

### 清空交叉复核补充

总控转交的 SQLite 复现确认：通用 `sessions:update` 可将归档 clearedAt 前移，从而把可见消息从 1 条变为 0 条，虽然原行仍在；`maker:input:clear-session` 同样缺少归档检查。这不能由消息写入守卫覆盖。本批在 clear IPC 的第一次依赖访问之前、`clearSessionContextInDb` 入口和 `updateSessionInDb` 的 clearedAt 分支补既有守卫（含 null，不允许混合 patch 部分改名）。IPC 接线顺序以现有源码合同测试核对，真实业务函数/已注册 sessions:update IPC 由 SQLite 测试执行，拒绝时 DB getter、路由锁、清空边界和广播均未调用。

组织行为不等于修改历史：实际 `sessions:update` 和 `patch-meta` 两入口仍可改标题、置顶，消息行和 clearedAt 保持不变；既有终态整理流程不被一刀切禁止。手动修改目标的组织元数据仍会触发现有撤销 CAS 保护，不承诺改名后继续无条件撤销。核对置顶副作用时还发现既有卡片摘要会调用 utility model / oneShot，已在 `maybeGenerateSessionTaskSummary` 统一跳过归档 ID，覆盖置顶刷新和启动回填；列表/卡片模式各有真实入口测试，证明没有读取消息、读取模型链或访问 Maker。

先确认新增拒绝测试 RED，再最小修复。补充运行命令：

```bash
pnpm --dir apps/desktop exec vitest run \
  src/main/localDb/ipc/__tests__/sessionsUpdate.test.ts \
  src/main/__tests__/clearSessionHandoffOrdering.test.ts \
  src/main/__tests__/touchUserSendBroadcast.test.ts \
  src/main/__tests__/sessionTaskSummary.test.ts \
  src/main/legacy-olume-import/__tests__/summary.test.ts --maxWorkers=2
```

首轮结果 **175 通过 / 1 失败**，10.14 秒；新增 6 项均通过。sessionsUpdate 101/101、clear 接线 4/4、既有 clear 广播 34/34、归档摘要入口 2/2 均通过。当时剩余失败是尚未修改的 `sessionTaskSummary.test.ts` 中“标题素材使用 semantic projection，保留 raw wire 但不暴露 quote marker / 私有深链”：既有 `extractText` 输出仍含测试的 `cindy://session/...`。该轮复现时纯逻辑、测试和共享投影文件均未修改；单独运行 `pnpm --dir apps/desktop exec vitest run src/main/__tests__/sessionTaskSummary.test.ts -t '标题素材使用 semantic projection' --maxWorkers=2` 仍复现（1 failed / 34 skipped，177 ms）。首轮未将其标为通过；根因与后续 fixture 修正见下文。原始日志 `.codex-audit/agent-clear-tests.log`、`.codex-audit/agent-summary-existing.log`。

清空后仅定向验证，没有重跑已通过的 250 项或 Chromium 矩阵。`register.ts` 仅增加 guard import 和 clear 入口调用；未修改 bootstrap/preload/SettingsView。相关类型清单包含上述实际服务（含 register.ts）及新增测试；再次运行 `pnpm exec tsc -p .codex-audit/legacy-tsconfig.json --pretty false` 通过（exit 0）。code-simplifier 复核维持直接 guard 与既有业务函数，不增加平行 session 写链路。

### 摘要 fixture 过时修正

实现批次已提交 `d5ac252a2c7291bb3fc62465ec2cb9f64d089b9c`。总控随后核对剩余失败：合法深链协议已由品牌配置统一提供，旧 `cindy://` 不属于当前接受的协议；测试固定旧 scheme，使 message reference 无法成为合法引用，因而原文仍保留。此项属于 fixture 过时，不应放宽生产解析恢复旧 scheme。

本补充将该测试中的 href 改为共用纯函数 `buildDeepLink('session/session-a?message=message-a')`，通过 `shared/deepLinkSchemes.ts` 使用当前品牌协议。仍保留 quote marker 与合法私有深链不进入摘要、引用正文保留、raw wire 不变的全部断言。生产投影、协议白名单及模型逻辑没有改动；按 code-simplifier 复核仅增加一条 import 并替换硬编码 fixture。

重跑上方相同的五文件清空/摘要命令：**176/176 通过，10.19 秒**；其中 `sessionTaskSummary.test.ts` **35/35**。证据 `.codex-audit/agent-clear-final-tests.log`。首轮记录的 1 项失败已关闭，未重跑 250 项或 UI 矩阵。补充仅改测试与本报告；合并后的集中类型检查由总控执行。两批均本地 DCO 提交、不 push。

## Chat 与 Agent 带历史接续

2026-12-03。用户要求迁移后的旧任务可以继续工作。桌面打开已经导入的记录，选择「带着历史继续」，进入有普通输入框的独立任务。使用当前可用的新版模型，进入空的受管工作区。任务在用户发送第一条新消息时携带历史上下文。重复点击复用已有任务。

后端从当前账号的 SQLite 归档和导入回执生成有界的历史正文，按原记录次序携带用户和助手内容。超限时提示从近处接续。原生 SDK 状态、模型凭据、审批、工作区授权和旧工具信封留在归档侧，附件可以在新任务里重新选择。首次发送前更换模型引擎或执行位置，新的持久交接边界会保留这份历史。发送未被引擎接收时保留上下文，接收后沿现有消费逻辑。进程在接收与消费记载之间异常退出时，现有机制仍有重复附带上下文的窗口。

验证覆盖当前账号切换、归档重命名、原数据源移走、拒绝旧路径或控制信封、原归档内容保持、提交回执丢失、事务回滚、长历史以及跨引擎首发。在 Node 22.22.3、pnpm 10.33.2 下，桌面 typecheck 与导入、发送、引擎切换、页面定向回归通过。采用合成归档和模拟引擎发送，未运行真实旧数据或真实模型。未重打安装包。
