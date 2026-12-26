# 旧版 Pi 任务导入与继续工作

2026-12-26，macOS arm64。本批接通本机只读归档、独立任务、重新指定项目和重启恢复。**合成数据的存储与控制器链路通过，真实模型首发及安装包待验。** 本批不发包。

## 从产品入口复核

1. 打开「设置 → 任务导入 → 导入旧版 OLume 数据」，选择「读取旧版数据」或「选择其他文件夹」。验证只在隔离临时目录中放入合成副本。预检不传出 Pi 路径、引擎正文或凭据。
2. 从「Agent 历史归档」查看 Pi 核对状态及旧项目名，执行「归档所选 Agent 历史」。打开只读记录，点「带着历史继续」使用新对话目录，或点「选择项目并继续」通过系统选择器重新确认。取消选择不会创建任务。重开归档继续只返回同一任务，不移动已有任务。移动失败会提示重新指定项目。
3. 已存在的旧版 cc 占位归档需重新选取**同一副本**并再次归档。旧索引、主记录、附件摘要和归档快照都必须匹配。原索引摘要覆盖整份索引，其他记录的修改也可能要求找回原副本。这里只补充当前账号的回执。可在导入记录点「撤回 Pi 接续信息」单独撤回，不删除归档和已继续的任务。最初缺损的镜像可以补齐后重新核验，撤回恢复原状态。
4. 缺镜像、损坏、分支对不上或本机仅有其他可用引擎时，界面明确提示按文本交接。交接沿用 16,000 字符总量、单段 3,000 字符和截断提示。无可用本机模型、无可带入的正文、源文件变化、归档被替换或账号切换时拒绝操作，可在修复后重试。已接续任务的原生文件丢失或不能恢复时保留绑定，未发送的消息可在恢复文件后重试。

## 版本与复用依据

