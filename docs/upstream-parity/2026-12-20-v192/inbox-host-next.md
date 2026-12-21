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
