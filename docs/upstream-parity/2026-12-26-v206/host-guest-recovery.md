# 独立 Host 分享来宾重连与执行电脑续租

2026-12-26，macOS arm64。**两项核心及显式装配已经通过隔离回环，完整运行入口仍未接入。** 默认启动不增加分享权限、IPC 或后台任务。用户原有的桌面分享、名额分配与本地资料路径保持原样。

## 基线和范围

- 从 `e1a945a5a2d1339d63df84cd01c915b084d9c399` 切出 `codex/v206-host-guest-recovery`。已含上次独立 Host 接入 `27ccd471ac`。开工核对工作树和分支，未发现同路径上的重复实施。
- 锁定 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，本地 `olume-audit/v0.1.206`。两项均为该提交祖先。版权归 2026 XD Inc.，Apache-2.0，根目录 LICENSE、NOTICE 与上游 Git 对象一致，分别为 `d645695673` 和 `8a0a725caa`。
- [#24993](https://github.com/makecindy/cindy/commit/ec57ea1b16d449be6eef4bc6ede73cccafe141e4) 从父提交 `a7bab0cd87` 变更重连核心与原测，延续 #23868 的新名单准入规则。[#24978](https://github.com/makecindy/cindy/commit/8d552c98c3aca7323d8ece806760863e9a521cd1) 从 `059f7ce072` 变更六个文件，包含任务执行器、链路类型、原测与来宾出站的默认关闭检查。另核对 #24948 出站合同和 #23337 恢复错误处理。
- 复用工作区 Node 22.22.3、pnpm 10.33.2、TypeScript、tsx、Vitest 3.2.7、ws 和 DeviceLink。不新增依赖，不修改锁文件、清单、包版本、账号存储或启动方式。

## 逐项映射

下表 Host 路径相对 `apps/host/src`，桌面路径相对 `apps/desktop/src`。同名路径均保留上游文件对应关系。

| 行为 | 上游实现与证据 | OLUME 实施与验证 | 状态 |
| --- | --- | --- | --- |
| 中继断开即拒绝来宾，补中止失败有上限 | Host `agent/wave4/providerShareReconnectGateCore.ts` 和同名测试 | 同路径核心只补注释，原测逐字节一致，17 项。旧代次回调、停止、重复断开、上限、并发和日志均覆盖 | direct-port |
| 重连后越过旧的读取序号，须拿到完整新名单 | Host `agent/provider-share-owned.ts`、桌面 `main/device-link/providerShareOwnedSnapshotCore.ts`，属主原测 4 项 | 沿用 `agentNetSharing.ts` 的同结构成员提交类型和现有名单连续性实现，提取成员事件接口。4 项原测逐字节一致 | adapted-port |
| 只中止来宾，刷新已收分享，停止时退订 | Host `assembly/provider-share-command.ts` 167–179、187、224 行与同名测试 | 抽出 `assembly/provider-share-reconnect.ts`，显式注入中继、名单和中止动作。`provider-share-reconnect.test.ts` 复核名单删除、暂停、账号变化、权限及未注册状态。连同前两行共 24 项 | adapted-port |
| 读取已收目录，按账号、资料目录实体和设备控制设置撤权 | Host `agent/provider-share-directory.ts`、`device-link/guarded-read.ts` 和桌面 `providerShareGuestCore.ts` | 同路径目录提取只读合同与拒绝判断，沿用该工作区的共享包源路径。`provider-share-directory.test.ts` 对原版和本地各通过 10 项。无撤权证据时拒绝 | adapted-port |
| 控制设置关闭后旧凭据失效，恢复错误保留阶段 | `packages/maker-shared/src/deviceLinkRevocation.ts`、桌面 `shared/sharedTaskRecovery.ts` 及原测 | 四份文件逐字节一致，6 项撤权及 42 项恢复测试。恢复分类只供显式调用，不启用自动恢复任务 | direct-port |
| 向属主申请，执行电脑验能力后授权，续租和释放按代次核对 | Host `agent/wave4/providerShareTaskExecutorCore.ts`、`providerShareExecutorLinkContract.ts` 及原测 | 同路径核心只补两条清理注释，合同和 81 项原测逐字节一致。包括取消前后、迟到回包、换机、过期、换号、冻结、停止与撤销 | direct-port |
| 发送前复核权限与链路，不能默认注册 | Host `assembly/provider-share-task-executor.ts` 和同名测试，`provider-share-guest-outbound.test.ts` | 直接依赖目录的捕获接口。沿用 12 项原装配断言，替换测试启动与目录夹具。仅提取 `providerShareGuestOutboundCore.ts` 的 3 个类型，新增检查确保发出的 JS 无运行实现，Host 顶层测试入口合计 94 项 | adapted-port |
| 远端拒绝、背压和超时按原错误码分类 | 桌面 `main/remote-agent/controller/runClient.ts` 786–832 行，`runClientReply`、`poll` 和 `agentNetSharing` 测试 | Host `agent/share-link-error.ts` 对接结构化回包，保留内部错误码、脱敏设备、明确未写出时的原因以及 OLUME 品牌。5 项本地测试，另做 680 组码、消息和目标组合差分 | adapted-port |
| 真实协议通过三端回环验证门控与续租 | 上游 Host `test-support/share-directory-fixture.ts` 和桌面 `main/remote-agent/host/runHost.ts` | 桌面 `main/remote-agent/__tests__/hostShareGuestRecovery.test.ts` 使用独立本机 WebSocket 中继、三个 DeviceLink 客户端及两个现有远程 Host 处理器。只有测试显式装配 | adapted-port |
| 完整 Host 对话出站、跨区、持久名额和默认生产接入 | 上游 `provider-share-command.test.ts` 和 `provider-share-task-executor.test.ts` 均明确要求未注册。另有 `providerShareDirectAllocationCore.ts` 及其属主记录依赖 | 本批不引入生产通道，未启用真实授权、云端或跨区服务。普通桌面原路径没有切换 | not-started |

## 入口与失败语义

1. 中继一断，旧来宾捕获立即失效。重连时优先补做中止。若仍失败，依次延迟 1、2、4、8、16、32、60、60 秒，之后每 300 秒一次，每个连接代次至多 512 轮。至多一个待执行计时器。停止或连接换代清掉旧重试，日志只在首次失败、转低频、耗尽时警告。中止成功和重连后发起的完整属主名单读取缺一不可。暂停期间仍允许收紧权限。
2. 任务执行器只通过显式提供的发送接口向属主申请名额，核实设备、代次、租期、执行能力与连接后才提供授权。租期上限 30 分钟，在租期三分之二处续租，最晚 20 分钟。失败从 5 秒退避至 60 秒，只有下一次仍在租期内才重试。到期按 `expired` 结束，换机按 `history` 结束，不默默切换历史。释放前重新捕获授权，最多等待 15 秒。若暂停、换号或失权，禁止写出，等待属主侧租约过期。
3. 当前正式桌面走 `main/remote-agent/controller/service.ts`、`providerShareTaskLocation.ts` 和 `host/service.ts`。本地回环调用 `host/runHost.ts` 的 `handle`、`abortControllers` 与原始请求解析，真实执行 `allocate`、`caps`、`direct-release` 分派。测试让属主断开再连接，两次中止失败后名单已刷新仍拒绝申请，补中止成功才放行。推进测试时钟 20 秒，首次续租失败，再推进 5 秒，续租仍指向原执行电脑，最后释放最新代次，旧授权不可用。
4. 上游装配测试使用临时数据库、HTTP 和 WebSocket，名额与能力回包由夹具给出。本地目录的账号代次、已提交设置和名单响应使用合成数据，保留临时目录实体、真实列表解析和撤权判定。三端回环的名额分配策略、账号和模型仍为替身，没有启动实际推理或在跑的业务任务。租约和重试状态仅在内存中，无新增持久化或迁移，重新装配须重新获取名单和授权。

## 接入限制与回退

- `intentional-divergence`　现有桌面 `runClient.ts` 的 `open`、`callWithId` 缺少 v206 对话出站依赖的发送前校验及取消参数。保留现有桌面全局行为，仅给本批提供需要的三种类型和局部错误转换。结构化回包无法携带上游进程内 WeakMap 诊断。后续应连同原出站实现和测试整体核验，再切回共用接口。
- `intentional-divergence`　用窄接口提供重连装配，未打包整个成员写入、分享命令和清理链。默认设置缺少可验证撤权记录时继续拒绝。正式接入前仍须核验属主分配日志、名额重启恢复、发送前取消、跨区和真实账号权限。若回退此批，撤回新增文件即可，原始资料与业务入口无需回迁。
- macOS arm64 已验证。Windows 和 Linux 仅静态核对模块、路径、计时器、临时文件清理与授权拒绝分支。使用 `node:path`、真实目录身份和本机动态端口，不引入平台 Shell、外部进程、图标或打包资源。未在这些系统实测，未启动 Electron、未验证真实跨机、实际中继、正式云端、安装包或发布流程。

## 复验记录

**上游原测**　先在固定提交的隔离副本运行相应分组。Host 用上游 `test-region.mjs`、tsx 和 `register-raw.mjs` 三个加载器，桌面用 Vitest 的临时用户目录、Electron 替身与 `original-fs` 映射。首次运行因归档缺少资源和 sqlite-vec 失败。核对原归档 583 份资源与上游 LFS 指针后仅在隔离副本恢复，未更换版本。

| 分组 | 通过 | 选择范围 |
| --- | ---: | --- |
| 重连、执行电脑、属主名单 | 102 | 17 + 81 + 4，三个原文件 |
| 分享命令 | 7 | 仅重连与默认关闭场景 |
| 执行电脑、来宾出站装配及相关依赖 | 91 | 12 + 14 + 6 + 29 + 30，重复两轮，按单轮计 |
| 恢复错误和撤权 | 48 | 42 + 6 |
| 远端回包与可重试条件 | 79 | runClientReply 58，poll 选择 16，agentNetSharing 选择 5。后两组另有 50、208 项未选 |

共 327 项上游测试。另将 10 项本地目录断言对照原目录执行，核对 680 组结构化错误回包，除品牌替换外错误码与消息一致，均不重复计数。以下是上游 Host 在 `apps/host` 下使用的分组和筛选条件，需准备对应版本资源和扩展。

```zsh
host_tests=(node --import ./src/loaders/test-region.mjs --import tsx --import ./src/loaders/register-raw.mjs --test --test-concurrency=1)
"${host_tests[@]}" src/agent/wave4/providerShare{ReconnectGateCore,TaskExecutorCore}.test.ts
"${host_tests[@]}" src/agent/provider-share-owned.test.ts
"${host_tests[@]}" --test-name-pattern='the share command composition stays dormant|a relay drop shuts|a member removed while|the gate stays shut|stopping the command|a reconnect republishes' src/assembly/provider-share-command.test.ts
"${host_tests[@]}" src/assembly/provider-share-{task-executor,guest-outbound}.test.ts
"${host_tests[@]}" src/agent/wave4/providerShare{Access,GuestOutbound,ExecutorProof}Core.test.ts
```

**本仓复验**　Host 全套 308 项，桌面 13 文件 385 项、禁用统计 1 项，共享包 6 项，共 700 项通过，无跳过。三个包的类型检查、改动 TS 的 ESLint、测试规范和品牌检查通过。单独运行新回环文件耗时 3.85 秒，用例 32 毫秒。首轮回环夹具缺少握手字段导致超时，按协议补齐后验证通过。既有 `roundtrip.test.ts` 在工作树深层临时路径下有 1 项读取失败，同次运行见本机套接字路径截短。保留原用例，换成短路径的隔离目录，先复验该项再复跑全部 13 个文件。没有修订长临时路径下的旧行为。

复验使用空白 HOME、CODEX_HOME 和临时目录，未加载真实凭据。以下为工作树根目录的 zsh 命令。先准备清单与锁文件对应的现有依赖。

```zsh
(
set -e
work=$(mktemp -d /private/tmp/olume-rpc.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
export HOME="$work/profile" CODEX_HOME="$work/profile/.codex" TMPDIR="$work" XDT_ISOLATED=1
export ELECTRON_SKIP_BINARY_DOWNLOAD=1 ELECTRON_OVERRIDE_DIST_PATH="$work/no-electron" XDT_SKIP_AGENT_BIN_INSTALL=1
mkdir -p "$CODEX_HOME"
pnpm --filter @olume/host-storage-probe test
pnpm --filter @olume/host-storage-probe typecheck
pnpm --filter desktop typecheck
(cd packages/maker-shared && pnpm exec tsc --noEmit -p tsconfig.json && pnpm exec vitest run --maxWorkers=1 --minWorkers=1 src/deviceLinkRevocation.test.ts)
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 \
  src/shared/__tests__/sharedTaskRecovery.test.ts \
  src/main/remote-agent/__tests__/{guestHost,hostLifecycle,hostShareGuestRecovery,roundtrip,runClientClose,runClientReply}.test.ts \
  src/main/device-link/__tests__/{providerShareDelegationChecks,providerShareDispatch,providerShareGuestPrefs,providerShareManagement,providerShareInvokeIpc,providerShareCrossRegion}.test.ts)
(cd apps/desktop && pnpm exec vitest run --maxWorkers=1 --minWorkers=1 src/main/__tests__/olumeAnalyticsDisabled.test.ts)
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
pnpm check:brand-terminology
)
```

本机忽略目录 `.codex-audit/guest206/` 内保留本次日志与上游复验脚本。装配和错误分组可用 `zsh .codex-audit/guest206/up-probes/repeat.zsh` 与 `zsh .codex-audit/guest206/up-probes/repeat-errors.zsh` 复跑。依赖隔离副本，本批不提交这些临时资源。
