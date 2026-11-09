# New API rc.21 国内与国际区接入验收

2026-11-10。正式云 V5 基线 `f3f918eab17de5e27cb5719827c3fce0bb7edf0b`。本批以账户解耦候选 `1a98e879e6d5e9fcb772738c227f351bf3a2ea5f` 为基底，分支 `codex/model-gateway-rc21-account-interop`，新增双区合成测试和本文。前一阶段快照 `codex/model-gateway-rc21-regions @d995cbaa0f` 保留正式旧基线的自动绑定和已有本地身份显式绑定证据。两者与 RC49 管理 Bearer 候选分别维护。

维护者提供的国内 `https://api.olume.cn` 与国际 `https://api.olume.ai` 均由公开 `GET /api/status` 确认为 `v1.0.0-rc.21`。已核对上游标签实际提交 `bde9b2f44887d34ec54799ae191d50f97914359e`。密码登录建立 Cookie 会话，模型令牌读取走 `POST /api/token/:id/key`。模型发现 `GET /v1/models` 使用推理令牌。目标实例是否启用了密码登录、Turnstile、二次验证及模型组策略仍需用专用测试账户验收。 [rc.21 发布](https://github.com/QuantumNous/new-api/releases/tag/v1.0.0-rc.21) · [登录源码](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/controller/user.go#L138) · [模型路由](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/router/relay-router.go#L19)

客户端沿固定 Cindy `v0.1.128 @9d62b213c960c63daa46996de8a606965f2f2299` 所核验的账户合同，复用 V5 模型接口。旧 OLume 基线 `26227bf6` 的双站竞争式登录属于历史行为。新版入口先确定区域，账户服务只向该区域唯一网关发送凭据。账户解耦候选在 `new-api` 模式下同样先验证身份和设置独立密码，由用户显式提交 `POST /api/olume/gateway-binding` 才建立模型绑定。单独的 `identity-only` 服务配置模式由账户专项验证。 [账户解耦](upstream-parity/account-login-model-separation-2026-11-10.md)

## 已验证的合成行为

| 场景 | 结果 |
| --- | --- |
| 两份环境互作离线预检参照 | 独立 issuer、密钥、数据目录、网关 origin 及产品命名空间。两份结果均 `checked`、`isolationCompared:true`、`gatewayShared:false`，检查不出站。 |
| 两区首次登录与独立密码 | 两个真实 HTTP 账户实例分别执行 PKCE，提交只访问选定的回环网关。首次通道验证和首次设密分别只触发一次本区 `POST /api/user/login`。未创建模型令牌或绑定，未保存网关 Cookie，未绑定的模型凭据请求返回 409。两个网关均返回用户名 `alice` 和数字 ID `1`，两侧 OLUME membership 和 passport 分别生成。 |
| 两区分别显式绑网关 | 提交对区部署 ID 在出站前拒绝。正确的 `POST /api/olume/gateway-binding` 才创建本区产品令牌，OLUME membership 保持原值。两侧产品命名空间不同，双方的 access、refresh 和推理凭据在对方均被拒绝。 |
| 账户模型目录和推理 | 各区使用自己的产品 Key 读取 `/v1/models`，返回与该区 V5 审核目录的交集。未审核模型与审核但未获网关授权的模型均从目录排除。两区均用自身的模型和 Key 接收 SSE；现有回归覆盖首帧取消及上游连接释放。 |
| 网关掉线 | 两区分别预设独立密码。网关不可用时，已建立 OLUME 身份仍能续期、查询自身资料及用独立密码登录，登录路径不访问网关。模型目录返回独立网关错误。 |

`pnpm exec vitest run apps/account-service/src/__tests__/{http,preflight,new-api}.test.ts --maxWorkers=2` 共 56 项通过。`pnpm --filter @olume/account-service typecheck` 通过。两条双区回归复用原生产 HTTP 桥、New API 适配器和运维预检。code-simplifier 复核保留同一回环夹具与一套预检，业务代码及数据版本沿账户候选。

## 配置工作表

| 配置 | 国内 | 国际 |
| --- | --- | --- |
| `OLUME_ACCOUNT_REGION` | `cn` | `global` |
| `OLUME_GATEWAY_MODE` | 首次身份联调用 `identity-only`，模型联调才用 `new-api` | 首次身份联调用 `identity-only`，模型联调才用 `new-api` |
| `OLUME_GATEWAY_URL` | `https://api.olume.cn`，真实联调用该区独立授权测试账号 | `https://api.olume.ai`，真实联调用该区独立授权测试账号 |
| `OLUME_GATEWAY_DEPLOYMENT_ID` | 启用前分配持久、唯一的国内部署 ID | 独立的国际部署 ID |
| `OLUME_ACCOUNT_PUBLIC_URL` | 正式已知 origin 为 `https://c.olume.cn`，隔离试验需独立候选 origin | 正式独立 HTTPS origin 待确认 |
| `OLUME_ACCOUNT_DATA_DIR` | 国内专属绝对数据目录 | 不重叠的国际专属绝对数据目录 |
| `OLUME_ACCOUNT_SIGNING_KEY`、`OLUME_ACCOUNT_STORAGE_KEY` | 两把独立密钥，由运营注入 | 另两把独立密钥，由运营注入 |
| `OLUME_MODEL_CATALOG_FILE` | `new-api` 模式使用国内 V5 私有审核目录，`identity-only` 删除该配置项 | `new-api` 模式使用国际 V5 私有审核目录，`identity-only` 删除该配置项 |

各区 V5 文件独立列出已核实的模型 ID、协议、引擎和上下文限制。供应商模型列表只提供授权集合，不能据此推断协议。已知公共 Registry 是独立合同。模型实际推理权限和额度由 New API 控制，审核目录仅决定 OLUME 可发现的模型。正式配置样例见 [账户 env](../apps/account-service/.env.example)。

各区环境文件及密钥由维护者在隔离运维环境提供。先按相反方向各跑一次当前产物的离线预检，验证双方区域、状态、数据及密钥隔离。命令中的两个配置路径均为占位路径。

```sh
set -o pipefail
node /absolute/release/operations.mjs preflight /absolute/private/cn.env /absolute/private/global.env \
  | jq -e '.status == "checked" and .region == "cn" and .stateCheck == "checked" and .isolationCompared and (.gatewayShared == false)'
node /absolute/release/operations.mjs preflight /absolute/private/global.env /absolute/private/cn.env \
  | jq -e '.status == "checked" and .region == "global" and .stateCheck == "checked" and .isolationCompared and (.gatewayShared == false)'
```

保留原命令非零退出的阻断意义。离线结果仍需对照账号归属、网关实例、独立卷、入口 TLS 和反代。

## 真实联调门槛

1. 确认两个区域的独立测试账户、授权模型、管理登录策略、可接受的产品 token 增量和用量上限。现有账号与令牌保护按原生产约定。两区分别授权测试，禁止向两个 origin 同时递交一次登录口令。
2. 先做登录、账号归属、V5 目录与原始额度检查。核对产品 token 的命名空间及账户绑定。额度获准后做一次受限推理和一次流式取消，记录首次响应与扣费。公网 Cookie、TLS 和供应商响应属于现场验收。
3. 账号绑定通过后按区域逐一开放客户端模型地址。同步核对自动触发的账单、组织额度或共享额度请求。原始 `/api/olume/usage` 按独立接口验收。
4. 模型联调失败时撤回客户端相应区域模型入口。服务端可回到 `identity-only`，保留该区原网关地址、固定部署 ID、issuer、密钥和数据目录，移除模型目录配置。既有绑定和会话保留。复验独立密码登录、会话续期、原站身份验证与模型入口拒绝。
