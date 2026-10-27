# O01：账户服务并行上线准备与离线预检

2026-10-28，工作线 A。基线 `1a61bfdd021b2be9330d268a9e886d3ae8913e00`，分支 `codex/account-rollout-preflight`。本批完成配置预检、合成验证和具体运行方案；没有部署服务。根版本、状态正本、CHANGELOG、ACCEPTANCE 与 ACCOUNT-SERVICE 公共说明由总控整合。

## 1. 本次交付及证据边界

沿用 `apps/account-service` 的配置解析、单实例文件存储和 `operations-cli.ts`。新增同一 CLI 的 `preflight` 子命令，补齐原 `check` 不能比较两份配置隔离关系的缺口；未新增依赖、容器、部署框架、存储或身份源。启动入口仍为 `server.ts`，桌面仍消费现有账户/模型端点。

本批只读本仓源码和测试创建的临时文件，配置、密文、密钥及网关均为合成值。没有读取本机真实 `.env`、用户数据或生产目录，没有连接网关、监听端口、启动容器/服务器/生产进程。原 `http.test.ts` 会启动本机 HTTP 服务，本轮未运行；历史 HTTP 验证不是此次部署验证。

源码来源沿用已锁定的 Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`（Apache-2.0）和 New API `v1.0.0-rc.21` / `bde9b2f44887d34ec54799ae191d50f97914359e`（AGPL-3.0，既有协议适配，无本次源码移植）。部署准备依据当前 OLUME 源码，不将历史上游版本推定为将来目标网关版本。

## 2. 实际入口、影响及需要保持的边界

| 入口 / 源码 | 实际行为与影响 | 并行约束 / 验证方式 |
| --- | --- | --- |
| `config.ts:readConfig` → `server.ts` | 启动读取环境及一次性 v5 模型目录，打开并可能初始化/迁移 `state.enc`，持有 `service.lock` 后监听 host/port | 服务启动本身会写新服务目录。一个目录只允许一个进程；CN/Global 各自目录、issuer、密钥。配置检查不等于获得卷写权限或证明部署副本数 |
| `sessions.ts:tokens/issue/refresh` | JWT issuer 是 public URL 的 origin；新登录产生 sid，同账户/设备的新登录替换其旧 OLUME sid；refresh 保持 sid | 新版独立 origin 与签名密钥，不把旧服务地址换成新实现。发行更新期间保持新版既有 issuer/密钥，否则已有登录可能失效 |
| `new-api.ts:login/provision` | 登录网关；分页查找、必要时创建产品 token，再提取 key；登录 Cookie/Key 仅在服务端加密状态中 | 产品 token 名由 issuer + deployment ID 的 SHA-256 前 12 位 namespace，再加 region + 网关 userId 派生后缀。不匹配旧产品固定 token 名；不删除、覆盖旧 token，不改网关用户资料/组/额度 |
| `new-api.ts:provision` 的创建参数 | 新 token 默认 `unlimited_quota=true`、`expired_time=-1`、`model_limits_enabled=false` | **独立 token 不等于独立总额度或预算**。共用网关账户仍共享其额度、速率与可用模型；必须在真实联调前明确测试账户限制和预算，不能把 token 创建视为零影响 |
| `service.ts` 浏览器 authorize/submit/token | PKCE、CSRF、5 分钟授权状态与一次性 code；回调仅允许 `http://127.0.0.1:<port>/auth/callback` | 新版反代保留路径、Origin、Cookie、Set-Cookie 和回调查询。浏览器临时状态只在内存中，进程重启后需重新登录；不能靠双副本或滚动重叠规避 |
| `sessions.ts:rebind/rotateInference` | 绑定改动当前账户在当前 deployment 的绑定；轮换只改发起 sid 的 OLUME 推理令牌。其他设备可能需要重新绑定 | CAS 以 deploymentId/expectedBindingId 保护。绑定/登录可能先在网关创建 token 再发生本地取消或冲突；跨网关和本地文件没有原子事务，不自动删除 token 补偿 |
| `new-api.ts:models` | GET 网关 `/v1/models`，再与配置中核实的 v5 目录求交集 | 无目录返回 `MODEL_CATALOG_NOT_CONFIGURED`；配置目录非空也不证明账号交集非空。目录不是额外权限墙；实际可用模型和额度仍由网关 key 约束 |
| `new-api.ts:infer` | 仅 POST chat/completions、responses、messages、embeddings；转发到固定网关，15 分钟上限，不自动重试 | 真实推理可能计费。其它媒体/管理路由不会因目录有条目就获得代理能力；按实际引擎协议逐项验收，禁止用推理请求做无预算的存活探测 |
| `operations.ts:check/backup/restore` | check 只读验证密文/迁移/锁；backup 保存原密文且不覆盖；restore 先留本地回退副本，再恢复并清空所有快照会话 | 只作用新版独立目录。恢复会要求所有新版用户重新登录；不是旧版数据库迁移，也不是业务版本回滚的默认动作 |

