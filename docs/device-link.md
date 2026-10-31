# Device Link 自有中继首批合同

2026-10-31。服务基线 `c47b3a077279cf18fec3f968a356e0d94a04d13b`，已快进到公共客户端库提取提交 `0954f9d47`，分支 `codex/cloud-device-link`。公开客户端固定来源 `53ff7082bd52481f3724e633eee6d7cfb0dac713`（正式 OLUME），其 Cindy 上游基线 `v0.1.115 / 6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。协议包直接复用并保留根 LICENSE/NOTICE；服务器按照公开客户端合同独立实现，不声称恢复了私有后端源码。

## 来源与行为映射

| 客户端来源 | 服务实现 | 合同 / 状态 |
| --- | --- | --- |
| `packages/device-link-protocol/src/protocol.ts` | `services/device-link/protocol.ts`、`index.ts` | `direct-port` 协议类型/常量；v1，2 MiB 软限额返回 `PAYLOAD_TOO_LARGE`，4 MiB WS 硬限额，来源由服务器覆写 |
| `packages/device-link/src/client.ts:connect/dispatchEnvelope`、桌面 `main/device-link/index.ts`、手机 `DeviceLinkContext.tsx/rnWebSocket.ts` | `handleUpgrade`、hello、current | `adapted-port` 客户端兼容行为；Bearer 在 upgrade 前鉴权，hello 只提供展示与开关，设备身份来自有效会话，返回空 capabilities |
| `packages/device-link/src/protocol.ts:DeviceView`、桌面 `device-link/ipc.ts`、手机 `useDeviceManagement.ts` | `handleHttp`、`DeviceDirectory` | `adapted-port` GET/改名与离线目录；仅 owner+region 可见，保存版本/硬件信息，断线和重启不伪报在线 |
| 同上 DELETE、`client.ts:classifyConnectionIssue`，协议兼容文档「同账号设备版本与移除」 | 可选 `revokeDeviceSessions` 钩子、DELETE、4410 | `adapted-port` 注入账户原子撤销后开放；未接入时 501。不根据客户端时间或 token 到期时间猜测重新登录 |
| `CONTROL_KINDS/ROUTED_KINDS`、桌面 `dispatch.ts` | `processFrame` | `adapted-port` 六类透明中继；目标关闭被控只拒 link-open/invoke，返回与关闭仍可达，IPC allowlist/订阅/权限由实际被控客户端复核 |
| `client.ts`、`transport.ts` | FIFO 入站队列、透明 payload、按接收者串行 presence | `adapted-port` 不解析/改写 reliable stream/seq/ACK/分片；顺序由连接保持；重传/去重/续链由原客户端实现，不自动重放业务写入 |
| `remoteDesktopIceConfig.ts`、两端 filePeer/remote-desktop 消费者 | `GET /ice-servers` | 配置缺失时按原 parser 返回 `{iceServers:[], expiresAt:null}`；TURN 签发/实际穿透 `not-started`，客户端仍可能使用其既有 STUN 回退 |
| `deviceIdentity.ts`、Android `CredentialDirectory.kt`、原生签名输入桥 | `/identities*` 明确 501 | `not-started` 公钥目录/签名挑战；该能力与普通 Bearer 设备互联是不同合同，不能假称安全凭据同步已可用 |
| `sharedTask.ts/providerShare.ts`、push registration/notify | scoped envelope 拒绝，`notify` BAD_REQUEST，`push-token` 501 | `not-started` 跨账号共享/供应商分享/APNs/FCM；不声明对应能力，不降格为普通同账号路由 |

旧版 OLume 数据、服务和凭据未访问；本服务没有 TapDB。没有修改客户端、移动原生配置、更新地址、生产 DNS 或真实资源。

## 宿主组合接口

`createDeviceLinkService({ authenticate, region, dataDirectory, revokeDeviceSessions? })` 导出：

- `handleHttp(IncomingMessage, ServerResponse): Promise<boolean>`：只接管 `/api/device-link` 命名空间，在宿主收集 body 前调用，false 留给下一模块。
- `handleUpgrade(IncomingMessage, Duplex, Buffer): Promise<boolean>`：只接管精确 `/api/device-link/ws`，拒绝 query 内令牌；false 由宿主处理其它 WS。TLS、端口、服务外层超时与可信反向代理由宿主配置。
- `close(): Promise<void>`：停止维护、关闭并终止 WS、等待已开始的有界鉴权/队列；宿主先关模块，再关闭 HTTP/账户存储。

`CloudAuthenticate` 必须验签、issuer/audience、真实账户区域、会话与撤销，返回 ownerId/region/sessionId/deviceId/expiresAt；这些值不得直接来自请求字段。当前 principal 的 ownerId 是固定 accountId，不是模型绑定账号。每帧、目标转发、目录敏感请求和定时维护均复核。认证异常只返回固定错误，不泄漏 token 或账户上游错误。

可选 `revokeDeviceSessions(actor, targetDeviceId)` 必须由账户服务原子撤销 **actor.ownerId + actor.region + targetDeviceId 的全部现存会话**，并在实际事务内复核 actor.sessionId 仍有效、身份一致；失败必须拒绝 Promise，不得仅删一个旧 sid。模块在操作期间阻挡该设备登记/路由，提交后以 4410 清除路由并删除目录。旧会话必须持续被 authenticate 拒绝，新登录的新会话才能再登记。账户撤销已经成功、后续目录写入失败时不恢复旧会话，接口返回失败，可重试；未接入钩子时 DELETE 一律 501。原账户 issue 已有“同 owner/device 只保留最新 session”实现，但模块不以此替代显式撤销。

## 限额、持久化与恢复

- 设备目录每 owner 最多 100 条、全实例 10,000 条、磁盘 JSON 8 MiB；保存元数据，绝不保存 token 或业务 payload。临时文件 0600，fsync 后原子 rename。目录损坏拒绝启动。
- 默认最多 1000 条连接（含待鉴权升级）；每连接最多 128 个排队帧/8 MiB，实例合计 64 MiB；出站积压 8 MiB 关闭受影响接收者；过载用 1013，原客户端有退避。presence 逐接收者串行，不让旧 offline 晚于同次替换的新 online。
- 默认鉴权 5 秒超时、每秒维护、hello 10 秒/业务空闲 65 秒清理。断线只撤自己的当前路由，旧连接 close 不删除替换后的新连接。一个 peer 故障不拆其他连接。
- 路由只在内存，服务重启一律离线；客户端重新 hello，按原 transport 主动重建 link 与恢复订阅。目录不保存隧道内容，不从磁盘重放 invoke。
- 模块是单实例组件。**数据目录必须在源码仓库外，并受统一宿主的账户实例锁保护**；禁止两个独立进程复用目录。此模块不自行另造账号库或分布式锁；多副本/共享路由不在本批。

## 验证与未完成项

既有 Node 22.22.3 / pnpm 10.33.2，复用锁定 ws 8.21.1；未安装新版本或新框架。验证在 macOS 上执行：

| 命令 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile --prefer-offline` | 独立工作树安装成功，未改锁文件 |
| `pnpm exec tsc --noEmit -p tsconfig.json` | 服务、内部身份合同及测试类型通过 |
| `pnpm --filter @cindy/device-link build` | 原客户端包类型通过 |
| `pnpm exec vitest run services/device-link/service.test.ts --maxWorkers=2` | 13/13，3.55 s；真实 loopback HTTP/WS/磁盘 |
| `pnpm exec vitest run --config services/device-link/upstream-tests.config.ts --maxWorkers=2` | 原客户端 334/334，4 文件，7.63 s；测试与实现未修改 |
| `git diff --check` | 通过 |

