# 伙伴工作通知与漏收补扫

2026-12-15，OLUME Cloud 0.1.51，从 `4afd6cd3857cd35b1984c829409ff37d387bdd99` 接续[离线删除、群编辑与补扫](companion-v180.md)。**跨端部分完成，未部署。** 既有 `/v1/ws` 本人订阅可以携带定向提示。隔离回环验证了及时领取、漏收后补扫、撤权和恢复。正式入口关闭提示，`GET /v1/me` 仍只为工作发现声明 `workAvailabilityVersion: 1`。当前 OLUME 桌面尚未接入这两条新路径。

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
| 无通知、旧端和补扫失败时仍可领取 | `chatServer.ts` 3017–3055，原轮询及共享请求门禁 | `index.ts`、`model.ts` 的 `workTargets`、`pendingWork`、`findQueued`、`claimExecution`，`workAvailability.test.ts`、`authorizationScope.test.ts` | adapted-port |
| 换主力、跨账户、群编辑、停止和接棒 | `__tests__/chatServerCompanion.test.ts` 336、371、405，`chatServer.ts` 的本机筛选、领取及原分工合同 | `groupRounds.ts`、`guestAccess.ts`、`plans.ts`、`state.ts`，`deferredAuthorization.test.ts`、`shared-plans.test.ts`、`messageEdit.test.ts`、`workNotifications.test.ts` | adapted-port |
| 有界授权查询、权限证据缺失时拒绝旧任务 | 公开合同要求领取复核，服务器内部实现未公开 | `workNotifications.ts`、`realtime.ts`、`groupRounds.ts`；预算不足省略提示，无法证明的跨账户任务需重新发起 | intentional-divergence |
| 可靠通知与 `workNotificationsVersion: 1` | `chatServer.ts` 1337、3018，`chatWorkPolling.ts` 88 | 仍有主动省略提示、纯时钟到期和跨进程路由缺口，不能承诺延长空闲间隔 | blocked |
| OLUME 桌面完整注册、后台门禁、补扫和提示联动 | 上述调度器与 `chatServerCompanion.test.ts` | 主仓 `chatServer.ts` 934–945、2046–2049、2084–2094、2168–2193 仍为房间事件加定时领取，交总控 | not-started |

## 现有通道如何工作

1. 服务只在提交成功后按变化范围通知对应连接。普通写入不再唤醒每个账户，SQLite 无事件续租不会触发全体重验。每秒的原有会话检查保留。订阅、确认、推送在同一连接串行处理，授权等待时发生的写入合并到下一次刷新。
2. 在本人 `actor:<humanId>` 增量中查找自身 `execution.changed`、外部宿主发来的 `conversation.changed` 和主力迁入事件。只考虑此前未提示、仍在排队、本机为主力的任务。使用现有房间索引，最多检查 128 个候选房间、128 个排队执行。关联授权键超过 128 时跳过本次提示。
3. 在当前授权快照内核对账户、主力设备、区域、群成员、轮次、分工与同一会话内的先后顺序。只选等待授权前就存在的执行。临时去重表每条连接最多保留 512 个执行 ID，换出主力时清理对应伙伴。重连会重新判断，允许再次提示。重复提示不产生新租约。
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
6. 没有提示也可用真人身份 `POST /v1/executions/availability`，仅传 `{botIds,deviceName?}`。1–128 个不同 ID，返回 `items: [{botId,enabled,pending}]`。`pending` 表示值得尝试领取，延期到期及过期租约维护仍靠这条路径。查询不排程、不更新执行、不签发租约。最后用对应伙伴的 `X-Chat-Actor` 和原协议 `POST /v1/executions/claim`，重验后只领取一项。没有增加批量领取接口。

## 授权、存储和负载

