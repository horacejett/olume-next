# v206 本人跨机交接的单向授权租约

2026-12-26 核对 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)（`ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0，XD Inc.，沿用上游 LICENSE、NOTICE）。桌面快照 `d634eaf0b126a4973ea50fb50b3284d2577d21f3`，云端基线 `d900407761a9c9db81c808b12d5005503c9f44e4`。范围限同一用户的普通电脑会话。排除共享任务、群授权、插件主机的 HTTP 选机租约。

**结论**　同账户普通会话的单向交接不需要新增云端接口、数据库、定时任务或能力位。v206 的两端通过现有中继完成协商、交付、续租、撤权、重连和结算。当前 OLume 桌面仍缺整条租约链路，不能宣称已支持单向交接。此前的[混合版本与冷恢复](cold-handoff.md)使用旧接收端，结论保持不变，本次未重跑。

## 桌面调用与协议的差异

路径除特别标注外相对 `apps/desktop/src/main/`。以下状态指锁定的 OLume 快照。协议实测使用本机回环。交付前复查桌面 `30bb5a10185bc13872b1e688aae944a9c793cc1e`。两份 MCP 入口、`sessionHandoffIpc.ts`、`remoteTaskActionReceipt.ts` 和 `taskActionAuthorization.ts` 与快照相同，`register.ts:12806–12808` 仍需反向验证，桌面和 Host 主进程均未接入 `taskActionLease`。

| 链路 | OLume 桌面快照 | v206 行为、实现与测试 | 取用建议 |
| --- | --- | --- | --- |
| 回信权限 | `mcp-integrations/mcp-providers.ts` 按是否关闭远控或撤销控制端给出布尔阻断，`sessionHandoffRemote.ts` 仅在创建时使用 | 同名入口区分 `remote-control`、`controller-revoked`，注入租约传输。会话发送带 `sender.replyUnavailable`，返回 `replyAccess`，入口对同一会话与目标的提示去重。见 `sessionHandoffRemote.test.ts` | `not-started`。保留 OLume 原有设置，不因可发送而打开回信权限 |
| 协商 | `maker-ipc/sessionHandoffIpc.ts` 的 `task-action-capability` 有 `taskActionVersion: 1`，有条件给出 `ordinaryCreateVersion: 1`，无租约位 | `maker-ipc/sessionHandoffIpc.ts` 适配 `sessionHandoffCore.ts`，`registerSessionHandoffHandlers` 校验本人控制上下文与会话可见性。仅 `taskActionLease: 1` 代表支持租约，其他投递能力分别协商。见 `sessionHandoffIpc.test.ts` | `not-started`。只看任务版本会误判，不能提前宣告 |
| 派发与入队 | `maker-ipc/register.ts` 反向发 `validate-task-action`，需核对操作及释放回执（`operationValidated`、`released`）。`taskActionAuthorization.ts` 将授权绑定到输入，重启需重新授权 | `sessionHandoffRemote.ts` 发送 `taskActionReceipt` 和 `taskActionLease: 1`，写出前复核，写出后失去授权报告 `DELIVERY_UNKNOWN`。`sessionHandoffCore.ts` 按已认证控制端和回执绑定，交付守卫等待前后查权限，`origin.replyUnavailable` 随队列传递。租约回执禁用反向验证 | `not-started`。保留未协商时的旧路径。无回信权限且旧端不支持时明确阻止，结果不明时不能自动重发 |
| 续租、撤权与结算 | `maker-ipc/remoteTaskActionReceipt.ts` 仅有进程内旧回执，无租约传输或接收簿 | 同名文件按目标批量调用 `maker:session:handoff`，参数为 `[{action:"task-action-lease",renew:[…],revoke:[…]}]`，回复 `{settled,unknown}`。每 3 秒检查，普通批次间隔 10 秒，撤权可提前发，传输失败留待下轮。见 `remoteTaskActionLease.test.ts` | `not-started`。已接纳回执遇未知状态才清理，相同 ID 不得引发重派 |
| 失联和重启 | 无 `TaskActionLeaseBook` | `maker-ipc/taskActionLease.ts` 和 `taskActionLease.test.ts`。每列表最多 256 个 ID，各限 128 字符，簿限 1024 项。新鲜期 25 秒，陈旧后最多等 20 秒，开立后 1 小时截止。提前撤销留痕，结算保留 10 分钟，最长 70 分钟。内存状态随接收器重建丢失 | `not-started`。不得把可恢复的消息当作可恢复的授权 |
| 操作入口和展示 | 桌面未接入租约位 | `sessionControlRemote.ts`、`packages/lizi-mcps/src/xdt-helper/send_to_session.ts`、`packages/maker-shared/src/messageSource.ts`、桌面 `shared/agentInputQueue.ts`、`renderer/lib/makerChatStore.ts` 和 `renderer/components/chat/{AssistantMessage,BotStartedTasks,MessageStream}` 处理操作、排队和回信提示。独立 Host 仅接收，见 `apps/host/src/device-link.ts:1588` 和 `apps/host/src/desktop-module-setters.ts:192` | `not-started`。仅列关联入口，本轮未移植、未验界面与独立主机 |
| 云中继 | `services/device-link/index.ts`、`packages/device-link-protocol/src/protocol.ts`、`packages/device-link/src/allowlist.ts` | 同账户、区域和目标设备路由，复核两端当前会话，按目标的远控开关过滤 `link-open` 和 `invoke`，改写认证来源。响应和传输确认沿原连接返回。普通交接通道超时 65 秒 | 复验既有中继。协议中的租约位属于接收客户端 |

## 桌面取用顺序

用 [#16790 引入单向交接](https://github.com/makecindy/cindy/commit/782e6f1fa48cb7898cc44ce21ea574a3da11b324) 对照父提交 `89900fad3435bc74f204dc2fc235534bf5abc541` 定位改动，实际从上述 v206 固定快照成套取文件与对应测试。初始提交中 `newProfileDefaults.ts` 会为未使用的配置目录默认开启远控，影响与交接授权不同，不宜整提交照搬。

- 写出边界需包含 `44f87e121ac702ccb49c38bbdc590b4a00687b05`（写前复核）、`af88c5b7494add5cdca944db0ed683b4d62a7208`（写后撤权）、`1b9397dde081c74e5c5b9c1966e1e71d6ad42fa5`（能力探测失败明确未发）。
- 账户与排队边界需包含 `3d8304ae7e6e1e6656a0ba00575075a35a2e2053`（切号）、`8e0c72651b040830f9d838cf03f255784a43c07a`（排队未写出）。另查 `474034317110a1d136ad9d8561bffc046c4edd61` 的排队与引导投递，`6004a3c3a10ee202fc295f7fb4d2d778d97a4d50` 的群场景独立验收。

## 现有中继的实测证据

`services/device-link/index.ts:582–606` 对 `ROUTED_KINDS` 按已认证用户、区域和设备查找连接，`CONTROL_KINDS` 只有 `link-open` 和 `invoke`。发送机 A 关闭远控后仍能向开启远控的接收机 B 发起请求，B 的 `link-accept` 和 `invoke-result` 不受 A 的入站控制开关阻断。服务没有解析或签发交接租约。`packages/device-link/src/allowlist.ts` 中的 `DL_SESSION_HANDOFF_CHANNEL` 和超时与 v206 一致。`#16790` 的 52 个文件限于桌面、Host、两个客户端包和文档，公开上游未提供私有云实现。