共用网关还可能有部署特有的登录会话替换、token 数量限制、账户限流和容量竞争。当前适配器没有网关 logout/delete token/修改额度接口，但不能据此宣称真实登录不影响旧用户。需要网关维护者用授权测试账户核验其实际版本与策略。

## 3. 新增预检的使用与语义

在仓库之外由操作者准备候选配置；可以用 `.env.example` 的字段，必须显式填写绝对 `OLUME_ACCOUNT_DATA_DIR`。若设置 `OLUME_MODEL_CATALOG_FILE`，也必须是绝对路径。文件按 Node 22 的 `parseEnv` 解析，不执行 Shell 或变量插值，不合并进程的 OLUME 环境，不自动寻找 `.env` 或 HOME 数据目录。

以下是将来授权环境中的离线操作模板；本次只在合成 smoke 中执行等价入口：

```bash
cd /absolute/checkout/apps/account-service
node --import tsx src/operations-cli.ts preflight \
  /absolute/private/candidate.env /absolute/private/reference.env

# 没有参照文件时只能核验候选；结果明确标记 isolationCompared=false。
node --import tsx src/operations-cli.ts preflight /absolute/private/candidate.env
```

候选和参照配置均要求仓库外的普通文件，最多 64 KiB；参照必须是操作者明确提供且获准读取的配置，**工具不会扫描旧产品、发现生产端点、提取生产秘密或推测未提供的值**。参照按本服务配置格式验证，只比较配置，不读取参照的状态文件。旧产品配置格式不同、旧秘密不应导出或信息不完整时，交由维护者在原有安全边界核验，不能编造参照值后标记隔离已验证。与多套服务比较时逐份执行；一次结果只涉及传入的这一份。

检查复用 `readConfig` 与原 `check` 的状态验证。候选已发现隔离/目录配置冲突时，`stateCheck=skipped`，不再打开其状态文件；否则检查存在的密文、部署 ID 与 URL 固定关系、迁移前置条件和实例锁，不创建目录、加锁、迁移或修改任何状态。

| 结果 | 精确含义 |
| --- | --- |
| 退出 0，`status=checked` | 提供的离线配置与可选候选状态通过检查；`scope=offline-configuration-only`，不等于上线授权或真实可用 |
| 退出 2，`status=blocked` | 返回明确的 `blockingIssues`，修正候选或补足模型目录后再检查 |
| 退出 1，固定脱敏错误 | 参数/文件/配置/密文/锁检查失败；stderr 不回显配置值、完整异常或绝对路径 |

阻断码：`DATA_DIRECTORY_OVERLAP`（相同、父子或可解析符号链接目录重叠）、`ISSUER_REUSED`、`TOKEN_NAMESPACE_REUSED`、`KEY_MATERIAL_REUSED`（含签名与存储之间的交叉复用）、`PUBLIC_GATEWAY_ORIGIN_COLLISION`、`MODEL_CATALOG_MISSING`、`MODEL_CATALOG_EMPTY`。候选自身的密钥格式和两把密钥不同、URL/region/port、仓库外目录、v5 schema 继续由原配置校验负责。

输出只包含固定状态、区域、派生 namespace、传输/监听分类、模型数量、迁移状态与检查码，不输出密钥、Key、Cookie、用户身份、原始 URL、目录或配置内容。`gatewayShared=true` 是对传入两份 URL 的相等比较；不同 URL 也可能经 DNS/代理落到同一后端，`false` 不证明物理隔离。目录比较依赖当前文件系统解析，不能证明未来挂载、NFS/硬链接、权限或多主机卷没有共享。密钥相等比较不能证明随机性、来源、保密或备份可恢复。

`externalChecks` 始终保留以下未核验项，不能由运维随手勾选后当自动证据：

