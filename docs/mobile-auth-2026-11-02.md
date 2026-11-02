# 移动认证与账户公开资料（2026-11-02）

服务基线 `b16c5c44c`，分支 `codex/cloud-mobile-auth`，账户包 0.0.11。上游 [makecindy/cindy v0.1.121](https://github.com/makecindy/cindy/releases/tag/v0.1.121)，固定 commit `727afb1ad6902176e2ec55254154b900c489a998`；2026-11-02 GitHub latest-release API 核验为非 draft、非 prerelease，发布时间 2026-10-30T06:31:54Z。仓库身份 confirmed，Apache-2.0；元数据快照 pushed_at 2026-11-02T10:07:29Z、stars 8974，仅作身份记录，不作成熟度评分。根 LICENSE/NOTICE 及测试目录 NOTICE 保留来源。

本批完成服务侧移动授权合同和伙伴只读资料注入，**手机完整登录仍为部分完成**。未启动手机或桌面应用，未部署或触碰旧生产；手机原生入口/URL scheme/真实设备验收仍待客户端专项。总控共享合同 `180fb76ce32b6cad2e53508f32770dd98153c7e6` 已核对；本分支没有 cherry-pick 该公共提交，整合只取本专项提交。

## 实施前源码基线

已读取 v121 的手机 AuthContext 浏览器入口/回跳/冷启动恢复/取消、pkce.ts、oauthCallback.ts、secureStorage.ts、config/env.ts、app.config.js、原测试，以及服务侧完整 authorize→表单→token→sessions→store 链路。

v115 `6e12261af3121a1fc8f56a23481f3b99bb32787c` 到 v121：packages/auth-client、PKCE、回跳解析内容不变；AuthContext 增加聊天磁盘缓存清理、自建中继不携带账户 token；secureStorage 增加可选 thisDeviceOnly，app.config 增加按构建提供 Firebase 配置。上述客户端变化均未在本服务树改写。服务器私有实现不公开，下表 adapted-port 指公开消费者合同的服务边界适配，不声称移植私有后端源码。

| 上游行为与源码 | OLUME 实现与证据 | 实施状态 |
| --- | --- | --- |
| `apps/mobile/src/auth/AuthContext.tsx:2044` 浏览器入口；`config/env.ts` 的 `${APP_SCHEME}://auth` | `auth-redirect.ts`、`service.ts` 接受 mobile；cn 固定 `olumecn://auth`，global 固定 `olume://auth`；`mobile-auth.test.ts` 双区域 HTTP 登录及拒绝 11 类其他回跳 | adapted-port（服务合同）；自有 scheme 为 intentional-divergence |
| `apps/mobile/src/auth/pkce.ts`、`oauthCallback.ts` | `__tests__/upstream-mobile/` 字节保留原算法；esbuild 测试时仅把 Expo crypto 原生边界替换为 Node crypto；真实算法生成 verifier/challenge/state，再消费服务实际回跳 | direct-port（原函数）；原生边界为 adapted-port |
| `apps/mobile/src/__tests__/oauthCallback.test.ts` | 仅更改 import 路径，先复现原 6 项测试，再改服务 | direct-port |
| `packages/auth-client/src/client.ts` 的 buildAuthorizeUrl/exchangeAuthorizationCode/refresh/logout；AuthContext.acceptOutcome | 使用仓内真实 CindyAuthClient 和真实 loopback HTTP 服务，核验 code/device/verifier、once-code、重放、区域、刷新、注销；既有 account kind 为 OLUME 合同扩展 | adapted-port |
| `AuthContext.tsx:1868` 收到 INVALID_AUTH_CODE 时清理 pending 并返回可重试入口 | 授权码缺失/过期/错误 verifier/设备或签发前身份失效统一映射 HTTP 401 INVALID_AUTH_CODE；sessions 内部 INVALID_GRANT 不改 | adapted-port；已纠正历史错误语义差异 |
| `AuthContext.tsx:276/490/1751/1906/3668` PendingOAuth/state/取消/epoch/10 分钟期限/冷启动 | 服务维持原 5 分钟表单、60 秒授权码，回传原 state；不兑换不创建会话；测试覆盖超时、CSRF、过期重试 URL 保留 mobile、重建状态后刷新 | adapted-port（服务边界） |
| 同上，SecureStore tombstone、浏览器/Linking 单次处理、Android dismiss 和 iOS 回跳 | 只做源码追踪，未运行完整 AuthContext 或 Expo 原生存储；客户端需原链路接线及实机验收 | not-started（客户端运行验证） |
| 现有账户 `/api/me`、`PATCH /api/me/profile`；内部 CloudReadAccountProfile | `sessions.readAccountProfile` + `createCloudReadAccountProfile`，读取时重验 actor，固定 accountId；测试包含改名/头像、无模型绑定、无写入、过期/错 owner/区域/设备、同设备重新登录及注销 | adapted-port（OLUME 既有资料与会话合同复用；公开资料注入为自有增量） |

## 回跳与错误合同

- `GET /api/auth/account/authorize`：client_type 可为 desktop 或 mobile；参数不可重复；S256、device_id、client_state、code_challenge、redirect_uri 仍为必填。
- mobile 仅接受上述两个区域各自的精确原始字符串。官方 Cindy scheme、其他区域、尾斜线、端口、userinfo、query、fragment、任意 HTTPS/HTTP 等均拒绝。不通过宽泛 scheme 前缀匹配。
- desktop 保留 `http://127.0.0.1:<显式端口>/auth/callback`。浏览器表单继续要求同 Origin、随机 Cookie 与 CSRF，并保留已有登录限流。
- 成功回跳仅携带 code/state，客户端随后以原 deviceId/verifier 换取 OLUME access/refresh token。Cookie、网关 Key 不进入回跳或公开资料。
- 401 `INVALID_AUTH_CODE` 是依据真实手机错误分支修正的 wire 合同，也被上游桌面错误文案识别；HTTP 状态保持不变。测试先出现 3 项失败（实际仍为 INVALID_GRANT），修复后全通过。
- pending/code 继续只在当前进程内存，服务重启后需重新发起授权；已签发会话和 refresh 状态仍走原加密存储。此次无存储结构迁移，恢复加密文件的原回归测试继续通过。
- `client_state` 的本地匹配、取消后的 verifier 删除由手机消费者负责。测试只证明服务不在未兑换时签发会话，不证明已执行手机取消 UI。

## 伙伴模块接入

```ts
const readAccountProfile = createCloudReadAccountProfile(sessions);
// CloudReadAccountProfile = (principal: CloudPrincipal) => Promise<CloudAccountProfile>
const profile = await readAccountProfile(principal);
// { ownerId, region, displayName, avatarUrl: string | null }
```

`principal` 必须来自受信任的 `CloudAuthenticate`，不能从请求 JSON 构造。读取重新校验当前 session 的 issuer、账户区域、owner、device 与有效期；无事务写入、无资料缓存、无 membership/gateway/secrets。更新资料立即可见，模型换绑/解绑不影响 owner。当前本地 `AccountPublicProfile` 与共享 `CloudAccountProfile` 四字段结构一致；主分支依赖注入由总控接线，伙伴行为由 C 验证。

## 保留差异与未验证项

| 差异/缺口 | 原因、影响与后续 |
| --- | --- |
| 自有区域 scheme、无 dev 任意回跳 | 避免官方应用抢接及跨区域混用；客户端须在 config/env、区域配置、原生 manifest 统一使用。若需调整，先同步 allowlist 和客户端后再发布，不放宽为任意 URL。 |
| 手机入口目前仅 social/sso | account kind 需要加入原浏览器登录 action；服务 providers.account=true 不会自动生成手机按钮。需保留原 consent、realm、取消、singleflight 与恢复状态机。 |
| JWT audience 继续沿用历史 `olume-desktop` | 维持现存会话与业务鉴权合同；本批实际认证消费者将 token 视为 opaque。未来改为通用 audience 时需独立迁移与全模块验证，不能只改手机签发。 |
| 表单 5 分钟、code 60 秒；客户端 pending 10 分钟 | 沿用服务短期凭据规则，客户端 pending 只用于恢复尝试；到期返回消费者认识的终止码并重新登录，不延长旧码。 |
| 未实现原生取消/冷启动、SecureStore、系统浏览器回跳 | 无 Expo/手机运行环境，不能声称设备登录完成；iOS/Android URL 注册和真机正常/取消/重试验收仍待完成。 |
| 未实现公开注册/找回/MFA/组织账户 | 继续已有独立身份/网关登录合同，不从手机端绕过身份验证；新空库的受控离线初始化另批处理。 |
| 非真实部署/网关/模型/手机验证 | 本批在 macOS 上运行 Node loopback 与假网关；Windows/Linux 静态使用跨平台 Node API，无新增 shell/图标/打包资源。未在 Windows/Linux 或新服务器实测。 |

## 验证记录

在 `OLume-cloud-worktrees/account`，Node 22.22.3 / pnpm 10.33.2 / Vitest 3.2.7：

```sh
pnpm exec vitest run apps/account-service/src/__tests__/upstream-mobile/oauthCallback.test.ts --maxWorkers=1
# 原 6 项通过（实施前）
pnpm exec vitest run apps/account-service/src/__tests__/mobile-auth.test.ts --maxWorkers=1
# 新 9 项通过；错误码修正先记录 3 失败，再通过
pnpm --filter @olume/account-service typecheck
pnpm --filter @olume/account-service test --maxWorkers=1
# typecheck 通过；10 文件 / 148 项通过，含原桌面/存储/撤销回归
```

来源字节核对通过：pkce SHA-256 `7a273282d839842ec21058769b3feaf69263ef067c206eb9a86bdedb0594b091`；oauthCallback `172342687acb311b90b5b6228594a70a0cbdc979d70ffe3e3aec4b4f459a5c45`；测试仅替换 import 后 `2d8f49b461061d5c539797f1ba7ad9a01546feb0656789d80a6da64904e74d0a`。

code-simplifier 复核限定本批：回跳规则独立小函数；profile 与撤销共用 requireActor，以相同规则重验可信身份；没有增加通用认证框架或跨模块状态库。公共根文档、根版本、lockfile、共享合同及宿主由总控维护，此专项不改。