[运行器](automation.mjs)和[回环](handoff-lease-loopback.ts)复用云仓 `services/device-link/shared-task/fixture.ts`（传入 `false` 关闭共享任务）及真实 `createDeviceLinkService`。`direct-port` 指在同一临时进程内原样运行 v206 发送器、接收处理器、两个客户端实例。另原样执行两套租约单测。`adapted-port` 指按照桌面 `mcp-providers.ts` 的调用签名接线，复用 `service.test.ts` 的 WebSocket 装配、`invoke-context.ts`、`remoteBotSessionBoundary.ts` 和原始回执簿，以合成身份、权限开关、普通会话可见性和内存队列代替应用运行环境。云服务沿用原实现，不涉及从上游移植服务端代码。

| 本机动作 | 可复验结果 |
| --- | --- |
| A 只向 B 开链，连续发送两条普通会话消息 | 确认 `taskActionVersion: 1` 和 `taskActionLease: 1`，收到 `queued` 和 `replyAccess: remote-control`，队列来源标明无法回信。第一次续租含两条 ID，撤销其中一条无需等下个周期。被撤条目拒绝交付，另一条结清后返回 `settled`。重放返回 `DELIVERY_UNKNOWN`，仍仅两条 |
| 等待真实定时器首次续租，将时钟推进 26 秒，再续租并重建接收处理器 | 守卫先等待，续租后放行一次。新簿返回 `unknown`，发送端清理已接纳回执，下一轮无请求，无重复入队。这里只重建处理器，未模拟整个进程重启 |
| 已执行撤权、返回响应前断开发送机，再重连并推进 11 秒 | 首次未收到结果，下一轮同一 ID 只补发撤权，返回空列表。断线前后交付均被拒，正文一条。确认后再推进一轮不再发请求 |
| 同账户尝试连接和调用关闭远控的目标，其他账户尝试寻址 | 同账户两次均为 `REMOTE_DISABLED`，跨账户为 `DEVICE_OFFLINE`。目标未收到调用。前三项均无反向开链、反向调用或旧式验证 |

