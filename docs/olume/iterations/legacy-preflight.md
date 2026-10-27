# M01：旧 OLume 只读预检

> 总控整合补记（2026-10-27）：本批已通过 `cc20b905b012eb8a168a2627374ed929c427b137` 合入 `codex/olume-foundation`，专项原分支已同步 GitHub。版本、完整桌面类型检查、公共测试卫生基线与文档收尾已完成，详见 [统一验收](../ACCEPTANCE.md)。下文保留专项交付时的记录，“待总控”事项以此补记为准。

2026-10-27。状态：M01 首批独立预检模块已实现，定向验证通过；M02 正式导入仍未实现。等待总控整合，不代表桌面已有导入入口。

- 工作树：`OLume-next-worktrees/legacy-preflight`；分支 `codex/legacy-preflight`。
- 开发基线：`d69e1767d89023bc89a00d5b1af325863068ba9d`。
- 旧仓源码基线：`horacejett/OLume`，`26227bf615c7ec290e6e65731e0e91adb3d358db`，Apache-2.0；核验日期 2026-10-27。
- 底座基线：Cindy `v0.1.115`，`6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。
- 前置源码链路与差异：[归档调研](../../upstream-parity/2026-10-27/data-migration.md)。
- 独占改动：`apps/desktop/src/main/legacy-olume-import/` 与本文件。公共版本、状态、CHANGELOG 和整仓类型检查由总控整合。

## API 与报告合同

公开入口：`apps/desktop/src/main/legacy-olume-import/index.ts` 的 `scanLegacyOlume(options): Promise<PreflightReport>`。仅从所给目录读取固定清单及经校验的索引引用；不默认寻找 HOME，也不导出通用文件读取 API。

```ts
import { scanLegacyOlume } from './legacy-olume-import/index.js';

