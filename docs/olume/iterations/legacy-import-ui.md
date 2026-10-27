# M01 / M02：可达预检与 Chat 历史导入

2026-10-27。工作树 `legacy-preflight`，分支 `codex/legacy-import-ui`，实施基线 `19716548c5c35fc7cfdcf6aee24cd25e70fc903c`（根版本 0.0.11）。旧 OLume 只读基线 `26227bf615c7ec290e6e65731e0e91adb3d358db`；Cindy 底座 v0.1.115 / `6e12261af3121a1fc8f56a23481f3b99bb32787c`；许可证均 Apache-2.0，保留仓库已有许可及归属。沿用 [完整源码调研](../../upstream-parity/2026-10-27/data-migration.md) 与 [只读预检合同](legacy-preflight.md)。

本批实现 M01 设置入口和 M02 **完整 Chat 历史、可核验附件**的导入、读取及撤销闭环。全部旧 OLume 数据迁移仍为**部分完成**：Agent 工具历史、原生 SDK 恢复、供应商凭据、IM、定时任务和其他业务数据没有实际导入。

## 生产隔离

旧版仍是有真实用户使用的生产系统。本批没有修改旧仓、生产 DNS / 端点 / 反向代理、共用数据库、认证密钥、额度或计费，没有撤销旧客户端令牌、停旧服务、连接真实 IM / 模型 / ASR，也没有触发调度。新旧并行；发布新版客户端不隐含切换旧服务。

界面要求用户先制作副本，再通过原生目录选择器明确选择。主进程拒绝来源与新版工作目录、媒体目录、导入回执目录重叠；不接受 Renderer 自填路径。源文件只读，不移动、不修复、不清理 `.tmp/.bak`。扫描后重新读取 JSONL 和附件并比较 SHA-256；提交前后复核来源元数据。若在提交间隙发现变化，只撤回摘要仍匹配的新任务，原始来源及变更保留。生产切流或账户迁移仍须另交具体影响、兼容 / 容量 / 隔离证据、灰度及回退方案后由维护者批准；此处未执行这些操作。

## 行为和源码映射

以下路径均相对于对应仓库；旧版行为源以锁定 commit 为准。新增迁移编排是针对文件格式的实现；目标事务、媒体库、设置设计和历史展示复用当前 Cindy 底座，不声称上游存在相同迁移器。

| 行为 / 源码证据                                                                                                                 | OLUME 实现、测试                                                                                                                              | 实施状态和差异                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 旧 `packages/shared/src/types/chat.ts`、`conversation-manager.ts` 的 v1 索引与逐条 JSONL                                        | `legacy-olume-import/plan.ts`、`reader.ts`；`import.db.test.ts` 的具名选择、完整读取、来源变化                                                | `adapted-port`：保留正文、时间、角色及原始 JSONL；按旧 ID + 创建时间和目标 owner 生成稳定映射，不使用旧渠道执行                                                        |
| 旧 `attachment-service.ts` 的 `{conversationId}/{uuid}.ext`、字节长度与本地文件                                                 | `plan.ts` 字节 / 路径 / 大小校验；`jobs.ts` → `cindy-media/ingest.ts` / `ledger.ts` / `refCompensationJournal.ts`；普通文件进入新任务工作目录 | `adapted-port`：媒体按主机魔数入现有总仓，用户附件采用原生 images/files 结构；不读取外部路径，不接受缺件的部分成功                                                     |
| 旧消息 `reasoning/error/stopped/system`、Chat 工具活动                                                                          | `plan.ts`、`jobs.ts`；导入测试核验推理、停止信息及工具活动拒绝                                                                                | `intentional-divergence`：系统消息转为静态 Agent 历史正文；推理 / 错误 / 停止信息可读，原文及元数据另存。非空工具活动整项拒绝                                          |
| 新底座 `security/trustedAppRenderer.ts`、`appSessionState.ts`、`localDb/client/current.ts`                                      | `ipc.ts` → `controller.ts` → preload → `LegacyOlumeImportSettings/Section`；跨窗口、失效、owner 切换测试                                      | `adapted-port`：窗口真实 sender + owner generation + DB epoch 绑定令牌；窗口销毁 / 主框架导航 / owner 切换取消；路径留在主进程                                         |
| 新底座 `session.importShare` 命名事务（`localDb/client/tx/types.ts`、`worker/opHandlers/tx.ts`）和现有 sessions/messages schema | `jobs.ts`；真实内存 SQLite、CJK TEMP FTS 触发器、目标正文 / 附件读取测试                                                                      | `adapted-port`：任务与消息在同一事务落库；沿用现有 schema，未修改历史 migration，未新增本地存储引擎                                                                    |
| 新底座 `task-migration/journal.ts`、`atomicWriteFile.ts`、session route locks                                                   | `jobs.ts` 先落 durable 意图、目标摘要、再提交；`import.db.test.ts` 的重复导入、响应丢失、重启和中断                                           | `adapted-port`：每个目标 owner 独立回执及跨进程锁；未知提交结果先对账，不盲删媒体；重试前清理无任务的旧暂存引用                                                        |
| 新底座 `CCAgentSessionView` 的 readOnly / 预热边界、`makerSendTransaction`、`AgentInputCoordinator`                             | 历史 ID 持久标记、`guard.ts`；`execution.test.ts` 调用真实宿主预热 / 发送、队列、继续及重试入口                                               | `intentional-divergence`：导入任务只读；不能执行模型、工具、分叉或导出为可执行原生分享包；无 SDK resume ID                                                             |
| 匿名 M01 预检报告与新本地候选列表                                                                                               | `controller.ts` 的导出字段白名单、`export.ts` / `isolation.ts`；标题选择及导出脱敏测试                                                        | `adapted-port`：标题 / 日期只供本地所选 owner 选择，不写日志；导出无标题、日期、正文、路径、源 ID 或密钥。拒绝源内保存及符号链接绕入，外部目标用原子替换避免硬链接截断 |
| 撤销与既有回收站                                                                                                                | `jobs.ts` 的 SQL 条件更新、摘要核对；目标编辑拒撤销测试                                                                                       | `adapted-port`：未修改目标软删除；内容和任务关键字段改变则拒绝。保留复制字节及已提交媒体引用以便回收站恢复，不递归删除工作目录或源数据                                 |
| 其他类别                                                                                                                        | 保留 M01 清点；UI 明示实际范围                                                                                                                | `not-started`：供应商重新授权草稿、定时 / IM 导入。`blocked`：Agent 工具历史与原生 SDK 恢复尚无验证充分的转换合同                                                      |