### 复验

macOS arm64，Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。云仓根目录执行。`OLUME_CLIENT_SOURCE` 指向持有固定提交与已安装依赖的桌面仓，`OLUME_V206_SOURCE` 指向该版只读源码导出目录，包含相对工作区链接。运行器按 Git blob 核对关键模块、原测、锁文件、LICENSE 及 NOTICE，检查两份协议包的解析位置并隔离 HOME、临时目录。测试只连接 127.0.0.1。

```sh
node docs/upstream-parity/cloud-v206/automation.mjs --handoff-lease
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/device-link/service.test.ts
pnpm typecheck
node docs/upstream-parity/cloud-v206/automation.mjs
```

- 专项 17/17（`remoteTaskActionLease` 5、`taskActionLease` 8、回环 4），包括先撤后到、过期等待、设备隔离、容量和 ID 上限。最初复用同一个目标设备导致上一场景的续租节流时间影响下一场，现已为各场景分配不同的目标设备。
- 云端合同 29/29，云仓 `pnpm typecheck` 通过。默认运行器回归 226/226。未重跑混合版本的 `candidate.mjs`。
- **上游导出副本的传递依赖类型检查未通过。** 云仓类型检查不含临时副本。额外用 TS 5.9.3 严格检查上游入口和加入回环后的入口，各出现 85 条诊断，按文件、行列和错误码比对无新增，新回环文件零诊断。涉及导出目录未包含的 remote-daemon、Vite 原始资源与环境声明、依赖类型以及 `send_to_session.ts` 的取消结果分支。该对照仅说明此次测试代码没有引入新诊断，不代表完整上游工程的构建结论。

对照命令在云仓根目录执行。`UP` 指向保留的临时上游副本根目录，使用与运行器相同的依赖链接和回环文件名。两次检查均退出 2。

```sh
desktop="$UP/apps/desktop"
check_handoff_types() {
  node --max-old-space-size=12288 "$OLUME_CLIENT_SOURCE/node_modules/typescript/bin/tsc" \
    --strict --skipLibCheck --module esnext --moduleResolution bundler --esModuleInterop \
    --target ESNext --jsx react-jsx --resolveJsonModule --allowImportingTsExtensions \
    --noEmit --types node "$@"
}
check_handoff_types "$desktop"/src/main/device-link/{invoke-context,remoteBotSessionBoundary}.ts \
  "$desktop"/src/main/maker-ipc/{ipcHandlerRegistry,sessionHandoffCore,remoteTaskActionReceipt}.ts \
  "$desktop/src/main/mcp-integrations/sessionHandoffRemote.ts" "$UP/packages/device-link/src/index.ts"
check_handoff_types "$desktop/handoff-lease-loopback.test.ts"
```

### 验收范围与回退

只改云仓验收脚本和记录。去掉 `--handoff-lease` 即回到原测试入口，云服务没有数据或协议迁移。桌面移植前保持现有能力声明，回退时保留未协商旧路径与失效授权重新确认。静态核对 `controllerPlatform.ts` 接受 darwin、win32、linux，新增用例只用 Node 路径和临时目录，未改平台分支、进程、图标或打包资源。未运行真实 Electron、独立 Host、完整持久队列、群会话、真实多机、Windows/Linux、安装包或生产服务。未启用任何正式入口。