| 码 | 需要的具体外部证据 |
| --- | --- |
| `REFERENCE_CONFIGURATION_REQUIRED` | 旧版/其它新版服务的实际资源归属清单与明确比较范围；未提供参照时出现 |
| `SINGLE_INSTANCE_VOLUME_LOCK` | 单进程 supervisor 配置、卷独占/ACL、空间和断电耐久性、锁遗留处理演练；拒绝共享文件多副本 |
| `KEY_PROVENANCE_ACCESS_BACKUP` | 两把新密钥分别生成和托管的记录、访问人员、密文与密钥分开备份及恢复演练；不是把秘密写进报告 |
| `EDGE_TLS_ORIGIN_RATE_LIMIT_STREAMING` | 独立 origin/TLS、路由差异、可信代理边界、边缘限流、SSE/取消/超时验收 |
| `GATEWAY_LOGIN_TOKEN_QUOTA` | 目标版本及管理协议、独立测试账户、token 创建前后清单、旧会话与旧 token 保持、总额度/限流和预算 |
| `CATALOG_ENTITLEMENT_PROTOCOL` | 目录来源/审核日期、每个模型 ID 与引擎协议/窗口/价格证据、测试账户授权交集；不得推断价格 |
| `CLIENT_CANARY_ROLLBACK` | 指定桌面版本、独立目录和端点 manifest、登录/绑定/取消/refresh/新 sid 恢复、观察窗口和回退负责人 |

## 4. 反代、限流和运行资源的具体准备

1. **独立新 origin，路径不改写。** 将新域名路由到单个新实例；旧域名、回调、更新清单和旧后端保持。内部 Request 用配置 public URL 构建，Host/转发头不能切换 issuer。保留真实 Origin；不能通过删除 Origin 来“修复”CSRF 拒绝。authDesktopCallbackUrl 留空，沿用桌面 loopback。
2. **TLS 与监听。** 配置只允许 HTTPS 根地址，本机 HTTP 是开发例外。默认 `127.0.0.1:8787`；`listener=non-loopback` 时由运维提交防火墙/网络策略，证明只有预期代理可到达。预检不尝试连接端口或验证证书。
3. **限流不能依赖伪造 X-Forwarded-For。** `http-server.ts` 只把 socket 地址传入服务。现有 10 分钟窗口：authorize 每地址 60、login 每地址 30、按用户名哈希 10、token 每地址 120、binding 每账户 10；内存桶最多 10,000。反代后的用户会共享代理地址桶，边缘客户端限流不能消除此内部总上限。小流量试点需控制在此上限内；扩大前必须测算并另行实现可信代理策略或容量调整，不能直接信任任意转发头。
4. **请求与流式边界。** HTTP 桥 auth/普通请求最大 16 KiB、`/gateway/` 最大 32 MiB，headers 15 秒、请求接收 30 秒、最多 64 个 header。反代对应限制不高于服务承受值，关闭会蓄积 SSE 的代理缓冲；响应/空闲超时须与最多 15 分钟推理协同实测。管理请求 15 秒超时。验证真实客户端断连后上游取消，不能以完整返回一个 mock JSON 代替。
5. **不透明重试关闭。** 代理不能自动重放 POST 登录、token、refresh、binding、rotate 或推理；响应丢失可能已产生会话、网关 token、轮换或费用。桌面已按 sid 保护轮换与绑定的顺序，但未知写入记录只在进程内存中，重启不是已验证的恢复证明。
6. **单实例更新。** 先停止接收新版新请求，再停止旧进程，确认释放锁后启动新版；不同时运行两个文件存储实例。server 的 SIGTERM/SIGINT 停止监听、关闭空闲连接，10 秒后强制关连接，可能打断长推理；应提前约定维护窗口，不承诺零中断。授权表单/code 在重启后重试，已完成登录的密文状态可恢复。
7. **存活不等于就绪。** `/healthz` 只返回 status/region，不验证网关、目录交集、Cookie/Key、磁盘写能力或账单能力。反代可用它做存活探测，但“可给用户开通”必须完成后续专用账户验收；禁止把付费模型请求挂到常规健康检查。

## 5. 灰度步骤、退出条件与观察

