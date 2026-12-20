# OLUME 云端 v0.1.192 专项变更与验收

2026-12-20，**部分完成，未部署**。基线为云仓 `f6bafe5f1598b6a828cacda2941ee8f0001df263`，客户端主工作树只读核对至 `a71ee1df0a2ba348a49309421f5bdd9832693d7a`。保持云根版本 0.1.53 和既有正式入口。独立自建中继包从 0.0.1 递增到 0.0.2，线协议版本不变。未操作旧服务、真实 IM、账户、部署、凭据或客户端数据。

## 来源与复用

核对 [makecindy/cindy 正式发布 v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192)，发布时间 2026-12-18 03:24:30 UTC，非草稿、非预发布。tag 和提交指向 [1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)。整包下载中断后改用提交树与原始文件逐个核对。递归复算 2,755 个树对象，根为 `f32c3213facf3de351baa86ff272f8f87f0cd578`，包含 33,486 项。从 v0.1.184 `5703027da876b87484cb7f8fc37086b9fae8e332` 到本版共 727 个提交，文件路径变化 4,051 项，新增 815、修改 3,221、删除 15。抽取核对 263 个源文件，未把路径清单当成人工逐行审查。

[源文件、Git blob 和本地 SHA-256](cloud-v192/sources.json) 记录 9 个原样文件和 5 个适配文件。根 [LICENSE](../../LICENSE) 和 [NOTICE](../../NOTICE) 均与上游相同，Apache-2.0，Copyright 2026 XD Inc.。上游公开客户端、协议、测试与自建中继，未提供对应私有收件箱和官方 Hook 服务端。下列服务行为按真实消费者实现，复用 OLUME 已有账户桥、事务、存储、幂等回执、变化游标和 WebSocket。