// selectedDirectory 由未来调用方显式选择；不得默认填真实用户 HOME。
const report = await scanLegacyOlume({ sourcePath: selectedDirectory });
// 可选：signal 和只能降低默认预算的 limits。
// 检查 inventoryComplete、reasons、sources 和 items；此返回值不能用于执行导入。
```

- `mode: 'dry-run'`、`importImplemented: false` 是固定合同。`importable` 目前仅表示附件引用指向存在且尺寸一致的普通文件，仍带 `ATTACHMENT_METADATA_ONLY`，没有读取、校验其内容或写入目标媒体库。
- `sources` 返回固定格式标签、版本、已解析索引条目数及原因；缺失与未知版本分开。发现类条目的 `records: null` 表示数量未解析，不能解释为零。
- `items` 使用本次扫描内的匿名序号，返回类别、处置状态、原因码、依赖、必要计数。`totals` 只统计条目，不能把目录发现条目数量当成内部实体总数。匿名序号依赖索引顺序，不是未来幂等映射 ID。
- 依赖的 `present` 只表示存在对应源条目；`missing` 与 `unverified` 区分缺件和无法确认；外部路径为 `requires-selection`，从不跨根读取。
- 历史返回 `historyReadable: candidate/partial/no`、`contextRebuild: candidate/blocked` 与恒定 `nativeResume: unverified`。所有历史都带转换、上下文重建尚未实现和原生续跑未验证的原因码。候选不等于已渲染或可执行。
- `inventoryComplete` 只指本批支持的清点未因来源错误、变化、取消或资源上限中止；不表示全部类别实现，也不表示每项数据无损。所有缺件、部分历史和未支持项仍须检查。未知版本使其为 false。
- 相同静态来源和选项重复扫描返回相同报告；不包含运行时刻、源路径、源 ID、标题、消息、工具参数、URL、密文、原始错误或堆栈。

不接 IPC/UI，不建数据库或目标目录，不解密凭证，不运行旧读取器，不启动模型、MCP、Bot、任务或网络。只使用合成测试数据；本批没有访问实际用户数据。

## 行为、源码与实施状态

下面“状态”指本批预检适配，不代表对应类别已经迁移。旧源码路径以旧仓根为准；新源码均位于 `apps/desktop/src/main/legacy-olume-import/`。完整入口→UI→IPC→服务→持久化→运行时链路见前置报告 E01–E13。

| 来源行为与证据 | 本批实现/测试 | 状态与未完成项 |
| --- | --- | --- |
| `config-paths.ts` 会创建/迁移根目录；`safe-file.ts` 会提升 tmp/bak；索引读取会回写版本（E01/E13） | `reader.ts` 只读句柄、路径检查、预算、前后复验；`index.ts` 仅发现恢复候选；BDD 检查文件内容、目录树、mtime/ctime 不变 | `intentional-divergence`：不复用有写副作用的读取器，不自动修复。以后恢复应单独获准并实现，不能解除本入口只读合同 |
| `packages/shared/src/types/chat.ts`、`conversation-manager.ts`；v1 索引与 JSONL（E02） | `index.ts` 索引/依赖，`records.ts` 逐行识别；BDD 正常、坏行、缺件、未知版本、重复 ID、孤儿文件 | `adapted-port`：保留旧格式识别与损坏事实，移除旧读取器的恢复/日志副作用；消息转换、目标写入 `not-started` |
| `types/agent.ts`、`agent-session-manager.ts` 旧 role 与 SDK type 两种历史，以及 `sanitizeOversizedMessage`（E03/E04） | `records.ts` 已知分块结构检查、坏行定位、嵌套截断、旧截断提示、synthetic/replay/子代理复核；BDD 实际嵌套截断格式 | `adapted-port`：只读识别；原生 transcript、分支、usage、工具配对、合成消息投影、可视渲染和续跑均 `not-started`，原生续跑验证 `blocked` |
| `attachment-service.ts`、`packages/shared/src/types/chat.ts` 的会话内相对路径（E02） | `index.ts` 引用去重、普通文件/尺寸核验、缺失与逃逸报告；BDD 跨会话/遍历/缺失/尺寸不符/大小写碰撞 | `adapted-port`：不读媒体内容；内容摘要、格式探测、内嵌图片提取、孤儿附件清点和 media ledger `not-started` |
| `types/channel.ts`、`channel-wire.ts`、`channel-config-migrations.ts`（E06） | v1–v3 识别；`records.ts` 当前结构、provider 枚举、个人/托管、OAuth 的非联网分析；BDD 凭证哨兵、托管隔离、旧版本 | `adapted-port`：旧版字段需符合已知结构，否则明确报损坏；不执行旧迁移。不选择运行引擎、不复用密文；实际协议/模型转换、授权 `not-started` |
| `types/automation.ts`、`automation-manager.ts`、`utils/automation-schedule.ts`（E05） | v1–v4 识别，v4 五类调度形态校验；时区、月末夹日、interval 窗口、次数、daily 默认、通知和 once 差异；BDD 各分支 | `adapted-port`：仅给差异与未来 paused 策略。v1–v3 待专用迁移；不计算 cron/nextRunAt、DST、补跑或重试，正式转换 `not-started` |
| 工作区 v1/v2、`agent-workspace-manager.ts` 的 MCP/skills/memory（E07/E09） | 仅索引 ID/slug 与固定路径存在性；不读 mcp.json 或执行 SKILL.md；覆盖 `workspace-files/.context`、`.claude/memory` | 发现边界 `intentional-divergence`；字段转换、目录内容计数与会话级上下文遍历 `not-started` |
| `bots/store.ts` 的 record schemaVersion 1（E08） | 发现 Bot 记录、验证顶层版本/profile、会话与工作区依赖；BDD 不启用运行时 | 发现边界 `intentional-divergence`；Bot 内容快照、记忆分片、任务/回执、版本、头像与生命周期转换 `not-started` |
| `knowledge-source-store.ts` v1、`meeting-store.ts` 索引 v1（E10/E11） | 仅索引数量/ID；知识源重新授权提示与目标功能缺口。cache/setting 仅 stat | 发现边界 `intentional-divergence`；详情、录音、缓存内容和功能恢复 `blocked`，不能将索引识别称作完整解析 |
| `bot-groups/context.ts`→`store.ts` 的 `bot-groups/state.json`；`bot-routines/service.ts`→`store.ts` 的 `bot-routines/routines.json` | 与 planning.db、视频任务、IM/登录配置等一起仅 stat | 发现边界 `intentional-divergence`；不打开 SQLite、不读令牌、不触发群/例程；语义转换 `not-started` |
| `migration-service.ts` 的 `.olume-backup` / `.olume-share`（E12） | 入口立即返回 `ARCHIVE_NOT_SUPPORTED` | 归档解析、密码信封、完整性和解压安全 `not-started`，不伪装成新版分享格式 |

新模块没有逐字复制旧服务实现，也没有调用旧库；适配对象是锁定版本的文件合同。旧读写耦合的测试不能原样用于本次只读入口，采用合成 BDD 覆盖这些行为；许可证与既有版权文件保持不动。本批没有启动旧/新真实应用或复现真实引擎续跑，相关限制保留。

## 读取边界与限制

- 源目录必须为绝对路径；拒绝相对路径、`..`、UNC/设备/URI 路径、符号链接祖先、文件链接、特殊文件和被读取文件的硬链接。派生路径分段白名单使用可移植 ASCII 名称，并拒绝 Windows 保留设备名、冒号、反斜杠与尾点；不支持的名称明确拒绝，不能静默改名。
- JSON/JSONL 文件最多 16 MiB，累计读取 128 MiB，观察路径最多 2,000，单索引/目录最多 5,000 项，报告最多 20,000 项；每行 512 KiB、每文件 100,000 行、JSON 深度 32。限制只能降低。超过任一预算返回 `LIMIT_EXCEEDED`，保留已经得到的部分报告。
- JSONL 在有界读取后逐行分析，坏行隔离；最多保留 50 个行级问题，坏行与未知消息总数另计。不是无限文件的流式扫描器；超大正常历史也会明确中止，后续可增加流式方案。
- 读取使用只读、可用时 O_NOFOLLOW/O_NONBLOCK，打开前后检查身份/元数据，结束时复验已观察路径；发现变动返回 `SOURCE_CHANGED`。不提供跨文件一致快照、内容摘要或对恶意并发目录交换的 OS 沙箱保证，后续提交阶段须使用稳定来源副本并重新校验。
- 只读指不写文件/配置/数据库；操作系统可能更新 atime。本批测试断言内容、树、mtime/ctime，不声称 atime 不变。
- 不访问外部附件路径，不读取实际 HOME、系统凭证或 CLI 授权文件；没有网络/子进程/运行时依赖。显式选择的挂载目录是否为网络文件系统不能由本模块可靠判断；UNC 拒绝不等于所有网络挂载都已识别。
- 固定清单之外的旧目录没有全量递归发现；孤儿历史只列条目，不读取。Bot 数量是顶层候选记录数，技能/MCP/原生会话目录只发现存在性。会议详情缺失等尚未检查，不能宣称全量数据完整。
- 当前未接用户可达入口。未来 IPC 必须自己完成来源选择与特权边界设计，不能将内部 reader 作为任意路径读文件接口暴露。

## 验证证据

环境：macOS，本 worktree 的独立锁定依赖；Node 22.22.3 / pnpm 10.33.2。先确认 `.codex-audit/dependencies-ready`，本批没有安装、重建或改动依赖。

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:$PATH"
pnpm --dir apps/desktop exec vitest run src/main/legacy-olume-import/__tests__/preflight.test.ts --maxWorkers=2
pnpm --dir apps/desktop exec tsc --noEmit --target ESNext --module ESNext --moduleResolution bundler --strict --esModuleInterop --skipLibCheck --types node,vitest/globals src/main/legacy-olume-import/index.ts src/main/legacy-olume-import/__tests__/preflight.test.ts
pnpm --dir apps/desktop exec prettier --check src/main/legacy-olume-import
git diff --cached --check
```

