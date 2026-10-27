# S02 / S01-A / O01：稳定身份、绑定与恢复

2026-10-27；分支 `codex/account-identity`，基线 `19716548c5c35fc7cfdcf6aee24cd25e70fc903c`。状态：本批服务实现及离线验证完成，待总控整合；客户端接入与真实部署未完成。本模块和本文由专项维护；共享文档、版本、推送由总控整合。既有范围内继续开发，无需重复批准。

## 实施前决定

- 旧 OLume 仍有生产用户。V1→V2 仅迁移本仓新版 account-service 的自有 state.enc，不迁移旧 OLume 或 New API 用户库。本轮不切 DNS/路由、不共用数据目录/存储密钥、不改额度/分组、不撤销旧产品令牌，不自动启用 IM/调度。新版使用独立 origin/issuer、目录、密钥和按 issuer + deploymentId 派生的产品令牌命名空间。共用网关账户仍有配额与登录会话影响的假设，须在真实切流前提供验证、灰度及回退方案；本批不宣称网关登录零副作用。

- 新账户的账户键/JWT sub 使用随机 UUID。V1 迁移将内部账户键映射至 UUID，原 membership.id、passportId、owner 和 sid/refresh/inference 凭据保持不变，避免客户端另开数据区。旧 JWT 只在迁移后最多一小时且原有效期以内，通过迁移会话上的旧 sub 别名验证；新签发 JWT 只用 UUID。
- V1 历史结构和 AES-GCM 容器不变；增加 V2 payload，原子迁移前独占锁并保存原始密文备份。非空 V1 需要明确原网关 URL，不能在切换网关后把旧用户 ID 猜配到新部署。失败不发布内存、不替换原文件；再次启动可重试，V2 重启不重复迁移。
- 部署由显式 ID 和固定 URL 标识，ID 不能悄悄改指另一个 URL。绑定唯一键为 deploymentId + gatewayUserId，并且一个账户在同一部署只能有一个绑定；用户名不参与身份匹配。新部署上的普通登录创建独立身份；跨部署保留原身份必须通过已登录的 OLUME 会话显式授权绑定。
- 会话引用 bindingId；显式替换绑定只更新发起会话并轮换其推理凭据，其他会话保留身份访问，不能把旧推理凭据自动带到替换后的网关。绑定接口复核会话、预期 bindingId、部署及取消状态，防止迟到结果覆盖退出或并发替换。
- 网关密码只用于一次登录，不持久化。备份保持加密；恢复要求服务停止、获得独占锁，保存恢复前密文，并撤销快照中的会话，防止复活已退出的令牌。身份和绑定保留，重新登录恢复原归属。
- 个人显示名仅保存在 OLUME，重新登录不覆盖个人设置。优先复用现有 PATCH /api/me/profile 返回合同；头像和客户端启用不在本模块范围。

## 源码基线与映射

- Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。`packages/auth-client/src/{client,types}.ts` 的 membership/me/token/refresh/logout，`apps/desktop/src/main/authManager.ts` 的 owner 和 profile 合同；入口全链见 [服务审计](../../upstream-parity/2026-10-27/services.md)。客户端不修改。
- New API `v1.0.0-rc.21` / `bde9b2f44887d34ec54799ae191d50f97914359e`，AGPL-3.0。沿用 [前批合同映射](account-offline.md)，独立协议适配，不复制网关实现。
- OLUME 现有 `apps/account-service/src/{store,sessions,service,config,server}.ts` 为本批改动入口。Cindy 不包含账户服务端；服务为 `intentional-divergence`。旧 OLume `26227bf615c7ec290e6e65731e0e91adb3d358db` 只读参考，本批不移植其数据或架构。

## 测试价值与进度

原有 52 项没有 V1→V2、部署绑定和运维恢复合同。先补现有 service/store/HTTP 文件的生产入口行为断言：重复 ID/用户名不能合并、原 JWT/refresh 和 owner 迁移、失败重试、重新绑定与退出/取消、加密备份恢复。测试使用内存或 mkdtemp 临时目录、loopback listen(0)，最多 2 workers；每文件预算 5 秒。CLI 只做本机合成验证，不部署、不读取生产 env、不调用模型。

