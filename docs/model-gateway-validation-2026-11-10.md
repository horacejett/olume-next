# 模型网关管理鉴权兼容候选

2026-11-10。基线 `f3f918eab17de5e27cb5719827c3fce0bb7edf0b`。代码候选 `a28d2ab6748546fbca715e500f22c91de936fefc`，工作分支 `codex/model-gateway-validation`。目标环境的网关实现、版本、额度和真实账户待维护者提供。此候选独立保留，是否整合取决于真实网关合同和账户状态版本决策。

## 来源和复现

- Cindy 正式版固定为 `v0.1.128 @9d62b213c960c63daa46996de8a606965f2f2299`，Apache-2.0。核对 `v0.1.121..v0.1.128` 相关变更。账户鉴权客户端源码未变，账户模型消费仍是 V5。相关新变化是独立 V6 Registry 的推荐引擎能力和 BYOK 价格投影。账户代理沿用原接口，公共目录升级另行处理。 [Cindy v0.1.128](https://github.com/makecindy/cindy/releases/tag/v0.1.128)
- QuantumNous/new-api 的 GitHub 最新 release 在核验时为 `v1.0.0-rc.49 @48a6c87f9e7757fdc58e5be9bcb4f8281ad0dfd0`，发布时间 2026-11-08 05:06:38 UTC。标签为 RC，GitHub 的 `prerelease` 字段为 false。候选按公开接口行为重新实现，来源未用于判断用户实际网关版本。 [New API release](https://github.com/QuantumNous/new-api/releases/tag/v1.0.0-rc.49)
- 原 OLUME 适配器预期登录直接返回用户对象并签发 `session=` Cookie。RC49 返回嵌套的 `data.user`、面板 JWT、类型和绝对有效期。后续管理调用读取 Authorization。用这两种返回结构分别合成测试，原实现对 RC49 登录和新版二次验证各失败一项。 [登录源码](https://github.com/QuantumNous/new-api/blob/48a6c87f9e7757fdc58e5be9bcb4f8281ad0dfd0/controller/user.go#L187) · [鉴权源码](https://github.com/QuantumNous/new-api/blob/48a6c87f9e7757fdc58e5be9bcb4f8281ad0dfd0/middleware/auth.go#L192)

## 行为和数据边界

| 路径 | 验证结果 |
| --- | --- |
| OLUME PKCE → New API `POST /api/user/login` | 旧登录继续走 Cookie。成功响应带新版标记时验证完整 Bearer 合同，格式错误明确失败。新版验证挑战映射到 `MFA_REQUIRED`，停用仍拒绝。目标若启用密码加密、Turnstile 或二次验证，需另外核对其登录要求。 |
| New API `GET /api/token/`、`POST /api/token/`、`POST /api/token/:id/key` | 旧管理沿 Cookie 和账户头，新管理沿短期 Bearer。只沿既有产品 namespace 查找、创建或读取自己的模型 Key。 |
| OLUME `GET /api/model-access/models?schemaVersion=5` 与 `POST /gateway/v1/chat/completions` | 审核目录与网关模型集合相交。推理仍使用产品 Key，流首帧、取消和重试由现有 HTTP 和独立产物演练覆盖。 |
| OLUME `GET /api/olume/usage` → New API `GET /api/user/self` | 返回原始额度单位。两个合成账户读到各自用量。新版管理令牌过期在本机返回 `GATEWAY_AUTH_EXPIRED`，当次不访问上游，原 OLUME 身份和仍有效的产品 Key 保持可用。 |
| 加密绑定与旧状态 | 仅当前 V5 绑定增加可选 `dashboardAccess`，旧绑定形状与旧 V1–V4 解析保留。现代绑定的 `cookie` 为空。OLUME 继续通过原 AES-GCM 绑定持久化保存访问令牌和绝对有效期，刷新 Cookie 被丢弃。已验证序列化/解密往返、密文不含明文、客户端响应无管理凭据。 |

新版管理凭据在当前绑定内随显式重绑替换。旧 V5 的绑定复用历史 gateway 解析器。兼容回归实际执行这个解析器，证明旧读写会剥掉 `dashboardAccess` 并保留空 Cookie，因此旧代码无法据此取得管理权限，产品推理 Key 仍独立存在。现代绑定已写入后，旧版对原数据目录的无损降级不可用。整合前要与恢复码专项协调明确的状态版本、回退边界和冷恢复行为。V5 目前可把管理令牌随现有加密绑定带入快照，旧快照中的凭据仍受原绝对到期与网关撤销约束。安全回退优先保持已支持的新二进制、关客户端入口并回到 disabled 模式，核对当前数据与快照后的授权变化。

## 真实接入顺序

1. 明确目标网关部署身份、可验证的构建版本和 HTTPS 根地址。给隔离实例准备普通测试账户、至少一个已批准模型、实际用户额度和验收费用上限。产品 Key 的创建当前继承网关用户的额度设置。V5 目录过滤限制客户端可发现的模型，真实推理的授权与扣费由网关执行。测试账户的可用模型和额度应在独立网关预先设置。
2. 在隔离环境准备当前配置要求的 `OLUME_GATEWAY_MODE=new-api`、`OLUME_GATEWAY_URL`、稳定唯一 `OLUME_GATEWAY_DEPLOYMENT_ID`、仓库外私有 `OLUME_MODEL_CATALOG_FILE`。同一独立账户服务的 issuer、签名密钥、存储密钥和数据所有权沿已核定配置。不要把公共 V6 Registry 直接作为账户 V5 目录。用产物的 `node /absolute/release/operations.mjs preflight /absolute/private/candidate.env /absolute/private/reference.env` 核对离线隔离。预检报告中的外部检查还需单独验收。
3. 使用测试账户完成现有 OLUME 登录和显式网关绑定。核对网关版本是否支持本候选登录方式、产品 token 增量、账户 V5 模型交集、不同账户的用量归属与原始单位。验证额度不足的拒绝结果。经费用授权执行一次限定输出的实际推理、一次首帧取消，记录网关实际用量增量、代理耗时和断连。遇响应不明先查审计结果再决定重试。
4. RC49 管理 Bearer 有效期 15 分钟。过期或被供应商撤销后，读取原始用量需由用户用现有显式绑定入口重新验证网关账户。它不会使 OLUME 登录或有效产品推理 Key 同步到期。候选不自动存储和轮换 refresh Cookie。每次密码重新登录可能创建新面板会话。RC49 默认会话上限为 50 个活跃和 24 小时内 100 次签发，会话最长 30 天。持续后台展示额度需要另外选定低权限的查询方式或审查完整刷新、会话清理与撤销方案，不能靠高频提示重新绑定。 [固定版会话合同](https://github.com/QuantumNous/new-api/blob/48a6c87f9e7757fdc58e5be9bcb4f8281ad0dfd0/docs/authentication.md)
5. 确认测试结果和退出条件后再考虑正式 `modelAccessApiBaseUrl`。同步核对桌面由该端点触发的额外接口。现有 OLUME 原始用量路径是 `/api/olume/usage`，和上游组织额度、共享额度、账单接口分别验收。上一版网关为 disabled 时，对应客户端模型端点保持未启用。公网 TLS、反向代理、真实推理和原生客户端交互为后续验收项。

## 验证记录

- `pnpm exec vitest run apps/account-service/src/__tests__/{new-api,http,store,state-v5,account-security-restore}.test.ts --maxWorkers=2` 74 项通过。变更前同一网关 HTTP 与适配器旧回归 40 项通过。新增两项初次复现失败，修复后通过。账户 typecheck 与全云 `pnpm typecheck` 通过。
- 旧工作树初次全云 typecheck 缺当前锁文件已有的 zod 链接。用 `pnpm install --frozen-lockfile --offline --ignore-scripts` 恢复锁定依赖，未修改锁文件。
- `pnpm smoke:deployment` 以 `a28d2ab674` 的干净源码构建独立 Node 发布包并通过现有 loopback 合成演练（`sourceDirty: false`），包括旧 Cookie 网关、登录、目录、SSE、取消、备份恢复和统一宿主。新版 Bearer 专门由账户生产 HTTP 桥与真实路由的定向用例覆盖。
- code-simplifier 复核复用原 HTTP、网关隔离、加密事务和模型代理。生产增量只处理新旧登录响应、管理请求头和绑定解析。验收使用临时合成账户与假网关。