最终 **32 项通过**（2026-10-27 21:31，Vitest 总耗时 411 ms，测试执行 229 ms）。本模块及测试独立严格类型检查通过，Prettier 检查通过。代码复核后补充源删除、依赖缺件、嵌套截断、大小写路径碰撞及 JSONL 末行预算回归。测试只用 `os.tmpdir()` / `mkdtemp` 创建的合成目录，结束后可靠清理；真实链接测试在本机运行。来源变动、元数据与内容不变、未知版本、资源上限、保密哨兵、调度差异均从公开 API 验证。

按 code-simplifier 复核了本批文件：统一错误到固定原因码；将依赖状态收敛到扫描末尾，避免遍历顺序影响结果；不建立插件式解析框架，不引入新依赖。全桌面类型检查、构建与共享版本更新交由总控；本批未跑整仓测试或真实应用。Windows/Linux 仅静态考虑路径、无 native/子进程调用和句柄关闭，未在对应系统运行，不能称为跨平台已验收。未改打包配置，本入口尚未注册到应用。

## 总控整合与后续工作

- 受影响包：`apps/desktop`（建议由总控递增 patch）；根 CHANGELOG/README/AGENTS/PROJECT-STATE 未在此分支改动。
- 建议 CHANGELOG：新增旧 OLume 数据的独立只读预检，支持历史、附件引用、外部模型配置、调度差异与其他存储边界发现；合成 BDD 和模块类型检查通过。尚未提供桌面入口、实际导入、凭证迁移或原生续跑。
- M01 交付范围完成；完整导入专项仍为部分完成。后续先确认 Q04 的导入范围和凭证路线，再分批实现目标 owner/路径选择、转换、备份、幂等、事务/媒体账本、恢复、撤销及 paused 调度验收。归档与超大历史也需独立版本化解析。
- 本分支仅作 DCO 本地提交，不 push、不合并其他分支；总控负责集成、统一检查和远端同步。最终 SHA 以提交后的交接消息为准，避免文档自引用未生成的 commit。
