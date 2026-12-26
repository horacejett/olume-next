# 独立 Host 接入受控桌面窗口

2026-12-26，macOS arm64。**合成资料下的桌面接入已实测，正式资料接管仍未完成。** 现有 CLI 的 `local` 模式可以通过桌面应用入口打开独立 Electron 窗口。默认只读。普通启动、已安装版和在用资料不切换。

## 版本和来源

- 由 `311f3d873a43e56c9cffede166009828044468db` 切出 `codex/v206-host-attach`，快进到 `dff218e740a52b75477badd4ea5cc910d0d58f8e`。保留已合入的 v198 窗口委托和共用的可见度规则。
- 上游锁定 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，本地 `olume-audit/v0.1.206`。版权归 2026 XD Inc.，Apache-2.0。对照 Git 树校验 25,096 份源码和补充配置。共用仓库 LICENSE 与 NOTICE，分别与上游 Git 对象 `d645695673349e3947e8e5ae42332d0ac3164cd7`、`8a0a725caa23a95d89f25fdd6475d847c12501f3` 一致。
- Node 22.22.3、pnpm 10.33.2、Electron 42.11.12。使用现有工作区及锁定依赖。没有修改依赖、包版本或集成清单。

## 从启动到断开的对应关系

下表桌面路径相对 `apps/desktop/src/`，Host 路径相对 `apps/host/src/`。

| 行为 | v206 入口和测试 | OLUME 实现和验收 | 状态 |
| --- | --- | --- | --- |
| 启动选择与写入目录 | `main/index.ts` 167–224、479–501、528，`main/attachedClientDataCore.ts`，`schemePrivileges`、`attachedClientDataIsolation` | `main/index.ts` 在日志和普通引导前选择 `hostClientStartup.ts`。沿用已有目录校验和上游 Electron 三项路径设置，只接受父进程预建的临时目录。见 `hostClientStartup.test.ts`、`isolatedOnProductionProfileStartup.test.ts`。 | adapted-port |
| 启动身份与授权 | `main/host-cutover-launch.ts` 66–123、169–220，`main/bootstrap-electron.ts` 1769–1785，`production-cutover-wiring` | Host `cli.ts`、`desktop-launch.ts` 通过继承管道传一份受限交接。桌面 `main/hostClientHandoff.ts` 调用已有 `host-ipc-client.ts`，复核父进程、控制目录、令牌文件、端点文件、回环实例、合成账号与代次。见 `desktop-launch.test.ts` 和 `hostClientStartup.test.ts`。 | adapted-port |
| 窗口与委托 | `main/bootstrap-electron.ts` 1983、2431–2444、3527，`main/host-ipc-proxy.ts` 586–620、671–681，`hostIpcProxy`、`delegatedHostAuth` | `main/hostClientWindow.ts` 复用 `desktopStartupLifecycle`、`markAppContentWindow` 与可信主文档核验。使用窗口专属的 `host-ipc-proxy.ts`、`host-delegation.ts` 和独立 preload。首屏读取成功才通知 CLI。见 `hostIpcProxy.test.ts`、`csp.test.ts`、`hostClientEntry.test.tsx`。 | adapted-port |
| 主题和最小界面 | `main/window-theme-mode-store.ts` 128–135，`main/localDb/index.ts` 135–144，`hostClientMode`、`useTheme` | 保留主题快照读取、品牌组件和暂停队列投影。普通引导会注册本地写入，受控窗口仅载入 `renderer/host-client-entry.tsx`，只列活动会话前 100 条，支持刷新、查看、授权新增和移除。新界面没有登录、模型发送、设置写入或任务恢复入口。见 `hostClientEntry.test.tsx`。 | intentional-divergence |
| 断开和重开 | `main/bootstrap-electron.ts` 3218–3235，`main/host-ipc-proxy.ts` 1326–1350，`hostConnectionRecovery` | 父进程退出即关闭。Host 退出或请求时检测到身份失效，先撤权再清空会话、草稿和队列。旧页不能重绑。必须显式重开以重新核验身份，不重试读写。见 `desktop-launch.test.ts`、`hostIpcProxy.test.ts` 和实窗。 | intentional-divergence |
| 正式账号与资料交接 | `main/host-cutover-launch.ts`、`profileHandoverRecovery`、`handover-admission` | 合成入口不实现发行签名、正式资料迁移和真实登录交接。Host `server.mjs` 保留 `clientHandoffReady: false`。未开放跨机恢复、正式调度或完整工作台。 | not-started |

