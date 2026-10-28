# 独立登录候选与登录身份边界修复

2026-10-28，专项 A。分支 `codex/account-independent-login-candidate`，工作树 `/Users/horacejett/Documents/OLume-next-worktrees/account-offline`；基线 `a609187d95d7ef6c23faea16b3450527ddb5cac4`。本轮仅收尾已开工的身份边界修复与已有身份独立密码候选，不开启新功能轮次。根版本、CHANGELOG、README/AGENTS 和状态正本由总控整合；本批未部署、未使用真实凭据，也未操作旧生产。

第一批修复提交为 `1479322116bfcb1f8cdc3c73bbb6e0769a61fdc9`，已单独推送并核验远端 SHA；第二批密码候选以该提交为父提交，账户服务版本为 `0.0.7`。第一批的 schema 3 与 113 项测试是当时结果，下文第二批升级为 schema 4 与 119 项。仓库既有上游基线 Cindy `6e12261af3121a1fc8f56a23481f3b99bb32787c` 的身份客户端来源与许可沿用 [BASELINE](../../upstream-parity/BASELINE.md)；本批新增 OLUME 服务端认证行为，不声称移植了上游独立密码系统。

## 第一批：模型绑定不能转移登录身份

**基线存在可复现的身份接管路径。** 攻击者持有 A 的有效 bearer，会话本来允许显式更换模型账户；将其换成攻击者控制的通道 B 后，原实现把 B 的通道密码登录映射到 A 的稳定 owner。若直接基于“当前模型绑定”允许设置独立密码，将延续该接管能力。该问题与独立密码功能分开修复，不等待后者完成。

最小路径经真实生产 Node HTTP 桥和合成适配器复现：

1. A 通过浏览器授权表单、CSRF Cookie、PKCE 换码得到 OLUME bearer。
2. 持有该 bearer，调用 `POST /api/olume/gateway-binding`，提供 B 的通道密码与当前 expectedBindingId。
3. B 用自己的通道密码完成新的浏览器登录与换码。
4. 基线返回 A 原有 membership/owner；攻击者不需要 A 的通道密码。

正式回归已写入 [HTTP 测试](../../../apps/account-service/src/__tests__/http.test.ts)。将生产模块临时切回准确基线、保留同一回归测试后执行，得到 `expected 303 to be 409`，退出 1；恢复修复源码后通过。临时切换只在本工作树进行，finally 恢复；未改基线提交或其他工作树。

| 边界 | 修复路径与行为 |
| --- | --- |
| 固定认证来源 | [contracts.ts](../../../apps/account-service/src/contracts.ts)、[sessions.ts](../../../apps/account-service/src/sessions.ts)：账户持有 `loginIdentities`，以 deployment ID + gateway user ID 定位，完全不按用户名合并。新账户在原有通道验证成功后建立固定来源。 |
| 可更换的模型授权 | `rebind` 只修改模型绑定、会话绑定与推理凭据；不会写入 `loginIdentities`。B 仅被绑定为模型账户时，不能据此登录 A。 |
| 原 owner 保留 | 原 A 再次登录按固定来源命中同一个 subject、membership 和 passportId。若当前模型已换成 B，登录 A 不把模型偷偷换回 A，也不覆盖 B 的模型凭据。 |
| 授权码与模型状态分开 | 换码验证已经认证的固定来源；不再把此时模型绑定的用户 ID 充当认证结果。无模型绑定时可建立身份会话，模型入口仍返回 `GATEWAY_BINDING_REQUIRED`。 |
| 事务与并发 | 继续使用原串行加密事务；并发 register/rebind 不分裂 owner，旧 expectedBindingId 的第二次换绑拒绝。 |
| 存储兼容 | [state-schema.ts](../../../apps/account-service/src/state-schema.ts)、[state-migration.ts](../../../apps/account-service/src/state-migration.ts)、[store.ts](../../../apps/account-service/src/store.ts)：schema 3，新版本读取 V1/V2 并迁移，旧 schema 解析器拒绝 V3，避免旧二进制静默删掉认证锚点。迁移前保存原始 `state.v1-backup.enc` 或 `state.v2-backup.enc`。 |

## V2 迁移的信任限制

