# 账户设备推送 / APNs 源码基线

本轮基线 `7376716bc6635ef852a30716f75db98538e2f7d2`（根 0.1.7），专项 `codex/cloud-device-push`。2026-11-02 再查 GitHub latest release：makecindy/cindy **v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`**，Apache-2.0。只写 device-link 模块与专项文档，不改根 runtime/contract，不调用真实 Apple、IM 或付费服务。

## 实施前映射

| 行为 | 固定上游源码/测试 | OLUME 目标与实施前状态 |
| --- | --- | --- |
| 手机开关/权限/token 轮换/启动补偿，构建线 appVariant 与当前登录 region 分离，preview 默认开启 | `apps/mobile/src/notifications/{PushNotificationsBridge.tsx,pushNotifications.ts,pushRegistrationModel.ts}`、`src/__tests__/{pushNotificationsRealm,pushRegistrationModel}.test.ts` | `PUT /api/device-link/push-token`；not-started |
| 注册 iOS/APNs 或 Android/FCM；自建 relay 不登记设备通知；可选伙伴 `/v1/push-token` 404/405 降级 | 同上 `pushTargets`、`mutatePushTokens` | APNs 本批目标；FCM 与伙伴接口 blocked，不能返回伪成功 |
| 注销可带 `{token}` 或空正文；旧生命周期失效，3秒 best-effort，失败只在同 realm 补偿 | 同上 + `auth/AuthContext.tsx` 登出/terminal；`pushNotificationsRealm.test.ts` | 同 owner/region/session/device 的幂等 DELETE，token 只用于缩小范围，不能越权删除；not-started |
| 普通任务、伙伴和定时任务终态触发；免打扰、远端正在观看、代际与事件去重 | Desktop `notificationService.ts`、`scheduler-host/notifier.ts`、`device-link/index.ts:sendMobileSessionNotify`、`mobileNotify.ts` 及原测试 | 复用原客户端行为，不把触发器搬到云；服务接收 notify；not-started |
| hello-ack capability gate；notify 只由 server 消费，成功无 ACK，失败 relay-error；同账户排除发送设备，可 targetDeviceId | `packages/device-link-protocol/src/protocol.ts`、`packages/device-link/src/client.ts:sendNotify` ；本批用原 DeviceLinkClient 另做互操作测试 | 当前 capabilities=[]，notify BAD_REQUEST；显式启用才声明；not-started |
| title/body/deepLink/collapseId/sender/头像预算；session 与 group 应用内深链、Expo 双出口与点击去重 | 协议类型、`mobileNotify.ts`、`pushRegistrationModel.ts`、`PushNotificationsBridge.tsx` | 直接复用纯深链模型；加发送设备归属/总 APNs 4 KiB 约束；not-started |
| 伙伴原生通知的顶层 category/sender、thread-id、mutable-content，失败回原通知 | `apps/mobile/plugins/communication-notifications/NotificationService.swift`、`with-communication-notifications.js`、`app.json`/`app.config.js` | payload 合成验收；自有 Bundle ID / entitlement / Apple 签名 blocked（未实机） |
| 服务端 token/APNs 实现 | `packages/device-link-relay/src/server.ts:259` PUT/DELETE 204 no-op；`hub.ts:199` 静默忽略 notify，无能力；固定树无官方私有后端 | **不能直接移植不存在的 APNs 服务**；账户适配按公开合同实现并明确差异 |

阅读覆盖注册/注销与失败补偿、桌面触发/IPC、WS 协议、点击恢复、原生扩展和打包身份。上游私有服务存储、迁移、限流、重试实现不可见，不能用发布说明替代。原纯逻辑测试先运行，再实现服务。

## 已实现的账户边界

- 缺省不存 token、不声明 notify，配置无效拒绝启用。iOS APNs 配置限定 appVariant + sandbox/prod + 自有 topic/Team ID/Key ID/P8；FCM 不冒充支持。
- 设备 token 是敏感业务数据，单实例 JSON 加密落盘，单设备注册替换、同 provider/topic/env token 唯一绑定当前 owner；不持久化 JWT 或通知正文。需根传入存储密钥。
- 发送方沿用 CloudAuthenticate；接收方注册跨进程恢复后仍须校验当前账户会话。根需要提供 `isSessionActive({ownerId,region,deviceId,sessionId})` 的真实只读实现，验证 issuer、session 到期/撤销及归属；不能靠已过期 access JWT 或客户端自报 owner。未提供时不得启用能力。
- 有界内存队列/去重/限流，DELETE/换账号/会话失效取消未提交请求；Apple 已接收的通知不能撤回。成功仅意味着 provider 接受，不能声明设备送达。通知内容不落盘；重启不重放。

## Apple 官方协议依据

2026-11-02 核验：[发送请求](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)、[响应处理](https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns)、[Token 认证](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns)。原 Markdown 临时快照位于 `.codex-audit/apns-docs/`。

HTTP/2 + TLS，固定生产/沙箱端点，ES256 provider JWT，kid/iss/iat；令牌刷新遵守 20–60 分钟窗口。alert 推送使用 topic、priority、collapse-id、expiration 与不超过 4096 字节的 JSON。410 仅在对应注册代际/时间仍匹配时回收；凭据/请求错误不盲重试。服务端真实成功、证书与移动 entitlement 均尚未验证。

## 逐项验收与实施状态

| 行为 | 实现/证据 | 状态 |
| --- | --- | --- |
| 固定协议与手机深链模型 | 既有 `packages/device-link-protocol`；新增 `services/device-link/upstream/pushRegistrationModel.ts` 与 `push-source.json` SHA-256，逐字节等同上游；根 LICENSE/NOTICE 保留 XD Inc. | direct-port |
| 原终态载荷与去重行为 | `verify-push-upstream.mjs` 提取固定 commit，运行手机 29 + 桌面 19 项原测试；客户端触发器不修改 | direct-port（测试执行）；原 UI 未运行 |
| 注册、轮换、注销与能力门控 | `index.ts` 可选 push，`push.ts` 同账户接收者、target、自身排除；真实 HTTP/WS 与原 DeviceLinkClient.sendNotify 验证 | adapted-port（消费者合同），非私有后端代码移植 |
| owner/region/session/device 复核、持久恢复 | `push-store.ts`、`push.ts` 加密注册表与回查；旧会话 DELETE、同 token 换账号、撤销、账户移除设备同步回收、重启无旧 JWT 验证 | intentional-divergence（自有账户边界） |
| APNs HTTP/2、ES256、错误与取消 | `apns.ts`、`apns.test.ts` 合成 provider；`push-payload.ts` 总预算、预览与原生扩展字段 | intentional-divergence（公开后端没有实现；按 Apple 协议自有适配） |
| 真正 Apple 发送、iOS 展示/点击、跨区域实例协调 | 无真实 key、签名构建/运行环境，不连接 Apple | blocked |
| FCM、伙伴 `/v1/push-token` 与 chat-message 触发 | 本批不实现；不返回伪成功 | blocked |
| 根 runtime/账户 hook、配置与发布 | 仅交付下述接线要求，根分支负责 | not-started（本专项范围外） |

## 明确差异、预算及恢复语义

1. 官方私有后端不可见；原公开自建 relay 的 PUT/DELETE 204 no-op 与本账户服务不等价。账户服务缺省 **501、不存 token、capabilities 无 notify**；开启但缺少存储 key 或 session 回查 hook 时构造失败。FCM 或未配置 appVariant/env 返回 501，非法 body 400，失效身份 401。
2. 注册体为 `{token,platform:'ios',provider:'apns',appVariant:'cn'|'global',apnsEnv:'prod'|'sandbox',preview?:boolean}`；preview 缺省 true。appVariant 是安装包身份，不能错误地强制等于登录 region。DELETE 支持空正文/`{}` 或 `{token}`，仅删除当前完整会话身份，token 不扩大权限。
3. 设备目录下新增 `push-tokens.enc`：版本 1 的 JSON 注册表经 HKDF 域隔离 + AES-256-GCM 加密；0700 目录、0600 临时/状态文件，fsync 后 rename，再发布内存状态。错误 key/损坏状态拒绝启动。最多 4096 注册、每 owner/region 64；单 device 替换，单实例同 topic/env/token 原子让位。没有旧推送表迁移，因为基线没有该存储。
4. 不持久化 JWT、provider JWT、通知正文、待发送队列或去重缓存。重启保留注册，但必须经过真实 session 回查才发送；暂停期间与在途通知不恢复重放。无通知产生的失效注册不主动遍历账户库，后续发送时回收，或由本人 DELETE / 账户移除设备入口清理；达到注册容量明确失败，运营需制定保留策略。
5. 默认每 owner 20 帧/分钟、64 个通知任务、16 个含待认证的 provider 请求；去重上限 4096 条/5分钟，按 owner/region/device/frame.id + 正规化载荷指纹。重复同 id 不重复提交已成功的目标设备，篡改同 id 返回 BAD_REQUEST；不同事件不会被服务端按会话时间窗误吞。
6. 本批不保存正文安排重试。APNs 5xx/403 令相应配置连接进入 15 分钟暂停，429 暂停 60 秒；后续返回明确失败，不自行反复发送。410 必须带不早于 registeredAt 的时间且仍为同一注册代际才能回收；400 BadDeviceToken 也只回收该代际。其他失败保留注册，relay-error 返回 INTERNAL/RATE_LIMITED。失去响应时不能确认 Apple 是否已接受，不提供 exactly-once 或最终送达保证。
7. 只接受由发送设备归属的 `/sessions/...?...deviceId=...` 和 `/companions/groups/...?...deviceId=...` 深链，不接收任意 URL、其他设备或云群 messageId 通知入口。body/title 不静默截短；协议字段与完整 JSON 4 KiB 双检查。collapseId 与 owner/device 混合散列到 64 hex；thread-id 同值。preview=false 仅显示 OLume 标题、空正文并去掉 sender/头像；没有擅自保留敏感摘要。
8. `sender` 是经过长度/类型检查的桌面装饰字段，不是云端验证的伙伴身份。符合预算时添加 mutable-content 与顶层 sender/category/deepLink 供原 Swift 扩展/Expo 读取。原生图片解码、Intents 权限和展示仍未实测。
9. APNs 使用固定 Apple 地址、显式 TLS 证书校验、ES256 与按 appVariant/env 隔离的长连接；provider JWT 在内存缓存 45 分钟。`testEndpoint` 仅允许显式回环 HTTP，JSON 配置不提供任意发送地址。合成测试使用 cleartext HTTP/2，不借此声称真实 TLS/APNs 已通过。
10. 当前 `apns-expiration: 0`，不要求 Apple 保存离线通知；这是减少旧账户通知滞留的明确策略，可能丢失设备离线期间的提醒。DELETE/轮换/停机取消未完成请求，但已经传给 Apple 的请求可能已被接收，不能撤回。原客户端本地接受 notify 不代表云端送达；relay-error 也不保证客户端自动补发。
11. 单实例内部 token 归属隔离已测；多个区域实例间没有全局 token 所有权协调。跨区域切换依赖旧区注销/会话撤销，离线补偿失败的场景还需总控验收，不能宣称跨区域通知隐私已完整闭环。回退方式是移除/关闭 push 配置，保留加密文件；再次启用仍需 session 回查。

## 验证记录

Node 22.22.3 / pnpm 10.33.2，macOS 本地临时目录、随机测试密钥、合成身份与 loopback HTTP/2。无依赖安装，未连接真实 Apple、模型、IM 或服务器。

| 命令 | 结果 |
| --- | --- |
| `pnpm exec tsc -p tsconfig.json` | 通过 |
| `pnpm exec vitest run services/device-link/push.test.ts services/device-link/apns.test.ts services/device-link/service.test.ts services/runtime.test.ts --maxWorkers=1` | **55/55**；新增推送 18 + provider 13 = **31** 项 |
| `OLUME_CLIENT_DEPENDENCIES=/Users/horacejett/Documents/OLume-next node services/device-link/verify-push-upstream.mjs` | 固定原手机 **29/29**、桌面 **19/19**；纯模型散列与原 Git 内容相同 |
| `pnpm exec esbuild services/device-link/index.ts --bundle --platform=node --format=cjs --outfile=.codex-audit/push-module.cjs` | 独立模块构建通过；另用随机 P8 与临时目录运行产物初始化/关闭，通过，未触发网络 |
| `node packages/device-link-relay/scripts/verify-upstream.mjs` | 原 23/23 文件不变 |
| `git diff --check` | 通过 |

初次并行回归（maxWorkers=2）中，既有 service.test.ts 的 token 70ms / idle 80ms 竞争出现 4408 而非预期 4401；单文件 17/17 重跑及最终单 worker 55/55 均通过。未为此改写旧 WS 行为或放宽测试。该时间敏感项保留为已知测试限制。

`verify-push-upstream.mjs` 需要固定上游 Git 对象（可用 `OLUME_UPSTREAM_GIT` 指定仓库）与已有客户端 `unified/remark-parse/remark-gfm` 依赖；通过 `OLUME_CLIENT_DEPENDENCIES` 选择只读依赖来源，不自动安装、不改版本。缺依赖或 Git 对象明确失败。本轮从既有客户端依赖运行，未执行完整 RN 的 pushNotificationsRealm/AuthContext 测试；其生命周期只完成源码映射与服务合成覆盖。

code-simplifier 复核保留配置/provider、注册表、载荷、账户编排四个职责；使用明确 options 处理 DELETE 空正文，去掉可误收对象的字符串强制转换，未改原纯模型或无关 WS。生产代码只有 Node 标准库和现有协议，路径使用 node:path，无新 Shell/二进制/图标资源。Windows 分支跳过目录 fsync；macOS 实测通过，Windows/Linux 与实际卷断电耐久、iOS/Android 未实测。

## 根接线清单

1. `DeviceLinkOptions.push` 接口见 `push.ts`。根可用 `readPushConfiguration(仓库外绝对路径)` 加载 `{enabled:false}` 默认配置；启用后提供 `applications[]`，每项为 appVariant/environment/topic/teamId/keyId/privateKey(P8 PEM)。生产应用的 Bundle ID、Team ID、APNs Key ID、P8 权限和对应环境均缺失，不能沿用上游官方 App 凭据。
2. 根 runtime 传入 `{configuration,storageKey:config.storageKey,isSessionActive}`。**必须新增真实账户只读 hook**：以 `{ownerId,region,deviceId,sessionId}` 查当前账户 session，检查 issuer===当前部署 issuer、session 到期/撤销、account 存在与 region、session.accountId/deviceId 精确匹配；不得伪造 CloudPrincipal.expiresAt 或只 decode JWT。公共类型可由根统一归到 cloud-contract，本分支仅导出 PushIdentity。
3. 当前基线伙伴 `model.ts` 未知路由落到 501，而手机 `pushNotifications.ts:mutatePushTokens` 对可选 `/v1/push-token` **只忽略404/405**。总控需协调 C：未实现伙伴推送时该精确接口提供诚实404/405，或完成独立注册/触发适配；不能用虚假204掩盖。否则设备接口成功也会被手机判为注册失败。
4. 全服务冷备需要包括 `device-link/push-tokens.enc` 并保留原存储 key；无 JWT/通知队列可备份。重启后先通过真实会话回查再发送，关闭配置不删除注册。日志不得记录设备 token、Authorization、P8、provider JWT、通知正文或完整 provider 错误。
5. 本分支从 0.1.7 `7376716bc` 建立，不含媒体专项 `25d499888`；两者都改 index.ts 的可选模块、HTTP 分支和 close，根串行合并时保留两组逻辑。根版本、README/CHANGELOG、运行时及部署由根统一处理。
6. 启用前补真实账户注册/注销/刷新/移除设备的 hook 集成验收，自有 iOS 包 entitlement/签名、APNs sandbox 与 prod、真实通知点击/冷启动/隐私开关、跨区离线切换；FCM、伙伴 chat-message 以及真实 Apple 送达仍是缺口。**本批为适配模块本地完成，正式推送链路部分完成。**