13 个服务场景覆盖：设备目录/身份覆写与能力；跨 owner/region/过期拒绝；被控开关及回程；重复连接与旧 close；到期/idle/hello 清理；恰好 2 MiB 与超过 2 MiB/4 MiB、冒名/版本；改名/磁盘重开/未知能力；撤销钩子在线移除/旧 token 拒绝；异步鉴权 FIFO/身份变化；入站积压与健康 peer 隔离；持久写失败/损坏目录；显式关闭清理。

提交前的替换连接回归先复现旧连接清理覆盖新设备名称/版本的失败；现改为持久提交成功后先发布新路由，再清理旧连接，旧 close 不再改写目录或发出过时离线状态。补充直接检查磁盘快照的断言，13 项服务测试及类型检查重新通过。

互操作场景直接调用固定原 `DeviceLinkClient` 的真实 WebSocket 实现：两台桌面模式及一台手机模式客户端，同 owner 发现/建链，双向 invoke、2.4 MB 逻辑消息分片往返、业务 push、link-close；请求已在执行端接收但响应保留时主动断连接，再连/重建 link 后兑现原结果，断言执行一次、另一控制端仍可请求且连接未变。没有将自写 raw WS 测试替代这条真实客户端路径。首轮使用 `sessions:list` 回显夹具时发现原客户端自动添加 tagCatalog 参数，已改用不改变参数的既有 `maker:input:get` 做合成业务回显；未改客户端或放宽结果断言。

鉴权表、撤销回调及业务执行器是合成依赖，测试不会触发真实账户登录/模型；JWT 验签与账户状态实现由 A/统一宿主整合验收。本批已证明模块调用鉴权并拒绝过期/撤销/变化身份，不能据此声称完整手机认证已联调。设备目录重开是正常关闭/启动，不是整机断电；Windows/Linux 仅静态核对平台 path、Node HTTP/WS/rename，没有 Shell、进程终止或原生打包变更，尚未在这两平台运行。

总控已通知账户撤销钩子进入服务主线 `2c3b4586f` 并注入统一宿主；该集成不在本专项工作树内，其真实 PKCE/JWT/refresh 撤销结果以总控后续测试为准。

已按 code-simplifier 复核：协议校验、目录持久化、服务生命周期分文件；目录写入复用单一原子提交函数，保持失败回滚；入站 FIFO、接收者 presence FIFO 与 owner/会话复核保留，不为减少代码合并这些不同边界。根版本/CHANGELOG 与统一宿主接线由总控串行整合。

首批本地服务完成不等于手机可登录自有云：手机授权、原生端点、真实 TURN/APNs、公钥目录、跨账号共享、反向代理/TLS、云实例重启/系统断电、真实 Electron/手机交互仍分别保留。尚未部署、未调用官方生产或真实模型/ASR/IM，没有读取真实 token。