| 行为 | v192 入口、原测及依据 | 云仓实现与验证 | 状态 |
| --- | --- | --- | --- |
| 同机安装竞争与删除 | [#20188](https://github.com/makecindy/cindy/commit/3740548818d015f91bb876ccf33191874e01c4d9)，`apps/desktop/src/main/companion-cloud/runtime.ts` 741–790、995–1054、2003–2057，`__tests__/control.test.ts` 1993–2098、2255–2483 | `services/companion-cloud/{model,retirement}.ts`、`services/bot-worker.ts`、`bot-worker.test.ts`、`retirement*.test.ts` 与本目录 `cloud-v192/prepare.mjs` | adapted-port，安装条件和协商为 OLUME 扩展 |
| 个人收件箱 | [#21743](https://github.com/makecindy/cindy/commit/be47b3ec68b705c486e482bbff56caab499c9470)，`shared/peerInbox.ts`，`main/peer-inbox/{peerInboxCore,peerInboxActionCore,peerInboxHolderCore}.ts`、`main/account-preferences/accountPreferencesCore.ts` 和对应原测，`maker-ipc/chatServer.ts` 1776–1777 | `services/companion-cloud/upstream/peerInbox.ts`、`inbox.ts`、`inboxState.ts`、`model.ts`、`state.ts`、`inbox*.test.ts` | direct-port 共享合同，adapted-port 个人服务 |
| IM 二进制上传 | [#21777](https://github.com/makecindy/cindy/commit/f19f2d65c969066a0ad13cd1c785aa70e14a0979)，`packages/slack-hook-protocol/src`，`hook-control/{attachmentUpload,outbound,transport}.ts`、`manager.ts` 480–510、2451–2468、3002–3006、3429–3442，`__tests__/telegramUpload.test.ts` | `services/hook-upload/upstream`、`receiver.ts`、`receiver.test.ts` | direct-port 协议和原测，adapted-port 发送器、重试与取消原测及收包层，正式宿主 blocked |
| 自建中继的 Nginx 跳转、解析与捕获 | [#20958](https://github.com/makecindy/cindy/commit/70e95e6b93dd21bca8d9efd22500dcea1cb7112e) 至 [#21154](https://github.com/makecindy/cindy/commit/ad1e1ef90d76943b758deb9ab246dfb89d942b87)，`packages/device-link-relay/src/nginx.ts` | 同路径和 `src/__tests__/nginx.test.ts`、`scripts/nginx-interop.ts`。保留原注释及本站路由范围 | adapted-port，未开放 AgentNet 转发 |

## BOT 的联验条件

只有临时端口 `port: 0`、明确设置 `companionInstallRetirement: true` 并注入账户授权读取时，独立 BOT 宿主才在 `GET /v1/me` 返回 `capabilities.companionInstallRetirementVersion: 1`。无环境变量入口。`workNotificationsVersion` 与上传能力均未因此开放。

- BOT 按 `X-Chat-Actor` 与主力校验写入 `companion.install.v1`。在联验模式，幂等回执也必须仍匹配当前设备、提交安装、版本和认证会话，否则返回 `409 REVISION_CONFLICT` 及当前 revision。原端据此撤销错误的本机所有权判断。旧开关关闭时保留既有回执行为。
- 本机停用沿用[上一版的两步保护](companion-install-v184.md)。首次确认后冻结 `expectedInstallationId` 和 `expectedInstallRevision`，真人 `POST /v1/preferences` 写意图、`PATCH /v1/actors/:id` 执行停用，两步使用同一份条件。收到 `409 INSTALLATION_CONFLICT` 应停止本机清理和无条件重试，重新确认归属。显式账户删除保持旧路径。
- 在缓存确认后、读安装后写意图前、写意图后停用前这三个窗口插入另一个安装的真实 `takeOver`。上游原协议仍可误停新安装，保护组由合成适配器加条件，三种窗口均拒绝旧请求且无残留意图。实际桌面处理该冲突、终止本机待重试以及清理前复读仍为 **blocked**。禁止据此打开正式协商。

## 收件箱的接口与存储

独立 BOT 临时端口显式 `peerInbox: true` 且具备账户正本时才接入。缺省 `/v1/inbox/*` 返回 `404 INBOX_UNAVAILABLE`。必须使用已认证真人，BOT 身份被拒绝。为 `POST /v1/preferences` 单独批准 `peerInbox.settings`，使用上游归一化、版本比较和 `preference.changed` 的键名通知。

| 路径，相对 `/v1/inbox` | 行为与限制 |
| --- | --- |
| `GET/POST /settings`、`POST /seen` | 当前设备启用，按版本切换或关闭，撤销旧租约。未读按本人事件序号计算 |
| `POST /card`、`/card/preview`、`/contacts/request`、`/contacts/:actorId/decide`、`/contacts/:actorId/remove`、`GET /contacts` | 16 位随机码可轮换，双方记录绑定各自授权代次与关系 ID。移除或撤权后旧信件不能借新关系重新领取 |
| `GET/POST /messages`、`GET /threads/:id` | 双方确认且收件端启用后可投递。按 in/out 和 before 取最多 100 条，seq 为十进制字符串。线程只读本人副本。正文最多 8,000 个字符。重复发送操作仅保存 ID 回执 |
| `POST /messages/:id/{request,claim,release,state,recall}` | 手动请求、领取、续租、释放、标记、重开和撤回。处理权绑定本人设备、会话、账户代次、设置版本和 epoch。带 settle 的回复和原信结算同事务，撤回同时清空两份正文，终止处理 |
| `GET /colleagues` | blocked，当前只有个人身份，无组织目录正本，按消费者返回 `403 ORGANIZATION_REQUIRED` |

`inbox.changed` 只通知本人的 actor scope，重连按游标补收。写事务开始前重新核对授权范围，跨账户投递和领取检查双方原代次。已投递历史保留在各自账户，移除后不再披露对方资料。沿用 JSON 和现有 SQLite owner 数据，冷启动或导入检查双份状态，未新增数据库。

**intentional-divergence**。私有后端的租约、容量和保留期无公开实现。联验按上游每 60 秒续租取 120 秒租期，每人上限 500 位联系人、4,000 封信，另受既有存储额度限制。仅单实例合成数据验证，未做归档、批量容量和多进程压力验证。名片索引在首次预览或轮换后延迟重建，生产前需评估大数据量下的读放大。自动处理、小时上限、调度和本机会话恢复仍由客户端负责。

## Hook 接入边界

由已鉴权宿主按原账户、设备、会话和 provider 建立单连接 receiver，提供持续鉴权与交付回调。`welcome` 过滤没有接收器的上传声明。Telegram 采用 `telegram-upload-v1` / CTG1，飞书、Slack、Discord 采用 `attachment-upload-v1` / CIM1。84 字节头包含两个 UUID、大端总长和偏移，单块最多 1 MiB。沿用上游限制，Telegram 50 MiB、飞书 30 MiB、Discord 20 MiB、Slack 1,000,000,000 字节。

以 `tool.response.payload.replyTo` 确认本次 requestId。超时重传可更换 requestId，同 uploadId、偏移和字节只记一次。错序、越界、篡改和跨连接引用拒绝。收齐后用匹配的 `telegramUploadId` 或 `attachmentUploadId` 进行一次流式交付。撤权、断线、超时回收。使用宿主共享的有界内存池，按声明长度预留，最多 128 项，空闲十分钟过期。宿主须设置传输上限并在撤权时触发取消，交付回调须响应取消。

**blocked**。没有真实官方 Hook 宿主、平台绑定与发送适配器。只在本地 WebSocket 连接测试，未接到发布进程，未发送外部消息，也未宣告任何正式上传能力。旧端继续按原协商走既有附件方式。未测真实大文件、实际平台超时、转码和投递结果。

## 其他合同与回退

- `maker-ipc/chatServerReadsCore.ts` 237–262 以 emoji、after 和 limit=100 分页。`services/companion-cloud/reactions.ts` 已有逐页 actor_id 响应。[#21837](https://github.com/makecindy/cindy/commit/fea901cc573bac50d9602577e81dd169760ddd88) 置顶走客户端与已有设备控制，未增设云端写接口。
- `packages/model-providers/src/source.ts` 增加 `registryRecommendedAgents=1`。v192 消费者能读取既有五种目录响应。**intentional-divergence** 保持云端冻结 revision `2026-10-27T15:16:20.193Z`，未拿客户端兜底数据替换已发布目录。新推荐规则与 12 月内置模型清单同步 **blocked**，待发布目录和 revision 证据。账户模型仍使用 schema 5。
- [#17980](https://github.com/makecindy/cindy/commit/aecdd5ced978c41a3c77c9526a9fec9be6ba1acc) 的 `billingCore.ts`、`projection.ts` 包含微信支付、订阅改档、礼品卡、退款及发票。`/api/billing/*`、`/api/gift-cards/*`、原供应商 balance 与 credit-usage 为 **blocked**，缺订单、支付与账本正本。保留 OLUME 的 balance 和 usage。未发起交易。
- [#20447](https://github.com/makecindy/cindy/commit/2b01a39f14736d49c8d2726f86117faa9358a3db) 是独立 AgentNet 撤销语义，当前自建中继只有 device-link。AgentNet **not-started**，未代理 `/api/agent-net/` 或本机 3348。上游的 Nginx 互通脚本仅随源码适配，未执行可能修改系统配置的真实部署步骤。
- 回退时关闭两个临时开关、释放上传池，保留同版冷备和原有安装条件，禁止降级重试。联验目录不可直接交给不理解待定标记或双份收件箱的旧写入器。中继原配置恢复继续使用现有事务与反向补丁。线上保持原状。

## 验收与复跑

macOS，Node 22.22.3、pnpm 10.33.2。`OLUME_CLIENT_SOURCE` 为可读旧上游对象的本地仓库，`OLUME_V180_SOURCE`、`OLUME_V192_SOURCE` 分别指向对应固定上游源码根。设为绝对路径。验证不读取账户配置和桌面实际数据。

```sh
export GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0
pnpm typecheck
node docs/upstream-parity/cloud-v192/prepare.mjs
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud services/bot-worker.test.ts services/bot-auth-bridge.test.ts services/hook-upload services/model-catalog
pnpm test:relay
pnpm test:relay-interop
```

- 类型检查通过。专项 72 文件、630 项通过，零跳过。包含 v192 两个原始消费者经 HTTP 交换名片、请求处理、领取与回复，以及上游 Hook 发送器经真实 WS 的四通道回环。
- 安装夹具每组 26 项原测与 16 项 JSON/SQLite 回环，旧协议和带保护各 42 项通过。缺失依赖与旧片段行号导致的首轮夹具失败已修复，脚本核验九个 Git blob。只模拟文件、原生宿主和本地资料，未启动真实 Electron。旧组通过说明风险可复现。
- 自建中继 95 项通过，隔离配对和自动重连 1 项通过。另在审计目录独立运行未适配 v192 的 Nginx 72 项、收件箱及账户偏好 35 项、目录消费者及校验器 147 项，另做五种云端响应的单项读取验证，全部通过。以上包含重合用例，未合并计数。
- 按 code-simplifier 复核，拆分收件箱读写和动作处理，复用同一安装条件校验和上游协议封装。复核后再次运行类型检查与回归。未实测 Windows、Linux、真实 Nginx、外部 IM、正式桌面或移动客户端及线上升级。