V2 仅保存当前模型绑定，没有不可变的历史认证来源。因此迁移只能冻结**当前事实**：保留已有 owner 与现存映射，不能从该映射证明它是原始身份，更不能恢复先前被替换的身份。测试故意用已从 A 换成 B 的 V2 密文，验证迁移保留原 owner、冻结 B，而不谎称恢复 A。

**使用 V2 数据升级前必须由操作者确认现存映射可信。** 若有会话泄漏、恶意换绑或身份归属争议，须通过独立可信证据处理后再迁移；本候选没有自动猜测、按用户名合并、复制旧密码/哈希或访问旧系统。当前新服务未部署，此处仍是未来上线前提。自动备份能保留证据，不能修复过去的身份接管。

回退旧二进制需要恢复对应升级前密文及正确密钥，并接受丢失升级后变更的影响；不可让 V2 二进制读写 V3。原有离线恢复会清除快照会话，避免复活旧令牌；不能把“有备份”描述为任意无损降级。

## 验证

在工作树根目录，工具 PATH 为 `/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH`：

```sh
pnpm --filter @olume/account-service exec vitest run src/__tests__/http.test.ts -t 模型换绑不能转移登录身份 --maxWorkers=1 --minWorkers=1
pnpm --filter @olume/account-service exec vitest run --maxWorkers=2 --minWorkers=1
pnpm --filter @olume/account-service typecheck
```

- 第一条在准确基线失败，在修复后通过；原最小复现另用真实 loopback HTTP 确认 owner 相等。正式用例保留攻击后的再次登录断言，不只检查活跃会话。
- 修复后账户包 7 文件、113 项通过，退出 0，总耗时 1.79 秒；HTTP 文件 204 ms，存储文件 267 ms。全部合成数据；真实 Node HTTP、假网关与真实加密临时文件，不涉及 Electron 或外部服务。
- 新的 [存储测试](../../../apps/account-service/src/__tests__/store.test.ts) 覆盖 V2 原密文/owner 保留、备份冲突、迁移 rename 失败、锁释放与恢复、并发换绑/登录。原 V1、刷新轮换、退出、旧会话恢复、备份恢复及 owner 隔离回归继续通过。
- 账户包 typecheck 通过；使用 code-simplifier 复核本次代码，保持现有 register/rebind/issue 分工，没有顺带重构客户端。
- 账户服务 patch 版本 `0.0.6`；未安装依赖、修改锁文件、运行完整桌面类型检查、启动真实应用、发布或迁移真实数据。

## 第二批：已有身份独立密码候选

**已实现并完成本地合成验收，未部署。** 入口复用现有 PKCE 浏览器授权页：已有身份输入本次新验证的原登录通道密码，显式设置独立登录名和密码。此后独立密码登录、换码、`/me` 和刷新只访问 OLUME 账户服务及其存储。原通道登录仍可用，模型账户重新授权仍是另一个显式操作。