- 已核对新分支和共同基线；设计与兼容决策已记录。
- 稳定 UUID、部署绑定、V1 原子迁移、限时 JWT 别名、显式重新绑定与个人显示名已实现。
- 新增离线运维 CLI：check / backup / restore；恢复保存回退密文并撤销快照会话。
- 定向回归 65/65 通过，账户服务 typecheck、真实 Node CLI smoke 和代码简化复核通过。
- 已加入旧产品令牌/会话/额度不改动的真实 HTTP mock 回归和 issuer 命名空间隔离检查；不等于真实网关登录无副作用。
- 未修改根文档、包版本、锁文件、共享客户端、SDK 或 TapDB；受影响包只有 @olume/account-service。


## 实现路径与功能可达性

| 行为 | OLUME 实现与生产入口 | 验收与实施状态 |
| --- | --- | --- |
| 独立身份与唯一绑定 | `sessions.ts` register/issue；`service.ts` 原有浏览器授权→代码兑换；`state-schema.ts` 约束 deployment/user 和 deployment/account 唯一 | `store.test.ts` 同名/同号不合并；原 HTTP 登录入口已接入；`intentional-divergence` |
| V1→V2 | `server.ts`→`openFileStore`→`prepareState`；原 AES-GCM 容器/AAD 与 V1 schema 保持原样，只增加 V2 payload | V1 密文启动、重启幂等、缺确认/rename 失败保留原文件与锁清理、恢复重试通过；`intentional-divergence` |
| 旧身份及令牌兼容 | 迁移账户键与 session.accountId；membership/passportId 不改；原 sid/refreshHash/inferenceToken 和刷新重试窗口保留，legacySubject 最多一小时 | 实际 auth-client getMe/refresh/logout 及推理 handler；过期别名不能被更长 JWT exp 扩展；`intentional-divergence` |
| 显式绑定/替换 | GET/POST `/api/olume/gateway-binding`，鉴权后验证 deploymentId/expectedBindingId，网关登录后在事务中重新验证 | 真实 HTTP 换网关账户、跨部署显式绑定、唯一性冲突、退出/取消迟到结果；服务已可调用，桌面绑定界面未接入；`intentional-divergence` |
| 推理隔离 | 会话 bindingId 与当前配置部署匹配；替换绑定轮换发起会话的 OLUME 推理令牌 | 旧令牌 401、其他设备旧绑定 409，身份读取和刷新仍可用；现有 SSE 取消及网关恢复回归通过；`intentional-divergence` |
| 个人显示名 | PATCH `/api/me/profile`→`updateDisplayName`；profile 标记落盘，后续网关登录不覆盖 | 保存、拒绝未知头像字段/空名、旧会话失败、备份恢复后重登录保持名称通过；服务已实现，客户端 main 仍按既有能力开关关闭，未擅自启用；`intentional-divergence` |
| 运维 | `operations-cli.ts`→`runOperation`；check/backup/restore 均不调用网关，backup/restore 获取同一独占锁 | 临时目录、错误密钥、重复目标、活动锁、恢复写盘失败、撤销快照会话、身份/资料保留；真实 CLI 进程 smoke 通过；`intentional-divergence` |
| 旧产品保护 | `config.ts` 从独立 issuer + deploymentId 派生 tokenNamespace；`new-api.ts` 只读取/创建该命名空间产品 token | 假网关旧产品 Cookie、Key、quota/group 前后相同，旧凭据仍可调用；没有 DELETE/PUT/user-profile/quota/group 操作；`intentional-divergence` |