| 阶段 | 具体动作 / 产物 | 进入下一阶段条件 |
| --- | --- | --- |
| A：本次离线准备 | 固定源码 commit；合成 preflight/check/backup/restore；本报告与类型/行为证据 | 已完成代码与合成验证；仍不发起真实外部动作 |
| B：独立测试环境申请 | 负责人给出新 origin、网关版本、卷/密钥托管、测试账户与预算、TLS/限流/日志方案及旧资源清单；逐项与 COEXISTENCE 对照 | 维护者对这组具体资源和动作授权；不包含旧生产 DNS 切换 |
| C：单测试账户 / 单桌面 | 明确选中新版独立用户目录；现有 `XDT_ENDPOINT_MANIFEST_FILE` 只设置 authApiBaseUrl/modelAccessApiBaseUrl 为新服务，其他尚未实现云端保持空；先登录、读取身份/目录，再做获准的最小模型调用 | 保存脱敏验收单，确认身份、目录协议、SSE、主动取消、一次 POST 不重放；网关新增 token 仅本产品，旧 token/额度配置未改 |
| D：同账户两设备及小名单 | 在预算内验证同设备新登录替换旧 sid、另设备登录隔离、refresh 保持 sid；绑定后获取新凭据与目录、另一设备明确重新绑定；观察至少覆盖一次正常 1 小时访问令牌续期周期 | 无串号/凭据泄漏/错误自动重试；观察到的代理共享桶、响应时间、文件延迟和会话量有余量；维护者另行批准扩大名单 |
| E：扩大或切流 | 提交上一阶段数据、资源差异与回退负责人；评估文件存储和代理总桶是否足够 | 另行确认，不将小名单通过当作全量迁移/旧版退役授权 |

观察按“旧版未变化 + 新版合同正确”两条线记录，避免只盯 200：

- 新版：按不带查询的路由模板汇总状态码、耗时、并发/断连、内存/RSS、状态文件大小与磁盘空间、持久化失败、429/503。现有服务没有 metrics 端点或请求追踪系统；需要运维提供外层监测和告警负责人，不能在报告中写成已具备。
- 业务错误只记录白名单枚举与计数：`GATEWAY_AUTH_EXPIRED` 是网关重授权，不应注销 OLUME；`GATEWAY_BINDING_REQUIRED/CHANGED/IN_USE` 保留显式恢复；`MODEL_CATALOG_NOT_CONFIGURED`/空交集不是健康模型目录；`INSUFFICIENT_QUOTA` 不重试计费请求。
- 代理和日志采集禁记 Authorization、Cookie/Set-Cookie、表单/请求/响应正文、授权 URL query（含 code/state）；`/credentials` 响应包含推理令牌，不能为排错打开 body 日志。只允许模板路由、方法、状态、计数、耗时和独立请求标识；现有代码日志脱敏不代表外层日志也已脱敏。
- 旧版：由旧版负责人观察已有登录/推理成功率、额度配置与原 token 是否保持。共享网关负载及用户总额度实际消耗单独列账；即便新旧 token 不相同，也不能宣称消费无影响。

立即停止扩大并撤回新版名单的条件：跨账户身份或 Key 泄漏；新增组件修改了旧 token/额度/路由；重复推理/重复写；锁冲突或密文写失败；恢复无法完成；同 sid 未知轮换被错误放行。连续网关 5xx/429、模型协议不匹配或延迟超预算时停止模型调用并保留证据。具体延迟、费用和错误率阈值由测试负责人在 B 阶段填入，不以本机用例耗时充当生产 SLO。

## 6. 回退顺序与可执行离线运维

**优先回退新版入口/二进制，保留新版数据与旧版服务。** 撤回灰度桌面的新端点配置或停止新版新流量；旧版 origin 从未切换，因此无需将旧路由“切回来”。如新版代码缺陷但状态仍兼容，停止实例后换回已锁定的上一版本，保持新版 issuer、deployment 映射、密钥和目录，先 check 再启动。不得把降级到不支持 V2 的程序当作兼容回退。

以下命令是将来停机且已获准读取所指定新版目录后的运维模板，本次只在合成临时文件中 smoke：

```bash
cd /absolute/checkout/apps/account-service
node --env-file=/absolute/private/candidate.env --import tsx src/operations-cli.ts check
node --env-file=/absolute/private/candidate.env --import tsx src/operations-cli.ts backup \
  /absolute/private/backups/unique-before-change.enc

# 仅当确认需要数据恢复且已接受其影响时执行；不是一般部署回退的必选步骤。
node --env-file=/absolute/private/candidate.env --import tsx src/operations-cli.ts restore \
  /absolute/private/backups/selected-snapshot.enc
node --env-file=/absolute/private/candidate.env --import tsx src/operations-cli.ts check
```