| 行为与实施状态 | 源码与证据 |
| --- | --- |
| 已实现：新验证原登录来源才能设置密码 | [new-api.ts](../../../apps/account-service/src/new-api.ts) 的 `authenticateIdentity` 只验证本次用户名/密码，不查找或创建网关 API Key；MFA/禁用结果不绕过。[sessions.ts](../../../apps/account-service/src/sessions.ts) 按固定 deployment + gateway user ID 与区域查找现有 owner，不创建新 owner、不按登录名合并，也不接受 bearer 替代新验证。 |
| 已实现：持久凭据与会话撤销原子提交 | `enrollPassword` 在同一串行事务内设置凭据并撤销该 owner 所有已有会话。已设置则返回 409，不能覆盖；登录名冲突不合并。落盘失败保留原凭据和会话；事务执行前重验授权有效期/取消信号。成功后走原一次性授权码与 PKCE 换码，凭据 revision 再次检查。 |
| 已实现：独立密码核验与资源边界 | [passwords.ts](../../../apps/account-service/src/passwords.ts)：Node 标准库异步 scrypt，`N=131072, r=8, p=1, maxmem=160 MiB`，随机 16 字节盐、32 字节哈希、`timingSafeEqual`、`scrypt-v1` 标记；不存在的登录名仍执行同参数 dummy KDF。每进程最多 2 个 KDF，超额 429/Retry-After，不建立无限队列。 |
| 已实现：登录名、密码与限流 | 登录名为不区分大小写的 3–64 位 ASCII，密码 NFC 后按 Unicode 码点计 15–128 字符，允许空格，不要求字符类别组合；拒绝空白、单字符重复、等同登录名等简单输入。`service.ts` 保留每来源 30 次/10 分钟、每登录名 10 次/10 分钟，密码/通道命名空间分开；授权请求另限 60 次/10 分钟。来源限流沿用 HTTP 桥的可信地址，不信任转发头。 |
| 已实现：可恢复的浏览器错误 | [login-page.ts](../../../apps/account-service/src/login-page.ts)、[service.ts](../../../apps/account-service/src/service.ts)：登录名占用、已设置密码、无效密码、错误账户、限流等均返回带说明的 HTML 表单与稳定 `X-Auth-Error`，不回填密码；限流含 `Retry-After` 和等待秒数。过期但上下文/Cookie 仍可验证时可显式重新打开；Cookie 丢失、服务重启或请求无效时提示回应用重新登录。API 错误继续用 JSON。 |
| 已实现：明暗主题与真实浏览器同源提交 | 页面无脚本/浏览器存储，使用 CSS 语义变量。真实 Chromium 发现旧 `no-referrer` 令 POST `Origin:null` 被拒绝；表单页改用 `same-origin`，回调 303 保留 `no-referrer`。CSP 同源表单、CSRF Cookie/隐藏值、回调白名单与 PKCE 保留。 |
| 已实现：schema 4 兼容与恢复 | [state-schema.ts](../../../apps/account-service/src/state-schema.ts)、[state-migration.ts](../../../apps/account-service/src/state-migration.ts)、[store.ts](../../../apps/account-service/src/store.ts)：V1/V2/V3 读取并迁移到 V4，先保存对应原始密文备份；V3 解析器拒绝 V4，防止静默丢弃密码。哈希留在既有 AES-GCM 服务端密文，重启/备份恢复后同 owner 登录，恢复不会复活快照会话。V2 信任限制仍适用。 |

上述是 OLUME 自有增量，不属于新增上游移植项，故不以 `direct-port` 或 `adapted-port` 冒充来源；上游已有客户端认证合同保持不变。

### 客户端真实入口与模型失败隔离

源码核对的实际入口为 [LoginPage.tsx](../../../apps/desktop/src/renderer/components/login/LoginPage.tsx) 的 account 浏览器按钮 → [authManager.ts](../../../apps/desktop/src/main/authManager.ts) `runLoginAction` → 系统浏览器、loopback callback、PKCE 换码 → `finishFreshLogin/completeLogin`。`completeLogin` 持久化身份、提交 owner 并通知监听器，不等待模型凭据。既有 [model-access/index.ts](../../../apps/desktop/src/main/model-access/index.ts) / [credentialsSync.ts](../../../apps/desktop/src/main/model-access/credentialsSync.ts) 在认证变化后异步同步模型凭据；模型失败更新模型状态，不撤销已经提交的身份。服务返回的 email 为空，不触发按邮箱域发现组织的额外路径。

真实 loopback HTTP 测试使用共享 `@cindy/auth-client` 完成授权码交换、`/me`、刷新与退出。网关完全离线后，独立密码仍得到原 membership，凭据端点返回 OLUME 代理凭据而不访问网关；随后模型目录 502，`/me` 仍为 200。已有模型重新绑定/轮换、owner 与账号边界测试继续通过。**此处客户端主进程为源码链路核对，浏览器与 HTTP 为执行验证；未运行 Electron，不能称为完整桌面端到端验收。**

### 第二批最终验证

工具环境为 Node `22.22.3`、pnpm `10.33.2`、Vitest `3.2.7`，沿用前述 PATH；未安装依赖、修改 lockfile 或重建 ABI。

```sh
pnpm --filter @olume/account-service exec vitest run --maxWorkers=2 --minWorkers=1
pnpm --filter @olume/account-service typecheck
pnpm --filter @olume/account-service exec tsx scripts/login-browser-check.mts "$PWD/.codex-audit/account-independent-login/ui-final"
pnpm check:dev-docs
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
git diff --check
```

