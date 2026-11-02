# 独立账户后续最小范围：开通、找回与组织（2026-11-03）

只读评估基线：云26 / account26，`aadb8983c217b9f3194b6151efa3e4d8cd6f6d35`。未增加路由、启用注册、改真实账户或产生生产凭据。结论：**受限管理员开通已存在；预先登记的本地恢复码和邀请开通可在现有独立账户链上开发；邮件找回确需可信投递及已验证邮箱；组织发证确需可信成员/授权来源，但该来源不必是第三方 API。**

建议下一批先做“纯本地个人账户恢复码”，再做“默认关闭的邀请开通”。开放注册、邮件身份、真实组织与 SSO 不混入这两批。源码指纹见 [manifest](account-next-scope/manifest.json)。

## 现有能力与源码映射

| 行为 | 当前入口、持久化与验证证据 | 判断 |
| --- | --- | --- |
| 首个独立身份 | `account-bootstrap.ts:runBootstrapOperation` 只对停机空 V5 库生成个人 account/membership/passport UUID；`account-bootstrap.test.ts` | 已有，不是注册或找回接口 |
| 后续个人账户开通 | `account-lifecycle.ts:runAccountLifecycleOperation/createAccount`；`operations-cli.ts`；受限 `olume-account-admin account-create` | 已有，无邮件或模型网关依赖；要求停机和独占锁，不覆盖同名密码 |
| 密码与存储 | `passwords.ts` 的登录名规范化、scrypt-v1、随机盐及有限并发；`store.ts` 的 V5 加密单文件与串行原子事务 | 可以复用，不需新依赖或数据库 |
| 实际登录 | `service.ts` authorize/submit/token → `sessions.ts:passwordLogin/issue` → 原客户端 PKCE；`account-lifecycle.test.ts:83` 覆盖第二用户、重启刷新和不访问网关 | 独立账号已有用户可达登录链 |
| 改密、全部资源会话退出 | `account-security.ts` 要求当前个人会话和独立密码，凭据 revision CAS 与本人会话删除一起提交；`account-security.test.ts` | 已有；这不构成忘记密码后的身份证明 |
| 首次绑定独立密码 | `service.ts` 的 enroll 重新验证原网关身份，`sessions.ts:enrollPassword` 拒绝已有密码 | 不是找回；不能去掉 `PASSWORD_ALREADY_ENROLLED` 变成覆盖后门；纯本地账号没有原网关身份可验证 |
| 邮箱/短信 | providers 返回 `email:false/phone:false`；AccountRecord 无 verified-email/挑战/投递状态，开户 email=null | 邮件重置及验证邮箱注册均未实现 |
| 组织与身份切换 | AccountRecord 只有一个 membership；开户只生成 personal；`packages/auth-client/src/client.ts` 已有 account membership 列表/exchange/refresh/logout 消费者，但 `service.ts` 无这些宿主路由 | 组织目录及多身份产品链未实现；类型允许 org 不等于服务已支持 |
| Connection JWT | `connection-tokens.ts` 要求现存 org membership、注入的 authorize、独立 signer；`services/runtime.ts` 未提供它们 | wire 模块已接线且默认关闭，不能靠个人 owner/email/网关绑定推导组织 |
| 恢复防回退 | `account-security-restore.ts` 比较密码凭据，`account-status.ts` 比较停用/代次；`full-backup.mjs` 仅新目标恢复并清空会话 | 新凭据类型必须同步扩展这些守卫，不能只改在线 API |

本次阅读了上述实现及对应 BDD；没有重跑历史账户套件，也不把方案写成测试通过。可沿用的既有回归文件为 `account-lifecycle.test.ts`、`account-security.test.ts`、`account-security-restore.test.ts`、`account-status.test.ts`、`connection-tokens.test.ts` 及真实 HTTP/全冷备验收。