- 操作前确认目标实例停止；遗留锁只在确认进程退出并备份后人工处理。CLI 不自动删锁，backup/restore 自己获取独占锁。备份目标必须唯一，现有文件不覆盖；备份父目录需由操作者准备。
- 同时保留应用版本、对应配置版本、独立托管的两把密钥及模型目录版本。密文备份本身不含外部密钥；恢复正确密钥的证据只能来自独立环境的演练。
- restore 保留 `state.pre-restore-<uuid>.enc`，清空恢复后的全部 OLUME 会话。用户必须重新登录；备份之后的资料/绑定变化可能丢失，需明确 RPO 后才能恢复。不得用旧快照覆盖仍在增长的旧版生产库。
- 本地恢复不会删除已创建的网关 token、撤回费用或恢复网关 Cookie 状态；这些只能由负责人核验后逐项补偿，禁止自动删 token“清理”。重新授权同样可能创建新产品 token，先查明实际清单。
- 改 issuer 会改变 JWT 验证及派生 token namespace；改 deployment URL 必须使用新 ID 并显式重新绑定。不要通过改 ID/域名/密钥来绕过启动失败：先恢复一致配置，确认是否真要迁移，再走独立变更方案。

## 7. 必须由维护者/环境负责人提供的具体待办

这些是下一次真实操作的输入，不阻塞本批代码交付；目前全部未执行、未静态猜测生产值。

1. 指定新测试区域及独立 origin、DNS/TLS 负责人、具体新建路由，并确认旧 origin/更新/回调不变。
2. 指定单实例宿主、卷位置/容量/权限、进程用户、密钥保管与备份负责人；提供恢复目标时间/RPO和一次独立恢复演练窗口。
3. 网关维护者提供实际仓库版本/部署标识、协议差异、会话策略、独立测试账户及允许创建 token 的范围、模型清单和费用上限；禁止临时借生产用户凭据。
4. 提供旧消费者与共享资源清单，以及获准比较的配置信息；无法提供的目录/密钥关系由原负责人现场核验，报告仅收结论和证据标识。
5. 确定反代请求/响应超时、限流维度、SSE/取消验证方式和日志字段；说明代理共享桶下允许的试点人数与请求预算。
6. 指定灰度桌面/服务 commit、测试人员/设备、观察时段、延迟/错误/费用阈值及停止/回退责任人，并申请该次启动、登录和付费模型调用的明确授权。

本批不决定独立注册、找回密码、MFA、商业定价或旧版退役。上线准备遵守 [COEXISTENCE](../COEXISTENCE.md)，与上述产品决定分开。

## 8. 验证及交付

BDD 先新增 `preflight.test.ts`，原实现按预期因不认识 preflight 而失败；随后接入现有 CLI。合成回归覆盖显式配置、不继承环境、缺参照、相同/父子/符号链接目录、issuer/namespace/交叉密钥复用、缺失/空/错误模型目录、实例锁/密文/部署固定关系、不改状态和不出网；真实 CLI 子进程覆盖四种运维命令及 0/1/2 退出语义。

```bash
pnpm --dir apps/account-service exec vitest run \
  src/__tests__/preflight.test.ts src/__tests__/config.test.ts \
  src/__tests__/store.test.ts src/__tests__/service.test.ts \
  src/__tests__/new-api.test.ts --maxWorkers=2 --no-cache
pnpm --dir apps/account-service run typecheck
git diff --check
```

最终 5 文件 / **61 项通过**（1.85 秒）：新增 preflight 12、config 3、store 10、service 19、new-api 17；其中 CLI smoke 覆盖四个真实子命令。受影响账户服务包 **typecheck 通过**，`git diff --check` 通过。初轮 60 项之后补充“已阻断时跳过状态读取”回归，不把两轮计数累加。没有运行会监听端口的 HTTP 测试、真实应用或网关。Node 22.22.3 / pnpm 10.33.2，未安装依赖；macOS arm64 实际执行，Windows/Linux 仅检查 Node/path/临时目录分支，未运行。

code-simplifier 复核限定本次修改：抽出原 `checkState` 供 check/preflight 共用，保留原 check/backup/restore 返回与副作用；文件解析和配置比较放在一个小模块，不引入插件化规则引擎或第二套配置 schema。配置测试改用显式临时目录，避免触达真实 HOME 默认路径。

交付为本分支 DCO 提交供总控合入，受影响账户包 patch 版本及公共台账由总控统一递增/更新。下一步是按第 7 节填实独立测试环境与操作范围后申请真实动作；当前离线结果不替代部署、容量、旧版兼容、真机和跨平台验收。