- 在 `codex/v206-legacy-pi-resume` 从 `81eed13224b01c2e686af3bc27980af6a2a814a9` 开工。对照现有 Chat / Agent 接续（`51daf8df28`、`docs/olume/iterations/legacy-agent-history.md`）、分支和工作树去重，交付前核对主线至 `b38276de6c`，未发现同文件改动。复用锁定依赖，不改清单、库表、共享版本、项目授权或发布配置。
- [horacejett/OLume 02ff675e08](https://github.com/horacejett/OLume/tree/02ff675e086f95a66136e1ff58354c8422b788c7)，Apache-2.0。旧项目只读。固定 `@earendil-works/pi-agent-core@0.84.4`（MIT）的会话格式为 `kind: header`、v4。将原存储代码及其原测导出至隔离目录，未加载旧应用、真实资料或工具。
- [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，本地标签 `olume-audit/v0.1.206`。Copyright 2026 XD Inc.，Apache-2.0。本仓与上游 LICENSE、NOTICE 对象相同，分别为 `d645695673`、`8a0a725caa`。Pi 严格恢复实现和测试分别核对 blob `6518ee45d5` 与 `764c6450fe`，先运行上游两项原测。
- [earendil-works/pi v1.11.0](https://github.com/earendil-works/pi/tree/968e93846beaa5c881d32ed95dd8b7be072e323f)，对应本仓 `tools/pi/latest.json`，MIT，Copyright 2026 Earendil Inc.。存储层 `packages/coding-agent/src/core/session-manager.ts` 的 blob 为 `410af25c0cff89c076a593f8e7d84ac8781b14f5`。实际 `SessionManager.open` 拒绝直接打开旧 v4，接受 `type: session`、v3。使用原版存储源码和环境替身验证，未复制其发行文件。

## 行为与代码映射

旧仓路径以 `apps/electron/src/main/lib` 为起点。桌面路径以 `apps/desktop/src` 为起点，下表的导入模块位于 `main/legacy-olume-import`，Pi 核心位于 `packages/maker-core/src/agents/pi`。

| 行为 | 来源及实际约束 | 本批实现与验证 | 状态 |
| --- | --- | --- | --- |
| 识别任务并只读核对镜像 | 旧 `agent-session-manager.ts:437,572–581`、`agent-orchestrator.ts:1032–1042,1692–1775,2359–2361`、`adapters/pi-session-store.ts:50–84,289–310,336,507–533,651–699`。旧准备逻辑在异常时可能清空镜像，不能在副本上运行 | `reader.ts`、`index.ts`、`pi-mirror.ts` 比对索引、SDK JSONL、镜像 ID、目录编码、主分支及双方正文。复用 `session-tree.ts:normalizePiSessionTree`。未标记且缺 SDK 线索的历史需要明确的 v4 头。镜像测试 35 项，包含压缩、回退、隐藏触发、畸形元数据、链接、取消和变化 | adapted-port |
| 归档保留身份、时间、标题、项目和父子关联 | 旧 `packages/shared/src/types/agent.ts:592–669`、`adapters/pi-event-adapter.ts:333–350`、`pi-agent-adapter.ts`。文件路径和旧任务标识不能当作授权 | `agent-plan.ts`、`agent-records.ts`、`pi-evidence.ts`、`jobs.ts`。原 ID、工作区和父子 ID 在本机回执保留，旧目录仅留摘要，原文件时间保存在归档。显示时间按原有规则单调排列。新 Pi 归档使用 `legacy-history`、`sdkSessionId=null`，原 cc 行不改。工具缺结果仅补中断展示行。附件仅验证并保存副本内相对文件 | adapted-port |
| 旧归档补充、反向撤回、重试 | 本仓 v1 导入回执与 `session.importShare` 原子写入，无历史库升级 | `controller.ts`、`jobs.ts`、`history.ts`、`shared/legacyOlumeImport.ts`。保持旧标识算法及来源摘要，新增镜像二次校验、单条只读查询、补充和撤回。丢回执读目标标记，明确未提交时仅清理本次未修改的文件。已继续的任务不自动重建或覆盖。见 `import.db.test.ts` 及旧控制器复测 | adapted-port |
| 可继续的独立 Pi 历史 | 固定版 `session-manager.ts:1051–1076,1191–1247,1816–1834`、`sdk.ts:211–239`、`virtual-models.ts:128–145` 和 `agent-session-runtime.ts:227–255`。旧助手条目可触发供应商和模型恢复 | `continuation.ts`、`pi-transcript.ts` 复用 `main/session-share/migrationTranscriptWriter.ts`、`utils/pinnedDirectory.ts` 及 `activePiHistoryFromTree`。本地对话显示原角色，新任务与节点使用新 ID。原生文件将双方正文按带角色标记的用户引用保存，避免恢复旧模型。手动切换树分支后，旧回答可能显示为用户引用。仅接续主分支可见文字，不恢复其他分支、工具、思考、子 BOT 输出、附件或计划状态 | intentional-divergence |
| 重新指定项目 | 固定版 Pi `rpc-mode.ts:621–623` 和 `SessionManager.open` 依照原生头部恢复 cwd。只关空闲进程并更新任务表会留下错误目录 | `createProjectFromTask.ts`、`createProjectFromTaskHost.ts`、`mcp-integrations/moveSession.ts`、`localDb/ipc/sessions.ts` 复用文档选择记录、目录实体确认和发送锁。只为本机当前账号旧 Pi 接续文件生成新副本，新文件路径与目录同次写库。原位置失效可重选。见 `sessionsUpdate.test.ts` 和转录 15 项 | adapted-port |
| 首次发送、重启和失败 | 上游 `index.ts:6407–6449` 及 `pi-auto-review-dispatch.test.ts:4160–4175`。本仓 `maker-ipc/makerSendTransaction.ts`、`register.ts`、`Maker.ts` 从任务表取原生路径，`messages.ts` 忽略已消费的交接 | Pi `index.ts`、`session-jsonl-scan.ts` 移植严格恢复和 60 秒恢复预算。迁移任务核对文件、头部任务 ID、目录和返回路径，拒绝空白替代，错误不输出旧路径。复用上游两项严格恢复测试，补充本机成功及异常、普通缺文件回退。原生采用已消费标记，文本交接仅首次发送时带入 | adapted-port |
| 实际设置、归档和重试入口 | `SettingsView.tsx:693`、`LegacyOlumeImportSettings.tsx`、`preload/preload.ts:1167`、`CCAgentSessionView.tsx:6075–6086` | 复用可信渲染器现有导入 IPC，`ipc.ts` 仅在核对成功时优先选择本机可用 Pi。新任务权限为 ask。`LegacyOlumeImportSection`、`LegacyOlumeAgentHistory`、`LegacyPiStatus`、`LegacyHistoryContinuation`、`ErrorBanner` 与五语文案覆盖状态、换号、目录选择、撤回、失败和重试 | adapted-port |
| 发行环境 | 系统选取目录、Pi 实际下载版本、正式模型和打包环境 | 本轮只测 macOS 合成输入、Chromium 和模拟传输。未启动真实 Electron、模型、工具、定时任务或 SDK 进程。未实测安装包、Windows、Linux 和跨机 | not-started |

## 验收结果

**固定的五份合成输入**由 `import.db.test.ts` 的「隔离默认目录」参数组定义。每份均经选择、预检、两次导入、重开数据库、继续、再重开和复用。5/5 获得可继续的任务，2/5 原生、3/5 明示文本降级，无重复任务。这组刻意包含三种故障，不能估算用户数据成功率。

| 输入 | 数量 | 预期和实际 |
| --- | ---: | --- |
| 正常对话、含长历史与中断子任务的对话 | 2 | 两份都原生接续，长历史不受交接摘要截断 |
| 镜像缺失、文件残缺、相同 ID 的不同正文 | 3 | 三份均降级，分别标记 missing、invalid、mismatch，不创建 Pi 转录 |

**独立复验**使用空白 HOME、CODEX_HOME 和临时目录，旧仓只读。旧版存储原测 `bun test --no-env-file ./adapters/pi-session-store.test.ts` 20/20，上游严格恢复原测 2/2。以下临时脚本、日志及截图只在当前验收工作树的 `.codex-audit/pi/` 内保留，未纳入提交。

- `v4-pipeline/repeat.zsh` 用原 `preparePiSessionMirror` 和 `sync` 生成两轮真实 v4，合成 SDK 索引和消息。经当前控制器、测试宿主、真实 SQLite，重复导入和重启后原生接续。新版 SessionManager 打开任务表指向的文件，验证树、工作目录、4 条消息及未指定旧模型。追加第 5 条后再开，父节点和原 4 条均正确。证据为 `logs/v4-{generate,import,native}`。
- `native/verify.mts` 用 0.84.4 编解码器往返 12,001 条合成记录，验证新版拒绝 v4、转换后读回 v3、追加到 12,002 条、重启、重选目录，再核对原件和叶节点。证据为 `native/probe.log`。
- `cc-verify/vitest.config.ts` 从 `81eed13224` 原控制器生成 cc 归档，当前控制器升级后继续、撤回、重开复用。原归档行、4 条消息、1 个媒体引用均未改，回执逐字节恢复，源摘要和修改时间未变。证据为 `logs/ccfinal`。
- `pnpm ui:check --engine chromium` 使用隔离组件入口、模拟 IPC 和减少动态效果。五语、浅深主题、360/780 像素的正常与不一致状态 40/40，360/720 像素错误横幅 20/20。键盘 Tab / Enter 经组件测试。截图在 `ui/shots/entry-5ivsta` 和 `ui/shots/entry-uxPJfs`，不据此宣称手机运行或系统目录授权已实测。

**分支回归**共 1,493 项通过，不含重复运行、独立复验、旧仓和上游测试。工作树根目录使用 pnpm 10.33.2、Node 22.22.3、Vitest 3.2.7，各组均在独立临时环境运行。Pi 权限测试最初因临时路径含受保护的 `.codex` 触发 7 项拒绝，改在系统临时目录隔离后全过，未改权限规则。

| 范围 | 通过 |
| --- | ---: |
| 桌面历史导入 13 套，含 Pi 镜像、文件发布、故障恢复 | 205 |
| 数据库事务、跨引擎交接、发送、项目移动、转录和禁用分析上报 | 641 |
| 会话更新和消息读取 | 268 |
| Pi 模拟 RPC、会话树与 JSONL | 257 |
| 设置与旧任务入口、错误横幅 | 122 |

```zsh
# 在空白的测试用户目录中执行，TMPDIR 指向系统临时目录下的独立子目录。
cd apps/desktop
pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/legacy-olume-import/__tests__
pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/{__tests__/{olumeAnalyticsDisabled,createProjectFromTask},localDb/worker/__tests__/sessionImportShareTx,session-share/__tests__/migrationTranscriptWriter,maker-ipc/__tests__/{sessionAgentSwitchHandler,agentHandoff,makerSendTransaction},mcp-integrations/__tests__/moveSession}.test.ts
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 src/main/localDb/ipc/__tests__/{messagesListCursor,sessionsUpdate}.test.ts
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 src/renderer/{components/settings/__tests__/LegacyOlume{AgentHistory,ImportSection,ProviderDrafts,ScheduleDrafts},features/cc-agent/__tests__/{LegacyHistoryContinuation,HomeZeroModelAction},components/chat/__tests__/ErrorBannerCodexOAuth}.test.tsx
cd ../../packages/maker-core
pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/agents/pi/__tests__/{pi-auto-review-dispatch,session-tree,session-jsonl-scan,pi-runtime-capabilities.lifecycle}.test.ts
cd ../..
pnpm --filter @cindy/maker-core build
pnpm --filter desktop typecheck
pnpm check:i18n
pnpm check:i18n-glossary
pnpm check:brand-terminology
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
```

以上类型及仓库检查通过。五语 14,893 个键一致，国际化脚本有 1,420 处非阻断提示和 18 处待裁决术语。原 OAuth 组件用例仍有 React act 提示。按文件、规则、文案和源行比对 ESLint，涉及的 30 个 TS/TSX 文件新增 0 项，原基线 50 项中仍有 43 项（会话更新原测试 19 项，Pi 适配器及原测试 24 项），不声称全量 lint 通过。

## 差异与回退

- 新增的只读 v4 解析限于旧版入口。旧存储恢复会改写源，现有新版扫描器只提取部分元数据，均不能直接承担只读对账。重复、未知控制结构和不一致分支不猜测。旧版提及清洗、隐藏重试等造成的正文差异会降级。原 SDK 记录缺损、不可核验的附件、超出既有扫描预算等仍可能阻止归档。未新增格式或体积上限。
- 新会话文件在桌面本机按账号隔离，项目选择沿用当前文档和目录实体授权。SSH、远程控制和手机不增加导入入口、路径授权或远程调用。Windows 和 Linux 只做静态检查，复用 `node:path`、已有目录固定和 Windows 原生发布分支，未改 Shell、进程终止、图标和打包载荷。
- 回退补充信息使用「撤回 Pi 接续信息」。原文件在移动时保留，写库结果不明时也不会删除可能已使用的副本，因此可能留下额外本机文件。已有独立文本任务不会因后来补证被替换。代码回退需保留已建任务的工作目录和原生转录，不自动删除数据。当前分支未发布，正式版本和统一交接由主线维护。