`preflight.report.importImplemented=false` 仍描述纯 `scanLegacyOlume` 的 dry-run 合同；实际 Chat 可导入性在本批独立 `chats` 投影中给出，不更改旧扫描器的既有返回语义。

## 用户流程与持久化边界

设置 → 导入 →「旧版 OLume 历史」→ 选择副本 → 按标题和日期选择完整 Chat → 导入 → 打开任务。原有 CLI 历史 / 分享文件入口保留。可取消扫描 / 导入、重新扫描、导出匿名报告，并在导入记录中撤销。

来源身份由旧任务 ID / 创建时间摘要形成，同副本改路径不会产生第二份任务。输入摘要还覆盖整个索引、选中 JSONL 与附件字节；已导入来源发生变化时拒绝覆盖，要求重新核对，当前没有增量合并。受限于旧版格式，不推断同 ID 且同创建时间的来源副本属于不同安装。

回执在当前 owner 的 `legacy-olume-import/<target-id>.json`，包含状态、源摘要、工作目录及目标摘要；它不是匿名报告，也不会发给 Renderer。`preparing → committed / interrupted / modified / undone` 可在下次查看导入记录时对账。模型固定为非执行历史标记，provider / SDK session 均为空。工作目录下 `legacy-olume-history/<source-digest>/` 的 `source.jsonl`、`metadata.json` 及普通附件供本地核验；原来的 pinned / archived / contextDividers / 渠道选择仅保留在元数据中，不套用为新版运行设置。

正文采用静态历史投影：用户文本带来源标记，避免误认作宿主隐藏触发指令；Agent 文本使用足够长的代码围栏，避免旧 Markdown 的远程图片 / 应用协议自动触发。媒体引用仅来自经核验后新建的本地媒体 URL。这样保留可读性，但不是旧版富文本像素级复刻。

撤销只影响这次导入生成的新任务；媒体 / 文件字节继续保留，故撤销不等于磁盘空间回收。任务关键字段或消息改变时不自动覆盖 / 删除；工作目录文件也从不递归清理。原子 DB 事务与文件系统不能组成跨介质事务，回执处理崩溃和 ACK 丢失；断电、外部进程篡改目录或伪造文件元数据仍需真实环境验证，不能宣称跨文件强一致快照。源读取上限沿用 M01：单文件 16 MiB、累计 128 MiB；超限项目拒绝导入。

## 验证证据

全部数据为临时合成 fixture，不访问真实用户 HOME / 旧数据，不启动或重启 Electron，不联网调用业务服务；无需新增依赖。Node 22.22.3、pnpm 10.33.2，Vitest 最多 2 workers。

