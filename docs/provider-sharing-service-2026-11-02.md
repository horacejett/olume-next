# Provider-share 可达服务链：实施记录

基线：云 `e13e79dc2d465243d661ed3f1d0ac796664c0633`，前批委派候选在本分支重放为 `3855a3ca6`。2026-11-02 再查 GitHub latest release 与 tag，仍为 makecindy/cindy v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0，沿用根 LICENSE/NOTICE。公开后端不在公开仓，本批是消费者合同适配，不能称私有服务直接移植。

## 实施前锁定的行为

完整前链映射见 `upstream-share-authorization-2026-11-02.md`；本批聚焦同区域 G/O 供应商分享。原消费者、纯授权函数与邀请测试134项先行复现；原生 UI 不启动。

| 上游行为 | 固定公开源码/测试 | 本批目标与实施前状态 |
| --- | --- | --- |
| 一次性链接、严格名片、申请与配对码、O 批准/拒绝、G 撤回 | `docs/provider-sharing-contract.md §3/4`；`packages/device-link/src/providerShareApi.ts` 与 `__tests__/providerShare.test.ts`；Desktop `main/device-link/providerShareRuntime.ts` | `services/device-link/provider-sharing*.ts`，not-started |
| 成员暂停/恢复/移除/退出、重新批准与设备登记 | 同合同；Desktop `providerShareHost.ts` 的刷新/成员代次验证、`providerShareUsageStore.ts` | 持久 JSON 权威库，not-started |
| 来源由 relay 写入、双方 capability、方向 allowlist、每成员64设备 | `packages/device-link-protocol/src/providerShare.ts`；`providerShareEnvelope.ts`；Desktop `dispatch.ts`/`providerShareHost.ts` | 可达跨账户 scoped relay，not-started；不开放普通同 owner 路由 |
| 客户端 scope peer 与真正 link-open/invoke/result | `packages/device-link/src/{client,providerSharePeer,providerShareEnvelope}.ts` | 固定原客户端的合成多账户互操作，not-started |
| 公开网页 fragment 不上传；电脑 scheme/手机仅提示；五种语言与深浅色 | 合同§3.5；`providerShareInvitation.ts`；Mobile `providerShareLinkIntent.ts` | `/provider-share/join`，not-started；不涉及手机原生变更 |

## 最小账户接线合同（根/A 所有）

账户目前使用 HS256 access token，且 `CloudPrincipal.ownerId` 是内部账户 ID；上游身份名片要求 RS256、`sub=membershipId`。不能复用 HMAC secret 充当 JWKS，也不能把请求体自报 owner/sub 当身份。

建议根只向设备模块注入：固定本区 `issuer`、`readKeys()` 返回当前只含 RSA 公钥的 JWKS、`readSubject(principal)` 逐次核验当前 session 后返回该账户真实会员 ID。设备模块自行执行 RS256/issuer/audience/typ/purpose/nonce/sub/region/iat/exp 校验。账户另提供原合同 `POST /api/me/identity-card` 签发接口与稳定/可轮换的 RSA key；本专项不编辑账户、runtime 或公共合同。

合成验收会使用独立 RSA 密钥与假账户会员映射贯通真实 HTTP/WS，不使用用户凭据。根只有接入真实发行与只读映射后才可宣布部署可用；不会用测试 fixture 或缺省恒真替代。

跨区域 P3、G/M 直接执行、shared-task 和 chat 邀请不包含在本批同区域 G/O 的完成范围；必须分别留痕，不能扩大 capability。共享任务与聊天网页不由本批宣称完成。

## 本批最终行为与源码映射