来源区分：根 `docs/SOURCES.md` 记录认证协议包既有源为 Cindy `6e12261af3121a1fc8f56a23481f3b99bb32787c`；后续 Connection 消费者专项另锁 v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。不能把整份 auth-client 都标成 v121。私有 auth-server 不公开，OLUME 开通/恢复方案属于自有合同；正式实施前应按复用门禁再锁定完整消费者链和当轮正式版本，不以此评估冒充新一轮移植完成。

## 不依赖外部服务的下一批：纯本地个人账户恢复码

状态 `not-started`，技术上可执行。初批明确限定 active、personal、有独立密码且没有外部 loginIdentities 的账号；混合网关身份、组织账号及已遗失全部证明的旧账号不在此范围。这避免把恢复密码默认为替换原网关/企业认证政策。

最小用户行为：本人在账户安全入口用当前密码登记/轮换恢复码并明确保存；忘记密码时在受控登录页提交登录名、预先保存的恢复码和新密码。成功后通过普通 PKCE 重新登录，不直接返回替代会话。没有预先保存的码且忘记密码时仍无法自助找回，不能用仍存活的 bearer、membershipId、显示名或模型凭据冒充恢复证明。

实现边界：

1. A 新增专用恢复模块和 BDD，复用原密码生成、状态事务及限流，不把恢复逻辑塞进 `enrollPassword()`。密钥材料采用现有 Node crypto；码只显示一次、不进 argv/日志/URL/浏览器存储，持久态只存不可逆校验值与代次/消耗状态。
2. 登记/撤销由当前会话加当前密码证明授权；重置由预先登记的码授权。一次事务完成码的单次消费、新 passwordCredential/revision、其余恢复码失效及本人全部资源会话删除；写盘失败全部不变，异步 KDF 后再次核对状态/代次。
3. 所需持久字段进入下一版加密 state schema，由根分配版本并接迁移；初始迁移不自动发恢复码。不能拆成第二个独立 JSON 后靠两次写入模拟原子消费；现有 V5 loader 不能无版本保护地忽略新安全字段。
4. 正常重启保留已登记且未消费的码；原地恢复拒绝回退恢复凭据/代次。全冷恢复建议显式失效全部恢复码，待核对恢复目标并正常登录后重建，避免旧快照复活已消耗的码；不能据此宣称快照之后的密码/停用决定自动恢复。`operations.ts`、全冷备 schema 校验、固定运维 wrapper 的 schema 合同与发布说明须同步由根接线。
5. 用户可达入口由客户端安全页与账户托管登录页接通；未接入前只能交付模块候选，不能宣称找回功能完成。默认不开新找回渠道，不触碰既有真实密码。

验收至少包含：当前密码错误/退出/停用拒绝登记；不存在的登录名和错误码不泄露账号是否存在；轮换后旧码拒绝；两个并发重置只有一次成功；取消、写盘失败和响应丢失可解释；成功后旧密码/旧会话/旧密码授权 code 失效；正常重启可用；完整冷恢复不复活旧码；UI 中明确“必须预先保存”。用合成账户和随机 loopback 跑，不执行生产恢复。

安全参考只用于通用原则：OWASP 要求恢复证明与账号绑定、随机生成、安全保存、使用后失效，并建议重置后走普通登录及处理旧会话；其离线恢复方式说明并非必须邮件通道。这里的范围限制、schema 和恢复策略是 OLUME 设计建议，不是上游私有合同。[OWASP Forgot Password Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)

## 后续一批：邀请开通个人账号

状态 `not-started`，可本地开发，无需 SMTP。当前 `account-create` 已解决受限人工开通；新价值是让持邀请的人自己设密码，而非管理员代设。它仍然不验证邮箱或现实身份。