- `pnpm --dir apps/desktop exec vitest run src/main/legacy-olume-import/__tests__ --maxWorkers=2`：**50 / 50 通过**（32 预检 + 16 导入 / 回执 / 导出 + 2 宿主执行拒绝），4.72 秒。导入测试使用真实 `session.importShare`、SQLite、中文 FTS、媒体 bytes / ledger / compensation；未启动生产 DbClient worker。单独 execution 文件曾用 5.89 秒，其中 5.74 秒为共享宿主依赖收集，测试本身 2 ms。
- 严格类型检查：`.codex-audit/legacy-tsconfig.json` 仅列新增模块、相关组件、fixture / 测试及既有环境声明，`pnpm exec tsc -p .codex-audit/legacy-tsconfig.json --pretty false` **通过**。这不是全 Desktop typecheck；全量由总控集成时执行。早期自写逐文件 TypeScript API 诊断器触发编译器内部异常，已弃用，以上结果来自标准 tsc。
- `pnpm check:i18n`：五语言 key 一致，无本批缺失；仓库存量空字符串 / 同英文警告保留。`pnpm check:i18n-glossary`：**通过**，无新增术语违规，存量 proposed 警告 18 条。
- `pnpm ui:check --page legacy-olume-import --case narrow,source-changed,cancel --theme all --locale zh-CN --engine chromium`：**6 / 6 通过**，实际生产组件，包含标题 / 日期、窄窗口、来源变化和取消。
- `pnpm ui:check --page legacy-olume-import --case settings-entry --theme all --locale zh-CN --engine chromium`：**2 / 2 通过**，真实 `LegacyOlumeImportSettings` 从既有 CLI 页面切换、导入和撤销。证据 `.codex-audit/legacy-import-settings-fixed/legacy-olume-import-8Qg5HN/`；之前 fixture 缺少 Router，以及 bridge 对象每次读取产生新引用，已修复 fixture 路由并稳定组件 API 引用。
- 五语言浅深色 changed 场景最终结果见下面收尾记录；截图只在 `.codex-audit/`，不提交大文件。`ui:check` 的完整 SettingsView 外壳、CCAgentSessionView 真任务路由和全应用 native IPC 尚未实测；fixture 没有假装覆盖这些边界。

macOS 本机已运行合成文件 / SQLite / Chromium 流程；Windows / Linux 没有运行环境，未写成“已验证”。已静态检查 path API、真实父目录解析、大小写 / 保留名拒绝、无 Unix Shell 依赖、Windows 不对目录 fsync 的分支；没有新增原生二进制、图标或打包资源。原生 picker / 多窗口真实 Electron、跨平台打包及实际用户副本验收仍待维护者授权后的集成验收。

## 收尾

补充最终证据：来源变更导致准备中断后，重新选择稳定副本可以重试；旧准备文件留在各自摘要目录，避免覆盖。新增回归后，导入测试文件为 **17 / 17 通过**（2.25 秒），与前述 32 个预检、2 个执行边界用例合计 **51 个通过用例**。工作目录的实际归档路径为 `legacy-olume-history/<source-digest>/`。已撤销的同一来源不自动复活，可通过既有回收站恢复。

五语言浅深色 changed 场景 **10 / 10 通过**，命令为 `pnpm ui:check --changed=19716548c5c35fc7cfdcf6aee24cd25e70fc903c --case legacy-import-flow --theme all --locale all --engine chromium`，证据在 `.codex-audit/legacy-import-final-five-locales/changed-nBNRvS/`。取消按钮限定为扫描 / 导入操作后，`--case cancel --theme all` **2 / 2 通过**，证据在 `.codex-audit/legacy-import-cancel-final/legacy-olume-import-4tUXHB/`。最后普通及窄窗浅深色 **4 / 4 通过**，证据在 `.codex-audit/legacy-import-delivery/legacy-olume-import-YyUTHD/`。已目检具名候选、日期、深色导入回执及窄窗排版。

已执行 code-simplifier 审查：共享错误类、明确的快照字段映射、稳定的 renderer bridge 引用、非递归 source reader、明确的导出字段白名单；未抽象新的数据库或运行时。root AGENTS / README / 版本 / lockfile / CHANGELOG 和发布由总控维护，本分支不修改、不推送。

交付截图：`.codex-audit/legacy-import-final-screenshot/legacy-olume-import-JCv6Ma/`，最终普通浅色场景 **1 / 1 通过**；合成报告统计与两条候选一致。
