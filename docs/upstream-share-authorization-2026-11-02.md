# 分享邀请与供应商委派：公开源码基线与服务边界

2026-11-02；专项 `codex/cloud-share-authorization`，服务基线 `4348732580c038f4d67a134da98449c614af8559`。再次核验 makecindy/cindy 最新正式 release/tag 为 **v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`**，Apache-2.0，原 LICENSE/NOTICE 可追溯。GitHub API 核验时间 2026-11-02 20:39（Asia/Shanghai）。固定消费者提取到 `.codex-audit/share-upstream/`，不读取旧生产凭据。

## 实施前行为与源码映射

公开树没有 `cindy-server` 的身份名片、分享审批、委派授权或邀请页服务实现；`docs/provider-sharing-contract.md` 明确其在另一个服务仓。不能声称直接移植私有后端。公开协议、客户端及纯函数测试已在本地存在或可直接运行，默认保持原代码。

| 链路与行为 | 固定上游源码/测试（相对仓库） | OLUME 边界与本批实施前状态 |
| --- | --- | --- |
| 一次性口令、fragment 网页链接、custom scheme、严格 server 来源 | `packages/device-link/src/{providerShareInvitation,sharedTaskInvitation,chatInvitation}.ts` 及同名/`providerShare` 原测试 | 同路径已 direct-port/adapted-port；服务 join 页 not-started；解析链接不代表授权 |
| 供应商预览/申请/配对码/撤回/批准后的新任务入口 | Desktop `renderer/features/provider-share/{ProviderShareApplyDialog,providerShareStore,joinIntent}` → `main/device-link/{providerShareRuntime,providerShareGuest,providerShareApi}` → `packages/device-link/src/providerShareApi.ts` | 邀请/申请/成员 REST、身份名片均 not-started；本批不制作冒充已完成的落地页 |
| 生成邀请前远控/供应商开放；只传脱敏供应商名与中性电脑名 | `providerShareRuntime.ts:createLink`、`providerShareCatalog.ts`、`providerShareHost.ts` | 云不持有供应商 API key；目录显示名不能代替签名身份；not-started |
| 主机专属管理、同账户其他设备不可替代分享所在电脑 | `providerShareApi.ts`、`docs/provider-sharing-contract.md §3` | root CloudAuthenticate 已提供 owner/region/session/device，仍缺权威 share/member；not-started |
| 身份名片目的/nonce/issuer/audience/subject/region/过期验证 | `providerShareApi.ts:fetchIdentityCard`、contract §4；share-link nonce=sha256(hostDeviceId+':'+providerId)，share-request nonce=sha256(invitation) | `/api/me/identity-card` 属 A/根账户模块，当前 blocked；不得用自报 displayName 或 decode JWT 代替 |
| 分享者刷新、成员暂停/移除/退出、加入代次变化与持久清理屏障 | `providerShareHost.ts:refreshProviderShareHost/applySnapshot/verifyProviderShareMemberGeneration`、`providerShareRuntime.ts`、`providerShareUsageStore.ts` | share/member 持久权威库未实现；授权必须绑定 joinedAt 和撤销版本，blocked |
| Guest 仅访问分享供应商与受限 Agent，迟到回执重新核权 | `main/device-link/dispatch.ts`、`providerShareHost.ts`、`providerShareDelegatedAccess.ts` | 不能把 guest 变成同 owner 控制端；现有 `protocol.ts:parseFrame` 对两类 scope 一律拒绝，保持关闭 |
| O 主机 → 服务委派 → 同 owner 的 M 执行机 → G 访客 | `providerShareApi.ts:grant/revoke/checkProviderShareDelegation`、`providerShareDelegatedAccess.ts:applyProviderShareDelegation`、`docs/product-rules/provider-sharing-direct-execution.md` | 本批优先实现可选 grant/check/revoke 授权边界；成员/设备事实必须由受信适配注入，实施前 not-started |
| 30分钟许可、代次精确撤销、成员重加入不复活旧许可 | 同上；`providerShareDelegatedAccess.ts` 的 nonce/generation/cleanupEpoch、双时钟、receipt-only grace | 服务许可与 M 的按任务/模型许可是两层；服务不代替本机模型/工具批准；not-started |
| G↔M scoped relay/WebRTC 信令，源角色由服务写入，双方 capability gate | `packages/device-link-protocol/src/providerShare.ts`、`packages/device-link/src/{providerShareEnvelope,providerSharePeer,client}.ts`、`scripts/provider-share-direct-smoke.mjs` | 原协议 direct-port；跨 owner WS 未接线，不声明 provider-share/direct-signal 能力；blocked |
| 跨区域分享不得转发本区 access token；另区仅凭短期名片换 scoped credential | `providerShareCrossRegion.ts`、contract §6、原 CrossRegion 测试 | 默认不启用；peer issuer/JWKS 信任和专属 WS 身份均 blocked |
| 手机供应商分享只提示到电脑打开，5分钟内存链接/换号清除，不发审批请求 | Mobile `app/+native-intent.ts`、`src/device-link/providerShareLinkIntent.ts` | 必须保留真实上游产品边界；手机不是供应商申请客户端 |
| 共享任务 UI/IPC/同 realm 加入，host 创建/邀请/移除；guest 本地账户接口不可被远程代调 | Desktop `SharedTaskButton/SharedTaskDialog` → `sharedTaskIpc/sharedTaskCommands/sharedTaskApi`；Mobile shared-task flow tests | `/api/device-link/shared-tasks` 独立合同，不能套供应商审批；not-started |
| 共享任务原 task-level allowlist 与成员快照；编辑/撤回只限自己的未接受输入 | `packages/device-link/src/sharedTask.ts`、`main/device-link/{sharedTaskAccess,sharedTaskDispatch,sharedTaskFileAccess,sharedTaskMediaAccess}.ts` | 原授权纯函数已 direct-port；云 membership/媒体跨 owner 范围未实现，blocked |
| 共享任务关闭/登出/归档的持久 journal、迟到创建清理与恢复 | `sharedTaskHost/sharedTaskRuntime.ts`、`main/localDb/sharedTasks.ts`、原 account-boundary/host tests | 原客户端本地 DB 行为只做映射，不移植 DB 到云；JSON 权威服务/离线宽限尚未实现 |
| 聊天邀请创建/撤销/预览/接受与 room actor 权限 | `main/maker-ipc/chatServer.ts` 的 inviteResponse/createInvite/revokeInvite/previewInvite/acceptInvite；`chatServerInvitations.test.ts` | `/v1/conversations/:id/invite-links`、`/v1/invite-links/{preview,accept}` 属 C，not-started；当前同 owner group 成员管理不等于跨 owner 邀请 |
| 桌面 scheme、手机 native intent、地域及构建选择 | `main/deepLink.ts`、Mobile `+native-intent.ts`、邀请 parser 与构建 app hint | 源码核对；未启动 Electron/Expo，未安装签名包，UI与OS唤起 blocked |

## 已运行的固定原测试

在任何新授权实现之前，直接提取固定 Git 对象，以单独 Vitest config 执行原文件：providerShare 27、sharedTask 37、sharedTaskApi 21、sharedTaskEnvelope 14、sharedTaskInvitation 8、chatInvitation 27，共 **134/134**。未使用当前 OLUME 额外 scheme 测试冒充固定原测试。第一次误用根 include 配置未找到测试；独立 config 后成功，未安装依赖。

## 本批边界决定

授权模块不接受客户端提交“已审批”、owner、joinedAt 或设备归属。根必须注入**同步读取当前已提交状态**的权威来源与会话有效性检查；不允许异步返回的旧快照被当作新授权。该适配在真实分享库未落地前不可启用。默认仍不声明跨账户中继能力，也不会把已存在的同 owner 中继扩大权限。

本批只实现供应商委派的短期许可边界；完整邀请审批/名片/跨 owner relay 仍保留未完成状态。后续根应协调 A 身份名片与严格 session hook、B 分享权威库及 scoped relay、C chat 邀请事务、D 真实客户端入口。不存在批准链接就获得整台设备控制权的捷径。

## 最终行为矩阵与实现状态

下表的 Desktop 源路径均在固定 commit 的 `apps/desktop/src/` 下，OLume 路径均相对本服务根。公开后端缺失，因此新服务代码是公开消费者合同的适配实现，不是私有后端源码移植。

| 行为 | 固定上游源码/测试 | OLume 实现/测试 | 状态 |
| --- | --- | --- | --- |
| 邀请解析、共享任务授权纯函数及 REST 消费者合同 | `packages/device-link/src/{providerShare,sharedTask,sharedTaskApi,sharedTaskEnvelope,sharedTaskInvitation,chatInvitation}.ts` 及 `__tests__` | 已有同路径协议包；本批 `services/device-link/verify-share-upstream.mjs` 独立运行固定原测试 | 既有 `direct-port`，未声称后端已完成 |
| O 签发、M 核验、O 撤销的三条委派 REST | Desktop `main/device-link/providerShareApi.ts:grantProviderShareDelegation/revokeProviderShareDelegation/checkProviderShareDelegation`、`providerShareDelegatedAccess.ts` | `services/device-link/provider-delegations.ts:execute`、`index.ts:handleHttp`；`provider-delegations.test.ts` 的真实 HTTP 用例 | `adapted-port`（消费者行为适配） |
| 一个 G/M 设备对一个当前 generation；新代签发，旧代撤销不能误删新代 | Desktop `main/remote-agent/host/service.ts:hasValidDirectSibling/revokeUnusedDirectPair/restorePreviousDirectGrant`；`main/provider-group/__tests__/fastPolicyRuntime.test.ts` 的原服务 mock | `provider-delegations.ts` 的 pair key/UUIDv4/精确撤销；续权与迟到撤销 BDD | `adapted-port` |
| 已批准成员、同 owner 的 O/M、已登记 G；只允许实际分享所在 O 签发 | Desktop `providerShareHost.ts`、`providerShareDelegatedAccess.ts`；`docs/provider-sharing-contract.md` | `facts/activeSession` 校验所有权、区域、成员代次、权限版本和三设备登记代次；逐角色失效 BDD | 边界 `adapted-port`；权威数据源接线 `blocked` |
| 最长30分钟、墙钟/单调时钟、成员删除重加不复活 | Desktop `providerShareDelegatedAccess.ts`、`docs/product-rules/provider-sharing-direct-execution.md` | `current/prune/sameAuthority`；双时钟、暂停恢复、重加、撤销会话/设备 BDD | `adapted-port` |
| 单实例内存许可、严格签发会话存续、限额与重启再授权 | 公开材料没有对应私有服务存储实现 | `ProviderDelegations`；关闭/新实例/限额/错误适配 BDD | `intentional-divergence`，见下方原因与回退 |
| 身份名片、分享链接/申请/批准/成员持久化 | Desktop `providerShareRuntime/providerShareApi/providerShareHost.ts` 与原 REST 合同 | 无生产实现，默认未配置 `providerDelegations` | `blocked`：需 A 身份名片、B 权威库 |
| 跨 owner scoped WS、直接信令、跨区域 scoped credential | `packages/device-link-protocol/src/providerShare.ts`、`providerShareCrossRegion.ts` | `protocol.ts` 继续拒绝 share/task scope；启用与禁用委派时均有 WS 回归 | `not-started`，不声明 capability |
| 共享任务服务事务/成员/资源授权，聊天邀请事务 | `sharedTaskApi.ts`、Desktop `sharedTaskHost/sharedTaskRuntime.ts`、`maker-ipc/chatServer.ts` | 尚无对应实现；不能用同 owner 设备或群管理替代 | `not-started` |
| 三个公开 join 页及真实客户端唤起、跨机模型执行 | 固定链接 parser、Desktop `main/deepLink.ts`、Mobile `app/+native-intent.ts` | `/shared-task/join`、`/provider-share/join`、`/chat-invite/join` 均缺失 | `not-started`；本批没有 UI 完成结论 |

### 委派接口与权限边界

所有接口都是经账户认证的 POST，基础路径为 `/api/device-link/provider-shares/delegations`：

| 路径 | 请求 | 成功响应/调用者 |
| --- | --- | --- |
| 基础路径 | `shareId, memberId, guestDeviceId, executorDeviceId` | `{generation, expiresAt}`；仅实际 O，`expiresAt` 为 Unix 毫秒 |
| `/check` | 同上 | `{active:false}` 或 `{active:true, ownerDeviceId, generation, expiresAt}`；仅该许可的 M 能看到有效授权 |
| `/revoke` | 同上及 UUIDv4 `generation` | `{}`；存在许可只允许原 O，旧 generation 与已不存在许可幂等 |

额外请求字段拒绝，客户端不能提交 owner、已审批、joinedAt、session 或模型权限。读取正文前后重新认证，完整 owner/region/device/session 变化时拒绝；正文复用现有4 KiB限制，响应 `no-store`。错误沿用固定 code 的结构，权威适配异常不泄漏详情。未配置接口仍返回 `501 NOT_SUPPORTED`。

服务 generation 属于 G/M 对，不属于单个任务。上游 O 的 `revokeUnusedDirectPair` 会保留仍有有效 sibling task 的 G/M 许可；失败的模型分配通过 `restorePreviousDirectGrant` 签发新代恢复前一个已提交任务。M 本地另行维护 task、provider、model、cleanupEpoch 和执行许可。本服务不接受模型/任务字段，也不把 pair 许可解释成任意任务权限。

### 根接线必须满足的事实

`DeviceLinkOptions.providerDelegations` 默认缺省。真实分享权威库完成之前保持缺省，不能把测试 fixture 或客户端快照作为部署配置。

- `readAuthority` 必须同步读取当前已提交的 share/member/设备归属；权限暂停与恢复、成员移除与重新批准，即使期间没有请求，也必须改变 `accessVersion`；重批准同时产生新的 `joinedAt`。设备撤销/重新登记须换 `generation`，不能只复用物理 ID。
- `isSessionActive` 必须回查实际账户 session 的 issuer、owner、region、device、撤销状态和 session 到期；不能用签发时保存的 JWT 到期时间或恒真函数。模块只保存会话标识，不保存 access token。Promise/错误适配拒绝授权。
- 三设备必须同区域，O/M 同 owner，G 属另一 owner，M 不等于 O；M 与 O 同账号仅是必要条件，不能绕过成员批准或 M 本地批准。跨区域分享仍需另一套原合同的短期 scoped credential，不转发本区 access token。
- 账户 DELETE 设备成功撤销 session 后立即清除涉及该 O/G/M 的许可，再处理设备目录落盘；目录写入失败不能保留已撤销权限。模块 close 同步清空许可与限流状态。
- 本批与 APNs 候选都会修改 `index.ts` 的 options、HTTP 分派、设备撤销、close。根串行整合时须保留两方 hook；这里没有修改 runtime、cloud-contract、版本或公共文档。

### 保留差异、影响与回退

私有服务源码不可用，本批使用单实例内存表；重启后必须由 O 再授权。这是明确收紧的恢复行为，避免未经权威回查从旧文件恢复权限。若后续需要持久恢复，应单独设计 JSON 快照与会话/成员/设备代次的恢复验证，并先补恢复 BDD；不得直接序列化此内存表恢复。

许可绑定签发 O 的真实 session，退出/过期使服务端核验失效；同设备新登录不复活旧许可。容量为最多4096许可、每 owner 256，签发每 owner 每单调分钟60次，限流 owner 表最多1024；这些上限是本服务的明确资源约束，不来自私有上游。满额返回 `RATE_LIMITED`，不逐出有效许可。需要调整时通过专项行为验收改变，不默默扩大。

原产品允许已建立 G↔M 直连在30分钟租期内继续，M 还有仅用于迟到计量回执的5分钟宽限，回执不等于执行权限。本批不实现直连或本地许可撤销传播，因此**不能承诺离线即时撤权**。关闭此可选模块并清空许可可回退到默认关闭状态；这不替代真实客户端已安装许可的到期与撤销处理。

## 其余邀请合同与待完成事务

| 范围 | 固定消费者要求 | 后续必须实现的授权/撤销 |
| --- | --- | --- |
| 供应商分享 | `/api/device-link/provider-shares` 的 owned GET、`/links`、`/preview`、`/requests` 与 request 查询/approve/reject/withdraw、`/members/:id/{pause,resume,remove}`、`/received` 与 leave | 43字符随机邀请口令只存摘要，链接5分钟；申请24小时与4位配对码，O 确认后才生成成员；消费/终态不可重用，成员移除保留代次屏障；身份名片按 purpose/nonce/issuer/JWKS 验证。目录昵称不构成身份 |
| 身份名片 | `/api/me/identity-card`，audience `cindy-provider-share`，purpose 为 share-link/share-request/share-session；RS256与300秒有效期 | A/根负责签发与 issuer/JWKS；link nonce 为 hostDeviceId/providerId 摘要、request nonce 为邀请摘要、跨区 session nonce 为 deviceId 摘要；不得输出邮箱/手机号等替代原卡片字段 |
| 共享任务 | `/api/device-link/shared-tasks` 的 create/list/get/invites/join、member remove、leave/close；原 `sharedTaskApi.ts` 有严格响应解析与账户代次屏障 | 邀请即授权，无供应商审批步骤；事务内按账号限制新增名额（当前每任务最多2访客）；同 owner self-join 返回 `409 SHARED_TASK_SELF_JOIN`。关闭、移除、退出、离线/恢复及迟到请求须以权威成员状态判断；媒体/文件权限不能扩大成整机访问 |
| 聊天邀请 | `/v1/conversations/:groupId/invite-links` 创建、`/invite-links/revoke` 撤销；`/v1/invite-links/preview` 与 `/accept` | C 负责当前 room actor 管理权限、跨 owner 加入与 `operationId` 重放授权。客户端只把 token 发往自己配置的 Chat Server，不使用链接 host 改写凭据目标；`expiresAt:null` 仅在 `reusable:true` 时合法，缺字段/非法日期不是永久邀请 |
| 公开 join 页面 | token 位于 fragment；客户端解析 server/app hint，只向自己配置服务提交 | 页面只能提示/唤起/复制/下载，不读取任务正文，不进行成员批准。三个页面存在也不能关闭上述服务事务缺口 |

## 验证与未验证项

macOS、Node 22.22.3、pnpm 10.33.2，已有锁定依赖，无安装/升级。首次新增真实 HTTP 用例在接线前得到501而非200；接线后通过，验证了实际路由而非仅单元模拟。

```sh
pnpm exec vitest run services/device-link/provider-delegations.test.ts services/device-link/service.test.ts services/runtime.test.ts --maxWorkers=1
# 3文件59/59：新增委派34，已有设备17，宿主8
node services/device-link/verify-share-upstream.mjs
# 固定 v121 原文件6组134/134
pnpm exec tsc --noEmit -p tsconfig.json
# 通过
pnpm exec esbuild services/device-link/index.ts --bundle --platform=node --format=cjs --outfile=.codex-audit/share-module.cjs
# 通过，191.9 KiB
git diff --check
```

原测试脚本使用固定 Git 对象、临时目录和专用 Vitest config，清理后退出；需本地 Git 含上述 commit，可用 `OLUME_UPSTREAM_GIT` 指向持有该公开对象的仓库。不联网安装，不修改原测试，不把当前 OLume 扩展测试计入原测试。

新增 BDD 包含主机/执行机/访客隔离、区域与三设备登记代次、暂停恢复、重加入、旧代撤销、双时钟、签发会话撤销、设备 DELETE、错误适配、容量/频率、关闭恢复、HTTP 慢正文期间身份变化。委派启用/关闭两种条件下均验证不广告分享能力、仍拒绝跨 owner scope。

已按 code-simplifier 复核：权限读取与提交保持同步直线流程，三角色比较集中于一个校验器，HTTP 只保留可选分派和既有撤销/关闭 hook；没有新增框架或持久化层。新模块不依赖 Shell、进程终止或 OS 特殊路径，Node bundle 通过；Windows/Linux 仅静态检查，未运行。未启动 Electron/Expo、未调用真实模型/IM/APNs、未部署本候选、未测试真实多电脑/手机唤起。权限权威库、邀请事务及产品入口仍未完成，本批结论为**部分完成**。