- 故障注入复现了房间宿主被停用后，外部主人仍能收到提示、探测到任务并领到租约。现在跨账户群轮次在创建时冻结发起人和外部伙伴主人两份授权代次，撤权、再次启用、成员变化、自动接棒或冷恢复不能给旧请求重新签发证明。旧即时轮只可沿用同轮同伙伴已保存且有效的授权。原宿主发起的外部任务若缺少发起证明，提示、补扫、领取和续租均拒绝，需由真人重新发起。既有交付与历史保留。
- 延期时还没有执行记录。已复现等待期间从聊天改为禁止再改为工具，旧任务会以工具权限启动。`GroupRound.deferredAccessRevisions` 现在按伙伴记录原权限版本，读取时验证成员、键和版本。同轮未受影响的伙伴照常执行。旧轮次在没有该字段时，访客仅能沿用未变更的初始聊天权限。缺证明的伙伴不能在自动续轮时重新加入。JSON 和既有 SQLite 的轮次载荷兼容可选字段，无 DDL 和强制回填。
- 旧版本曾将消息递增的序号一并算入新增事件数，可能把上一间房的事件算进来。现在对照提交前序号，只处理本次实际产生的事件。复现的六次群表情增删原有十二次授权读取，修复后仅六次写请求本身的读取，订阅端未重复提示。
- 提示是可舍弃的附加信息。每个 Worker 限四次同时读取，每秒最多八次、同账户四次。等候不超过 500 毫秒或更短的现有认证时限。超时或服务暂不可用时复核连接并只投递普通事件，迟到结果作废，底层查询结束才释放并发名额。明确停用或身份不一致时断开。发送缓冲不足时优先保留普通事件。
- `apps/account-service/src/sessions.ts` 的 `readAccountAuthorizations` 仍会遍历账户集合。相关账户键过滤只能缩小返回内容。未修改登录服务、未加常驻扫描或新接口。正式进程不启用额外授权读取。正式启用前仍须独立验证大账户规模的查询成本和资源预算。
- `createCompanionCloud` 仅供隔离测试显式传入 `workNotifications: true` 并提供授权正本。`createBotWorker` 还要求 `port: 0`，正式固定端口不启用。宿主和 Worker 均无新增环境开关。双实例仅验证各自独立目录、同身份隔离、同目录单写锁、关停后重新接管、游标恢复及并发争领。共享同一逻辑队列的跨进程广播、故障切流和投递保证未实现。仅时间到期或回收租约也不保证主动通知。

## 桌面接线与回归清单

当前 OLUME 的 `withChatServer` 使用原代码和合成传输复测。已订阅房间的 `execution.changed` 能触发原领取。单独发送 `actor` 范围的 `work.available`，游标 17、17、16 均确认；定时器下一次触发前没有立即领取，随后按原两秒周期领取一次，`availability` 调用为零。即使模拟两项能力均为 1，结果相同。主仓由总控安排以下接入。

1. 同步原 `chatWorkPolling`、`chatTransportRecovery`、工作请求门禁、身份登记以及后台续期调用点。仅在 `workAvailabilityVersion === 1` 且未启用 `personalMask` 时批量探测，至多四批并行。缺能力或 404 回退单伙伴领取。401、429、网络失败与后台续期遵守共享限制，前台明确操作保留原路径。`enabled:false` 后先刷新伙伴和主力。
2. 对当前连接的本人订阅校验范围、两个 UUID、伙伴归属、设备和可领状态。调用 `executionCore.noteRoomWork` 与 `triggerClaim`。覆盖 250 毫秒合并、慢探测越过、迟到空响应、忙碌的其他话题、取消和重试。保留原房间提示。提示不包含执行 ID，不能把房间 ID 当执行 ID。
3. 原 v180 在同一连接收到 19 再收到 13 时，会确认较小的值并从 13 重连。超过合并窗口的重复通知也可能再发一次领取请求。桌面验收要覆盖重复、逆序、过期连接、退出、换号、迁走再迁回、编辑后停止及重新继续。最终执行权由云端原子领取与租约决定。
4. 仅当 `workNotificationsVersion === 1`、连接正常且已证明空队列时，上游允许空闲等待上限由 15 秒放宽到 60 秒，另有不足一秒的随机抖动。无声明、能力降级或断线必须保留短等待。云侧当前始终省略该声明。仍需原生桌面、Host、移动与跨进程联验，不能仅凭收到提示开放。

## 验证与回退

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
