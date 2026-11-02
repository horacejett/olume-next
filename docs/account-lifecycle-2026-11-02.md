# 账户生命周期与离线多账号开通（2026-11-02）

后续状态：本报告保留 V4 批次证据；持久停用/恢复与当前格式已在 [V5 专项](account-status-v5-2026-11-02.md) 实现，旧版本边界不再代表当前源码。真实固定维护入口仍待总控接入。

实施前基线：Cindy [v0.1.121](https://github.com/makecindy/cindy/releases/tag/v0.1.121)，固定 commit `727afb1ad6902176e2ec55254154b900c489a998`。2026-11-02 核验官方 API 与固定 LICENSE 为 Apache-2.0；仓库身份 makecindy/cindy confirmed，API 快照 stars=8984、pushed_at=`2026-11-02T12:10:23Z`，记录核验时间 `2026-11-02T12:31:53Z`。星数不作成熟度评分。读取固定源码，不以功能名称或发行说明替代分析。

本专项只修改账户独立模块、operations CLI、测试和本报告；不修改 http-server、build-release、根 runtime、版本、共享文档或真实账户。只在当前专项工作树和合成临时目录执行，不使用旧生产网关。

## 源码映射与实施前结论

固定快照的 apps 只有 desktop、mobile、cindy-headless 和 android-platform-tools-bin，未包含 auth-server 服务端实现。公开 auth-client 暴露 OTP、社交/SSO、账户选择、refresh/logout 和注销确认合同；不能据此声称已经复制了私有注册、邮件投递或账户找回后端。

| 行为 | v121 公开源码/原测试 | OLume 现有或本批目标 | 实施状态 |
| --- | --- | --- | --- |
| 桌面邮箱/手机发码、验证与登录结果 | `renderer/components/login/LoginPage.tsx` → `hooks/useLogin.ts` / `contexts/AuthContext.tsx` / `lib/authService.ts` → `preload/preload.ts` authDispatchLoginAction → `main/bootstrap-electron.ts` auth:dispatch-login-action → `main/authManager.ts` request-code/verify-code → `packages/auth-client/src/client.ts`；client.test.ts、loginScenarios.test.ts | 现有账户服务仅支持自身 password/PKCE 合同；本轮不接邮件/SMS/CAPTCHA | `not-started`：公开自助入口与外部发送能力未实现 |
| 手机验证码、取消与登录代次 | `apps/mobile/app/(auth)/login.tsx`、`src/auth/AuthContext.tsx`；发码后才提交 realm，取消 CAPTCHA 不发码，过时代次不接受结果 | 本轮不改客户端；不把合成服务函数测试当手机验证 | `not-started` |
| 浏览器 PKCE、一次性授权码、恢复与超时 | `packages/auth-client/src/client.ts` exchangeAuthorizationCode/pollDesktopAuthorization、桌面 authLoopbackCallback/authHostedCallback、手机 oauthCallback/pkce | 现有 `service.ts` / `auth-redirect.ts` / `sessions.ts` 和原 mobile-auth/account-bootstrap 测试 | `intentional-divergence`：OLume 本地密码页面与自有身份服务器，保留已实现 PKCE 合同 |
| 多账户与身份隔离 | client.ts selectAccount/account membership、桌面 authManager.ts owner/realm/vault、手机 mobileAccountVault.ts/secureStorage.ts | `account-lifecycle.ts` account-create → 原 passwords/store → `operations-cli.ts`；`account-lifecycle.test.ts` 第二用户真实 Request/Response PKCE、重启刷新、UUID/密码/绑定隔离 | `intentional-divergence`：离线受控追加个人身份，未实现上游公开 OTP 注册、账户选择或组织能力 |
| 会话刷新/退出/注销后清理 | client.ts refresh/logout/logoutAccount/account deletion；桌面 authManager.ts 与手机 AuthContext.ts 的撤销及本地清理 | `account-lifecycle.ts` account-revoke-sessions → 原加密原子存储；`sessions.ts` authenticate/refresh/inference；专项测试跨设备/issuer 旧令牌失效、另一账户继续使用 | `intentional-divergence`：按 UUID 离线撤销全部会话；不等同账户注销、停用或数据删除 |
| 找回/恢复 | `main/authCredentialRecovery.ts` 是 macOS keychain 暂时不可读后的进程恢复；client.ts 未提供密码重置 API | 不把本地 keychain 恢复当成邮件找回；不提供管理员覆盖原密码 | `blocked`：缺明确找回合同、外部投递与身份再验证能力 |
| 持久账户停用 | 公开客户端能处理 ACCOUNT_UNAVAILABLE 等结果，未公开服务端停用存储 | 现有 V4 无停用字段；passwordLogin/issue/active 不检查停用状态 | `blocked`：限定范围内不能既保留密码又阻止再次登录，需格式和会话运行时扩展 |

现有 `account-bootstrap.ts` 在 accounts/sessions/bindings 非空时拒绝，因此**第二个独立用户不能通过 bootstrap 开通**。V4 允许多个独立 passwordCredential 与空 loginIdentities；创建新 UUID 账户可复用既有密码、加密与原子存储，不必绑定旧网关用户。离线撤销可删除目标 UUID 的所有 session，既有 access/refresh/inference 均查持久会话，重启后会拒绝；这不等于停用，原密码仍可再次登录。

停用不能通过清空/改写密码、改 region、移除账户或添加无人读取的 sidecar 伪装实现。至少需要 AccountRecord/state schema 的可追溯状态、sessions 的登录/签发/refresh/authenticate/inference 拒绝，以及旧 loader 不能静默丢掉停用字段的版本策略；还会影响 full-backup 的 schema 校验。这些超出本轮新模块/operations 范围，留待总控分配，不自动修改。

## 实施前原测试

从固定 commit 提取完整 `packages/auth-client` 19 个文件至 `.codex-audit/account-lifecycle-v121`，复用本仓已安装且锁定的 zod 4.3.6、Vitest 3.2.7，不安装依赖、不改原源码/测试。显式临时 Vitest 配置只调整在服务仓的测试发现路径：6 文件 **131/131** 通过，含 client 56、loginScenarios 37、emailLoginDiscovery 28、accountMetadata 3、ssoOrgHistory 4、email 3。

初次只指定 --root 时继承服务仓 include，显示 No test files found；随后显式提供临时 config 重跑成功，没有修改断言。这是公开客户端合同测试，不是私有服务、实际发码、Electron/手机或 Linux 部署验收。

```sh
pnpm exec vitest run \
  --root .codex-audit/account-lifecycle-v121/packages/auth-client \
  --config /absolute/worktree/.codex-audit/account-lifecycle-v121/vitest.config.mts
```

## 本批结果与运维合同

**部分完成**：服务代码已能追加第二位及后续本地身份，并按 UUID 撤销全部会话；未操作任何真实账户或部署本批新命令。无需旧网关、外部邮件或 SMS 凭据。首位用户仍使用原 `bootstrap-account`，新命令拒绝未初始化目录、空库和 V1/V2/V3，不自动迁移。

`account-create` 接收严格 JSON `{login,password,displayName}`；`account-revoke-sessions` 只接收 `{accountId}`。两者都只接受命令名与一个配置绝对路径，输入从非 TTY 标准输入读取，上限 4 KiB，拒绝额外字段和 argv。配置不继承进程环境。新建时登录名先 trim/lowercase，重复全库密码登录名在哈希前拒绝，不允许指定 UUID、重置原密码或授予管理权限；membership 的 owner 是个人账户合同角色，不是服务器管理员。

新身份使用原 `createPasswordCredential` 密码规则与 scrypt，只存随机盐和哈希；accountId、membership.id、passportId 独立生成 UUID。新账户不含网关认证锚点或模型绑定。同名外部网关身份不因此合并，后续模型绑定仍走已有显式验证流程。已有账户、密码 revision、认证锚点、模型绑定、部署和会话不因追加身份改变。

两命令复用原 `service.lock`，必须在服务停机后执行；已有锁（包括残留锁）一律拒绝，不自行删除。仅接受与配置同区域的已初始化 V4，混合区域状态也拒绝，避免误指向数据目录。网关部署 ID/URL 一致性复用启动校验，但丢弃其克隆结果，离线命令不新增部署。验证全部通过后 AES-GCM 加密、原子写入；失败释放本次锁，原密文保持不变。无会话的重复撤销返回 0，不重写密文。

撤销范围是目标 UUID 下的所有设备、所有 issuer 和 refresh 重试状态；账户、密码、绑定和其他账户会话保持原样。重启后 access JWT、refresh、inference token 都依赖现存 session，因此被撤销令牌拒绝。**原密码仍能再次登录**。本批没有新增 `account-disable`、公开 HTTP 管理接口、密码找回接口或能力宣告。

源码 CLI 调用形式（仅用于已经有合法运行身份的维护环境，路径均为占位，不含真实凭据）：

```sh
node /absolute/release/operations.mjs account-create /absolute/account.env < /secure/operator-input.json
node /absolute/release/operations.mjs account-revoke-sessions /absolute/account.env < /secure/account-id.json
```

`operator-input.json` 应由操作员安全准备并按其凭据保管流程处理，不能把密码写进命令行或 shell 历史。成功只输出 operation/status/region/accountId 和撤销计数，失败沿用固定中文错误与退出码 1，不回显登录名、密码、哈希、密钥或绝对路径。

总控已通知 Ubuntu 通用 bootstrap sudo 被删除，当前固定 helper **未授权这两个新命令**。上述源码调用不是新增 sudo 授权，也不能据此认为 olume-admin 可以调用任意 olume Node。真实开通仍需总控在已收窄运维边界内安排执行路径；本批不新增 host root 文件，不登录服务器，不调整 sudoers。

## 验证证据

BDD 先添加六组行为测试，新模块不存在时得到预期模块缺失失败，然后实现并运行通过。扩充非空合成模型绑定后，原账户、模型绑定和真实可用的合成 inference token 均纳入保持/撤销断言，没有只对空对象比较。全部输入、账户、网关、密钥、目录为测试合成内容，不访问真实网关或生产环境。

| 命令 | 结果 |
| --- | --- |
| 上述固定 v121 auth-client 原测试 | 6 文件，131/131 通过；原断言未改 |
| `pnpm exec vitest run apps/account-service/src/__tests__/account-lifecycle.test.ts --maxWorkers=1` | 6/6 通过；包含原 PKCE Request/Response 与独立 build-release 产物子进程 |
| `pnpm exec vitest run apps/account-service/src --maxWorkers=2` | 初次 13 文件，170/170 通过；独立会话复核 hook `60cad4c122fe5da24356ecda126179fe98f45771` 合并后最终 14 文件，176/176 通过。包含扩充后的本批 6 项与原 bootstrap、HTTP、store、移动合同、可信反代等回归 |
| `pnpm --filter @olume/account-service typecheck` | 通过 |
| `pnpm exec tsc -p tsconfig.json` | 通过 |
| `git diff --check` | 通过 |

专项场景：不同身份和密码隔离；重启刷新；规范化重名/弱密码/非法名/额外字段/超量或畸形 JSON/未知 UUID/不支持命令拒绝；旧格式/空库/错误密钥/区域不符/已持锁拒绝；rename 失败不出现半写账户或半撤销，重试成功；跨设备与 issuer 撤销 access/refresh/inference 后另一用户三类令牌继续工作；原密码可重新登录；CLI 成功与失败均不泄密且忽略隐式配置。

code-simplifier 复核限于本次新模块和 CLI：以命令分发函数替代随新功能增加的嵌套条件分支，使用早退出、现有 Region 类型和原密码/存储函数；未引入依赖、通用框架或无关重构。未复制上游私有后端代码，不新增第三方许可证负担，原协议包的 Apache-2.0 来源保留。

macOS 上已实测原测试、账户服务合成 HTTP、文件持久化和发布产物 CLI。Windows/Linux 仅静态核对 Node 路径/API、无 Shell 拼接、无进程终止/图标/平台资源变更、既有 operations 打包入口自动包含新模块；尚未在这两平台执行本批命令，未执行 Electron/手机 UI 或真实用户开通验收。现有 Ubuntu backup/TURN 验收不能替代本批账户验证。

## 保留差异与下一批边界

1. 公开自助注册、邮件/SMS 找回、验证码发送和 CAPTCHA：`not-started` / `blocked`，需要公开合同、外部发送配置、限流与身份再验证。未以离线开通替代这些功能。
2. 持久停用及恢复：`blocked`，需扩展状态模型、版本迁移/旧 loader 拒绝策略、登录/签发/refresh/鉴权/推理全链检查和 full-backup 格式验收；不通过撤销一次会话伪装实现。当前明确限定范围未允许修改这些文件。
3. 运维可达性：代码和独立 CLI 可重复验证，但服务器固定授权尚不包含本批命令，因此尚不能宣称真实用户流程交付完成。
4. 回退：本批保持 V4，移除新 CLI 不会抹除已创建身份；原运行时仍可登录新身份。撤销不提供“恢复旧令牌”，用户须重新登录；不自动恢复旧账户快照或删除新增账户。后续公开入口可复用现有 UUID 和密码合同，不自动迁移真实数据。

根版本、CHANGELOG、AGENTS/README 与共享项目状态由总控集成时维护；本专项按分工未修改。
