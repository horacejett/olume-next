# 2026-11-02 伙伴真人群邀请授权审查

## 实施前基线

C 专项，分支 codex/cloud-invitations，基于执行候选 3c3795d1b29d9d2cead47ee535ad4a8d4cc92730；只写 services/companion-cloud 与本报告，根 contract/runtime/版本及公共文档交总控。既有根0.1.10整合不阻塞此批。

2026-11-02T12:44:58Z 核验 makecindy/cindy：8986 stars、Apache-2.0、pushed_at 12:43:50Z；正式 release 和 tag 仍为 v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`。星数不用于成熟度判断。固定 Git blob，不读取浮动 checkout 实现。私有 xindong/cindy-server 源码及 migration 007/008/009 不可得，不能宣称后端直接移植。

| 链路/行为 | 上游固定源码 | 本批状态/边界 |
| --- | --- | --- |
| 创建/预览/接受/精确撤销 | desktop/main/maker-ipc/chatServer.ts:2624、2823；原 chatServerInvitations.test.ts | not-started；token 43字符仅正文；当前账号自己的服务；撤销必须200和revoked=true |
| 入口与确认/账号代次 | ChatInviteDialog/ChatInviteHost、deepLink、register、chatInviteRevokeIpcSecurity原测试 | 直接运行可复现的原消费者；预览不能接受，点击不能静默加入；不改客户端 |
| 页面解析/区域 | packages/device-link/chatInvitation.ts及原测试；protocol-compatibility群聊邀请公开链接 | 已有直接复用；页面源不公开。跨region联合信任/转发blocked，不能从URL更换服务器 |
| 角色与工具授权 | bot-group-chat §10、chatServer membership/claim/run/checkLease；mobile chatServerClient | 群管理员不等于伙伴主人。最小范围同区域真人成员；现有伙伴guestAccess=none保留，访客不能触发其执行/计划、读取其preferences/direct/history或伪造X-Chat-Actor |
| 数据/撤销/重放 | 群成员state/accessRevision、邀请响应expiresAt/reusable、客户端不可变operationId | 适配本地JSON事务；显式成员归属关联；撤销链接不踢已加入成员，离群/封禁/撤权后所有读取与旧回执重新鉴权 |
| 媒体/实时/恢复 | chatServer附件与订阅，mobile媒体请求；本地objects/realtime/state | not-started；票据GET再次校验当前身份与成员；外人不得读未发布媒体；每个scope保持自己的游标，退出后停止推送 |
| 后台/平台/打包 | 原客户端内存邀请不持久化、执行/重试循环、Electron深链与Mobile只读/发言入口 | 本批仅macOS loopback/合成身份；不启动Electron/手机/模型/IM/生产。Windows/Linux静态检查，不声称实测 |

## 可支持最小范围与保留缺口

同实例、同region的真人邀请成员，支持群历史、文本/媒体、读位、当前角色下管理及离群/移除/封禁。保留当前伙伴的仅主人使用权限；访客消息不能挤占主人计划或开启owner执行。外部伙伴带入、chat/tools预授权与跨账户分工、入群欢迎事件、跨区域联合身份/转发仍blocked或not-started。此范围完成前不开放假accept成功，不放松actor所有权。

默认按新版响应发长期可复用链接；配置到期策略用于有限期单次链接。能力口令用每库随机密钥和随机邀请ID派生，持久记录仅摘要/ID；回执不保存明文token。密钥与JSON同属0600私有目录，完整备份是恢复条件。邀请最多100条/群，成员上限沿用现有7人；容量不足明确失败。

页面路径由C提供可复用handler并单独验收，统一根宿主集成/发布归总控；客户端品牌scheme接入归D/总控，不能把模块的loopback页面当线上入口已经修好。

## 本批实际实施矩阵

| 上游行为 → 关键源码 | 本模块与证据 | 状态 |
| --- | --- | --- |
| chatServer.ts:2823 四个邀请入口、inviteFields/validInvite/managementActor；ChatInviteDialog显式接受与原operationId | invitations.ts + model邀请路由；invitation-interop逐字提取原函数，真实两账号HTTP创建→预览→接受→重试→撤销 | adapted-port服务；原客户端函数direct-port测试复用 |
| parseChatInvitationToken、other-region页面host不得成为请求目标 | 已有packages/device-link原解析器及原27测试；原入口互通用其他region.example链接，仅发送token到本账号loopback | direct-port；没有网络区域转发 |
| 真人群成员/当前角色/私人伙伴授权隔离 | sharedGroups.ts显式foreignOwner+region+当前成员；model请求仍从caller自己的Actor表解析；members对外隐藏externalId/homeDeviceId；groups成员生命周期 | adapted-port；真人可加入、发言、读历史、读位、管理/退出；外部伙伴仍不支持 |
| 私有附件授权与撤回 | objects.ts跨账户只读已经发布到同一房间的sealed媒体；上传/封存必须仍归上传账户；票据和上传绑定成员accessRevision | adapted-port；双向媒体、未发布草稿、跨账户写、移除/再加入后旧GET/PUT票据和旧prepare回执均测试 |
| WS scope/恢复 | room事件继续用room宿主游标，个人actor scope收到本账户通知；每次推送重验成员；移除后终止旧连接 | adapted-port；共享成员独立两个scope、注销/移除、陌生账户原错误语义均回归 |
| JSON持久化/口令幂等 | state.ts验证region-owner关系、外部human身份、全局Actor/邀请ID唯一、HMAC摘要一致性；invitationSecret随机32bytes，token不进入明文回执 | adapted-port；重启恢复与篡改归属拒绝启动，不覆盖损坏快照 |
| chat-invite/join公开页 | invitationPage.ts / invitation-page.test.ts；严格fragment、无外部资源、no-store/no-referrer/CSP hash；仅明确点击复制口令，应用中预览后接受 | adapted-port；页面源码未公开，采用手动转交合同；根候选尚未整合发布、未宣称线上已修 |
| 外部伙伴、chat/tools预授权与非主人分工；入群系统事件和欢迎；跨region | 明确拒绝相关调用，保留guestAccess=none | not-started / blocked；本批没有伪造私有协议或放宽owner |

## 验证命令与结果

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
pnpm exec vitest run --config .codex-audit/invite-upstream.config.mjs --maxWorkers=2
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

临时原包配置仅设置 `test.include=['packages/device-link/src/__tests__/chatInvitation.test.ts']`。首次直接执行被根Vitest include排除（No test files found），使用专项配置后原解析器 **27项通过**。新加入流程BDD先复现 **3项失败**（原接口501），接入后通过。本批完整伙伴回归 **17文件99项通过**，TypeScript通过；日志 `.codex-audit/invitations-red.log` / `invitations-regression.log`。

11项新增邀请BDD覆盖预览不授予房间访问、双向真人发言、重启、精确撤销、管理员降权再升权、有限期/已用/离群、封禁、会话失效、群满、跨region、伪造owner/Actor、损坏快照、媒体与WS。原四个Desktop入口/响应校验/管理Actor选择及完整Mobile chatServerClient在真实loopback执行 **1项互操作**；认证/传输及UI订阅依赖由合成夹具注入，未启动Electron/native，不称完整桌面实机。页面 **1项** 是可重复VM DOM/clipboard边界及真实HTTP头验证，无浏览器截图/原生唤起实测。

首次完整回归发现陌生账户WS错误码由PERMISSION_DENIED变成CONVERSATION_NOT_FOUND，已修复保留既有错误合同，未修改旧测试。未安装依赖、未写锁文件、未访问生产或真实账户。

## 保留差异、根接入和回退

1. **intentional-divergence：本批同region、同实例、真人成员。** 不复制外部账户的伙伴/偏好/单聊，不提供跨region联合身份或联邦路由。公共邀请链接host只是口令载体；同一个token在另一region实例返回INVITATION_NOT_FOUND。根account/contract增加新信任方向之前不得放开。
2. **intentional-divergence：伙伴保持guestAccess=none。** 原v121默认chat及可选tools均有公开客户端，但真正授权后端不可得。本批不扩大现有owner执行；访客可正常聊天和媒体，显式点名伙伴返回GUEST_ACCESS_DENIED，外部分工返回GUEST_PLANS_UNSUPPORTED。访客不能取消主人执行/计划，也不能通过自己的Bot冒充成员；私人Profile、preferences及direct继续owner隔离。下一批应单独完成chat/tools授权版本、主力领取、撤权停止及真实消费者映射。
3. **intentional-divergence：群容量沿用7个joined成员，邀请记录最多100条/群；未实现清理管理接口。** 达到限额明确失败；不宣称上游服务限额一致。默认长期可复用；`CompanionCloudOptions.invitations.lifetimeMs`可选正整数时发有限期单次链接，既有记录不因配置改变而重写。
4. **intentional-divergence：邀请发行人的权限版本绑定。** 降权/离群/停用使其旧链接不可用，重新升权不会恢复旧权限版本的链接。明确撤销永不复活，且不移除已加入成员。已移除真人可通过仍有效的长期链接再次明确接受；旧operationId不能重新加入，封禁时任何接受均失败。
5. **根集成复验一条公共路由**：只读核对当前总控 `services/runtime.ts`，`beforeHandle` 已遍历 deviceLink/companions，精确 `/chat-invite/join` 可由本模块接手，无需新增根鉴权合同。整合后仍须由总控验证发布产物和反代可达。页面不使用品牌scheme，复制口令兼容原“输入邀请链接…”入口；自动唤起/已安装应用探测/手机加入UI仍未实现。C未修改根runtime，未验证部署；线上缺路由仍需总控在集成发布后关闭。
6. JSON版本仍兼容旧数据，但包含foreignOwner成员的新快照不能交给旧binary；回退需恢复发布前一致快照，含对象目录及邀请密钥。内存媒体票据重启即失效，新票据重新鉴权；已传输字节不可撤回。
7. macOS上的Node22 loopback已运行；Windows/Linux只核对Node标准crypto/fs/path/HTTP，无新增Shell/图标/二进制依赖，未运行其CI/安装包。没有真实Electron/手机、原生深链、模型、付费接口、IM或生产验收。私有后端和公开落地页源码仍不可读。

## CHANGELOG

2026-11-02：增加同区域真人群邀请、精确撤销与有限期策略、JSON成员归属、共享房间访问/通知、媒体发布授权和成员版本票据；补手动口令转交页和原Desktop/Mobile消费者互通。仅C目录与本报告。完整跨账户伙伴云仍部分完成。


code-simplifier：功能DCO提交 `457bc15a57100b2711dd00a8b36e464ba2e3540b` 后，独立抽出共享成员通知，明确当前/旧成员列表并去掉多余类型断言；邀请有效性分成发行人权限与单次使用状态，去除未使用别名。未改测试或行为。整理后TypeScript与同一 **17文件99项** 全部通过，日志 `.codex-audit/invitations-simplifier.log`。