路径相对于 `apps/account-service/src/`，测试位于 `__tests__/`。客户端 owner 依据 `apps/desktop/src/main/authManager.ts` 的 accountVaultKey(realm, membership.id) 与 passportVaultKey(realm, passportId)，故内部 sub 迁移不新建客户端数据归属。对应锁定 Cindy 源码为 [authManager](https://github.com/makecindy/cindy/blob/6e12261af3121a1fc8f56a23481f3b99bb32787c/apps/desktop/src/main/authManager.ts)、[auth-client types](https://github.com/makecindy/cindy/blob/6e12261af3121a1fc8f56a23481f3b99bb32787c/packages/auth-client/src/types.ts)。没有引用未公开的上游服务端实现。

## 精确 HTTP 合同

### 绑定

全部使用已有 OLUME Bearer access token。GET `/api/olume/gateway-binding` 返回：

```json
{"deploymentId":"isolated-gateway","binding":{"id":"binding-uuid","gatewayUserId":1,"username":"example"}}
```

尚未绑定当前部署时 binding 为 null。POST 相同路径：

```json
{"deploymentId":"isolated-gateway","expectedBindingId":null,"username":"example","password":"一次性输入"}
```

expectedBindingId 必须等于 GET 的当前 id（首次绑定为 null）。成功返回同 GET 的结构；不返回网关 Key/Cookie。成功后调用现有 `/api/model-access/credentials` 获取已轮换的 OLUME 推理令牌。冲突返回 409 `GATEWAY_DEPLOYMENT_CHANGED` / `GATEWAY_BINDING_CHANGED` / `GATEWAY_BINDING_IN_USE`；失去会话返回 401；取消返回 409 `USER_CANCELLED`。跨 origin 带 Origin 的写请求仍拒绝。密码不落盘、不进入日志。

一个账户可保留不同部署的多个绑定，但同一部署最多一个。替换同部署的远端用户时旧绑定移除；其他设备的旧推理凭据不会静默转向新用户。切回仍保留的部署可按原绑定重新登录；不把配置 URL 更换当成绑定授权。授权码还记录网关用户 ID，兑换前复核绑定，防止代码未兑换时绑定已被替换。

### 最小个人资料

PATCH `/api/me/profile` 接受且只接受 `{"displayName":"名称"}`：trim 后 1–80 个字符，拒绝控制字符、空白名、未知字段。仅 personal membership；成功返回 `{"membership": ...}`，沿用已有 authManager.updateServerProfile 消费结构。GET `/api/me`、后续登录和 refresh 都返回持久化名称。头像字段暂不支持并明确 400；组织资料 403。没有扩张共享客户端协议，不复用余额/账单接口，不写网关资料。

## 配置、启动与备份恢复

仅供独立本机/测试环境。真实生产迁移、切流或共用网关试验仍须单独提供影响与回退方案。配置样例见 `apps/account-service/.env.example`；新必填 `OLUME_GATEWAY_DEPLOYMENT_ID`。必须保持独立 public origin/issuer、目录、签名密钥、存储密钥，不能沿用旧 OLume 的路径/密钥或反向代理入口。

按以下顺序操作新版 account-service 自有数据；不指向旧版或 New API 数据库：

1. 在仓库外建立私有配置文件（限制权限），注入独立 32 字节签名/存储密钥。样例本身没有可用密钥。将原有存储密钥单独安全保管，只有密文备份不能解密恢复。
2. 若升级本仓的非空 V1，先停止该新版服务实例并备份，再设置 `OLUME_ACCOUNT_MIGRATE_V1_FROM` 为经过核对的原网关根 URL；必须等于本次配置的 gateway URL。V1 没记录 URL，程序无法代替操作者证明这是原网关。不要借此标志猜配新网关。
3. `check` 只读检查配置与密文，不联网、不写迁移；返回 single-instance、schemaVersion、migrationRequired、catalogConfigured。缺目录时不会建数据文件；有实例锁时拒绝离线操作。
4. 正常启动在同一独占锁内迁移：原密文保存为 `state.v1-backup.enc`，V2 完整校验后 fsync + 原子 rename。失败不发布半状态；已有备份仅在原字节完全相同时复用，不覆盖冲突备份。成功后可移除迁移确认变量。
5. `backup` 要求服务停止，校验解密后复制原密文到新的绝对路径，拒绝覆盖。`restore` 先校验备份/配置，再保存当前原始密文为 `state.pre-restore-<uuid>.enc`，原子写回并撤销快照会话；重新登录后身份/资料归属保持。错误密钥、未知结构、部署 ID 改指新 URL 或失败写盘不覆盖现有状态。
6. 锁可能来自存活实例或异常退出；命令不会自动删锁。先由操作者确认进程和卷状态，再处理锁。多副本共享文件不受支持。

以下路径是示意，需换成独立环境的真实私有路径；命令从仓库执行：

```bash
pnpm --filter @olume/account-service exec node --env-file=/absolute/private/account-service.env --import tsx src/operations-cli.ts check
pnpm --filter @olume/account-service exec node --env-file=/absolute/private/account-service.env --import tsx src/operations-cli.ts backup /absolute/private/account-backup.enc
pnpm --filter @olume/account-service exec node --env-file=/absolute/private/account-service.env --import tsx src/server.ts
# 停止上面的新版服务后，才进行恢复：
pnpm --filter @olume/account-service exec node --env-file=/absolute/private/account-service.env --import tsx src/operations-cli.ts restore /absolute/private/account-backup.enc
```

代码回退与数据恢复不同：V1 二进制不能读取 V2。已经有 V2 新账户或绑定更新时不能覆盖为预升级 V1 快照；使用当前实现恢复受保护的 V2 备份。预升级快照只用于明确接受丢弃升级后变更的独立实例回退，本批没有执行生产回退。异常断电/网络文件系统的耐久性尚未验证，文件存储只支持单实例本地卷。

## 验证与交付

测试价值按既有文件划分：store 保护迁移/重启/失败恢复与独占锁；service 保护 HTTP 绑定/资料/迟到结果；http 保护真实 socket 与网关管理操作范围；config 保护独立部署和命名空间；new-api 保留原适配器错误/取消合同。没有新建重复测试文件，也没有用源码字符串断言代替行为测试。

- Red：最小稳定身份用例在旧实现得到 `cn:1` 而失败（5 通过 / 1 失败），确认原缺口。
- 全部定向测试 65/65 通过；账户服务 typecheck 和 diff whitespace 检查通过。测试只用合成凭据、mkdtemp 和 loopback listen(0)，最多 2 workers，全部测试文件低于 5 秒预算；全套 1.59 秒，最慢 HTTP 文件 344 ms。
- V1 schema 与基线定义比较完全一致；未改历史客户端数据库 schema/migration。
- 实际 Node 22 / tsx CLI smoke：临时目录下 check → 合成空存储初始化 → backup → restore → check，全部退出 0，输出只含操作状态与非敏感配置标识。没有监听真实服务端口或读取生产 env。
- code-simplifier 已复核：历史 schema、V2 校验、纯迁移与文件事务分离；部署校验复用；明确区分当前/旧 sub；不引入新依赖或平行存储方案。

```bash
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
pnpm --filter @olume/account-service exec vitest run --maxWorkers=2 --minWorkers=1
pnpm --filter @olume/account-service typecheck
git diff --check
```

建议整合日志：说明“独立稳定身份、旧会话兼容迁移、显式网关绑定、离线备份恢复及个人名称合同”，递增 @olume/account-service patch（本专项按分工未改版本）。运维已有启动/失败与 CLI 结果日志；后续可增加仅包含操作类型、状态码、schema 版本及成功/失败计数的指标，禁止记录身份、密码、Cookie、Key、请求体、绝对数据路径。没有宣称生产监控/告警或容量验收已完成。

## 旧版保护、剩余限制与下一动作

- 旧 OLume 持续运行与新版发布解耦。本批没有修改生产 DNS/端点/路由、旧用户库、认证密钥、用户额度/分组；没有撤销旧产品 Key/Cookie，也没有停旧服务。假网关回归证明本适配器调用面不包含修改/删除它们的动作。
- 独立 issuer 或 deploymentId 自动得到不同产品 token 前缀；同一个 issuer 和 deploymentId 被复制给另一实例仍会共享命名空间，因此不能只改数据目录就认为完全隔离。新 namespace 不删除旧前缀 token；V1 迁移保留原绑定 Key，下一次显式授权才可能创建新前缀 Key。
- 同网关账号仍共用用户级额度和网关负载；token 的 unlimited_quota 是产品 token 配置，不修改用户总额度。真实 New API 登录可能更新登录元信息、受网关会话策略限制或产生新 Cookie；本批 mock 保留旧会话不等于线上零副作用。切流前必须实测会话共存、限流/总额度与资源容量。
- 网关登录/创建 token 与本地绑定不能跨系统原子提交。取消或绑定冲突可能在网关留下本产品新 token；本地绑定不会提交，程序也不会擅自删除网关 token 以免影响其他实例。生产需要明确该类凭据的人工回收策略。
- 当前身份已解耦，但登录仍依赖网关密码验证。没有独立注册/找回/MFA。切换部署后，若用户已无有效 OLUME 会话且旧网关不可用，不能凭相同用户名找回旧身份；需后续独立身份恢复或受审计的绑定流程，不能自动合并。
- 服务端绑定和显示名合同已实现且真实入口可调用；桌面绑定界面、资料能力开关、头像存储及端到端用户交互未接入。总控可据精确合同安排客户端整合，不需重新设计身份模型。
- 没有真实部署/付费调用/Electron 启动；没有 Windows/Linux 运行或安装包实测。跨平台静态边界继续使用 node:path 和 Node 文件 API，Windows 跳过目录 fsync；不能写成跨平台运行已验收。
- 下一动作：总控整合包版本/公共状态与客户端入口；独立测试环境就绪后提供影响评估、灰度、观测与回退方案，再执行获准的真实网关/旧客户端共存验证。不得把本批通过标记成上线或全产品迁移完成。