- 账户包 7 文件、119 项通过，总耗时 3.82 秒；HTTP 21 项/3090 ms、存储 14 项/1157 ms，单文件执行均小于 5 秒。账户包 typecheck 通过。
- HTTP 新增证据包含新验证只调用 `/api/user/login`、既有会话撤销、窃取 bearer 后换绑不能设置密码、重复设置拒绝、其他 owner 登录名冲突、错误密码/未知登录名、限流 HTML、网关离线身份与模型失败隔离。
- 存储证据使用真实 scrypt 与 mkdtemp 加密文件：V3 原密文备份、V4 拒绝旧解析器、重启与运维 backup/restore、原 owner 不变、旧会话不复活、异区域拒绝、磁盘失败回滚、取消/过期拒绝、并发唯一性和失效 revision。未读取用户目录或生产状态。
- [login-browser-check.mts](../../../apps/account-service/scripts/login-browser-check.mts) 是可复现的生产 HTML/HTTP/PKCE 集成检查，复用 Desktop 已有 `playwright-core` 开发依赖。Chromium `148.0.7778.96` 的 Light/Dark × 1280/390 px 四组通过；隔离浏览器上下文，页面请求仅允许本次 loopback；覆盖设置密码、错误后再提交、网关离线同 owner 登录、过期重新打开、缺失 Cookie 返回应用、无页面异常与水平溢出。目检 Light 390 px 与 Dark 1280 px 的错误页，文字/表单可见，无水平溢出。临时截图与机器结果位于 `.codex-audit/account-independent-login/ui-final/`，关键结论保存在本报告。
- `check:dev-docs` 10 项通过，`git diff --check` 通过；提交按 `git commit -s` 保留 DCO，合入方仍须核验其最终提交及共享文档整合结果。
- `check:test-hygiene` 默认基准 `origin/main` 在本仓不存在，首次退出 2；使用实际整合分支 `codex/olume-foundation` 重跑通过，363 个文件在基线内。基线文件未修改，也未关闭检查。
- code-simplifier 复核限定本批：页面从路由中独立、HTML 表单与恢复提示分开；原网关登录与新增身份验证共享认证解析；V3/V4 共享身份唯一性验证函数，不二次解析整个历史状态。没有修改桌面功能或引入额外状态框架。

### 保留限制与整合说明

首次设置独立密码仍须原登录网关可用且固定认证来源可信；网关永久不可用又未预先设置密码的已有用户，不能仅凭 bearer 创建独立密码。本候选不提供从旧产品密码/哈希复制、猜测历史归属或按用户名合并的捷径。登录后可独立于模型网关，仍依赖 OLUME 账户服务、加密状态和密钥可用，不是客户端完全离线认证。

开放注册、密码修改/找回、邮箱重置、MFA、独立安全通知、完整常见/泄露密码 blocklist 和失去所有可信验证来源后的恢复尚未实现；页面明确当前密码不能修改或找回。基础长度规则不能当作完整密码安全体系。部署仍是单进程加密文件；多副本、生产边缘限流、容量和监控未经验证。设置完成但客户端未收到结果时，不自动重试修改；用户可用刚设置的密码重新登录。V4 降级须恢复升级前密文并接受之后变更丢失，不能把旧二进制直接指向新文件。

一手资料核验于 2026-10-28：[Node 22 scrypt](https://nodejs.org/docs/latest-v22.x/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback) 支持异步 KDF 与内存上限；[OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 提供所采用的 scrypt 参数基线；[NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) 给出长度、Unicode 与新认证器绑定要求。采用其中部分原则不表示已达到其认证等级或全部要求。

未执行真实网关、用户凭据、付费模型/ASR/IM、生产部署、Electron、Windows/Linux 浏览器或移动端验收；当前网页仅中文。根与账户服务 AGENTS/README 中“无独立密码”的现状描述，由总控合入时同步为“已有身份可显式设置独立密码；注册、修改/找回、MFA 未实现”，并保留 V2 信任限制与真实验收缺口。专项不改共享状态正本，不开启下一轮。
