# 桌面收件箱宿主、离线补扫与回执

2026-12-21 在 macOS 上核验。**部分完成，正式入口继续关闭。** 桌面已经在真实启动路径注入宿主，并接入账户就绪、退出、WebSocket 通知和任务回执。主进程尚无已验收的授权签发方。只有隔离测试提供完整授权，不能据此宣布线上可用。

## 基线和来源

- 桌面专用分支 `codex/v192-inbox-host-next` 从 `4c171a00e970b6adc51286504fde51dc20837bb4` 建立。未合入其他专项。根文档、版本和主线整合由总控处理。
- [makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192) 标签和本机 `olume-audit/v0.1.192` 均为 [1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)。GitHub releases/latest 和远端标签交叉核对，至本次核查仍为正式版，后续 beta 不纳入。Apache-2.0，Copyright 2026 XD Inc.，根 LICENSE 和 NOTICE 与该提交的 Git 对象一致。保留已有 OLUME 品牌、中文与 TapDB 关闭状态。
- 独立云只读快照 `650b7827a1775cd37ca051d10e285de1d0aa8764`。复用 `services/companion-cloud/{testHarness,authorizationTestHarness,inbox,model,realtime}.ts`。临时服务只绑定 127.0.0.1。沿用[上一轮的协议、工具与界面证据](../../olume/peer-inbox-v192/README.md)，本批覆盖该文末尾的宿主和消息路径。

## 行为和源码对应

下表的桌面路径相对 `apps/desktop/src/main/`。新增内容沿用现有 IPC、账户偏好、任务表和按所有者隔离的 `peer-inbox.json`，没有新增存储格式、迁移或打包资源。

| 用户动作或时序 | 上游或云端对应 | OLUME 实现及证据 | 状态 |
| --- | --- | --- | --- |
| 已登录后注册 Maker，或注册后账号模型才就绪 | 上游 `maker-ipc/register.ts` 12893、17429 行，`peer-inbox/peerInbox.desktop.ts` | `bootstrap-electron.ts` 的 `registerMakerCoreIpc` 和两条账户就绪路径接入 `peerInboxBootstrap.ts`。现有 `peerInboxServices.ts` 只装一个 holder，首次授权主动补扫。退出或重复注册释放订阅。见 `peerInbox.desktop.test.ts` 和回环 | adapted-port |
| 新建或续接本机对话，拒绝入队时清理 | 上游 `apps/host/src/agent/peer-inbox.ts`、`peer-inbox.test.ts`，桌面 `register.ts` 的 `sendToSessionInternal` | 复用 `peerInboxHostCore.ts`、`hostPeerInboxRoute` 和 `localDb/sessionOpening.ts`。本分支无目标直发会绕过访客队列，因此只建对话行，按 `default` 权限经 `peerInboxQueue.ts` 强制排队并等待快照持久化。拒绝 SSH 和其他设备。仅清理本次新建且无运行实例、排队、恢复项、已发消息的任务。见 `peerInboxHostCore.test.ts`、`agent-input-coordinator.test.ts`、回环 | adapted-port |
| 个人消息、个人偏好变更、重连及游标重置 | 上游 `maker-ipc/chatServer.ts` 1662、1776、1834、1850 行，`register.ts` 17923 行。云端 `model.ts` 的 `inbox.changed` 与 `preference.changed` | 复用原聊天连接，`botGroupChatService.ts`、`chatServer.ts` 和 `register.ts` 仅转送当前个人流与收件箱偏好。首次 ready、每次重连和 RESET_REQUIRED 重新订阅后，通过现有 250 ms 合并窗口重读。房间、其他人、过期连接不触发。见 `chatServerCompanion.test.ts` 和回环 | adapted-port |
| 换号、撤权、数据库更换，禁止旧回合回复 | 上游 `peerInboxHolderCore.ts` 在结果返回时调用 `inbox()`，`peerInboxTurn.ts` 检查会话和回调身份 | 本地将回执绑定移到每次实例创建，释放同时解绑，异步读任务前后复核账号。换回同一账号、同一领取编号也不接受旧回调。见 `peerInboxHolderCore.test.ts`、`peerInboxTurn.test.ts` | intentional-divergence |
| 手动领取、访客策略、无回复、失败释放、重试、恢复 | 上游 `peerInboxCore.ts`、`peerInboxTurn.ts` 及核心测试 | 沿用 `peerInboxIpc.ts`、`makerSendTransaction.ts`、`preparePeerInboxTurn`、领取续签和幂等结算。回环通过真实 IPC handler 手动领取，模拟回合终态，重建宿主后重放磁盘结算。旧回环另验证返回发起任务和避免循环回复 | adapted-port |
| 何时显示和开放工具 | 上游默认可用，本项目要求正式授权前隐藏 | 主进程 `setAuthorization` 按账号范围、数据库代次和 HTTPS 服务地址核验三项能力。首次云读取成功前 `available=false`。无 renderer、环境变量或远控放行开关，登录、偏好及 WebSocket 不能授予权限 | intentional-divergence |
| 正式授权和生产 Worker | 云 `services/bot-worker.ts` 只接受 `port === 0 && peerInbox === true`，`/me` 未声明此能力 | 当前正式启动没有调用 `setAuthorization` 的签发方。云上线、账户授权桥、每种引擎的访客审批和个人发信工具上下文全部通过后，主进程才能按本次账号签发并监听撤权 | blocked |

