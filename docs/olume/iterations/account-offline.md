# S01-A 账户服务离线 HTTP 闭环

> 总控整合补记（2026-10-27）：本批已通过 `330054cb8b051ba6e808e251b2c453d0ad7140ab` 合入 `codex/olume-foundation`，专项原分支已同步 GitHub。版本、完整桌面类型检查、公共测试卫生基线与文档收尾已完成，详见 [统一验收](../ACCEPTANCE.md)。下文保留专项交付时的记录，“待总控”事项以此补记为准。

状态：本批离线闭环已完成，待总控整合；生产部署、桌面 UI 联调和独立身份体系仍未完成。只修改账户服务及本记录；包版本、公共文档和最终集成由总控处理。

## 基线与范围

- 核验日期：2026-10-27（Asia/Shanghai）。
- OLUME 基线：`d69e1767d89023bc89a00d5b1af325863068ba9d`，分支 `codex/account-offline`。
- Cindy：`v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0；已有入口、IPC、状态、存储、取消和跨端源码映射见 [服务审计](../../upstream-parity/2026-10-27/services.md)。Cindy 仓库不含账户服务器，本批服务状态为 `intentional-divergence`：沿用客户端协议，独立实现服务。
- New API：`QuantumNous/new-api`，`v1.0.0-rc.21` / `bde9b2f44887d34ec54799ae191d50f97914359e`，AGPL-3.0；仅阅读协议，不复制实现。不能据此断言真实部署镜像与该提交一致。
- 环境：macOS、Node 22.22.3、pnpm 10.33.2，使用总控安装的隔离锁定依赖；未安装或重建依赖，未修改 lockfile/native 配置，未运行桌面应用或访问真实账户、用户配置、推理服务。

## 最终实现

1. 将生产 Node HTTP 桥提取为 `createAccountHttpServer`，CLI 和集成测试共用同一工厂。保留请求体上限、超时、固定服务 origin、流管道和断连取消行为。
2. 管理 Cookie 或网关 Key 遭遇上游 401 时，统一返回 HTTP 502 / `GATEWAY_AUTH_EXPIRED`，避免把上游失效误当成 OLUME 会话 401。OLUME 的 access/refresh/inference 会话鉴权仍使用原有 401。
3. 上游 403 / `insufficient_user_quota` 映射为 `INSUFFICIENT_QUOTA`；503 / `model_not_found` 映射为 `MODEL_NOT_AVAILABLE`。其余 403 只称 `GATEWAY_ACCESS_DENIED`，因为模型权限、IP、分组和用户禁用都可能使用该状态，不能只凭状态猜测原因。
4. 错误代码仅从已核验的 OpenAI `error.code` 或 Claude `error.type` 中选择；不透传原始消息、Cookie、内部渠道头。需要读取正文的错误限于 403/503，最多 16 KiB / 1 秒，格式错误、过大或未结束时降级；所有失败响应取消剩余正文。
5. 网关 429 仅转发经校验的非负安全整数等待秒数；没有有效值就不返回 Retry-After。保留本服务登录限流现有的 600 秒提示，不再把该值强加给上游限流。
6. 新增 13 项真实 HTTP 验收和 5 项异常体边界测试。没有修改 auth-client、全局 accountId、会话存储模型或注册/MFA 功能。

## 行为与源码映射

下列服务器行为均为 `intentional-divergence`，不宣称移植了未公开的 Cindy 服务端。New API 作为外部协议边界；原客户端与存储的既有实现保持不变。

| 行为 | 固定来源 | OLUME 实现 / 验收 | 本批结论 |
| --- | --- | --- | --- |
| 已有账户 → PKCE → 本地会话 → 目录 → 推理 | Cindy `packages/auth-client/src/{client,types}.ts`；New API [路由](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/router/api-router.go)、[Token 控制器](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/controller/token.go) | `service.ts`、`sessions.ts`、`new-api.ts`；`http.test.ts` 实际 CindyAuthClient 及生产 HTTP 工厂 | 登录、目录交集、SSE、OLUME 与上游 Key/Cookie 隔离通过 |
| 读取首帧后取消，释放未结束的上游连接 | 既有 Node HTTP / fetch 取消链；Cindy 客户端取消合同见基线审计 | `server.ts` → `http-server.ts` → `new-api.ts`；`http.test.ts` 等待上游 socket close | AbortController 取消与 response.body.cancel 均通过；后续请求可用 |
| 网关 Key 撤销 / 管理 Cookie 过期 | New API [middleware/auth.go](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/middleware/auth.go)：管理未登录和 TokenAuth 无效令牌返回 401 | `gateway-errors.ts`；`new-api.ts` 管理、models、infer；`http.test.ts` 两个恢复场景 | 返回稳定 502，OLUME 会话仍可读 me；重新登录恢复，同一 membership 不变 |
| 额度不足 | New API [service/billing_session.go](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/service/billing_session.go)：403 + insufficient_user_quota；[types/error.go](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/types/error.go) | `gateway-errors.ts`；HTTP 用例与 `new-api.test.ts` Claude 错误 | 仅白名单代码输出；令牌预扣失败不武断认定余额不足 |
| 模型无权限 / 无可用渠道 | New API [middleware/distributor.go](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/middleware/distributor.go)：模型权限 403、无可用渠道 503/model_not_found | `gateway-errors.ts`；`http.test.ts` 403、503 两项 | 泛化权限拒绝与模型不可用分别映射；不读取 message 猜测模型权限 |
| 限流 | New API [middleware/model-rate-limit.go](https://github.com/QuantumNous/new-api/blob/bde9b2f44887d34ec54799ae191d50f97914359e/middleware/model-rate-limit.go)；Cindy auth-client 的 Retry-After 语义 | `contracts.ts`、`gateway-errors.ts`、`service.ts`；HTTP 4 项等待值 | 7 秒保留，缺失/非法/超出安全整数均不伪造等待期 |
| 刷新重放、退出、过期隔离 | Cindy auth-client 的 refresh/logout/me 合同；OLUME 既有 sessions 生命周期 | `sessions.ts` 未改；`http.test.ts` 两账户、同账户两设备、31 秒刷新重放与 31 天会话过期 | 只撤销对应会话；其他账户/设备保持可用 |
| 异常正文和恢复 | New API 错误 envelope 与现有服务只输出稳定码的边界 | `gateway-errors.ts`；`new-api.test.ts` 5 项边界，HTTP 每个网关错误后的恢复 | 原始信息不出边界；不自动重放推理，显式下一请求恢复 |
| 加密持久化及重启恢复 | 既有 OLUME `store.ts`，Cindy 服务器存储没有公开源码 | `store.test.ts` 原有 5 项：密钥/篡改、落盘失败回滚、串行事务、锁/重启/撤销、地域/issuer 隔离 | 本批回归通过；真实 HTTP 场景使用内存 store，没有另建持久化方案 |

本地路径均相对于 `apps/account-service/src/`，测试位于 `__tests__/`。

## 验收证据

现有 34 项测试直接调用 handler 或替换 fetch，无法证明生产 Node HTTP 桥和真实断连行为。因此增加独立 HTTP 集成文件：每例创建两个 `127.0.0.1:0` 服务，以内存状态和合成凭据运行；afterEach 关闭服务及所有连接。等待 socket 事件，不以真实 sleep 驱动断连/过期；错误流超时使用假时钟。单文件预算 5 秒、最多 2 workers。

- Red：最初新增 13 项 HTTP 验收，旧错误处理 9 失败 / 4 通过，耗时 1.56 秒。失败点是鉴权、额度、权限、模型错误及强制 600 秒冷却期；取消链原本正确，提取后保持正确。
- Green：最终 5 个测试文件、52/52 通过；总 wall time 0.873 秒，其中 HTTP 13 项 172 ms、适配器 17 项 15 ms。
- 账户服务类型检查通过，`git diff --check` 通过。
- code-simplifier 复核完成：生产 HTTP 工厂共用、错误转换集中在一个小模块；去掉测试监听器转接、减少无用错误体读取，展开较长断言，未改动其他业务模块。

在本工作树执行：

```bash
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:$PATH"
pnpm --filter @olume/account-service exec vitest run --maxWorkers=2 --minWorkers=1
pnpm --filter @olume/account-service typecheck
git diff --check
```

没有启动真实 New API 应用，使用按固定源码合同构建的 loopback mock。未执行重型 desktop typecheck（由总控整合）、桌面/UI/打包验收、真实 HTTPS 代理/生产网关/MFA/Turnstile 或收费推理。macOS 上实测 Node 服务；Windows/Linux 没有执行环境，本批只确认新 HTTP/错误模块使用跨平台 Node API，无平台路径或 Shell 分支，不能标记运行或打包已验证。

## 恢复语义与保留差异

- Key 撤销和 Cookie 过期都要求用户显式通过已有账户入口重新授权。服务不保存密码、不在推理失败时创建新 Key，也不自动重放可能已计费的请求。当前 API 客户端能接收新代码，桌面的专属错误文案/重授权入口仍需后续 UI 联调。
- 重新登录更新账户共享的网关绑定；同设备旧会话被既有规则替换，其他设备会话继续使用更新的绑定。重新授权后还需用户重试原请求。Key 撤销场景会由现有 provision 逻辑创建新的产品专属 Key；Cookie 过期场景复用原 Key。
- 401 无法细分上游的撤销、过期、令牌余额或用户状态原因，统一提示网关鉴权失效；403 无稳定代码时不区分模型/IP/分组禁用。200/success:false 继续保持 GATEWAY_REQUEST_FAILED，不解析本地化 message。
- 当前 Retry-After 白名单只接受 delta-seconds；HTTP-date 暂不透传，客户端不获得具体冷却时刻但仍收到 RATE_LIMITED。需要支持日期时，应另核对服务端 Date、时钟偏移及异常日期边界。
- 成功 SSE 的内容和中途错误仍按原流转发；白名单处理针对非 2xx HTTP 响应。未新增 SSE 语义重写或自动重试。
- 回退可撤回本批错误转换/Retry-After 改动而保留 HTTP 测试工厂，但会恢复模糊网关错误与错误冷却期。没有数据迁移，可直接回退代码；不删除既有账户/会话。

## 后续独立身份与网关绑定方案（未实施）

1. 新建不可变的 OLUME subject UUID，将独立身份与网关绑定分开。绑定显式记录 deploymentId、region、gatewayUserId、加密凭据及状态；不再把网关数字 ID 本身当成长期身份。同名用户或不同部署的同号 ID 不自动合并。
2. 本批保留 `${region}:${gateway.id}`。后续必须先设计版本化、原子、可回退的加密文件迁移及 legacy-key → subject 映射，保留已有 membership/passportId 和设备会话归属。不能直接改 accountId 字符串，也不能只迁数据而漏掉 JWT sub、刷新会话和 region 校验。
3. 旧 JWT 在有限兼容期通过受控别名验证，新签发 JWT 使用 subject；旧 refresh 与 sid 的映射随事务迁移，退出/重放仍精确撤销对应 sid。迁移失败回滚完整快照，不产生第二个账户。需新增旧版本重启、跨区、重复网关 ID、并发刷新/退出和回滚测试。
4. 网关绑定更新需显式重新授权和唯一性校验；独立注册/找回/MFA 另列身份模块，禁止借绑定更新隐式合并身份。网关失效不删除 OLUME 身份。更换 gatewayUrl 前必须先落地部署绑定与迁移策略，避免同数字 ID 被误认成同一账户。

后续部署、身份体系及桌面端到端均保持 `not-started`，不能据本批离线通过声称整个 S01/S04/S05 生产功能已完成。