| 已实施行为 | OLume 实现/验证 | 状态 |
| --- | --- | --- |
| 原 REST 客户端、scope parser/peer、可靠传输 ACK、供应商显示名脱敏 | 复用既有 `packages/device-link{,-protocol}/src/`；`client.ts`、`providerShareApi.ts`、`providerShareEnvelope.ts`、`providerSharePeer.ts` 与固定 commit 的 diff 为空 | `direct-port`，本批未改写原消费者 |
| 链接生成/预览、申请/查询/批准/拒绝/撤回、成员暂停/恢复/移除/退出 | `provider-share-store.ts:execute`；`provider-sharing.test.ts` 调用原 `createProviderShareApi` 走真实 HTTP | `adapted-port`，按公开合同实现服务 |
| RS256 名片、issuer/audience/kid/typ/purpose/nonce/会员 subject/region/iat/exp 验证 | `provider-sharing.ts:verifyCard/prepare`；异账号/用途/nonce/区域/签名/过期、迟到撤销和挂起来源测试 | `adapted-port`；真实签发与账户映射待根/A接线 |
| JSON 权威库、一次性摘要、申请和成员状态、墓碑与新 joinedAt、恢复校验 | `provider-share-state.ts` + `provider-share-store.ts`；重启、并发申请、磁盘失败、损坏关系恢复 BDD | 消费者行为 `adapted-port`；存储/容量选择 `intentional-divergence` |
| 同区域 G/O scoped relay、方向 allowlist、双方 capability、64设备登记 | `index.ts:processFrame`、`protocol.ts`、`provider-share-store.ts:route`；不同账号故意复用物理 deviceId 的 WS 测试 | `adapted-port`；普通帧仍严格同 owner |
| 撤权后不投递迟到帧，暂停再恢复也不能跨成员代次 | 每次异步会话回查后重读 share/member version，登记与投递之间无 await；确定性屏障 BDD | `adapted-port` |
| 原客户端握手、scope peer 编解码、大于2 MiB逻辑消息的分片/ACK/结果、暂停后拒绝 | `provider-sharing.test.ts` 的真实 `DeviceLinkClient` 多账户测试，合成 echo host | `direct-port` 消费者互操作；不代表真实模型/工具运行 |
| 公开 `/provider-share/join`、fragment/复制/桌面唤起意图、手机仅提示、五种语言、深浅色 | `provider-share-page.ts` + 13项页面测试；实际 Chromium 截图与复制操作 | 网页行为 `adapted-port`；OLUME scheme/下载配置见下方明确差异 |

### 持久化与撤销语义

文件为 `<device-link dataDirectory>/provider-shares.json`，version 1。单实例内存视图的修改先复制、写0600临时文件、文件 fsync、rename；POSIX 再同步目录后发布。提交失败不返回成功，不将尚未落盘的批准放进内存。rename 后目录同步结果不确定时停止分享授权，等待实例恢复；Windows 不做目录 fsync，尚未实测其掉电耐久性。

邀请为32随机字节的43字符 base64url，文件只存 SHA-256 摘要，同时作为 `linkId`。未用链接5分钟、申请24小时；已申请的链接不会在5分钟时提前终止申请。消费/拒绝/撤回/到期不可复用；终态超过7天清理，成员墓碑保留。恢复时验证状态、关联分享/链接/成员、guest owner、区域、设备唯一性和上限，损坏配置直接拒绝启动，不默默清空。

批准前没有成员权限。重复批准已成功申请幂等；移除/退出后的重新申请必须另走主人批准，恢复成员时更新 joinedAt 和 version 并清空旧设备登记；暂停/恢复只更新权限 version，保留该次 joinedAt。分享所在设备 DELETE 先持久化相关分享失效，再调用账户撤销；如果账户撤销随后失败，分享仍保持已撤权，不自动扩大权限回滚。设备断线和普通 session 退出不删除账户层的成员关系，仍由后续真实 session 认证约束连接。

`/received` 只公开授权分享的主机 online/capable 标志，不把 guest 加到分享者的 presence 或设备列表。主机收尾的 `link-close`/`invoke-result` 在成员非 active 时仍按原合同允许；真正 Desktop 的迟到业务结果改写与任务终止由原 `providerShareHost.ts`/`dispatch.ts` 执行。本批没有把合成 echo 当成真实本机业务权限验证。

### 根可直接接线的入口

`DeviceLinkOptions.providerSharing`：

```ts
{
  publicBaseUrl: config.publicUrl,
  // downloadUrl: 已正式发布的可信下载页；没有时省略。
  identity: {
    issuer: 本区账户发行者,
    readKeys: () => 当前公开RSA_JWKS,
    readSubject: principal => 核验当前会话后读取其membershipId,
  },
}
```

模块已具备真实审批与路由，不再仅有空接口。`readSubject` 不能直接回传 `principal.ownerId`；当前账户的会员 ID 是另一字段。原名片签发端点由 A 增加，RSA 私钥不应交给设备服务，不能接入测试签名器。读会员与公钥可同步或异步；名片校验最多等待5秒，提交前 HTTP 会再次认证完整 owner/region/device/session，迟到签名结果不能创建权限。JWT正文与 access token 均不落盘、不进入错误消息。

REST 正文仅分享接口放宽到16 KiB以容纳最多8192字符的名片；字段集合严格检查。响应 no-store、固定 error code，未知分享与不属于调用者的请求/成员均不泄漏。跨区域 `/x/*` 默认在认证前返回403 `PROVIDER_SHARE_CROSS_REGION_DISABLED`；`ProviderShareGuest` WS 身份仍不接受。

