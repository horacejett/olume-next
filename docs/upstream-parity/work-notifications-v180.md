# 伙伴工作通知与漏收补扫

2026-12-15，OLUME Cloud 0.1.52，从 0.1.51 `c6e035ee8e080632f5f363852562bc58ebeba1d5` 接续，前序基线见[离线删除、群编辑与补扫](companion-v180.md)。**跨端部分完成，未部署。** 既有 `/v1/ws` 本人订阅可以携带定向提示。隔离回环验证了及时领取、延期到点、租约到期接棒、漏收后补扫、撤权和恢复。正式入口关闭提示，`GET /v1/me` 仍只为工作发现声明 `workAvailabilityVersion: 1`。当前 OLUME 桌面尚未接入这两条新路径。

## 基线与证据

- 正式版 [makecindy/cindy v0.1.180](https://github.com/makecindy/cindy/tree/21acff9a35e687a93d02b7a228807e8199fbf7a2)，`21acff9a35e687a93d02b7a228807e8199fbf7a2`，发布于 2026-12-14。Apache-2.0，XD Inc.。云仓与上游 LICENSE 和 NOTICE 对象分别同为 `d645695673349e3947e8e5ae42332d0ac3164cd7`、`8a0a725caa23a95d89f25fdd6475d847c12501f3`。旧端回归锁定 v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`。
- [#7919 的公开调度说明](https://github.com/makecindy/cindy/blob/46e27a3e84152eb05ef8adcc03fb06b42e9c0fd5/docs/dev-rules/chat-work-polling.md) 固定 `46e27a3e84152eb05ef8adcc03fb06b42e9c0fd5`，文档对象 `787ec7a9313e78d203920190f86967ed9a6934ad`。#15681 `e3006987b750b6f88de58df0b3c7eb1dc439b08f` 后正式树已无该文件。行为按 v180 可执行代码及原测复核，历史设计帮助解释单伙伴领取和降级原因。
- 关联补丁按同组回查。#12616 `bdcd481aece4055b74018e9accd2c9fa08ba10ab`、#13926 `0c0191ea1b769a2c185e46518701fef20cfcb70c`、#16487 `d1f5498f47220fb3378f3af3b0bd6187edfb3493`、#16514 `c9149d773ce9d3d0a1aff656f2f745a7fbe671b0`、#17156 `7ded595242f65bf563eae2422aa7cd4d5fcaddc2`。保留最终树的忙碌探测、连接恢复与共享退避。
- [桌面消费者和原测的锁定对象](../../services/companion-cloud/upstream/SOURCE.md)。公开仓未提供相应的 Chat Server 后端。云侧适配公开请求、返回值和事件约定，不推断私有存储、可靠性或集群行为。保留 OLUME 品牌、自有服务和禁用 TapDB 的设置。
- [当前 OLUME 桌面](https://github.com/horacejett/olume-next/blob/e922f9a72965e770a5e37ab9d5c909543a7684ac/apps/desktop/src/main/maker-ipc/chatServer.ts) 固定 `e922f9a72965e770a5e37ab9d5c909543a7684ac`。`chatServer.ts` 对象 `8473ea9c128e8d2136a7737ee1019901244cbd90`，`__tests__/chatServer.test.ts` 对象 `3be82e2824403261d32c339ea2619cbe7b988abc`。仅从主仓读取。

## 行为和源码映射

下表桌面文件位于 `apps/desktop/src/main/maker-ipc/`，云端文件位于 `services/companion-cloud/`。路径及测试同时标注各项边界。

| 行为 | v180 消费者与原测 | OLUME 实现与证据 | 状态 |
| --- | --- | --- | --- |
| 探测、唤醒、忙碌任务、限流和销毁 | `chatWorkPolling.ts`、`chatTransportRecovery.ts`、`__tests__/chatWorkPolling.test.ts` | `workPolling-interop.test.ts` 校验对象后装入原模块和 18 项测试正文，仅用于测试 | direct-port |
| 从当前本人范围提取工作，主力无需订阅目标房间 | `chatServer.ts` 1335–1338、1590–1606、1667–1713、3010–3069，`__tests__/chatServer.test.ts` 7548–7607、7632–7651 | `model.ts` 的提交事件、`workNotifications.ts`、`realtime.ts`，`workNotifications.test.ts`、`workPolling-interop.test.ts`，只在隔离条件注入 | adapted-port |
| 原有房间事件、游标重连、确认及重置 | `chatServer.ts` 1763–1793、1825；`apps/mobile/src/chat/chatServerSubscription.ts` 12–13、55–95 和移动原测 | `model.ts` 的 `changes`、`realtime.ts`，`boundaries.test.ts`、`../bot-worker.test.ts`。保持原有游标与 HTTP 历史 | adapted-port |
| 无通知、旧端和补扫失败时仍可领取 | `chatServer.ts` 3017–3055，原轮询及共享请求门禁 | `index.ts`、`model.ts` 的 `workTargets`、`pendingWorkId`、`findQueued`、`claimExecution`，`workAvailability.test.ts`、`authorizationScope.test.ts` | adapted-port |
| 换主力、跨账户、群编辑、停止和接棒 | `__tests__/chatServerCompanion.test.ts` 336、371、405，`chatServer.ts` 的本机筛选、领取及原分工合同 | `groupRounds.ts`、`guestAccess.ts`、`plans.ts`、`state.ts`，`deferredAuthorization.test.ts`、`shared-plans.test.ts`、`messageEdit.test.ts`、`workNotifications.test.ts` | adapted-port |
| 有界授权查询、权限证据缺失时拒绝旧任务 | 公开合同要求领取复核，服务器内部实现未公开 | `workNotifications.ts`、`realtime.ts`、`groupRounds.ts`；预算不足省略提示，无法证明的跨账户任务需重新发起 | intentional-divergence |
| 只靠业务时间推进，延期到点或过期接棒后唤醒 | 两版桌面 `chatServer.ts` 本人事件分支、移动 `chatServerSubscription.ts` 76–91 | `workNotifications.ts`、`realtime.ts`、`modelStorage.ts`、`sqlite-store.ts`、`workDeadlines.test.ts` | adapted-port |
| 可靠通知与 `workNotificationsVersion: 1` | `chatServer.ts` 1337、3018，`chatWorkPolling.ts` 88 | 预算耗尽可省略提示，缺共享队列跨进程路由和实机验收，不能承诺延长空闲间隔 | blocked |
| OLUME 桌面完整注册、后台门禁、补扫和提示联动 | 上述调度器与 `chatServerCompanion.test.ts` | 主仓 `chatServer.ts` 934–945、2046–2049、2084–2094、2168–2193 仍为房间事件加定时领取，交总控 | not-started |

## 现有通道如何工作

1. 服务只在提交成功后按变化范围通知对应连接。普通写入不再唤醒每个账户，SQLite 无事件续租不会触发全体重验。每秒的原有会话检查保留。订阅、确认、推送在同一连接串行处理，授权等待时发生的写入合并到下一次刷新。
2. 在本人 `actor:<humanId>` 增量中查找自身 `execution.changed`、外部宿主发来的 `conversation.changed` 和主力迁入事件。延期任务写入后，宿主可通过 `message.created` 发现新的期限。普通任务只考虑此前未提示、仍在排队、本机为主力的执行。每批最多检查 128 个候选房间，保存 128 个工作候选。关联授权键超过 128 时跳过本次提示。
3. 在当前授权快照内核对账户、主力设备、区域、群成员、轮次、分工与同一会话内的先后顺序。只选等待授权前已存在的执行或延期轮次。临时去重表每条连接最多保留 512 个工作标识，换出主力时清理对应伙伴。重连会重新判断，允许再次提示。重复提示不产生新租约。
4. 在原 `changes` 批尾附加下列一项。`entityId` 为当前真人 ID。两个工作 ID 都是 UUID。无单独序号，不推进额外游标，不落库，不发给房间订阅，也不包含执行 ID、消息正文、凭证或授权代次。移动消费者跳过纯提示帧，对混合帧照常回调并确认一次。

```json
{
  "type": "work.available",
  "entityId": "<humanId>",
  "data": {
    "work": [{ "botId": "<botId>", "conversationId": "<conversationId>" }]
  }
}
```

5. `/v1/ws` 重连用上次处理完毕的游标。重复订阅仍重放普通事件，相同连接已发送的增量不再发起授权查询。隔离模式本人的超前游标返回 `CURSOR_AHEAD`，从 0 重订。历史不足返回 `RESET_REQUIRED` 和 `details.head`，先同步身份、房间与待领工作再从 head 续订。默认 WS 错误语义保留。
6. 没有提示也可用真人身份 `POST /v1/executions/availability`，仅传 `{botIds,deviceName?}`。1–128 个不同 ID，返回 `items: [{botId,enabled,pending}]`。`pending` 表示值得尝试领取，到期提示可能漏收，仍要短间隔补扫。查询不排程、不更新执行、不签发租约。最后用对应伙伴的 `X-Chat-Actor` 和原协议 `POST /v1/executions/claim`，重验后只领取一项。没有增加批量领取接口。

## 授权、存储和负载

- 故障注入复现了房间宿主被停用后，外部主人仍能收到提示、探测到任务并领到租约。现在跨账户群轮次在创建时冻结发起人和外部伙伴主人两份授权代次，撤权、再次启用、成员变化、自动接棒或冷恢复不能给旧请求重新签发证明。旧即时轮只可沿用同轮同伙伴已保存且有效的授权。原宿主发起的外部任务若缺少发起证明，提示、补扫、领取和续租均拒绝，需由真人重新发起。既有交付与历史保留。
- 延期时还没有执行记录。已复现等待期间从聊天改为禁止再改为工具，旧任务会以工具权限启动。`GroupRound.deferredAccessRevisions` 现在按伙伴记录原权限版本，读取时验证成员、键和版本。同轮未受影响的伙伴照常执行。旧轮次在没有该字段时，访客仅能沿用未变更的初始聊天权限。缺证明的伙伴不能在自动续轮时重新加入。JSON 和既有 SQLite 的轮次载荷兼容可选字段，无 DDL 和强制回填。
- 旧版本曾将消息递增的序号一并算入新增事件数，可能把上一间房的事件算进来。现在对照提交前序号，只处理本次实际产生的事件。复现的六次群表情增删原有十二次授权读取，修复后仅六次写请求本身的读取，订阅端未重复提示。
- 提示是可舍弃的附加信息。每个 Worker 限四次同时读取，每秒最多八次、同账户四次。等候不超过 500 毫秒或更短的现有认证时限。超时或服务暂不可用时复核连接并只投递普通事件，迟到结果作废，底层查询结束才释放并发名额。明确停用或身份不一致时断开。发送缓冲不足时优先保留普通事件。
- `apps/account-service/src/sessions.ts` 的 `readAccountAuthorizations` 仍会遍历账户集合。相关账户键过滤只能缩小返回内容。未修改登录服务、未加常驻扫描或新接口。正式进程不启用额外授权读取。正式启用前仍须独立验证大账户规模的查询成本和资源预算。
- `createCompanionCloud` 仅供隔离测试显式传入 `workNotifications: true` 并提供授权正本。`createBotWorker` 还要求 `port: 0`，正式固定端口不启用。宿主和 Worker 均无新增环境开关。双实例仅验证各自独立目录、同身份隔离、同目录单写锁、关停后重新接管、游标恢复及并发争领。共享同一逻辑队列的跨进程广播、故障切流和投递保证未实现。到期提示仅覆盖当前连接追踪的工作，具体限制见下文。

## 桌面接线与回归清单

当前 OLUME 的 `withChatServer` 使用原代码和合成传输复测。已订阅房间的 `execution.changed` 能触发原领取。单独发送 `actor` 范围的 `work.available`，游标 17、17、16 均确认；定时器下一次触发前没有立即领取，随后按原两秒周期领取一次，`availability` 调用为零。即使模拟两项能力均为 1，结果相同。主仓由总控安排以下接入。

1. 同步原 `chatWorkPolling`、`chatTransportRecovery`、工作请求门禁、身份登记以及后台续期调用点。仅在 `workAvailabilityVersion === 1` 且未启用 `personalMask` 时批量探测，至多四批并行。缺能力或 404 回退单伙伴领取。401、429、网络失败与后台续期遵守共享限制，前台明确操作保留原路径。`enabled:false` 后先刷新伙伴和主力。
2. 对当前连接的本人订阅校验范围、两个 UUID、伙伴归属、设备和可领状态。调用 `executionCore.noteRoomWork` 与 `triggerClaim`。覆盖 250 毫秒合并、慢探测越过、迟到空响应、忙碌的其他话题、取消和重试。保留原房间提示。提示不包含执行 ID，不能把房间 ID 当执行 ID。
3. 原 v180 在同一连接收到 19 再收到 13 时，会确认较小的值并从 13 重连。超过合并窗口的重复通知也可能再发一次领取请求。桌面验收要覆盖重复、逆序、过期连接、退出、换号、迁走再迁回、编辑后停止及重新继续。最终执行权由云端原子领取与租约决定。
4. 仅当 `workNotificationsVersion === 1`、连接正常且已证明空队列时，上游允许空闲等待上限由 15 秒放宽到 60 秒，另有不足一秒的随机抖动。无声明、能力降级或断线必须保留短等待。云侧当前始终省略该声明。仍需原生桌面、Host、移动与跨进程联验，不能仅凭收到提示开放。

## 0.1.51 验证与通用回退

2026-12-15 在 macOS 使用 Node 22.22.3、pnpm 10.33.2、临时合成身份及回环 HTTP/WS。`OLUME_CLIENT_SOURCE` 指向具有 v121 固定 Git 对象的本地仓，`OLUME_V180_SOURCE` 指向 v180 固定源码根，两者均为绝对路径。原材料缺失会跳过相应互操作，Git blob 不一致直接拒绝。

```sh
pnpm typecheck
GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0 pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud services/bot-worker.test.ts services/bot-auth-bridge.test.ts
git diff --check
```

- 全仓类型检查与差异检查通过。专项 63 文件 507/507，零跳过。含 v180 原轮询 18 项及其回环 1 项、通知 20 项、延期授权 9 项、独立 Worker 11 项。测试使用原协议和已安装依赖，未连接真实业务。
- 附加隔离夹具在 `.codex-audit/v180-cloud/work-consumer/`，临时原件和日志不入库。`sh run.sh` 37/37，含上述原轮询 18、原桌面三个场景、13 个边界场景及 OLUME 桌面三个场景。`sh run-live.sh` 13/13，含移动原测 9、回环 4。最末轮收到混合帧至请求领取为 253 毫秒，断开 WS 后只靠真实补扫也领取一次。此时间是本机样本。多套验证存在重合，不能叠加计数。
- 附加夹具核验 v180 `__tests__/chatServer.test.ts` 对象 `db797da2d7848cac82790d2545fc9dccce7ef02e`、`chatServerGroupCore.ts` 对象 `1c9c240a3c51a774437d5f8b7b4bce9046589f1e`，对照 `__tests__/chatServerCompanion.test.ts` 对象 `7c7dcbd2829845c7ea67fddf6a82e3f0b1c8431e`。移动订阅及原测对象分别为 `dc5eef0bb43525f27da8274086fe754d68f59742`、`231da65aedd2273c6764ab4587ab62dfe4ff46a0`。桌面身份注册、执行引擎、设备与令牌使用测试替身，未运行完整 Electron 或手机应用。
- Windows、Linux 只做 Node 路径、启动入口、进程关停、构建资源和平台分支静态检查，没有新增 Shell、图标或原生依赖。未签名、未部署，未接入真实账号、用户文件、外部消息或旧服务。
- 回退先关闭隔离选项，客户端继续短间隔补扫或原单伙伴领取。新写入沿用既有存储格式，但旧服务不认识新增授权边界。保留授权修复、权限版本、游标和已完成记录，采用兼容修复前进。不能将旧二进制直接指向接收过新写入的目录。

## 0.1.52 到期提示与最新正式版复核

2026-12-15 恢复时核验 GitHub Releases API、正式 tag、commit 和两份完整递归树。指定的 v0.1.180 仍作为本批兼容基线。期间发布了 [v0.1.184](https://github.com/makecindy/cindy/releases/tag/v0.1.184)，发布于 12:37:02 UTC，正式 tag 和目标提交均为 [5703027da876b87484cb7f8fc37086b9fae8e332](https://github.com/makecindy/cindy/tree/5703027da876b87484cb7f8fc37086b9fae8e332)。两版的 Apache-2.0 LICENSE 和 NOTICE 与云仓对象一致。另记 v0.1.182-beta 与当时 main `10ab86df235079a96d959f646bdebb33a58706ed`，均不作为整合基线。

整仓归档超时后，分五页核对 417 个连续提交。Compare 的文件清单只有 300 项。另按未截断的树 `2a333a4f4f7f6c48fd6d4df47e60c148b94fc8a4` 和 `1bfbd97670014303d98436064f172ba7009cf957` 比较全部路径并重算对象，新增 1,000、修改 1,948、删除 3。另验 203 份新版相关原件及 129 份旧件，含 51 个新版测试路径。此处只对工作通知、补扫和领取链路给出结论。没有更新客户端整版对齐状态。

| 范围 | 公开源码与原测 | 云仓核验与交接 | 状态 |
| --- | --- | --- | --- |
| 两版调度、传输恢复及 18 项原测 | [源码清单](../../services/companion-cloud/upstream/SOURCE.md)，v184 `chatServer.ts` 1348–1351、1712–1727、3084–3085、3119–3122 | `workPolling-interop.test.ts` 分别装入两版，保留原始过滤和唤醒分支 | direct-port |
| 无写入时唤醒、同游标确认、领取 | v184 `chatServer.ts` 1603–1623、1776–1779、3101，`chatExecutionCore.ts` 1543–1561，`chatExecutionRequests.ts` 4–7，移动 `chatServerSubscription.ts` 76–91 | `realtime.ts` 串行投递，`model.ts` 与 `groupRounds.ts` 复核，`workDeadlines.test.ts` 及原消费者回环 | adapted-port |
| 双向跨账户、停止和续租 | 两版领取及更新仍由服务核权，公开仓无对应后端实现 | `guestAccess.ts`、`state.ts`、`groupRounds.ts`。宁可丢弃缺证明的旧任务，不给旧任务重新授权 | intentional-divergence |
| Host 群执行与可靠通知声明 | `apps/host/src/agent/group-execution-entry.ts` 49–52、`companion-runtime.ts` 911–922、`group-changes.ts`、`wave4/roomGrantSource.ts` | 只读核对，Host 仍要求设备匹配、`companionHome`、探测和通知能力均成立。新增原窗口授权和撤销检查不能由提示代替。保持关闭 | blocked |
| OLUME 桌面接线 | v184 的 `chatServerErrors.ts` 49 还区分群慢速模式 429 和全局后台退避 | 交桌面总控沿用上节清单。群慢速、锁帖均为独立能力，本批未接入或声明 | not-started |

### 运行及兼容边界

- 0.1.51 可通过补扫发现到期任务，但最后一次写入之后没有增量，原订阅会提前返回。回归先复现跨账户延期到点与 SQLite 冷恢复后续租再失联均无提示。现在复用连接原有的一秒会话检查，按本机伙伴的房间索引分批恢复期限，新的延期、执行变化及主力迁入更新相关房间。SQLite 初筛只装入伙伴、成员、活动执行和延期轮次。没有新增常驻定时器、写操作、登录接口或授权扫描。
- 无新事件时，纯提示沿用该本人连接已投递的游标，服务端不追加事件和序号。没有可发提示就不发空帧。只在含提示的帧交给 WS 后记去重。普通执行按执行 ID，延期按轮次和伙伴，回收按执行 ID、代次和租约截止时间。SQLite 续租不会产生事件，旧期限到点须重读。授权等待期间停止的执行不再提示，停止后的过期租约不挡住下一条排队任务。若仅需回收失联租约，领取结果仍可为空。
- 每批至多读取 128 个候选房间，每条连接至多同时跟踪 128 个房间的下一期限。超过 128 个空房间可继续分批恢复。若活跃期限、候选或授权账户超过预算，或授权超时、网络中断、缓冲不足，允许漏报。不会因单次失败在每个会话检查周期重读授权。后续工作变化、重连或短间隔补扫恢复。没有跨进程持久投递保证。
- 复现了访客请求宿主伙伴时，宿主停用又恢复后旧即时及延期任务仍能被领取。加入 `GroupRound.hostBotOwnerAuthorization`，同轮宿主伙伴共用原始证明，执行沿用已有 `botOwnerAuthorization`。JSON 与 SQLite 沿用既有载荷，无 DDL。发起者、伙伴主人、权限和当前主力在投递或执行阶段分别复核。旧跨账户请求缺原证明时保留记录，拒绝继续领取、续租及自动续轮，须重新发起。宿主请求自有伙伴仍走原流程。回退时关闭提示，保留授权修复，避免旧服务忽略新限制。

### 复测结果

- macOS 合成身份回环。按上节 v121 与 v180 固定源运行 `pnpm typecheck`、伙伴云与 Worker 专项、`git diff --check`。专项 64 文件、516 项全部通过，零跳过。整理前同样 516 项在 63 个文件中通过。`workDeadlines.test.ts` 对会话检查使用模拟时钟，独立管理时钟生命周期，与普通订阅共用 `workNotificationTestHarness.ts`。隔离前曾把群欢迎任务的合法提示计入停止用例，改用仅含本人和伙伴的群后独立验证。
- 单文件按 `pnpm exec vitest run --maxWorkers=2 services/companion-cloud/<文件>` 运行。`workDeadlines.test.ts` 6 项 1.95 秒，`workNotifications.test.ts` 23 项 3.79 秒，`workPolling-interop.test.ts` 指定 `OLUME_V184_SOURCE` 19 项 1.31 秒。后者含 18 项原测和 1 项回环。v180 和 v184 分开校验对象，不累计。
- 桌面并行改动触发原件哈希不匹配。保留锁定提交版 `8473ea9c128e8d2136a7737ee1019901244cbd90` 和当时工作副本 `5698fa2931f3fbeaa97fa1d2eb2172f762fc764b`，分别加载两份 `chatServer.ts`，其余依赖取当时只读主仓。两次各 37/37，均确认纯提示但仍靠定时领取。v180 移动原测与 HTTP/WS 回环 13/13。没有写入客户端仓。
- 两版到期回环各 3/3。原桌面 `withChatServer` 收到同游标 8 的纯提示并再次确认，最后一次本机样本从收到提示到发起领取均为 251 毫秒。旧空探测迟到仍只领一次。v184 在 119,999 毫秒未提示，到点后复用原 `claim`、原请求体及真实 HTTP，领取成功后拦截 `acceptClaim`。v180 通过测试端口调用原工作 API。移动端只确认、不刷新，历史不变，下一帧从 8 继续。资料刷新在合成环境返回 501，走原客户端容错。未执行 Agent。临时夹具使用 `sh .codex-audit/v180-cloud/work-clock/live-check/run.sh` 与 `TRACE=1 sh .codex-audit/v180-cloud/work-clock/live-184/run.sh`，不随产品发布。耗时不代表生产承诺。
- 静态复核 `services/server.ts` 与 `services/bot-worker-server.ts` 关停路径、Node 打包入口和跨平台路径，无新增原生依赖、Shell、图标或平台分支。未实测 Windows、Linux、原生桌面、Host 或手机，未部署、未触及真实数据或旧服务。正式启用仍缺共享队列的跨进程广播与故障切换、授权查询规模验证及实际终端接入。
