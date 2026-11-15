# Cindy v0.1.136 桌面版本探测追评

2026-11-15 14:35（北京时间）从 GitHub API 核验 `makecindy/cindy`。最新正式版为 `v0.1.136 @7227e8311a2d782f399323b21483c072fb1353b8`，发布于 2026-11-13 11:10。固定标签的 LICENSE 为 Apache-2.0，blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。同次查询 main 为 `7929cbb6105d49d74998e5989db786b9081520b3`，单独记录。仓库身份已核实，当时 10,135 stars，最后 push 为 2026-11-15 14:33。 [正式发行](https://github.com/makecindy/cindy/releases/tag/v0.1.136) · [固定 LICENSE](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/LICENSE)

此前桌面专项基线为 `v0.1.128 @9d62b213c960c63daa46996de8a606965f2f2299`。GitHub 比较有 2,935 个新增提交，本地 Git 比较覆盖 6,451 个变化路径，其中 `apps/desktop` 3,457 个。移动 H5 的独立上游基线 `v0.1.130 @999f7b8b415b17d246acaed7fe07880439fcaf72` 到 v0.1.136 有 526 个 `apps/mobile` 变化路径。本批只关闭版本探测子链路，整体桌面和移动对齐继续分批。 [正式版源代码范围](https://github.com/makecindy/cindy/compare/v0.1.128...v0.1.136)

## 行为及代码映射

在 Linux 运行环境准备、通用版本比较及「关于」页查询中，Codex CLI 的 `--version` 本身可能生成辅助文件。上游把探测所需的目录限制到单次子进程，在成功、失败及取消后清理。两个来源提交均为 v0.1.136 的祖先。 [通用探测和关于页来源](https://github.com/makecindy/cindy/commit/bad3b09cea223143dc7186e8a132d6588580b637) · [Linux 回退来源](https://github.com/makecindy/cindy/commit/94d69c968314)

| 上游行为 | 上游与 OLUME 路径和证据 | 实施状态 |
| --- | --- | --- |
| 启动和版本选型 | `apps/desktop/src/main/agent-binaries/index.ts` 与 Pi 内核管理已有 `probeBinaryVersion` 调用，共用 `binary-version-probe.ts`。子进程显式注入临时 `CODEX_HOME`，五秒默认超时和 64 KiB 输出上限，保留语义版本比较、错误返回空及取消行为。原 `binary-version-probe.test.ts` 验证成功、错误及目录清理，OLUME 既有的真实 Node 版本探测测试继续保留。 | `direct-port` |
| Linux 受管二进制回退 | `agent-binaries/linux-runtime-fallback.ts` 的准备入口经私有、系统、旧缓存或下载检查调用 `readExecutableVersion`。它统一走隔离探测并保留原十五秒超时、取消异常、执行权限检查及下载校验。原 `linuxRuntimeMigration.test.ts` 覆盖本地命中与取消，验证临时写入清理且无需网络下载。 | `adapted-port` |
| 关于页与桥接 | 原 renderer → preload → `maker:agent:binary-version` IPC → `maker-ipc/binary-version.ts`。主进程沿用版本缓存和手动查新逻辑，调用同一探测函数并继续读取首行。原 `binaryVersionIpc.test.ts` 验证真实 handler 链路传入临时目录并清理。 | `adapted-port` |

上游共享读取函数会截取首行。OLUME 的 Linux 回退原本允许前置诊断行后出现有效固定版本，因此共享函数保留完整的 `stdout || stderr`，普通语义版本解析与关于页继续选择首行。新增 Linux 回归在上游原始实现失败，在保留既有解析行为的实现通过。超时、输出来源优先级和错误返回均沿原链路。关于页及 Linux 回退采用上游共享探测的 64 KiB 输出上限，替代 Node 默认上限。超过该值的版本进程按原方式报告探测失败。

先把上游原测试跑在 OLUME 旧实现上，五项新增回归失败。引入实现后运行 `pnpm --filter desktop exec vitest run src/main/agent-binaries/__tests__ src/main/maker-ipc/__tests__/binaryVersionIpc.test.ts --maxWorkers=2`，15 个文件共 194 项通过、1 项原有跳过。额外扩展到 `src/main/__tests__/agentBinaryLinuxPrepare.test.ts` 时，`peekNeedsDownload` 有两项 mock 调用次数断言失败，恢复 OLUME 本轮前源码后同两项复现（20 通过、2 失败）。这两项属于单独的启动下载策略，保留待跟踪。可读性复核保留单一的隔离探测与原错误合同，Shell 查找入口继续负责 PATH 查询。本批复用现有依赖，没有持久数据迁移。实机运行、签名和发布另验。

## 后续上游差异

| 源码发现 | 下批处理 |
| --- | --- |
| 模型组由 `apps/desktop/src/renderer/components/new-chat/ModelGroupsPickerSection.tsx`、`renderer/features/model-groups/modelGroupsClient.ts` 经 `preload/preload.ts` 到 `main/model-groups/{ipc,store,resolver,pick,routeFor,sessionBindings}.ts`，配额查询涉及 `main/provider-group/usage.ts`。来源提交包括 `fd5147b909`、`b745bcfc03`、`444f22737c`。 | `not-started`。按正式标签直接复用端到端代码与测试，先和 OLUME 官方模型的授权、配额及共享路径做合同对照。模型网关上线验收独立推进。 |
| 首次使用引导由 `apps/desktop/src/renderer/features/first-run-guide/{FirstRunGuide.tsx,firstRunGuideStore.ts}`、`renderer/contexts/AuthContext.tsx`、`renderer/hooks/useProviderOnboarding.ts` 到 `main/setup-migration/{register,service}.ts` 及 `main/legacyUserDataMigration.ts`。来源为 `b306f8ee0d` 及后续 `7abad7307a`、`c84fbf47a6`、`452ea675bf`。 | `not-started`。与现有旧版导入权限、本机模式、已有用户会话和自有云入口一起验收。 |
| 群项目由 `apps/desktop/src/renderer/features/bots/ChatGroupSettings.tsx` 到 `main/maker-ipc/{botGroupChatService,chatServer,chatServerWorkspaces,groupProjectCheckout,groupProjectFolder,groupTaskCards}.ts`，更新 `packages/maker-shared/src/botGroupChat.ts` 及本地事务。来源包括 `da4e083acd`、`759f50c738`、`2e37e982ca`。 | `not-started`。对照 OLUME 云群的任务投递、成员授权和重启恢复，云协议和真实设备验收跟随整组变化。 |
| 离线启动 `b1c5d88705` 还涉及后台准备、Maker 延迟运行时、三个引擎 readiness、UI 和跨包测试。Agent-Net 账号切换修复 `94475474ec` 依赖现分支尚未接入的 `agentNetOfficial.ts` 和 `agentNetRuntime.ts`。 | `not-started`。按独立完整链路移植；跨设备部分需先锁定 OLUME 自有服务和授权合同。 |
| 移动端变化涉及 `apps/mobile/src/auth/AuthContext.tsx`、`app/sessions/[sessionId].tsx`、`src/device-link/peerFileTransport.tsx`、`src/session/SessionPaneDivider.tsx` 和 `src/notifications/TaskBadgeBridge.tsx`。 | `not-started`。H5 先把授权、会话读写和同源文件入口对齐独立仓。原生角标与系统推送继续暂缓。 |
| 同一 PR 的认证资源延迟初始化与插件扩展属于独立链路。 | `not-started`。保留现有自有云、品牌与 TapDB 禁用范围。 |

本批未要求数据回迁。若代码需回撤，撤销这一批桌面变更即可恢复原选择流程，并重新检查已知的版本探测写入风险。
