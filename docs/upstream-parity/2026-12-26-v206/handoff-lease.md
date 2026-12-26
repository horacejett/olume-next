# 同账号普通会话的单向交接

2026-12-26，**部分完成**。在同一账号的两台电脑之间，发送机关闭入站远控或撤销过接收机的控制权限时，普通消息和普通建档可以协商单向租约。目标机仍须允许发送机控制。消息能送达不代表允许回信，只有用户操作设置才更改权限。已完成本机中继、队列授权和实际提示组件的隔离验证，双机及发行包还未验收。

## 核验范围

- 上游 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，本地 `refs/tags/olume-audit/v0.1.206` 对应 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。按 [#16790](https://github.com/makecindy/cindy/commit/782e6f1fa48cb7898cc44ce21ea574a3da11b324) 定位，再从固定快照逐个核对 Git blob，包含后续写前复核、写后撤权、探测失败、换号与排队未写出修正。Apache-2.0，保留 XD Inc. 的 [LICENSE](../../../LICENSE) 和 [NOTICE](../../../NOTICE)，与上游内容相同。
- OLUME 分支 `codex/v206-handoff-lease` 从 `30bb5a10185bc13872b1e688aae944a9c793cc1e` 开始。[云端合同及原始回环](https://github.com/horacejett/olume-next/blob/8fee1ee3720ece95b55a7ce43d0ca004dd7bad7d/docs/upstream-parity/cloud-v206/handoff-lease.md) 固定在 `8fee1ee3720ece95b55a7ce43d0ca004dd7bad7d`。中继沿用认证、同账号路由和接收端授权，租约在客户端校验。未改云服务、默认开关、数据库、迁移、包版本、锁文件和安装资源。
- 先检查 `AGENTS.md`、[统一交接](../../olume/HANDOVER.md)、[集成清单](mainline.md)、现有授权与上游测试。在 `.codex-audit/v206-handoff-lease/` 做临时源码导出、映射、日志和截图。环境为 macOS arm64，Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。只用测试账户、临时目录、内存状态和回环地址。

## 源码与行为

以下桌面路径相对 `apps/desktop/src`，主进程省略 `main/`。同名测试在模块旁的 `__tests__` 目录。表中的状态只覆盖该行列出的行为。

| 输入、动作和结果 | v206 源码与原测 | OLUME 对应入口和验证 | 状态 |
| --- | --- | --- | --- |
| 从助手 `send_to_session` 指定另一台设备或新建普通任务。先只发 ID，分别协商授权、建档和租约。旧端要求回连且本机不接受控制时，明确没有发送 | `mcp-integrations/mcp-providers.ts` 444–478、2180–2199、2270–2300，`sessionHandoffRemote.ts` 176–385，`sessionHandoffRemote`、`botTaskCreationResponsibility` | 同名文件，`maker-host/index.ts` 注入历史访问检查和 `remoteInvoke`。保留本机建档、权限档、工作树、转发正文核对和显式结果语义。来源、目标、身份或任务授权变化时写前拦截，已写出而未确认时返回 `DELIVERY_UNKNOWN`，不自动重发 | adapted-port |
| 接收机核对当前控制端，校验非共享上下文、目标可见性和本机任务类型，再认领设备和回执 ID。撤权先到、重复到达和乱序均不能再投递 | `sessionHandoffIpc.ts`、`sessionHandoffCore.ts`、`device-link/{dispatch,invoke-context}.ts`、`sessionHandoffIpc.test.ts` | `maker-ipc/register.ts → sessionHandoffIpc.ts → sessionHandoffCore.ts`。沿用 `captureLinkedAccess`、隐藏会话查询和控制端认证。现有目标在探测、签收、排队和交付时复核。新 UUID 由建档器查重，建档后再按既有任务复核。只有满足条件才宣告 `taskActionLease: 1` | adapted-port |
| 发送端按设备批量续租和撤权，断线后重试回执而不重投正文。接收端在租约过期边界等待续租或拒绝交付 | `maker-ipc/{remoteTaskActionReceipt,taskActionLease}.ts` 与两个租约套件 | 同名文件。3 秒本地巡检、10 秒普通发送间隔、25 秒新鲜期、20 秒续租等待、1 小时上限。新撤权不等普通间隔，可在续租在途时单独发送。`unknown` 只清理发出该批时已确认接收的 ID。旧端继续校验正文、目标、操作和释放确认 | adapted-port |
| 收端时钟、控制端隔离、撤权抢先、等待超时、容量、ID 长度和重放 | `maker-ipc/__tests__/taskActionLease.test.ts` | 同路径逐字移入 8 例，其余 5 例发送端原测并入 `remoteTaskActionLease.test.ts` 并增加本仓边界 | direct-port |
| 队列恢复不能恢复授权，切号、取消、交付和迟到回调互不串扰 | `taskActionAuthorization.ts`、`register.ts`、`sessionHandoffCore.ts` | `bindTaskActionInput` 绑定目标、客户端 ID 与正文，`beforeEnqueue` 在异步准备后复核。沿用 `agent-input-coordinator.ts` 的交付检查和 `register.ts` 接受、插话接受、丢弃时的 `settleTaskActionInput`。切号前清空发送簿、唤醒等待者并换掉接收簿，旧结算不能碰新账号。见 `sessionHandoffIpc`、`taskActionAuthorization`、`agent-input-coordinator` | adapted-port |
| 一次发送成功但不能回信，或旧端要求回连而拒绝。发送任务按账号代次、任务、目标去重，接收任务知道结果须留在原地 | `packages/lizi-mcps/src/xdt-helper/send_to_session.ts`、`packages/maker-shared/src/messageSource.ts`、`shared/agentInputQueue.ts` 和 `sendToSessionTool`、`messageSourceNote` | 同名文件，成功和错误分别带 `reply_access`、设备和提示位，去重后仍有设置说明。接收端保留 `origin.replyUnavailable`，只改最终发给模型的来源说明，正文和权限不变 | adapted-port |
| 在本机消息下显示原因。手动开启或恢复指定设备，失败可重试，外部设置改变后更新。远端和访客不操作本机开关 | `renderer/components/chat/{BotStartedTasks,AssistantMessage,MessageStream}.tsx`、`renderer/lib/makerChatStore.ts`、`device-link/{index,externalSettingsSync}.ts`、`replyAccessNotice.test.tsx` | 从上游提取回信部分到 `ReplyAccessNotice.tsx`，同轮回答或独立提示走 `messageWorkGroups.ts` 和 `MessageStream.tsx`。复用现有 Button、toast、五语资源、`deviceLink.setEnabled/restore`。主进程在旧设置同步路径新增只读通知，经 `shared/deviceLinkIpc.ts → preload/preload.ts → renderer/vite-env.d.ts` 到达提示。见 `controlAccessPush`、`buildRenderItemsKeyStability` 和 `replyAccessNotice` | adapted-port |
| 保留现有远控默认值，仅普通会话使用单向通道。回执失效按 OLUME 账户和连接代次收紧 | 上游 `newProfileDefaults.ts`、跨渠道交接及控制分支 | 避免默认扩大入站权限。群、插件来源、共享、转交其他主机、特殊投递方式不借用此租约。旧设备继续原校验，未启用新协议位时不会回退成免验证发送。UI 只接受内置工具名及其规范化形式，单台恢复时显示设备名或短标识。回滚本批提交即可回到反向验证，内存租约随进程退出失效，无持久化授权需要迁移 | intentional-divergence |
| 独立 Host、远程 daemon、群、插件专用租约、静默投递及远程插话的完整能力 | `apps/host`、`sessionControlRemote.ts`、`sessionHandoffRemoteDaemon.test.ts` 等 | 不宣告相应能力。仅在上游复现 daemon 用例，本仓缺少对应的 `invokeOutbound` 路径，需由各专项补齐 | not-started |

## 实测

- 原样上游核心测试与云回环 17/17，接收 57/57，发送、daemon 和工具 164/164，授权 40/40。上游发送端初次混用旧 Device-Link 有 6 项失败，改为固定版本依赖后通过。界面按上游回信代码切片执行原测 6/6，剔除无关调度卡依赖。上述均非完整上游应用。日志见 `loopback/{base,authority}.log`、`receiver/baseline.log`、`sender/up-test.log`、`ui-base.log`。
- 改前复现缺租约簿、旧发送器缺 5 项接口、旧主进程无通知，以及切号、入队前撤权和接收来源说明缺失。实测发现 Pi/Codex 归一化的冒号分隔工具名被漏掉，已用生产解析入口先复现后修复。旧消息来源测试切片意外包含新增的 ACP 依赖，已将结束位置收回队列构造器之后。初轮类型检查在发送测试仍传布尔值时报错，已改用协议原因。
- 本仓桌面 26 个套件 1,587 项通过，默认跳过 1 项独立压力测试。工具 43/43。日志为 `full-final.log`、`cloud-tool-final.log`。
- [本机中继脚本](handoff-lease-loopback.mjs) 4/4。固定云源码通过 `git archive` 在隔离目录运行真实服务、两个 DeviceLinkClient、当前收发模块、来源上下文和队列守卫。验证双消息批次、单条撤权、结算、重放、等待续租、接收簿重建、丢失撤权响应后重连、跨账号和关闭远控的目标。没有反向开链、旧验证或重复正文。重连后旧连接的守卫先报 `ACCESS_REVOKED`，重连前为 `TASK_ACTION_AUTHORIZATION_EXPIRED`。身份、可见性、连接令牌检查和队列宿主由夹具提供。结构化克隆后原授权失效，未做真实进程冷重启。
- `handoff-reply` 4 场景 × 5 语言 × 明暗两种主题，Chromium 40/40，宽 320 与 680 像素。实际 AssistantMessage 和回信组件，启用减少动态效果，用键盘 Enter 操作并核对授权后的状态与溢出。第一版二级文字偏淡，改用主题主文字色。界面记录在 `view-final/handoff-reply-yiNUnA/`。授权服务由内存替代，另用真实主进程设置和 preload 订阅测试 4 次更新及取消订阅，未写入在用设置。
- **5 万条专项压力测试未过**。标准 5,000 条通过。首次额外测试耗时 17.27 ms。交接提示改成只在可能存在相应工具调用时配对。用原主线渲染文件及本次候选在本机交替跑三轮，原主线 23.07、17.97、19.50 ms，候选 20.01、18.37、16.82 ms，均超过现有 15.6 ms 门槛。记录在 `compare.log`。未调整性能阈值，仍需在固定负载下复查。
- 桌面与两个包类型检查通过。测试卫生、五语键、术语和新增颜色检查通过。全仓本地化仍有 1,412 处空值或同英文提示及 18 处待裁决术语提示。31 个 TypeScript 文件按桌面 ESLint 规则比对，从 19 条降为 16 条，新增 0，剩余在 `register.ts` 和 `agentInputQueue.ts`。见 `types-final.log`、`cloud-tool-final.log`、`gates-final.log` 和 `lint-final.log`。

在仓库根目录设置 `XDT_ISOLATED=1`，指定只读云源码仓库 `OLUME_CLOUD_SOURCE` 和已安装的 Chromium 路径 `CH`。使用已安装的工作区依赖。

```sh
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 --testTimeout=30000 src/main/maker-ipc/__tests__/{remoteTaskActionLease,taskActionLease,taskActionAuthorization,remoteSessionCreation,sessionHandoffIpc,messageSourceNote,pluginTaskService,sendToSessionLazyResumePermission,sessionQueueControl,agent-input-coordinator}.test.ts src/main/mcp-integrations/__tests__/{sessionHandoffRemote,botTaskCreationResponsibility,sessionInboxControl,collabSendOutcome}.test.ts src/main/device-link/__tests__/{controlAccessPush,remoteInvokeSendGuard,remoteBotSessionBoundary,settingsStoreMultiInstance,mirrorCacheIpcBoundary,dispatchSendSafety}.test.ts src/preload/__tests__/skillhubFanOut.test.ts src/renderer/__tests__/{buildRenderItemsKeyStability,taskSwitchProjectionCache,workGroupDeliveryProse,messageStreamRenderWindowIntegration}.test.ts src/renderer/components/chat/__tests__/replyAccessNotice.test.tsx)
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=1 messageStreamRenderWindowIntegration.test.ts -t '50k')
(cd packages/lizi-mcps && pnpm exec vitest run --minWorkers=1 --maxWorkers=1 src/__tests__/sendToSessionTool.test.ts)
node docs/upstream-parity/2026-12-26-v206/handoff-lease-loopback.mjs "$OLUME_CLOUD_SOURCE"
pnpm --filter desktop run typecheck
pnpm --filter @cindy/maker-shared --filter @cindy/mcps run build
pnpm ui:check --page handoff-reply --case all --theme all --locale all --engine chromium --browser "$CH" --timeout 10000
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
pnpm check:i18n
pnpm check:i18n-glossary
pnpm check:design-colors --base-ref 30bb5a1018 --worktree
git diff --cached --check
```

## 尚未实测

未使用真实双机、外网中继、生产账号、真实模型或 IM。未验独立主机、完整落库冷恢复、系统级读屏、Windows/Linux 运行时和安装包。变更不引入原生平台模块、打包载荷或启动脚本。回环复验依赖本机 Git、tar 和已安装的工作区模块。跨平台及发行验收由主线继续，不能据本专项宣告整版追平。
