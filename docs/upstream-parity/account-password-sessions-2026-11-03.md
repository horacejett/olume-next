# 独立密码修改与本人全部会话撤销（2026-11-03）

本批是**稳定服务候选，产品链部分完成**：只交付新模块、测试、专项报告和精确接线补丁。未修改正式宿主、客户端或真实账户，未部署。正式客户端入口仍需总控接入，不能把候选API视为用户已经可达。

## 固定上游与源码链

上游为 [makecindy/cindy v0.1.121](https://github.com/makecindy/cindy/tree/727afb1ad6902176e2ec55254154b900c489a998)，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；2026-11-03再次核验GitHub正式release仍为该版本。未发布main不引入。身份/许可证核验沿用本日公共目录报告；不以星数推断成熟度。

公开链已经覆盖 Desktop `LoginPage/useLogin/AuthContext/authService`→preload→`apps/desktop/src/main/authManager.ts`→`packages/auth-client/src/client.ts`，以及 Mobile `apps/mobile/src/auth/AuthContext.tsx`→同client→secureStorage/vault。原refresh/logout/帐号令牌logout、本地优先清理、异步远端best-effort、持久化及恢复链已读。私有Server不在公开仓；完整检索公开client/UI/docs没有独立密码修改合同。本批密码操作是明确的OLUME自有扩展，不伪称上游服务移植。

| 行为 | 固定上游源码/测试 | OLUME源码/验证 | 实施状态与差异 |
| --- | --- | --- | --- |
| 当前资源会话退出 | `packages/auth-client/src/client.ts:464` logout→`/api/auth/logout`；Desktop `authManager.ts` 的revokeLoggedOutAccountBestEffort，Mobile AuthContext.logout | 原 `service.ts`/`sessions.revoke`；`account-security.acceptance.ts`双设备原client验收 | intentional-divergence：私有Server公开合同的既有自有实现；本批保持语义，原公开消费者直接复用 |
| refresh/账户令牌退出 | `client.ts:336` refresh；`:381` logoutAccount→`/api/auth/account/logout`；`src/__tests__/client.test.ts` | 现有refresh继续回归；新端点不挪用accountToken域 | refresh合同保持；accountToken完整域本批not-started，不能称为全设备撤销 |
| 独立密码修改 | 无公开合同或服务源码 | 新 `account-security.ts`→原passwords/sessions/store；核心9项和实际HTTP | intentional-divergence：本人当前密码证明，新密码+全会话撤销原子提交 |
| 本人全部会话撤销 | 无公开独立密码重验合同；既有OLume offline撤销可复用语义 | 新 `account-security.ts`；跨issuer/设备、旧code、refresh重试、inference、WS关闭测试 | intentional-divergence：保留密码，旋转revision并删除本人全部资源会话 |
| 证明、错误、取消、竞态与持久化 | 私有Server不可核验；沿用本项目固定鉴权/存储边界 | 原 `cloud-authenticate.ts`、`sessions.readAccountProfile`、`store.transaction`；新核心BDD | intentional-divergence：复用已有自有模块；写盘失败、取消、停用、并发、证明过时拒绝 |
| 原地恢复密码安全 | 无公开Server恢复合同 | 新 `account-security-restore.ts`，原operations入口前置守卫；12项纯规则+真实restore红绿测试 | intentional-divergence：现存凭据必须完全一致，不比较随机revision大小、不静默拼接数据 |
| 授权代次恢复 | 总控既有 `account-status.ts` 已保护重新启用后的generation | 原守卫保持，真实disable→enable→restore回归 | 既有intentional-divergence保持；继续返回原ACCOUNT_STATUS错误码 |
| 全量冷恢复 | 无公开Server合同 | 原 `scripts/full-backup.mjs`→发布包operations CLI；新2项与原31项回归 | intentional-divergence：只恢复快照时点，全部旧会话清空；快照后变化仍需人工核对 |
| 客户端真实入口 | v121无本功能产品合同 | 本批仅候选API与接线patch | not-started；总控后续接入UI，不宣称端到端完成 |

原版auth-client与fixtures按固定commit逐字提取，6文件/131项全部通过，未改原测试。没有直接移植私有实现；既有直接复用的公开协议包继续保留原许可证/来源。

## 操作合同与实现

- `POST /api/olume/account/password`：Bearer +严格JSON `{currentPassword,newPassword}`。
- `POST /api/olume/account/sessions/revoke`：Bearer +严格JSON `{currentPassword}`。
- 只处理当前区域、已经设置独立密码的个人身份。不接受ownerId、login或设备列表，不借模型key/网关绑定证明身份。
- 成功统一 `{status:"ok",reauthenticationRequired:true}`；包含当前会话在内全部撤销，不返回替代token。错误当前密码400；无独立密码409；非个人身份403；其余鉴权、输入、存储错误沿原固定错误边界。

新模块约80行，复用原createSessions/createCloudAuthenticate校验签名、issuer、audience、region、session/owner/device与到期。复用原NFC/15–128字符规则、异步scrypt-v1和进程级两路KDF上限，无新依赖或外连。哈希在写事务外；提交事务复用原readAccountProfile重验当前授权，再比较credential revision。只读校验读取尚未修改的已发布状态，与串行draft起点一致，不开启嵌套事务。

替换凭据与删除所有同accountId会话在同一事务中完成；原store先落盘再发布，失败不推进内存或密文。取消在提交前阻止操作，提交后HTTP断线不回滚。密码改变生成新salt/hash/revision，保留login、UUID、成员资料、状态/代次、固定外部登录锚点、模型绑定及其他身份。全部退出仅旋转revision，保留密码hash/salt/createdAt；新的密码登录仍可签发。

revision使旧**独立密码**证明得到的未兑换授权码失效；删除会话同时使旧access、refresh轮换重试和inference失效。设备WS沿原默认1秒维护复核关闭4401，没有添加同步通知协议。普通logout仍只退出当前会话。外部登录锚点、分享授权及accountToken域不是本批撤销对象，不能扩写成所有认证器都失效。密码找回、他人重置、MFA、组织身份和管理员HTTP接口均未新增。

## 原地与全新目录的恢复策略

`account-security-restore.ts`是独立约15行的纯检查，放在原停用/代次守卫之后、任何回滚备份和state.enc写入之前。当前V4/V5存在时，每个现有账户须在快照中仍存在、区域相同，整个passwordCredential须完全一致（包括有无凭据、login、algorithm、revision、salt、hash、createdAt）。密码差异及未被原守卫先行拒绝的身份/区域差异返回409 `RESTORE_WOULD_WEAKEN_ACCOUNT_SECURITY`；即使快照声称更晚createdAt也不能猜测随机revision的新旧。安全凭据相同的快照可恢复，仍无条件清空会话。V1–V3没有本地密码合同，维持原显式迁移策略。

当前根已有授权代次防回退与停用保护，继续先执行并保持409 `RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS`，没有另造代次体系。初次验收错误预期曾把代次失败归入新错误；核对根源码后改为原错误码。有效红测试是两项密码/revision回放成功导致断言失败；相同安全快照恢复、已有代次防护均通过。接线后四项全部转绿，拒绝时当前密文逐字节不变、不创建回滚文件且释放临时锁。

完整冷恢复原本拒绝覆盖任何已有目标目录；新空目录没有当前事实。合成测试明确证明：密码修改之前的备份在新目录仍恢复旧密码，修改之后的备份恢复新密码；全部退出前后的快照分别保留其自身revision。两种情况下旧access/refresh会话均不恢复，UUID和Bob身份保留，源目录逐字节不变。**因此灾备切换前必须人工核对快照后密码变更/停用/撤权，选用合适快照或在隔离候选完成受控处置；本候选不提供自动历史推断、强制绕过或静默合并。** 本批没有改全量冷备格式与共享脚本。

## 精确根补丁

均在 `apps/account-service/integration/`，按顺序审入：

1. `account-security.patch`：service.ts导入/构造模块，并在原authenticate之后接两个POST端点。正文上限4KiB，Zod strict拒绝额外字段，沿原Origin/no-store/每账户10次每10分钟限流，429保留Retry-After:600。
2. `account-security-restore.patch`：operations.ts只新增一行import与一行密码守卫调用；原停用/代次检查顺序不动。
3. `account-security-version.patch`：总控账户包0.0.22→0.0.23的单行建议，最终版本由总控统一处理。本工作树旧包版本未修改，共享锁文件/根文档/宿主均未写。

源码/测试归档基于已部署cloud20 `0138012502f8d3477e9253ef4f393f2b5d414efb`；与后续根 `ca483c615ff14600b6dd1a1868ce4e4428ebd60f` 差异只有文档。三个补丁又在根 `2f41c4cf8269604e2bb80a761aeb8d27f7877e83` 执行 `git apply --check` 通过；该提交新增的伙伴批次不计入本批257项回归范围，合并验收由总控执行。前后源码与补丁SHA256记录在 `account-security-baseline.json`。未把旧service快照覆盖到根。

## 验证证据

所有身份、密码、绑定、令牌、密钥和文件均合成；网络仅回环。未读取/更改真实初始验收账号或生产配置。

- 原版auth-client：6文件/131通过（0.718秒）。开始时本地src子集94项只是基线，不重复计数。
- 候选账户、runtime、完整冷备：21文件/257通过（26.95秒），含核心9项、新恢复12项、原全冷备31项。
- 显式集成验收：10项通过（18.06秒），含真实PKCE/HTTP/WS、关停重启、原地恢复4项、同一候选发布包完整冷恢复2项、双账户隔离、原logout与输入/Origin/正文/限流拒绝。
- 账户包TypeScript及扩展到集成测试的root TypeScript均通过。去重合计131+257+10=398项；红测、局部重跑与此前214项不重复累加。
- 核心BDD覆盖正常/弱密码/错误密码/非本人证明/无凭据、坏bearer与跨区域、取消/退出/停用/到期、持久失败回滚重试、并发仅一方提交、密码证明后revision变化。最后一项使用真实scrypt加受控暂停。

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
# 以下在包含新文件、应用service与restore补丁的总控源码副本中执行：
pnpm exec vitest run --config apps/account-service/integration/account-security.config.ts
pnpm exec vitest run apps/account-service/src services/runtime.test.ts services/full-backup.test.ts --maxWorkers=2
pnpm --filter @olume/account-service typecheck
# security-typecheck.json继承根tsconfig，加入services/**/*.ts及integration/**/*.ts：
pnpm exec tsc -p security-typecheck.json
```

`.codex-audit/account-security/`保存：`red.log`、`upstream-auth-client.log`、`core-last.log`、`restore-red-corrected.log`（2失败/2通过）、`restore-green.log`、`acceptance-with-cold-restore.log`、`cold-restore-final.log`（补充旧access拒绝断言后2项重跑）、`account-runtime-backup-regression.log`、`account-typecheck-final.log`、`integration-typecheck-final.log`。冷备测试真实调用构建脚本和发布包CLI，create/restore使用同一候选bundle；这不是最终合并SHA的clean生产发布验收。

## 保留差异与未验证项

- **客户端入口not-started**：成功后应清理该账户本地凭据并重新登录；错误当前密码400不清理会话，429遵守等待；HTTP断线不能作为未提交证据。需正式可达UI和真实应用验收。
- **全新目录灾备依赖人工核对**：无当前安全事实，不知道快照后事件；旧密码恢复是已验证的明确边界，不是已自动防护。
- **正式发布/多平台未测**：本地macOS arm64、Node22.22.3合成测试和构建CLI已测。Linux/Windows、真实Electron/移动UI及正式部署未测。新模块只使用现有Node crypto/util和原存储，未新增Shell、平台分支、路径算法、native依赖或打包资源；原全冷备CLI明确不支持Windows，不能标为Windows验收通过。
- **回退**：旧服务仍可读V5新密码，不会自动恢复旧密码或已删除会话；移除restore守卫会重新暴露旧快照回放缺口。不得以切回旧snapshot代替代码回退。

按code-simplifier复核本批模块/测试/补丁：两个操作共享prove/commit；恢复检查只处理密码，调用点保持原停用/代次守卫；未重复鉴权、生成新抽象层或添加依赖。原公开131项消费者及其测试未改。
