# 独立登录候选与登录身份边界修复

2026-10-28，专项 A。分支 `codex/account-independent-login-candidate`，工作树 `/Users/horacejett/Documents/OLume-next-worktrees/account-offline`；基线 `a609187d95d7ef6c23faea16b3450527ddb5cac4`。根版本、CHANGELOG、状态正本由总控整合。本报告首先交付可独立审查的身份漏洞修复，独立密码随后继续；本批未部署、未使用真实凭据，也未操作旧生产。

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

## 独立密码：下一候选边界

实现继续建立在第一批修复之后。最小入口是现有 PKCE 浏览器页面：已有身份输入**本次新验证的原登录通道密码**，显式设置独立登录名和密码；仅持有 bearer、刷新后的会话或新换模型账户不能绑定认证器。此后独立密码登录和刷新只访问 OLUME 身份存储，模型绑定/额度失败不得阻断身份登录。原通道登录保留。

哈希方案已核对一手资料：[Node 22 scrypt](https://nodejs.org/docs/latest-v22.x/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback) 提供标准库异步实现与内存上限；[OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 给出 scrypt 参数基线；[NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) 给出单因素密码长度和新增认证器的认证要求。计划采用随机盐、scrypt、固定参数版本、有界并发及速率限制；引用这些原则不等于宣称达到 NIST 认证等级或已经完成密码功能。

开放注册、邮箱重置、MFA、外部邮件/独立通知、已有身份失去所有可信验证来源后的恢复方案仍未实现，也未擅自作首发承诺。它们不阻止上述最小候选的离线开发与验证。后续必须补充独立密码实际 HTTP、加密重启/恢复、失败、限流、owner 隔离证据，再单独提交。