## 可重复验收

使用 Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7 和现有锁定依赖。独立云目录需指向上述提交及其已安装依赖。TLS 夹具复用桌面 `scripts/fixtures/group-control` 的启动方式，使用 OpenSSL 临时证书，验证后清理。命令从本专项根目录执行。

```sh
pnpm --filter desktop run --if-present typecheck
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
(
  cd apps/desktop
  pnpm exec vitest run --maxWorkers=2 --minWorkers=1 \
    src/main/peer-inbox/ src/main/account-preferences/ \
    src/main/maker-ipc/__tests__/{agent-input-coordinator,makerSendTransaction,sessionExecutionSelection,chatServer*}.test.ts \
    src/main/localDb/__tests__/{sessionOpening,provisionalSessions}.test.ts \
    src/main/maker-host/__tests__/newMakerDefaultsCache.test.ts
)
export OLUME_CLOUD_SOURCE="$PWD/.codex-audit/cloud-650b7827a1"
pnpm exec vitest run --config docs/olume/peer-inbox-v192/vitest.config.mjs
node apps/desktop/scripts/fixtures/peer-inbox/run.mjs
```

- 实施前将上游固定提交的原始三个桌面收件箱测试文件及依赖取到隔离目录，以 Vitest 指向原版 messageSource，共 43 项通过。桌面初始 67 项通过。新增回归最初复现两个失败，释放后仍存在回调，首连没有补扫。修复后扩大到 27 文件 1,649 项全部通过，16.95 秒。
- 原双账号及第三人隔离回环 4 项通过。新增 [TLS 回环](../../../apps/desktop/scripts/fixtures/peer-inbox/host.integration.test.ts) 1 项通过，用例 3.49 秒，含加载 7.04 秒。两个合成账号交换名片，接收方上线后从离线列表看到来信。首次入队拒绝，临时 SQLite 中任务数回到零。等待首次扫描后送第二封，实测 WSS 通知。主动断开测试连接后投递第三封，第二次连接补得该信。手动领取第二封仅创建一个本机对话。访客续签后模拟最终回复，故意丢弃成功应答，预期记录一次失败。重建宿主复用同一个 operationId，磁盘待结算清空，线程只有一问一答，未重复入队。
- 类型检查通过。测试规范检查通过，362 个文件在基线内。`code-simplifier` 复核后，复用同一实例有效性检查，明确任务输入类型并补齐退出解绑。逐文件 ESLint 对比基线有相同 34 项旧报错，新增 0 项。未放宽检查或更改基线。临时日志在本工作树 `.codex-audit/`，包括 `up-01.log`、`red.log`、`alltests.log`、`loop-final.log`、`tls3.log`、`types3.log`、`hyg2.log` 和 `lintcompare.log`。

## 未通过的开放条件与回退