配置后仅广告 `provider-share-v1`。没有广告 `provider-share-direct-signal-v1`、shared-task，未扩大普通同 owner 路由。前批 `providerDelegations` 的可选 G/M 接口仍独立，本批不把 G/O 成员事实伪装成已满足 M 设备授权与会话校验。

根统一宿主的 beforeHandle 会调用设备模块，因此公开 join 页无需独立进程；最终需要根启用上述真实配置，并增加账户名片 API 和合成根接线验收。现有 `scripts/full-backup.mjs:scanData` 会递归覆盖新增 JSON，无需文件名白名单修改；**新增 RSA 私钥的冷备与新状态恢复演练仍由根/A整合**。未修改 runtime、账户、公共合同、版本、根 README/AGENTS。

### 明确差异与回退

- 后端实现并未公开；本批选择 JSON 单实例事务，不引入本地数据库或 Redis。容量8 MiB、每类最多20000行、每账户最多100个 active 分享；REST 每账户每单调分钟120次、限流表最多1024账户。属于本服务资源约束，满额明确拒绝，不能称上游私有服务同限额。
- 公共页面使用已核实客户端 `packages/maker-shared/src/brandIdentity.ts` 的 `olume-next://`，不调用 Cindy/旧 OLume scheme；品牌为 OLUME。手机仍不唤起原生应用。原 fragment 的 cindy/cindycn/cindydev app hint 保留解析兼容，不用于改写服务或 scheme。
- `downloadUrl` 只能由根配置真实 HTTPS 下载入口，当前未提供时隐藏下载按钮，避免生成不存在的下载渠道；这是保留缺口。页面有五种语言、深浅色，CSP 只放行精确脚本/样式 hash，connect-src/default-src/iframe 均受限，无统计和外部资源。
- 根可移除 `providerSharing` 配置关闭 REST、公开页和 capability，持久 JSON 保留供恢复；不能删除库来“回退”撤销状态。G/O scope 立即不再路由；本批没有离线 G/M 直连许可需要追溯。

## 验证记录

macOS、Node22.22.3、pnpm10.33.2。未安装依赖。先运行固定原测试134/134；首条端到端 BDD 在接线前真实返回 `501 NOT_SUPPORTED`，接线后通过。

```sh
node services/device-link/verify-share-upstream.mjs
# 固定 v121 原文件6组134/134
pnpm exec vitest run services/device-link services/runtime.test.ts --maxWorkers=1
# 9文件177/177（新增服务21、页面13）
pnpm exec vitest run services/device-link/provider-sharing.test.ts services/device-link/provider-share-page.test.ts --maxWorkers=1
# 最后目录fsync加固后补跑34/34
pnpm exec tsc --noEmit -p tsconfig.json
# 通过
pnpm exec esbuild services/device-link/index.ts --bundle --platform=node --format=cjs --outfile=.codex-audit/provider-sharing-module.cjs
# 通过
git diff --check
```

Playwright 使用现有CLI0.1.23与缓存Chromium152，不安装浏览器。默认 Chrome 路径不存在后显式选择缓存可执行文件。桌面1280×800浅色缺失口令状态、手机390×844深色有效邀请状态经截图检查，无溢出/遮挡；点击复制后实际显示“已复制链接”。浏览器 Console 0 error/0 warning，requests 仅页面静态请求，无接口调用。首次同页改 fragment 时发现不重绘，补 hashchange 处理及回归后通过。未打开任何 native scheme；桌面有效 scheme 内容通过隔离 JS 行为测试验证。

截图/快照留在 `.codex-audit/provider-share-ui/`：`page-2026-11-02T13-27-23-129Z.png`、`page-2026-11-02T13-29-58-858Z.png`，复制后快照 `page-2026-11-02T13-30-15-779Z.yml`。临时预览与浏览器只使用合成口令和示例 origin。

按 code-simplifier 复核后，将持久模型/恢复校验独立为 `provider-share-state.ts`，校验关联用 Map 避免逐行扫描；服务验签、状态事务和公开页面分别独立。未新增抽象框架。Windows/Linux 仅静态路径与平台分支检查；根新Ubuntu部署、真实RSA账户接口、完整冷备恢复、真实Desktop多账户与模型/工具尚未验证。手机原生变更遵守暂缓要求；未操作旧生产、用户凭据、真实模型或IM。

## 下一项

优先根/A接入原身份名片签发和上述三项只读合同，再用根统一账户实现复跑申请→批准→scope→撤销；B随后可把此权威成员库接入 O/M 委派，补真实设备授权代次和可用的账户会话回查，并单独处理 direct-signal/离线30分钟许可。跨区域 P3 与 shared-task 仍 `not-started`，chat 邀请继续由C负责。本批交付为**同区域G/O服务链已实现并合成贯通，生产接线与真实客户端验收未完成**。