- 模式仅 `closed` / `invite`，默认 `closed`；所有新请求均以明确启用为前提。邀请码是限定用途的高熵一次性秘密，生成权不授予普通个人 bearer，默认不向公网提供任意注册。
- 邀请发行/撤销先形成严格本地管理合同，审核具体入口后由根接入；既有七动作 sudoers 不包含这些动作，不能借任意脚本/参数绕过。分发可先由管理员独立交付，不伪报已发邮件。
- 兑换沿用登录名、密码强度、个人 membership 和当前区域规则；密码 KDF 可在事务外，事务内必须重查邀请当前状态/到期/撤销并同时消费邀请和创建账户。请求不能提供 accountId、role、kind 或 orgId。
- 持久邀请与账号创建必须同一原子状态；并发只创建一人。响应未知时不凭重试创建第二账号，先尝试既定登录名的普通登录；已消费邀请不能用不同密码重新兑换。正常重启保留未到期邀请，冷恢复全部失效邀请，不复活旧消费记录。
- 验收包括默认关闭、邀请伪造/过期/撤销/重放、同名冲突、并发兑换、写盘失败、重启及全冷恢复；真实用户自行开通的托管页面和 PKCE 后续登录一起验收。

开放注册无邮件在技术上也可开发，但不是本轮默认产品决定；需要独立确定准入、容量与滥用控制，再明确开启。不能因存在匿名 HTTP 路由或 `sessions.register()` 的名称就认定已授权开放注册。

## 确需外部材料或真实来源的部分

| 能力 | 可以先完成的源码 | 真实启用仍缺什么 | 状态 |
| --- | --- | --- | --- |
| 邮箱绑定、邮件验证码或找回链接 | 严格挑战状态机、哈希单次 token、投递接口注入、合成 sender、重试/超时与撤销测试 | 已验证且未被替换的恢复邮箱、实际 SMTP/API 投递凭据、可信发件域与真实收件验证；单有 email 字符串不够 | blocked：当前无可信邮箱与投递渠道 |
| 原网关身份恢复 | 可复用固定 deploymentId + gatewayUserId 的重新证明能力 | 明确的恢复政策与仍可用的原身份源；纯本地账号无该身份，不能自动套用 | not-started；非最小本地恢复批次 |
| OLUME 自建组织目录 | 组织、成员、角色、成员状态/代次、精确 audience 授权及不可复活的 revision；原子文件存储和只读 authorize adapter 可先做合成验证 | 谁能创建组织/任命 owner、真实 account/passport 到 membership 的绑定和撤销流程；可信管理来源尚不存在 | blocked：真实授权事实与治理合同缺失，并非强制第三方 SaaS |
| 企业 SSO/目录同步 | 适配器接口、合成目录与撤权竞态测试；可复用公开客户端发现/切换合同 | 实际企业 IdP/目录配置、租户及成员标识、回调信任与停用规则；自报邮箱域名不是成员证明 | blocked |
| Connection 真正启用 | 已有受限 JWT 模块可挂真实 authorize；独立签名 keyring 和接收端验签/在线撤销可先写合成验收 | 上述目录、独立持久 signer、接收服务可信 issuer/JWKS/audience 与撤销约定 | blocked；保持503，不能复用登录密钥或名片 keyring |

组织部分不能止于填充 `kind:'org'`：当前内部 ownerId 和业务数据按账户隔离，单 membership 模型没有身份切换及租户边界。后续必须先固定 passport、个人 membership、组织 membership 和资源归属的对应关系，再补 accountToken/身份列表/exchange/刷新/退出、角色降级和离职撤销。原个人 membership 与已存业务 owner 不应被静默改写。若选自建目录，可以没有外部企业 API；但生成合成组织数据不等于拥有真实组织授权。

## 具体交接与文案债务

A 可在下一个独立源码批次承担恢复模块、账户托管页、行为测试及状态迁移候选；根串行整合 shared state、公共宿主、冷备、版本与权限合同，客户端负责人接安全入口。该评估只选范围，没有授权生产开关或新增 sudo 动作。新增持久安全字段必须与根确认版本归属，避免并行分支各自定义 V6。

源码另有一项已证实的文案滞后：`login-page.ts` 的网关 enroll 分区仍写“当前不提供密码找回或密码修改”，而改密 API 已存在；`apps/account-service/AGENTS.md` 仍提 V4 和未实现密码修改。应在有文档修改授权的整合批次修正，并保留“找回尚未实现”。本次未编辑这些共享文件。