- 授权需绑定当前云登录、所有者范围、数据库代次和地址。生产签发前仍需完成跨渠道访客上下文、临时审批切换、共享任务索引隔离，以及授权变化后工具列表刷新和各引擎复核。云端还需验收发布、备份恢复和回退。组织同事检索及无聊天地址的国际配置未覆盖。
- 回环使用真实 HTTPS、WSS、SQLite 迁移、任务创建、IPC 处理函数和回合观察器。授权、模型准入、队列末端及引擎事件用合成输入。队列协调器和发送事务另有行为测试。尚未实测两台原生桌面、进程崩溃后真实引擎恢复、跨端取消、真实 IM、付费模型、Windows、Linux、安装包或签名。静态检查未新增平台路径、Shell 或进程控制，生产代码沿用原生路径工具和桌面主进程打包入口。未改独立云、在用连接、全局审批及生产环境。
- 回退时先撤销当前授权，停止新领取。需要代码回退时由总控撤销本专项提交，恢复不注入宿主的启动路径。保留按账号隔离的队列与未结算文件供后续核对，避免重发。未变更版本或数据库结构。

## 续批一 · 桌面访客身份与临时审批

2026-12-21 复核 [正式发布](https://github.com/makecindy/cindy/releases/tag/v0.1.192)，仍为 v0.1.192，沿用上文完整上游提交与 Apache-2.0 许可。起点为本专项 `f20a608b3c0c8c3b9249fcd881313ced38845602`。集成基线 `deab3012281179b48a5deb97febe8881e881807d` 仅核对，未改主线。原未通过条件按后续各批逐项校正。

| 行为 | 上游依据与桌面接线 | 状态 |
| --- | --- | --- |
| 访客与主人身份隔离 | `maker-host/sharedGuestTurnRegistry.ts` 及其原测 → 同名桌面模块，增加收件箱预约入口。沿 `maker-ipc/register.ts` 的账户、主人输入判定和 `peerInboxCaller.desktop.ts` 的发信租约复核，即使已有渠道主人范围也拒绝访客借权 | adapted-port |
| 临时审批和恢复 | `im/shared/temporaryTurnPermission.ts`、`maker-ipc/telegramQuestionReply.ts#withImTurnPermissions` → `peer-inbox/peerInboxPermission.ts`。原发送事务与静默续跑均从 Session 预约后进入，保留前台、实例、代次、终态和模式代次检查。只切换当前运行时，未改设置、数据库审批值或其他渠道 | adapted-port |
| 无法执行策略时拒绝 | 在切换条件不满足、模式不稳定、引擎不支持访客策略时于模型前终止。上游部分路径交由引擎验证，桌面授权未开放期间选择提前拒绝。仍保留 OLUME 来源和领取续签。回退需先撤权再撤销本批，不能改成主人身份重试 | intentional-divergence |

使用真实 `createMakerSendTransaction`、`Session`、内存 MCP，合成引擎、账号与渠道。新增回归先复现 4 处失败，再覆盖换号退出、静默停止后续跑、取消、领取失效、模式切换异常、主人主动改模式、渠道主人范围与新访客重叠。上游 43 项及访客登记原测 15 项通过，后者使用本分支兼容的 maker-core 和 turn-continuation。复跑上文桌面 Vitest 命令时追加 `src/main/maker-host/__tests__/sharedGuestTurnRegistry.test.ts src/main/mcp-integrations/__tests__/imOutboundCaller.test.ts`，29 文件 1,676 项通过。桌面 typecheck、测试规范与差异复核通过，既有 ESLint 25 项，新增 0 项。日志 `.codex-audit/{release2,v2u,v2uguest,g-red,g-tests2,g-tc2,g-hyg,g-lint2}.log`。未改其他 IM 的入口或实测真实模型、IM、原生客户端。尚不能据此开启正式授权。

## 续批二 · 共享任务的个人记忆索引隔离

基于 `a83913f53aa9512f2b96254882cf5dcfc1c5b723`，上游为同一 v0.1.192 和 Apache-2.0。修改范围仅限桌面。共享任务沿用现有本机判定，未修改设备、网络或独立 Host。

| 行为 | 上游依据与桌面实现 | 状态 |
| --- | --- | --- |
| 共享标记先于创建及发送 | `im/shared/channelSessionLanes.ts`、`maker-ipc/register.ts`、`makerSendTransaction.ts` → 同名模块及 `peerInboxBootstrap.ts`。原子更新所有者目录下的 `channel-shared-sessions.json`，读失败时隐藏个人索引并保留损坏文件。内存标记带登录代次，进入写队列及取得跨进程锁后核对账号 | adapted-port |
| 只注入项目索引 | `maker-host/{index,shared-conversation-memory}.ts`、上游 `maker-core/src/memory/manager.ts#getPromptIndex` → 桌面同名启动钩子。当前分支的记忆库按目录混存，复用现有 store.list 与索引渲染格式，仅允许 project 和 reference，禁止 user、feedback 与内部摘要，读取异常时使用空快照。保留独立伙伴快照，识别换号并停止启动 | adapted-port |
| 旧实例和恢复 | `maker-ipc/{makerSendTransaction,contextOverflowRollover}.ts` → 同名发送、预热、恢复入口。旧 Codex 上下文走已有数据库交接并核对原生会话 ID，繁忙、后台任务、缺重建条件、切换实例时拒绝。热、冷两条恢复分支均复现上游测试 | adapted-port |
| 差异 | 上游可清空没有历史的原生句柄。当前分支缺少等价原子操作，无法安全交接时拒发。收件箱不开放 ACP、SSH 或设备代理，未扩大其他渠道接入，未移植通用记忆库迁移 | intentional-divergence |

测试从 `channelSessionLanes.test.ts`、`sharedConversationMemory.test.ts`、`makerSendTransaction.test.ts`、`contextOverflowRollover.test.ts` 移植。原版完整运行需要新版 ownerContext、记忆管理器及恢复合同，当前用本分支真实文件、临时 SQLite、事务及恢复入口复现。先证实 3 条恢复用例失败，修复后对续批一命令追加 `src/main/maker-ipc/__tests__/contextOverflowRollover.test.ts src/main/maker-host/__tests__/{sharedConversationMemory,overrideSettingsFile}.test.ts src/main/im/shared/__tests__/channelSessionLanes.test.ts`，33 文件 1,923 项通过。原 TLS 回环新增任务共享标记断言，1 项通过。测试重复使用相同 ID 时必须释放测试进程内标记，已在夹具清理。桌面 typecheck、测试规范和 code-simplifier 复核通过，变更文件 ESLint 原有 31 项，新增 0 项。日志见 `.codex-audit/{i-red,i-tests3,i-tls2,i-tc2,i-hyg,i-lint2}.log`。

不写原生客户端，不修改已有记忆分片或审批配置。未实测真实引擎、Windows 或 Linux。写文件使用既有路径和锁，无新增脚本命令、图标及打包资源。失败范围限当前任务，读不到记录的账号保守隐藏索引，写失败仅在本次进程保留标记。重试按原任务重新核对。回退先停授权并结束相关任务，保留共享记录，不允许将旧访客任务当主人任务自动续跑。

## 续批三 · 撤权后刷新桌面消息工具

以上一批 `620d917333e9e55060af48738f943a4e4e97d919` 为起点。2026-12-21 17:12（中国标准时间）复核 [v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192) 为最新正式版，标签仍指向 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`，Apache-2.0，保留 XD Inc. 的 LICENSE 和 NOTICE。单独记录的 main 为 `a3c8c9e0662ae98677e3c9890c4e2cf00ff1ae93`，预发行版为 v0.1.198-beta，两者均未引入。沿用锁定依赖 `@modelcontextprotocol/sdk` 1.29.0（MIT），未改清单和锁文件。

| 行为 | 上游依据与桌面入口 | 状态 |
| --- | --- | --- |
| 共用桌面消息工具 | 上游 `mcp-integrations/{mcp-providers,imOutboundMcpServer}.ts` 和 `imOutboundMcpServer.test.ts` → 本地 `mcp-providers.ts`、`peerInboxCaller.desktop.ts`、`imOutboundMcpServer.ts`。复用 SDK 工具注册、Zod 转换、上游九项处理函数和调用方复核，保留 OLUME 标识。发信前后再核对账号、实例、访客、输入及通道，拒绝旧目标和失效筛选 | adapted-port |
| 先建桥后授权、撤权和重新授权 | 上游默认常驻 `cindy_im`，未覆盖 OLUME 默认关闭的授权流程。沿 `codexEnvironment.ts` 和 `piEnvironment.ts` 的空上下文注册工厂，在 SDK 的 `tools/list` 中按登录代次返回当前能力。无通道时为空，只有收件箱时仅查人及发文本。仅其他通道可用时保留原有九项、移除收件箱筛选。普通任务未获授权时不主动启用。换号后旧连接保持空清单 | intentional-divergence |
| 同一连接刷新 | `peerInboxHolderCore.ts` 的同步广播和释放 → `peerInbox.desktop.ts` 复用现有订阅实现，`peerInboxCaller.desktop.ts` 提供实时状态。在收件箱广播或释放时，仅能力发生变化才通知客户端重新发现。连接关闭解绑。测试见 `peerInbox.desktop.test.ts`、`peerInboxCaller.desktop.test.ts`。其他 IM 的独立状态变化在重新列举和调用时核验，未改动其通知入口 | adapted-port |
| 正式授权与原生引擎验收 | 主进程仍无生产签发方。需要按当前登录及数据库代次核验云能力、访客审批和个人发信授权。未签发时保留空工具清单。不能通过偏好或任务入参启用 | blocked |

**测试证据**

- 上游原测取自核对过 Git 对象的 `imOutboundMcpServer.test.ts`。独立运行前四组编解码、调用策略、调用租约及 MCP 操作测试，保留断言和原版服务、收件箱出站实现。去除后续外部适配器测试及其专用导入，协议常量指向当前分支兼容包。执行 `pnpm exec vitest run --config .codex-audit/up-mcp.config.mjs`，12 项通过。前两批另有 43 项收件箱原测和 15 项访客登记原测。
- 先复现 4 个失败。补充 3 个失败场景，覆盖普通任务空目录被当成共享桥、未连接适配器透出内部错误、撤权后旧筛选误报成功。修复后用内存 SDK 联通真实桌面宿主，验证首次同步、主动通知、重复通知合并、撤权、重授、退出、换号和释放。在 Codex 和 Pi 的实际本地 HTTP 桥上，分别复用同一 MCP 会话验证空清单、两项、空清单、拒绝旧发送和恢复两项。外部通道使用夹具，未连接真实 IM。
- 在续批二的 Vitest 参数后追加 `src/main/mcp-integrations/__tests__/{imOutboundMcpServer,imOutboundPersonal,codexEnvironment,codexHttpBridge,piEnvironment}.test.ts src/renderer/__tests__/olumeTapdbDisabled.test.ts`。39 文件 2,010 项通过，含 TapDB 禁用回归。复跑上文两组隔离回环，4 项及 1 项通过。TLS 夹具故意丢弃首次成功应答，预期出现一次结算失败日志，重启后确认没有重复回复。
- 桌面 typecheck、测试规范检查（362 文件在基线内）、`git diff --check` 通过。code-simplifier 复核后统一通道可用性判断，收窄共享桥创建条件并隐藏内部错误。本批五个代码文件 ESLint 原有 0 项，新增 0 项。日志在本专项 `.codex-audit/{m-release,m-upfile,m-up-v192,m-red,m-red-edge,m-tests3,m-lb2,m-tls2,m-tc2,m-hyg2,m-lint2}.log`。

**三批合计仍为部分完成。** 已验证桌面访客身份和临时审批、共享任务启动及恢复时的索引隔离、撤权后的工具清单和调用校验。缺少安全交接条件的旧 Codex 任务继续拒绝启动。未实测各原生引擎工具缓存、原生双机、真实模型、在用 IM、正式云签发和部署、Windows、Linux、打包或签名。静态复核沿用现有跨平台 SDK 和桌面入口，未增加平台路径、Shell、进程管理或打包资源。回退先撤权、停止领取并关闭有关工具连接，再由总控按第三、第二、第一批的顺序撤销，保留账号隔离的共享记录和待结算文件。根文档和版本由总控统一维护。

## 续批四 · 独立 BOT 与桌面处理权交接

2026-12-21，在原专项 `56434f061461e1f876f4e25b317574fefb4436f0` 后继续。桌面仍对照 [makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)，保留 Apache-2.0 和 XD Inc. 声明。独立 BOT 为 [OLUME 云 650b7827a1775cd37ca051d10e285de1d0aa8764](https://github.com/horacejett/olume-next/tree/650b7827a1775cd37ca051d10e285de1d0aa8764)，已核对远端分支，快照只读。复用已有 tsx 4.23.1（MIT）启动隔离子进程，未改依赖、根文档、独立 Host、设备模块或云端。

| 场景 | 生产入口和源码映射 | 状态 |
| --- | --- | --- |
| 交接、续签、回到发起任务 | 上游 `apps/host/src/agent/peer-inbox.ts`、`peer-inbox.test.ts` 及桌面 `peerInboxCore.ts`、`peerInboxHolderCore.ts`、`peerInboxIpc.ts` → 当前桌面 `bootstrap-electron.ts` 的 `desktopPeerInbox.services`、`maker-ipc/register.ts` 的 `createPeerInboxQueue`、`connectDesktopPeerInbox`、`registerPeerInboxIpc`。沿用任务来源、领取轮次、恢复和禁止连环回复。个人 WSS 的 `inbox.changed` 由 `chatServer.ts` 触发重读 | adapted-port |
| 旧电脑的处理权 | 独立云 `companion-cloud/inbox.ts` 将领取绑定到设置版本，写入设置即清除旧领取。原桌面在非处理电脑上跳过轮询却保留旧领取。现在 `peerInboxCore.ts#reconcileClaims` 同步成功后清除失效领取和计时器，保留任务关联，不向新电脑发释放请求。新增可选本地字段 `claims[].settingsRevision`，处理往返交接和重启。无版本的旧记录仍由 BOT 按领取轮次核验。仅云端确认已交接时丢弃过期回执 | intentional-divergence |
| 拒绝授权、延迟回执 | `peerInboxHolderCore.ts#withAccount` 统一偏好与收件箱错误。同步明确返回未授权或接口关闭时，`peerInboxCore.ts#suspend` 隐藏内容、停止处理和发信。同代待确认回执留在磁盘，重新同步成功再用原操作号提交。`flushSettlement` 复用桌面请求的 `assertCurrent`，发出前检查同一条领取。见两份同名核心测试 | adapted-port |
| 独立 BOT 正式开放 | `services/bot-worker-server.ts` 的 `createBotWorker` → `services/bot-worker.ts` → `companion-cloud/{index,model,inbox}.ts`。当前仅 `port === 0 && peerInbox === true` 接入，固定端口不启用。`/v1/me` 未声明收件箱能力，桌面 `peerInboxBootstrap.ts#setAuthorization` 缺少正式签发方。未新增放行路径 | blocked |

**本机跨进程实测**

- 先在独立云隔离快照运行 `services/bot-worker.test.ts`、`services/companion-cloud/{inbox,inbox-interop,storage-migration}.test.ts`。将 `OLUME_V192_SOURCE` 指向锁定的上游源码，使用 `pnpm exec vitest run --maxWorkers=1 --minWorkers=1` 追加这些路径。共 24 项通过，含上游原版消费者互通、并发认领、撤权、跨设备交接与 SQLite 迁移。
- 复用云端原测的作用域校验和合成身份，在 [TLS 夹具](../../../apps/desktop/scripts/fixtures/peer-inbox/host.integration.test.ts) 启动四个独立进程，分别运行独立 BOT、当前桌面主进程模块、发起桌面和接手桌面的收件箱模块。仅监听 127.0.0.1 随机端口，使用临时证书和各自的临时资料。原桌面用真实本地 SQLite、任务创建与处理队列入口，另两端调用原 IPC handler 和交接核心。三端均使用合成账号，队列末端、引擎回复和账户签发由夹具提供。
- 先确认未开放时收件箱为 404，原服务创建临时 JSON 后停写，使用云端原迁移工具转为 SQLite。原桌面经 IPC 手动领取，接手端在同一账号下切换处理电脑并取得第二次领取。原桌面只依靠 WSS 通知刷新。首轮复现仍显示处理中，修复后本地领取删除、旧回执未派发、原任务仍保留。接手端丢弃成功应答，关闭该进程与 BOT 后分别从临时资料重启。重试沿用同一操作号，磁盘待结算清空，发起端仅恢复一次原任务，线程一问一答。服务关停复核 SQLite，退出移除临时资料。
- 复跑续批三的桌面命令，39 个文件 2,016 项通过，含 TapDB 禁用检查。复跑上文 HTTP 回环 4 项、`node apps/desktop/scripts/fixtures/peer-inbox/run.mjs` 两项通过。桌面 typecheck、测试规范、差异检查和 code-simplifier 复核通过，8 个变更代码文件 ESLint 为 0。日志见 `.codex-audit/{x-cloud,x-fork-red2,x-unit-red,x-unit-red2,x-unit2,x-wss3,x-tests1,x-loop1,x-tc1,x-lint3,x-hyg2}.log`，移植前记录见 `.codex-audit/x-baseline.md`。

**保留范围**　桌面和独立 BOT 的回环交接通过，正式能力仍为部分完成。没有连接生产环境、正式账户、在用 IM 或付费模型，没有启动原生客户端。未实测物理双机、强制崩溃后引擎接续、Windows、Linux、部署与签名。静态核对仅使用 Node 路径和子进程 API，子进程仅在手动夹具中启动。实际联验使用 macOS 的 OpenSSL、临时文件权限和 Node 22 内置 SQLite。回退前先停领取并核对待确认结果，撤销本批即可，旧版本忽略新增可选字段，不需要更改云端数据结构。

## 续批五 · BOT 与任务收件箱的工具发现和调用

2026-12-21 从原专项干净工作树快进到 `134ee64a0f1014d5505f0c439b9d370a09fcfc5e`。18:26（中国标准时间）再查 GitHub 正式版仍为 [makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192)，本地标签 `olume-audit/v0.1.192` 指向 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`。沿用 XD Inc. 的 Apache-2.0、LICENSE 和 NOTICE。下列包路径均相对各包 `src/`，宿主路径相对 `apps/desktop/src/main/`。本批部分完成，任务视图与本文件前四批的个人消息收件箱独立。

| 操作和上游路径 | OLUME 实现与验证 | 状态 |
| --- | --- | --- |
| `packages/lizi-mcps` 的 `lizi_xdtHelperMcpServer.ts`、`xdt-helper/control-catalog.ts` 和 `get_capabilities.ts` 提供按 query、key、name 发现与单项参数 | 移植中文分词、英文词形归并、相关性排序、五项分页、游标与操作说明。仅对本会话实际注册且可见的工具建立目录，覆盖伙伴能力与技能、任务收件箱、归档、历史及其他已注册操作。沿用 `resolveSurface`、远程插件提示过滤与逐次 `authorizeCall`。同连接撤权、恢复、游标过期和切换远端由 `getCapabilitiesTool.test.ts`、`lizi_xdtHelperMcpServer.test.ts` 验证 | adapted-port |
| `providers.ts` → `lizi_xdtHelperMcpServer.ts` → `xdt-helper/{list_tasks,complete_sessions,open_session}.ts` | 同路径移植及 `taskInboxTools.test.ts` 原有 13 项和 2 项补测。走 `createLiziMcpProviders`、SDK 配置、内存 MCP 连接，检查条件注册、16 KiB 页预算、限定伙伴、带设备前缀的 ID、已处理与归档、部分失败与结果未知。写入回调未配置时无操作可调用 | adapted-port |
| `_history_devices.ts`、`list_sessions.ts`、`historyDevices.test.ts` | 补入宿主生成本机和另一台电脑的链接、旧端结果补链与查询分组。已有搜索、读取和切换所有者时丢弃结果的测试留用。链接由宿主提供，工具包不拼生产地址 | adapted-port |
| `bot_skills.ts`、`botSkillsTool.test.ts` | 本地原有 7 项已覆盖同一技能行为，保留角色归属与实例参数。保存提示改为用户明确要求或纠正技能时使用，未承诺每天自动整理。保留本地工作台、例行任务、旧调用别名和远程 Claude/Codex 的插件提示过滤 | adapted-port |
| `packages/cindy-tools` 的 `ghost/mcpServer.ts`、`__tests__/ghostMcp.test.ts` | `mcp-integrations/mcp-providers.ts` → `getCindyGhostsMcpDeps` → `createCindyGhostsMcpServer`。采用上游严格顶层 schema 与错参反馈，原测检查错误参数不派发，合法嵌套字段、JSON 字符串与附件交接保持可用。既有市场工具条件注册、取消信号、空参数兼容继续覆盖。保留本地说明和派发器 | adapted-port |
| 上游允许特定无会话插件上下文，完成操作由宿主判定 | 现有调用方无对应可信插件上下文。保留会话要求，打开与批量完成共用 `_inbox_target.ts`，复用原投递前缀解析和历史范围，混合越界批次在写入前整批拒绝。后续若有等价宿主判定再按原测替换 | intentional-divergence |
| 上游 `mcp-integrations/{mcp-providers,historyToolCallbacks,sessionInboxControl.desktop}.ts` → `localDb/{taskInboxViewCore,completeSessionsCore}.ts` | 当前桌面仅注入已有历史查询、BOT 和归档等回调，未注入 `history.listTasks`、`resolveCallerTaskOwner`、`completeSessions`、`openSession`。缺实时状态投影、`inboxHandledAt`、打开窗口及设备端配套。未改共享 IPC、数据库和网络，实际桌面不公布三项操作，不以归档代替完成 | blocked |
| 上游完整跨服务控制目录、`scope=runtime` 关键字与偏移、`list_sessions` 的伙伴与活动时间过滤、插件启动工具与平台连接 | `maker-host/agentCapabilityCatalog.ts` 当前只接受 server/category。未将新查询参数静默传给旧宿主，未接通的筛选不重试为全量查询。插件、模型、IM 和网络由其他专项处理，未扩展其接口或授权 | not-started |

**验证与复核**

- 实施前在本树忽略目录用上游源码及同提交的 maker-shared 导出运行原测。补入历史设备组后共 5 文件 266 项通过，其中收件箱 13、历史设备 10、helper 106、技能 7、ghost 130。复用当前 SDK 和 Vitest，未升级依赖。基线和日志在 `.codex-audit/y-baseline.md`、`y-release.log`、`y-up8.log`。原测结果不计入本地通过数。
- macOS 本地 26 文件 643 项通过，其中 helper 222、ghost 97、桌面宿主 324。测试均为隔离数据、内存连接或宿主夹具。包内类型检查、测试卫生检查及暂存差异检查通过。code-simplifier 复核后合并目标 ID 解析和访问范围判断，保留原授权回调与错误语义。日志为 `y-t5.log`、`y-ghost2.log`、`y-d2.log`、`y-tcall.log`、`y-hyg.log`。
- 桌面全量类型检查复跑通过。首次失败的原因是快进后工作树缺 agent-net 工作区链接，且已安装的 @discordjs/ws 1.2.3 缺少锁文件指定的补丁。核对工作区清单、版本和补丁 SHA-256 后，在本树忽略目录链接已有的同版本依赖与本树包，未改锁文件、依赖源码或其他工作树。日志为 `y-dtc.log`、`y-dtc2.log`。
- 以下命令在专项根目录执行，使用 pnpm 10.33.2、Node 22.22.3、Vitest 3.2.7。上游测试配置为本地临时文件。

```sh
pnpm exec vitest run --config .codex-audit/up-y.config.mjs
(cd packages/lizi-mcps && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/__tests__/{taskInboxTools,botCapabilitiesTool,botSkillsTool,historyDevices,lizi_xdtHelperMcpServer,botWorkbenchTool,botRoutineTools,getCapabilitiesTool,botHistoryScope,botMemoryChain,sessionContext,getChatHistoryTool,getChatHistoryToolContract,getTaskDigestTool,listSessionsTool,archiveSessionsTool,searchChatHistoryTool,toolErrorTelemetry}.test.ts)
(cd packages/cindy-tools && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/__tests__/ghostMcp.test.ts)
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/mcp-integrations/__tests__/{helperSurface,historyDevices,remoteChatHistory,companionCloudHistory,ghostWorkdirGate}.test.ts src/main/maker-host/__tests__/{agentCapabilityCatalog,botToolsetAvailability}.test.ts)
pnpm --filter @cindy/mcps run build
pnpm --filter cindy-tools run build
pnpm --filter desktop run typecheck
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
git diff --cached --check
```

**限制与回退**　未启动原生客户端、未实测物理跨设备、Windows、Linux、移动端或打包。静态核对包导出、SDK 入口与已有跨设备回调，未新增平台分支、后台轮询、子进程、持久化、图标或打包资源。未使用真实账户、在用 IM、云生产、付费服务、权限签发、签名或发布。回退本批提交即可恢复旧工具列表和入参处理，无数据迁移。
