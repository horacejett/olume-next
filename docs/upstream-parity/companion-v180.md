# 伙伴离线删除、群消息编辑和任务补扫

2026-12-15，OLUME Cloud 0.1.50 源码候选，起点 `0a36d511be3814246035565d24c937e74d6d97c6`。本轮云侧回环通过。**跨端整体部分完成**，桌面和 Host 的设备归属、项目处置、历史展示仍需客户端验收。未部署。

## 版本与来源

[makecindy/cindy v0.1.180](https://github.com/makecindy/cindy/tree/21acff9a35e687a93d02b7a228807e8199fbf7a2) 固定 `21acff9a35e687a93d02b7a228807e8199fbf7a2`。按正式树核对原文件与后续补丁。Apache-2.0，XD Inc.，云仓 [LICENSE](../../LICENSE) 和 [NOTICE](../../NOTICE) 对象分别与上游 `d645695673349e3947e8e5ae42332d0ac3164cd7` 和 `8a0a725caa23a95d89f25fdd6475d847c12501f3` 相同。[原文采用区间和测试归属](../../services/companion-cloud/upstream/SOURCE.md)。公开仓提供客户端和共享包，未找到对应 Chat Server 服务端实现。云侧按公开契约接入既有 OLUME 账户授权桥、独立 Worker 和分区存储，保留现有品牌及服务，TapDB 仍禁用。

| 上游改动 | 固定提交 |
| --- | --- |
| #18026 离线删除 | `db28c1476b9506d26b5c3d19f00fcbb09d43eae0` |
| #18005、#18007 归属校验 | `7a24bd153133ba98a1c9e4ed755fea3a8ba0518e`、`e3d94084c6024e1383ea7e2e37d06f4c91cab221` |
| #18071 迁出与历史 | `9310ec0cf7850d11843d5130d5fba36b11239fa1` |
| #16707 群编辑及 #18763 后续修复 | `6df22135a4de0de46c840547aea14979afb56ff6`、`7944f6a315ccc2af72bee4b4650936148f22d04a` |

## 行为和源码对照

下表上游桌面路径相对 `apps/desktop/src`，云端路径相对 `services/companion-cloud`。旧客户端兼容基线为 v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`。

| 用户行为 | 上游入口、状态及原测 | 云侧实现与回归 | 状态 |
| --- | --- | --- | --- |
| 主力离线时，其他设备的同一账户可先记意图，再停用伙伴 | `main/companion-cloud/runtime.ts` 134–193、840–894、1520–1605，`apps/mobile/src/chat/chatServerClient.ts` 1373–1398、1431–1466 及 `apps/mobile/src/__tests__/chatServerClient.test.ts` 2278–2372 | `index.ts` 授权与路由，`retirement.ts`、`model.ts`、`state.ts`，`retirement-interop.test.ts`、`authorizationScope.test.ts` | adapted-port |
| 断线重连，旧注册回执、执行租约不能恢复已删除伙伴，原私聊历史可读 | `main/maker-ipc/chatServer.ts` 1389–1417、1469 及 `chatServerGroupCore.ts` 35–61 的事件刷新 | `model.ts` 注册重放、停用及私聊成员查询，`retirement.test.ts`、`../bot-worker.test.ts`、`service.test.ts` | adapted-port |
| 两种迁移顺序都不继承过时删除意图 | `runtime.ts` 的主力条件与冲突恢复 | `retirement.ts` 的私有待定设备字段及 `model.ts` 换机事务，`retirement.test.ts` | intentional-divergence |
| 跨设备迁移仍受账号、主力及安装记录版本约束 | `renderer/features/bots/RemoteBotSessionView.tsx` 108–196，`main/companion-cloud/runtime.ts` 666–689 | 复用 `index.ts` 设备校验、`model.ts` 主力条件写和 `companion.install.v1`，`service.test.ts`、`external-companions.test.ts`、`retirement.test.ts` | adapted-port |
| 从活动列表退出后仍可查原历史，停止插件观察，迁回时刷新 | `main/localDb/ipc/botRemoteSessionAccess.ts` 13–60、`main/device-link/remoteBotSessionBoundary.ts` 105、214、453、466，`main/companion-cloud/remoteSessionProjection.ts` | 云侧只核对已有历史读取与写入限制，源设备会话投影和订阅由桌面负责 | not-started |
| 重连后按处置方式清理副本或保留项目 | `chatServer.ts` 的 `onRetiredCopy`，`apps/host/src/agent/companion-removal.ts` 的 owner、任务和项目事务 | 只返回可供核验的状态，云端没有本地文件入口。设备侧仍待联验 | not-started |
| 修改正文并保留引用和媒体 | `packages/maker-shared/src/botGroupMessageEdit.ts` 4–49、82–138 与同名原测 48–120 | `upstream/botGroupMessageEdit.ts` 和 `upstream/botGroupMessageEdit.test.ts` 的正文算法和两组断言 | direct-port |
| 同步编辑版本、失效历史、等待旧任务停止再继续 | `renderer/features/bots/useBotGroupMessageEdit.ts` 237–287，`main/maker-ipc/chatMessageEditCore.ts` 87–289，`__tests__/chatServerParity.test.ts` 1082–1559，`chatServer.ts` 1631、2899，`packages/maker-shared/src/botGroupChat.ts` 389 | `messageEdit.ts`、`model.ts`、`groupRounds.ts`、`state.ts`，`messageEdit.test.ts`、`thread-index.test.ts` | adapted-port |
| 已编辑的原请求仍有未结束分工时停止该分工 | 公开编辑核心仅定义等待和继续，未提供服务端撤销事务 | `model.ts` 复用 `plans.ts` 的 stop，`plans.test.ts` | intentional-divergence |
| 轮询漏掉的任务，不在查询时领取 | `main/maker-ipc/chatServer.ts` 1335、3010–3050，`chatWorkPolling.ts` 与 `__tests__/chatWorkPolling.test.ts` | `model.ts` 共用领取筛选，`groupRounds.ts`、`plans.ts`，`workAvailability.test.ts`、`authorizationScope.test.ts`、`plans.test.ts` | adapted-port |
| 工作提示与漏收补扫 | `chatServer.ts` 1698–1713、3017–3055 | 0.1.51 [隔离回环验证](work-notifications-v180.md)，正式入口关闭 | adapted-port |
| `workNotificationsVersion` 与延长空闲间隔 | `chatServer.ts` 1337–1338、3018 | 未声明，可靠投递与桌面接入仍有缺口 | blocked |
| OLUME 原生桌面接线 | `chatWorkPolling.ts` | 由客户端负责人接续，云仓未改桌面 | not-started |

## 两步删除和恢复

1. 使用当前账户的真人身份调用 `POST /v1/preferences`。`operationId` 和 `key` 均为 `companion.deleted.v2:<actorId>`，`expectedRevision` 为 0，`value` 只含 `actorId`、`disposition`。可选 `purge` 或 `keep_project`。同值重放返回原版本，异值返回 `409 REVISION_CONFLICT`，可用 `GET /v1/preferences?key=…` 核对。只写标记不改变主力、不停止执行。拒绝替别的主人写标记或用伙伴身份代办。
2. `PATCH /v1/actors/:id` 发送 `{"disabled":true,"homeDeviceId":null}`。若 `GET /v1/me` 中 `capabilities.companionDeleteDisposition === 1`，附上与标记一致的 `deleteDisposition`。移动端仅遇到 `400 INVALID_INPUT` 才去掉该字段重试。本机删除可带 `expectedHomeDeviceId`，冲突为 `409 HOME_DEVICE_CONFLICT`，返回当前主力。两个请求都在执行前检查当前授权，授权桥明确停用或查无当前账户返回 401。
3. 确认后在同一写事务内停用、清空主力、结束相关执行并发出 `actor.changed`。重复提交不再发出事件。旧设备重连时注册回执只用于查 ID，再查实时状态。已停用返回 `409 ACTOR_DISABLED`。禁止迟到交付。既有本人私聊快照仍可查。
4. 桌面收到事件后重读 `/v1/actors`。按当前 owner、唯一 `externalId`、同一 actor、`disabled === true` 且 `homeDeviceId === null` 复核。优先读明确处置，缺失时按客户端支持的 v2 或既有旧标记核验。进入本地事务前再次核验 owner 和停用状态。没有有效证明就保留项目。云端不新增真人 v1 写法，不调用本地清理。保留主力的旧禁用记录维持原语义，不自动恢复或批量转换为永久删除。
5. 两端同时换机时，先写意图再迁移会在换主力事务中撤销待定意图。若迁移先发生，旧主力随后补写并触发主力冲突，只撤销来源仍属该机的待定意图。内部 `pendingDeviceId` 不随偏好返回。同值重放可认领未完成步骤，已完成的处置不可改。无处置的旧请求只能凭本机待定意图，或以当前主力身份带自身主力条件重试。后者缺少本人标记时只停用，不继承他机的处置。其他无标记请求返回 `409 DELETION_MARKER_REQUIRED`。这是为防止旧意图误删新主力项目增加的本地约束。发生冲突后刷新归属，再由当前设备重新选择。
6. 新字段随已有 JSON 和 SQLite 记录保存。冷读 JSON 和 SQLite 导入时，带处置的伙伴必须已停用、无主力且匹配真人标记，矛盾记录拒绝恢复。迁移仍使用原有档案、可信设备、主力条件和安装版本，没有增加迁移路由。即使 `installationId` 一样，桌面仍需先核对 `deviceId`、当前账号和会话归属，异步完成后再决定能否重新绑定。

## 群消息编辑与补扫

- `PATCH /v1/conversations/:room/messages/:id` 使用 `{operationId,expectedRevision,content}`，返回 `{id,revision}`。历史消息缺版本按 1 处理。先查当前房间状态、成员和真人作者，再查幂等回执。系统、已删除或非本人消息不能改。版本不符返回 `409 REVISION_CONFLICT`。按原块重建正文并比较整个请求内容，保留引用、媒体、话题、提及、反应和本地历史元数据。上限为 8,000 字符、32 块、64 KiB。相同正文不加版本、不打断任务。成功后用 `message.updated` 的版本和话题标识刷新，`snapshot.historicalMutationCursor` 取对应会话事件的实际序号。
- 编辑只停止由原消息触发的普通轮次和未完成分工，拒绝旧执行的迟到提交。分工基于旧正文，沿用已有停止流程以保留历史卡片与已交付内容。需要重新分工时按新正文显式发起。编辑不自动启动下一轮。客户端决定是否重跑，执行器收到 `STOP_REQUESTED` 后确认取消。`POST …/continue` 遇到 `409 DISCUSSION_ACTIVE` 可在释放后用同一操作 ID 重试。无关计划仍保留，可能返回 `409 PLAN_OPEN`。其他排队任务长时间占用同一执行通道时，桌面仍可能显示 `stop_timeout`，应刷新后再试。
- `GET /v1/me` 声明 `capabilities.workAvailabilityVersion === 1`。真人调用 `POST /v1/executions/availability`，输入 `{botIds,deviceName?}`，1–128 个互异 ID，可选设备名最多 160 字符。`items` 按输入顺序返回 `{botId,enabled,pending}`。他人、未知、已停用和非本机主力均返回两个 false。授权桥只查询相关账户并去重。检查轮次、已到期延迟、授权及前序租约，不写回执、不排程、不取租约。`pending` 表示值得尝试领取，若只需回收过期状态，实际领取仍可为空。
- 旧端继续使用原领取入口。新版轮询器遇到 401 或 429 退避，遇到 404 停用补扫，保持原领取路径。0.1.50 未增加编辑能力开关或消息删除接口，也未实现单设备助手和任务通知推送。通知续批见[0.1.51 记录](work-notifications-v180.md)。

## 复验与回退

macOS，Node 22.22.3，pnpm 10.33.2。仅使用临时合成账户、独立进程和回环 HTTP/WS。`OLUME_CLIENT_SOURCE` 指向本地具有 v0.1.121 固定 Git 对象的仓库，`OLUME_V180_SOURCE` 指向 v0.1.180 源码根目录。移动互操作测试核对三个原文件的 Git blob，未提供上游材料时部分用例会跳过。完整复验需先设置这两个绝对路径。

```sh
pnpm typecheck
GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0 pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud services/bot-worker.test.ts services/bot-auth-bridge.test.ts
git diff --check
```

- 全仓类型检查退出 0。专项 60 文件 457/457 通过，零跳过，包括移动原测 3 项和移动 HTTP 3 项。能力缺失及第一次返回 400 由测试注入。覆盖 JSON 和 SQLite 重启、旧游标重连、主力迁走后迟到的第一步、迁移前已写第一步、外部成员撤权、拒绝迟到交付、编辑冲突、取消、重试和历史检索。
- 故障注入曾复现两处问题。迁走后旧机迟写标记仍会占用新选择，以及已验证会话在授权桥返回停用时仍可完成第二步。分别在冲突事务中限定撤销来源并在请求执行前重查当前授权，回归均通过。补扫同时覆盖另有 2,049 个无关账户的 SQLite 数据集。
- 额外隔离复现使用本地 `.codex-audit/v180-cloud/` 临时夹具，原文件、生成目录及日志不提交。在该目录执行 `node ../../node_modules/vitest/vitest.mjs run --config vitest.config.mjs`，原版 `chatWorkPolling` 18/18。`sh edit-consumer/run.sh` 复用 13 个固定对象，包括 `chatMessageEditCore.ts` 对象 `078d716c605eda3e1230b94cf59ace8afb3b78f3`，共享原测 4、桌面原测片段 2 和回环 6 共 12/12。`desktop-retirement/` 下运行 `node ../../../node_modules/vitest/vitest.mjs run --config vitest.config.mjs` 及 `--config reverse.config.mjs`，分别 4/4 和 2/2。抽取 `runtime.ts` 134–193、840–894，`store.ts` 40–43、`types.ts` 15–20，用测试替身代替桌面状态和刷新。各批有重合，不相加计算唯一行为数。
- Linux 和 Windows 只静态检查 Node 路径、Worker 启动、进程终止、构建资源和平台分支。未引入新 Shell、图标、原生依赖或打包入口。未运行 Electron、移动端或 Host，也未使用真实账号、IM、用户文件或供应商凭据。未更改登录、旧站和生产数据。
- 未接收新写入前可退回原候选及匹配的隔离数据。接收新写入后先停止相关写入、冷备当前一致状态，再以保留停用、确认标记、消息版本和游标的兼容修复前进。老服务没有新增的校验，禁止直接恢复旧快照覆盖已确认的删除或较新的消息。客户端可停用补扫、退回原领取入口，群编辑可先隐藏入口。
