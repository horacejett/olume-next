# 账户持久停用/恢复：V5 合同与验证（2026-11-02）

本文件的实施前合同已单独提交为 `22c424b44f78ecf5d70d984e2819e344403f2f17`，下方追加实现与验证。总控已扩大 A 范围到账户类型、schema、迁移、存储、登录/会话/推理及测试；根 full-backup、runtime、版本和共享文档仍由总控维护。此前“文件范围不足”的阻塞已解除，真实离线管理固定入口仍待接入，不重新开放通用 sudo，不访问真实账户或旧生产。

## 上游固定基线与源码映射

2026-11-02 20:47:31（Asia/Shanghai）再次核验官方 GitHub latest release/tag/LICENSE：仍为 [v0.1.121](https://github.com/makecindy/cindy/releases/tag/v0.1.121)，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0，release published_at 为 `2026-10-30T06:31:54Z`。公开 apps 仍无 auth-server；公开代码不能直接提供私有账户停用、数据库迁移或后台管理实现。

| 行为 | 上游固定源码/测试 | OLUME 落点与拟采用方式 | 实施前状态 |
| --- | --- | --- | --- |
| 登录与账户不可用 | desktop LoginPage → useLogin/AuthContext/authService → preload → bootstrap-electron → authManager；mobile AuthContext；auth-client client.ts/types.ts | 既有 service.ts 的 password/gateway/enroll/PKCE → sessions；停用拒绝所有登录来源与令牌签发 | `not-started`，拟 `intentional-divergence` |
| refresh、鉴权、模型及推送 | desktop `main/serverApiClient.ts` 对 ACCOUNT_UNAVAILABLE 不 refresh 并退登，`__tests__/serverApiClient.test.ts`；mobile AuthContext terminateSession | sessions.active() → refresh/authenticate/inference/isSessionActive，所有读取共享状态拒绝；无权限公开状态时保留现有通用错误码 | `not-started`，拟 `intentional-divergence`；不声称客户端已验证全退登 UI |
| 持久停用、恢复与旧 loader | 上游公开客户端无服务端存储/迁移源码；authCredentialRecovery 仍只是钥匙串恢复 | contracts/state-schema/state-migration/store + account-lifecycle CLI；V5 明确新增安全语义 | `not-started`，拟 `intentional-divergence`，自有 JSON 加密状态边界 |
| 备份恢复 | 上游未公开账户恢复后端 | operations.restore 防止快照解除当前停用，全部快照会话撤销；根 full-backup 由总控接线 | `not-started` |

上一批已在固定源码原样运行 auth-client 6 文件 131 项，全部通过，详见 account-lifecycle-2026-11-02.md；本批新增行为不存在可直接移植的上游服务端测试，以原公开合同为边界补 OLUME BDD。没有新增依赖或复制私有实现。错误码差异原因：账户 CLI 不公开停用身份，密码拒绝保持 INVALID_CREDENTIALS、授权码签发保持 INVALID_GRANT/INVALID_AUTH_CODE、会话保持 UNAUTHORIZED/INVALID_REFRESH_TOKEN；客户端已有失败路径可用，但不能宣称达到 ACCOUNT_UNAVAILABLE 的完整交互同等性。

## V5 与兼容策略

1. 当前写格式改为 `version: 5`，每个账户必须包含 `status: 'active' | 'disabled'` 和有限非负时间戳 `statusChangedAt`。V5 缺失/未知状态必须拒绝，不默认 active。账户 UUID、membership、密码 salt/hash/revision、固定登录锚点和模型绑定保持原值。
2. 保留原 V1/V2/V3/V4 只读 schema。V1–V4 在新 loader 明确迁移为 active，原身份迁移限制继续生效；首次写 V5 前以原始字节创建不可覆盖 `state.vN-backup.enc`。写盘失败保留原状态，已有备份仅同字节可复用，重试不重置 V5 状态时间。
3. 原 V4 loader 只接受版本 1–4，应实际以旧 commit 的 loader 验证它拒绝 V5，而非只断言新 schema 不接受旧格式。不得把 V5 写成 version 4，也不允许降级去掉 status。
4. bootstrap 与离线账户命令仅接受当前 V5；先用新服务受控迁移并停机，再运行维护命令。离线命令本身不暗中迁移旧库。新身份为 active。旧数据升级不需要外部网关请求。
5. 运行时 active() 检查账户为 active；密码、固定网关身份重新登录、密码登记、令牌签发均检查状态。停用保留登录名/认证锚点的占用，不能借同名注册或重新登录创建替代 UUID。旧 access/refresh/inference、账号资料/绑定/设备操作、推送复核都拒绝停用账户。

## 停用与恢复命令合同

新增 `account-disable` 与 `account-enable`，沿用 `operations.mjs <命令> <配置绝对路径>` 和管道严格 JSON `{accountId}`，不新增 HTTP 管理入口、不接收角色/密码/自报用户身份。沿用 4 KiB 输入上限、实例锁、同区域校验、加密与原子写入、固定错误输出。

一次原子提交改变目标账户 status/statusChangedAt 并删除其跨设备/issuer 全部会话；密码、UUID、认证锚点、模型绑定与其他账户不变。恢复只允许新登录，旧 access/refresh/inference/推送注册会话永不复活。重复操作不更新时间；若状态相同且无会话，不重写密文；残留目标会话仍清除。不删除账户，不允许管理命令绕过停用签发令牌。

管理仅停机可用，PKCE pending/code 仅在进程内，停机后不能继续交换；运行时 issue 仍必须在事务内检查当前状态。已发出的外部请求不因离线状态变化获得强制网络取消保证；真实服务应先完成受控停机，再改变状态。

## 提前交给总控的恢复/打包合同

- 新 operations `check` 返回 schemaVersion=5；迁移前 V4 仍返回 4 且 migrationRequired=true。根 full-backup 当前仅允许 4，需要按发布包实际 schema 更新，不能允许 migrationRequired=true 的快照直接作为当前格式。
- 账户 `restore` 总是清空所有会话。若目标现有 V5 有 disabled 账户，候选快照必须继续包含相同 UUID 的 disabled 记录，并保留其当前固定登录锚点和本地登录名，否则在备份/写入前拒绝。这样旧 V4 或停用前 V5 快照不能解除当前停用，也不能释放其登录名/锚点给替代账户。没有 force 绕过参数；真正解禁只能通过明确 account-enable。
- 当前状态无法解密/校验时，不能假设不存在停用策略再覆盖，应拒绝原地恢复。可在隔离新目录按灾难恢复流程验证，待操作员核对后切换。
- 根 full-backup 现有 restore 只恢复到新目录，并固定匹配备份 release/version/commit；这些限制保留。新 V5 产物的 create/check/restore 必须验证状态字段完整保留、会话清空与旧 loader 拒绝。旧 V4 档案仍用原发布包恢复隔离候选，然后由 V5 loader 备份迁移；不在旧发布包中强行解释 V5。
- 新目录灾难恢复无法知道快照之后的停用决定。必须把恢复结果视为候选，重新核对/应用快照之后的停用记录再开放，不能宣称仅清空会话就能阻止密码重新登录。此限制与是否使用 V5 无关，不能通过默默默认 active 掩盖。
- 回退旧二进制只能使用旧快照且会失去之后的状态/账户/停用变化；不可作为无损回滚。保留已部署 V4 的升级前冷备份和新 V5 冷备份，旧 helper/任意 sudo 权限不随源码升级增加。

## 实施前验收计划

V4 有密码/绑定/会话迁移到 V5 并保留原密文；真实旧 loader 拒绝 V5；格式缺失/未知状态/错误密钥与 rename 故障拒绝并可重试；停用/恢复重启后生效且原密码不改；其他账户不受影响；所有登录方式、延迟 PKCE 交换、refresh/grace、access/inference、只读推送 hook 拒绝停用；保持停用时的恢复成功、旧快照/丢锚点/缺账户恢复拒绝；CLI 不泄密；账户/根类型检查和相关回归。真实服务器管理入口、Windows/Linux 与真实桌面/手机验收保持待接入/未验证。

## 实际实现与逐项状态

账户源码范围已实现；端到端生产流程仍是**部分完成**，根 full-backup 集成、固定维护入口与真实用户验证由总控继续推进。本批没有动 root 文件或真实账号。

| 行为 | 本批源码/测试 | 最终状态 |
| --- | --- | --- |
| V5 必填状态、旧格式只读与迁移 | contracts.ts / state-schema.ts / state-migration.ts / store.ts；state-v5.test.ts，原 store.test.ts | `intentional-divergence`：V1–V4 显式迁移 active，原密文先备份，V5 不默认状态；原身份、密码及会话迁移行为保留 |
| 原子停用/恢复 | account-status.ts / account-lifecycle.ts / operations-cli.ts；account-status.test.ts | `intentional-divergence`：状态与全会话撤销一次提交；只改目标，密码哈希/revision、UUID、认证锚点与绑定保持；失败不部分写入，可重试 |
| 所有登录与会话消费者 | sessions.ts active/register/issue/enrollPassword/passwordLogin；既有 service.ts 原入口；account-status.test.ts | `intentional-divergence`：密码/网关/enroll 和延迟 PKCE 交换拒绝；残留会话的 refresh/grace、JWT、推理、资料读写、绑定/推理轮换/设备撤销与推送 hook 均拒绝；恢复须重新登录 |
| 原地账户恢复 | account-status.ts assertRestorePreservesDisabledAccounts → operations.ts restore；两专项测试 | `intentional-divergence`：候选须保留当前 disabled UUID、区域、密码登录名、固定网关锚点及其部署 URL，否则写入前拒绝；坏当前密文拒绝；允许保持停用的快照恢复且清空所有会话 |
| 旧 loader 兼容性 | clean V4 独立发布产物 + 新 V5 产物的实际子进程 | `intentional-divergence`：旧 check/create/V5 snapshot restore 拒绝；原密文保持；新 restore 拒绝 V4 覆盖当前 disabled |
| 根冷备份/真实管理/客户端 UI | 总控负责的 full-backup、runtime、固定维护入口、真实桌面/手机 | `not-started`（本专项未实施/未验收）：不能拿账户单元测试替代 |

恢复锚点检查还比较 `deployments[id].url`，避免同一 deploymentId 在旧快照中指向另一个服务，改变认证锚点含义。账户名称/固定锚点在停用时继续占用，不能通过离线追加同名密码用户或重新网关登录创建替代 UUID。

## 实测命令与结果

| 命令 | 结果 |
| --- | --- |
| `pnpm exec vitest run apps/account-service/src --maxWorkers=2` | 16 文件，185/185 通过；本批新增 account-status 5 项与 state-v5 4 项 |
| `pnpm exec vitest run apps/account-service/src/__tests__/account-status.test.ts apps/account-service/src/__tests__/state-v5.test.ts --maxWorkers=2` | 最后补充部署 URL、停用登录名占用、资料/设备写操作与离线旧格式拒绝后，9/9 通过 |
| `pnpm --filter @olume/account-service typecheck` | 最终通过 |
| `pnpm exec tsc -p tsconfig.json` | 最终通过 |
| `node .codex-audit/account-status-v5/verify-compat.mjs` | 真实旧/新 operations 发布产物的 V4→V5、旧读写拒绝和新版恢复拒绝全部通过 |
| `git diff --check` | 通过 |

BDD 新测试先因未支持 disable 命令、V4 丢弃 status 后仍能鉴权、恢复检查缺失而失败；实现后通过。原测试只调整当前版本期望 4→5、必填合成账户字段和“不支持命令”的占位名字，未放松既有身份/密码/绑定断言。全部密码、令牌、环境文件、网关与数据目录为合成内容。

旧产物来自 clean commit `22c424b44f78ecf5d70d984e2819e344403f2f17`（sourceDirty=false，代码仍为 V4），operations bundle SHA-256 为 `144a35f3722ca9382ec84723a5082797b2ef6cab6865ee71fa4a70b9a0982216`。先由旧 CLI 建立 V4 合成身份，新 CLI 显示 migrationRequired=true 后通过 restore 迁移至 V5，再创建并停用另一合成账户。验证旧 check、旧 account-create、旧 restore(V5 snapshot) 退出 1；新 restore(V4 snapshot) 退出 1；停用密文逐字节保持。

兼容产物按构建器规则输出到仓库外 `/tmp/olume-account-status-v5-old-v4-20261102`；首次尝试仓库内 `.codex-audit` 输出被构建器拒绝，改到 /tmp 后成功。可重复脚本留在 `.codex-audit/account-status-v5/verify-compat.mjs`；脚本自建并清理合成临时数据，不包含用户数据。**旧工具拒绝 V5 输入不意味着旧 restore(V4 snapshot) 具备新恢复防线**：显式回退旧快照依旧可能覆盖后续安全决策，部署/运维必须保持固定新入口与禁止随意降级，不能把它当无损回滚。

code-simplifier 复核聚焦本批：复用原 active() 与密码/存储路径；新 account-status 模块只负责状态变更和恢复约束；schema 的密码名唯一性校验由 V4/V5 共用；CLI 以 create/existing 判别输入，避免扩大命令集合后产生不安全类型断言。没有新依赖、数据库、旁路状态文件或通用框架。

macOS 已实测真实 Node 子进程、发布产物 CLI、合成 Request/Response、加密文件重启与 rename 故障。Windows/Linux 本批仅静态核对共享 Node 路径和原子写入分支，未实测；无新增 Shell 拼接、进程终止、图标或平台打包资源。上游 Electron/mobile 的 ACCOUNT_UNAVAILABLE UI 及真实 APNs 未运行，131 项原 auth-client 证据沿用上一批，不把它算成本批私有服务端验证。

集成前总控需更新根 full-backup 的当前 schema 约束及 V5 冷恢复测试、版本和 AGENTS/README；本专项按分工未修改。真实离线 account-disable/account-enable 固定授权仍待接入，不以源码 CLI 可运行声称生产入口已经开放。
