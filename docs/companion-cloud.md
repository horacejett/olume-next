# 云伙伴服务首批：文本一对一与设备租约

核验日期：2026-10-31。此批为独立服务分支的**部分完成**，未部署、未接生产账户，也未启动 Electron / 手机应用。附件、头像对象存储、远程指定主力与群聊不在本批完成范围。

## 来源与边界

- 正式公开客户端合同：`horacejett/olume-next@53ff7082bd52481f3724e633eee6d7cfb0dac713`；其 Cindy 来源为 `makecindy/cindy@6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。根 LICENSE / NOTICE 保留，完整来源见 `docs/SOURCES.md`。
- 服务基线：`0954f9d47c21d52a0cd4c815c24808437d1495ea`，包含总控提取的 Device Link 包；未修改客户端、共享身份合同、根包版本或锁文件。
- **没有取得上游私有 Chat Server 源码。** 服务端是公开请求/响应合同的独立实现，不声称移植私有后端。下表的 `adapted-port` 指客户端可观察行为的协议适配；实际复用的真实客户端函数仅在测试时读取并执行，未复制一套替代客户端。
- 实测工作目录的 HEAD 可以前进。互操作测试对 bundle 实际读取的仓库源码逐文件与锁定提交做字节比较，并额外检查相关目录差异；不把当前目录名称当版本证据。
- C 的写入范围只有 `services/companion-cloud/**`、本文及忽略的 `.codex-audit/` 测试产物。根宿主、版本和 CHANGELOG 由总控整合。

## 宿主接线

```ts
import { createCompanionCloud } from '../services/companion-cloud/index.ts';

const companion = createCompanionCloud({
  dataDir: '/absolute/outside-repository/companion',
  region: 'cn',
  authenticate, // CloudAuthenticate：由账户服务完整验证后的可信身份
});

// 均为 Promise<boolean>；false 表示未接管。
await companion.handleHttp(request, response);
await companion.handleUpgrade(request, socket, head);
await companion.close(); // 幂等：停止连接、拒绝晚到回调、释放单实例锁。
```

`handleHttp` 接管 `/v1/*`；不支持的业务路由明确拒绝。统一宿主须在此入口之前分派 Device Link / 账户自己的路径，不能把它当通用账户路由兜底。`handleUpgrade` 只接管 `/v1/ws`。服务不自己监听端口，不读取环境变量或凭据，不自行连接模型、ASR、IM 或对象存储。HTTPS/WSS 终止、宿主 HTTP 连接/请求超时和入口限流由总控配置。

HTTP Bearer 与 WS 首帧 token 均交给注入函数。服务只接受可信 `ownerId/region/sessionId/deviceId/expiresAt`，不能由请求自报 owner。HTTP 在读取 body 前后分别验证身份；WS 认证后每条消息、每次推送与每秒轮询重新验证，同一连接不能更换 owner / device / session。账户服务仍须负责签名、issuer、audience、撤销与有效期；业务代码不解码 JWT。

`X-Chat-Actor` 必须是当前 owner 的 human 或未停用 bot。写资料/claim/续租/完成 还需要当前主力设备；租约再绑定 device + session + executorId + epoch。跨 owner 的 Actor 为 403，房间为 404，WS scope 为 `PERMISSION_DENIED`。

## 源码与行为映射

下列客户端路径均相对锁定客户端仓库。所有 API 路径带 `/v1` 前缀，成功响应为直接 JSON；错误为 `{error:{code,details?}}`。

| 行为 / 接口 | 固定客户端源码 / 测试 | 本批实现 / 验证 | 状态 |
| --- | --- | --- | --- |
| `GET /me`、`GET/POST /actors`：稳定 UUID、externalId 去重、当前 device、capabilities | `apps/desktop/src/main/maker-ipc/chatServer.ts` register/api；`apps/mobile/src/chat/chatServerClient.ts` me/actors/capabilities | `model.ts` request/actorRequest；双 owner、幂等、真实 mobile me | adapted-port |
| `PATCH /actors/:id` 主力 CAS，冲突带当前 home；同主力确认不撤租 | `companion-cloud/homes.ts` registerCompanionHomes；`__tests__/homes.test.ts`；mobile setHome | actorRequest；真实 homes 调用、CAS 竞争、旧设备拒绝、完整资料检查 | adapted-port（仅本设备接管） |
| `GET/POST /preferences`，`X-Chat-Actor`、expectedRevision、null tombstone | `companion-cloud/uploader.ts` / `runtime.ts`，`__tests__/uploader.test.ts` | actorRequest；60 KiB 值、版本冲突、非主力拒绝、持久化 | adapted-port；资料/安装/记忆等作为原样 JSON 保存 |
| 固定 direct room：`POST /conversations`，`companion-room:<actorId>` 幂等及改名后查询同房间 | `companion-cloud/mirror.ts` ensureRoom；mobile companionRoom | conversationRequest；真实 mobile 建房和真实镜像再次建房 | adapted-port |
| `GET /conversations`、`/:id/snapshot`、`/members`、`/messages[/:id]`，limit/before/decimal seq | `companion-cloud/room.ts` readTranscriptPage/readAllRoomMessages；mobile history/snapshot | conversationRequest/page；105 条分页重启恢复、真实 desktop/mobile 历史读取；direct 的 `all=true` 等价全部主线 | adapted-port |
| `POST /conversations/:id/messages`：人的文字持久化与 execution 原子排队 | mobile send；desktop runExecution/claim | conversationRequest；同 operation 不重复排队、跨账号拒绝、重启后并发 claim 仅一次 | adapted-port |
| `POST /executions/claim`；`/:room/executions/:id` heartbeat/complete/fail；`/:id/control` stop | desktop chatServer.ts claim/updateExecution/runDirectExecution；`companion-cloud/directRoom.ts` | claimExecution/conversationRequest；设备/会话/epoch 校验、60 秒租约、取消、迟到结果拒绝 | adapted-port；到期行为差异见下 |
| Bot 回复由 canonical session 镜像通过 `POST /conversations/:id/import` 写回；completion 无 content | `companion-cloud/directRoom.ts` deliverDirectRoomMessage / DIRECT_ROOM_COMPLETION；`mirror.ts` createCompanionMirror / syncBot；原 `__tests__/mirror.test.ts` 给出合成行格式 | conversationRequest；真实 directRoom 和 mirror 运行，owner 默认身份写 bot 作者；sourceId 去重但响应不暴露；镜像不再排队执行 | adapted-port |
| WS auth→ready→subscribe→changes→ack，actor/conversation scope、cursor | desktop chatServer.ts realtime；mobile `chatServerSubscription.ts` subscribeChatServer | `realtime.ts` + model.changes；真实移动订阅器消费事件/发送 ack；跨 owner 拒绝、撤销断连、过期 cursor RESET_REQUIRED | adapted-port |
| crash recovery / 独占存储 / 限额 | 私有服务实现未知，公开客户端期待持久历史和可重试 mutation | `store.ts`、`state.ts`；独占锁、结构坏库拒绝、重启、写后再推送 | intentional-divergence：本地文件单实例 |
| 公共头像 PUT / 私有 room media 上传、完成、签名下载 | `apps/desktop/src/main/maker-ipc/ossPublicUpload.ts` / `chatServerMedia.ts` | 非 null avatar PATCH、media content、media 路由拒绝；不伪造上传地址 | not-started |
| 手机将主力设为其他桌面、旧主力主动送走 | mobile setHome；`companion-cloud/travel.ts` | 只接受 homeDeviceId === 当前可信 deviceId，其他目标 501 | blocked：尚无注入的可信 owner 设备目录与目标资格验证 |
| 群聊、线程、计划、流式回复、卡片/反应、成员邀请、guest access、列表隐藏/解散 | `chatServer.ts`、mobile chatServerClient | 不声明对应 capabilities；不支持请求拒绝 | not-started |

桌面路径 `companion-cloud/*` 均位于 `apps/desktop/src/main/`。映射不表示完整 Electron 初始化、所有前端入口或上游所有测试已运行。

## 已运行的真实消费者闭环

`client-interop.test.ts` 用现有 esbuild 将实际源函数和传递依赖打包，读取源码，不改客户端。执行顺序：

1. 真实 mobile `createChatServerClient.me/capabilities`；真实 desktop `registerCompanionHomes`。
2. 真实 mobile `companionRoom/send` 向 loopback 服务发送文本。
3. 按 desktop claim DTO 领取；真实 `deliverDirectRoomMessage` 读取来源消息并在 `beforeDeliver` 续租。
4. 注入的**合成 canonical 执行器**产生用户行和回复行，未调用真实模型。
5. 按真实 `DIRECT_ROOM_COMPLETION` 完成；真实 `createCompanionMirror.syncBot` 导入回复，二次同步不重复导入用户行或回复。
6. 真实 mobile `subscribeChatServer` 产生认证/订阅/ack 帧并消费 changes。仅 socket 工厂把生成的 WSS 地址映射到 loopback WS；客户端帧处理函数原样执行。
7. 真实 desktop `readTranscriptPage` 与 mobile `history` 读到 user + assistant；关闭并重新打开数据目录，另一设备仍读到回复。非主力设备以默认 human 身份尝试 import 被拒绝。

此证据覆盖公开调用函数的 HTTP/WS 兼容，不等于真实账户登录、完整 `chatServer.ts` 宿主、Electron UI、手机安装或真实模型执行验收。

## 单实例持久化、资源与恢复

- 独立绝对 dataDir；创建目录 0700、文件 0600。`state.json` 保存 owner 隔离的 actors、preferences、rooms、messages、executions、操作回执和变更窗口；owner key 为 region + ownerId 的 SHA-256。磁盘包含业务正文，运营备份须按敏感数据管理，服务不记录正文/令牌。
- `.writer.lock` 以 `wx` 独占创建，第二实例拒绝。解析/语义校验失败保留原文件并释放锁。运行期按 draft 修改，先临时文件 fsync → rename → 目录 fsync，再发布事件。返回存储错误时可按相同 operationId 重试，不覆盖已经 rename 的新内存状态。
- 不自动抢陈旧锁。崩溃恢复先确认旧进程退出，备份完整目录，然后删除陈旧 `.writer.lock`；不要在旧进程运行时删除。损坏快照须停服恢复已知备份，服务不会当空库覆盖。
- 总快照 64 MiB，每 owner 8 MiB、100 bots、20,000 个持久操作回执；超限 507 明确拒绝。无自动删历史、分片、数据库、多实例共享目录或在线迁移。
- 普通 mutation / 成功 claim / terminal 操作保存幂等回执；同 operationId 不同 payload 为 409。空 claim 不写盘、不保存永久回执；heartbeat 只续当前租约，不消耗永久回执。空 claim 重试可看到后来新入队的工作，heartbeat 重试重新校验租约并续期——与终态 mutation 的固定响应回放区别明确。
- 活跃租约跨重启保留；60 秒到期后在下一次 claim 标 failed，不自动重放不确定的执行，旧 epoch/session 完成被拒绝。直接用户取消递增 epoch。切换主力使旧 running 租约失败；未领取 queued 项可由新主力领取。
- 事件保留每 owner 最近 2,000 条；消息与变更使用单调十进制 seq。非零游标落后保留窗口返回 409 `RESET_REQUIRED`，details.head 供客户端重新读取 snapshot 后订阅。`after=0` 返回保留窗口，不能当完整历史；完整历史通过 messages 分页读。
- HTTP body 256 KiB、文本 content 64 KiB / 40 blocks；preferences 值 60 KiB。未实现附件不会被保存为虚假的成功消息。
- WS 默认总连接 128（含未鉴权）、每 owner 8、单帧 16 KiB、每连接待处理 32 帧 / 64 KiB、待发送 1 MiB、100 scopes、认证超时 10 秒、全服务在途 WS 认证 256。即便断连或超时，尚未返回的认证仍占用预算直到实际完成，避免无限堆积 Promise。`realtimeLimits` 可由宿主调低测试/部署；应遵守入口总体资源预算。
- 服务关闭、认证超时或连接已关闭后，晚到异步回调不会创建 owner 或写入存储。关闭连接清除订阅和定时器。每秒撤销检查依赖注入验证函数可及时完成，慢认证由超时切断。

## 明确保留的差异与后续

1. human actor 名称为 `OLUME` 占位，未接账户显示名/头像同步；`/profile/refresh` 未实现。不得将此占位当账户资料已同步。后续由账户只读 profile 注入修复，已有 actor UUID 不变。
2. 资料 JSON、名称和停用可写，头像非 null 返回 501；公开 OSS 及私有附件均未实现。桌面 publishActorProfile 失败会记录错误但 register 继续（原客户端有 catch）；这仍是可见的产品缺口。回退是保留本地头像/附件，不替换为虚假云 URL。
3. 主力只支持已认证的当前设备接管。手机不能代其他设备设 home，旧设备不能主动送往另一个设备。补齐前需要可信设备目录注入和远端资格/离线处理验证，不接受未经证明的 deviceId。
4. 过期执行不自动重放；对可能已执行但未提交的动作避免重复副作用。上游私有服务器实际重试策略未取得证据。本批没有原消息重试 endpoint，用户只能明确发送新消息；未来须补可审计重试策略后再启用。
5. `companionHome/directRoomClaim=true` 只宣告已接通的 home 与 direct 执行合同；不宣告群聊、对象存储或完整移动端远程管理已完成。完整云伙伴的产品验收仍是部分完成。
6. 服务是单实例、有限快照容量，尚无归档/删除/回执清理、设备失效后台清理、运营监控或压测。生产开放前必须由总控明确容量与部署策略。

## 验证记录

2026-10-31，本机 macOS，Node 22 / pnpm 10.33.2，现有固定依赖，没有新增依赖安装或版本修改。

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm exec tsc -p tsconfig.json
OLUME_CLIENT_SOURCE=/absolute/path/to/OLume-next \
  pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- frozen install 成功；根 TypeScript（包含所有 service 源码和测试）通过。
- service + boundaries + actual-client interop：**3 文件 / 24 项通过**。未设置 `OLUME_CLIENT_SOURCE` 时互操作项会明确 skip，不能把该次常规测试称为完整消费者验证。
- 测试覆盖 owner/region/actor 隔离、幂等冲突、主力 CAS、资料版本、历史分页、重启与重复镜像、并发 claim、设备/会话/epoch 租约、过期拒绝与 stop、公开错误码过滤、WS 撤销/游标回放/RESET、认证迟到、总连接/owner/队列/认证预算、损坏快照与独占锁、未支持功能拒绝。
- code-simplifier 复核：将 HTTP 入口、实时连接、持久化及状态校验分离；模型拆成 actor / conversation / claim handler，路由分派保持短小；测试夹具独立。格式化前后和提取 handler 后均重复通过行为检查；无 `any`、无凭据、无无关重构。
- 本机 loopback HTTP/WS 与文件落盘实测；Linux / Windows 没有运行环境，未运行平台 CI 或真实 TLS/代理/部署。Windows 目录 fsync 兼容性仍需目标平台验证；此批不宣称跨平台生产可用。
- 本地详细输出：`.codex-audit/companion-typecheck.log`、`companion-tests.log`；临时消费者 bundle 自动清理，不提交客户端源码或业务数据。