管道只适用于本地合成进程，不能替代发行版的信任机制。专用窗口不接收外部服务地址、账户凭据或任意资料路径。窗口与 CLI 同时改动时，合并后的消息可能沿用原编号。为避免旧窗口按编号误删，显式可编辑时仅允许窗口修改暂停队列。退出可编辑窗口即可恢复 CLI 写入。只读窗口可与 CLI 并用。

## 复验

1. 上游原测试两次各过 305 项，桌面 278，Host 27。桌面使用 Electron 替身，真实本机套接字映射到隔离目录。仅选择相关身份恢复用例，未选 125 项，Windows 专项实机用例跳过 1 项。与本仓计数分开。
2. 本仓 Host 完整测试 169 项通过，桌面定向 31 个文件 381 项通过，覆盖普通启动、账号边界、主题、断线、权限、远程调用隔离和统计禁用。两端类型检查、改动 TS/TSX 的 ESLint、测试规范和品牌术语检查通过。原钥匙串测试中的旧应用名按当前 `OLUMENextDev` 纠正，未改钥匙串实现。
3. 使用仓库 Forge 的生产模式配置定向构建 main、专用 preload 和 main_window。静态依赖检查确认入口与受控窗口均未提前加载普通 `bootstrap-electron.ts`。没有运行整包安装、签名或发布。
4. macOS 真机通过下方 CLI 验证两个不同的 Host 进程和两个独立 Electron 窗口。另用临时观察管道加载同一主进程产物，验证浅深色、900×610 和 590×440 外窗、减少动态效果、Tab 和 Enter、只读直调拒写、可编辑增删、重启读回、重载关闭、端点文件同内容替换后再请求清屏。额外通过 CLI 对 8 种并发改写逐一验证拒绝和关窗后恢复。实测未连接生产服务、真实 IM、账户或计费。
5. Windows 和 Linux 只检查平台分支、路径和拒绝行为。启动器仅允许 macOS 源码构建，直接启动子进程，不用 Shell，不改变图标或安装资源。已安装版和其他系统不开放入口，未做实机、安装包或普通账号登录验证。

在已有依赖的工作树中，使用隔离的测试目录运行以下命令。桌面筛选命令使用 zsh 的花括号展开。

```zsh
pnpm --filter @olume/host-storage-probe test
pnpm --filter @olume/host-storage-probe typecheck
pnpm --filter desktop typecheck
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
pnpm check:brand-terminology
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 \
  src/main/__tests__/{hostIpcProxy,hostClientStartup,browserRuntimeDirStartup,isolatedOnProductionProfileStartup,officialProfileMigrationPolicy.contract,officialProfileMigrationPolicy,devCliFlags,devKeychainName,devKeychainMarkerIo,devStartupStatus,regionUserData,singleInstanceStartupWiring,windowFocusClassifier,webview-security,appearanceSettingsIpcSecurity,appearanceSettingsReader,hostAttachConsistencyCore,hostQueueProjection,attachedClientDataIsolation,window-theme-mode-store,olumeAnalyticsDisabled,invokeCaptureHealthOrdering}.test.ts \
  src/main/localDb/ipc/__tests__/sessionsRestoreIfArchived.test.ts \
  src/renderer/features/cc-agent/__tests__/InterruptedTasksResumeDialog.test.tsx \
  src/renderer/hooks/__tests__/usePendingAlertAttention.test.ts \
  src/main/security/__tests__/trustedAppRenderer.test.ts \
  src/renderer/__tests__/olumeTapdbDisabled.test.ts \
  src/main/security/__tests__/csp.test.ts \
  src/renderer/__tests__/{hostClientEntry.test.tsx,resourceUsageEntryIsolation.test.ts} \
  src/main/device-link/__tests__/linkTrafficHostWiring.test.ts)
```

macOS 工作树应先准备桌面源码产物，完整源码构建入口是 `pnpm build:bundles`。在 `pnpm --silent --filter @olume/host-storage-probe run cli local` 中逐行输入，每次等到回执再继续。

```jsonl
{"op":"create","title":"本机任务 · 核对工作记录"}
{"op":"enqueue","clientId":"fixture","text":"这是一条已暂停的合成输入。"}
{"op":"desktop-open"}
{"op":"restart"}
{"op":"desktop-open","allowQueueEdits":true}
{"op":"desktop-close"}
```

预期窗口首次只读，重启后旧窗口显示断开。授权重开后可以修改仍保持暂停的队列，关闭后返回 CLI。写入未确认时须先刷新核对。结束 CLI 后临时资料清理。回退时关闭受控窗口、退出 CLI 并使用原桌面启动方式，无需迁移或还原在用资料。
