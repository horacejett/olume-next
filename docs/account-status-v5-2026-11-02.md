# 账户持久停用/恢复：V5 实施前合同（2026-11-02）

本文件先于实现提交，后续追加实际证据。总控已扩大 A 范围到账户类型、schema、迁移、存储、登录/会话/推理及测试；根 full-backup、runtime、版本和共享文档仍由总控维护。此前“文件范围不足”的阻塞已解除，真实离线管理固定入口仍待接入，不重新开放通用 sudo，不访问真实账户或旧生产。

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

## 计划验收（尚未执行）

V4 有密码/绑定/会话迁移到 V5 并保留原密文；真实旧 loader 拒绝 V5；格式缺失/未知状态/错误密钥与 rename 故障拒绝并可重试；停用/恢复重启后生效且原密码不改；其他账户不受影响；所有登录方式、延迟 PKCE 交换、refresh/grace、access/inference、只读推送 hook 拒绝停用；保持停用时的恢复成功、旧快照/丢锚点/缺账户恢复拒绝；CLI 不泄密；账户/根类型检查和相关回归。真实服务器管理入口、Windows/Linux 与真实桌面/手机验收保持待接入/未验证。
