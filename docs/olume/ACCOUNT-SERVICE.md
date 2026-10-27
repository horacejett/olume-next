# OLUME 独立账户服务

状态：本地实现与自动化合同验证；**未部署、未连生产网关、未进行真实浏览器/桌面登录或付费推理**。

## 当前边界

桌面 → OLUME 账户服务 → New API 适配器 → 对应区域网关。

桌面沿用原有系统浏览器授权、PKCE、loopback 回调、JWT 续期和 safeStorage 链路，仅新增 `account` 登录方式。账户服务的 `/api/auth/providers` 下发此能力，普通社会化/企业 SSO 状态机继续保留。客户端不保存 New API Cookie，不调用其账户管理 API，也不接收网关原始 Key。

当前是**已有通道账户接入**：用户名和密码经浏览器 HTTPS 表单交给 OLUME 服务，再由适配器验证。OLUME 独立签发访问令牌、刷新令牌与推理凭据，管理撤销和设备会话；尚未建立自有密码、注册、重置密码或 MFA 体系。网关要求二次验证时明确拒绝，不绕过验证。未来替换验证来源时保持桌面合同不变。

`apps/account-service/src/new-api.ts` 封装 New API 管理协议，`gateway-errors.ts` 统一转换网关错误。暂按现有通道合同支持登录、用户资料、产品专属 token 的查询/创建/Key 提取、模型列表、配额与推理。它没有管理员密钥，也不接收任意代理地址。首次登录可能在该用户的网关账号内创建一个由账户服务 public URL（issuer）与网关 deployment ID 共同派生的 `olume-<namespace>-...` 名称的令牌；当前自动测试全部使用假网关，未实际创建生产令牌。

## 已实现的 HTTP 合同

| 入口 | 行为 |
|---|---|
| `GET /healthz` | 存活与部署区域 |
| `GET /api/auth/providers` | 独立账户登录能力 |
| `GET /api/auth/account/authorize`、`POST /api/auth/account/submit` | 有效期内的浏览器表单、CSRF、来源和 Cookie 校验；只回调 `127.0.0.1:<port>/auth/callback` |
| `POST /api/auth/token` | 一次性授权码、S256 PKCE 和设备绑定 |
| `POST /api/auth/refresh` | 刷新轮换；并发/30 秒内重试返回同一令牌对；上一代令牌过期重放撤销会话 |
| `GET /api/me`、`POST /api/auth/logout` | 稳定身份读取、立即撤销会话及推理凭据 |
| `GET/POST /api/olume/gateway-binding` | 当前网关绑定读取、显式授权替换；部署/绑定冲突不自动覆盖 |
| `PATCH /api/me/profile` | 保存个人显示名或固定预设头像 URL，两个字段整体校验；任意头像 URL、上传及清除不支持 |
| `GET/HEAD /assets/avatars/:id.png` | 公开读取固定 30 款内置 PNG；无凭据、无用户资料，未知路径拒绝 |
| `GET /api/model-access/credentials`、`POST .../credentials/rotate` | 发放/轮换 OLUME 推理凭据，服务端保存真实网关 Key |
| `GET /api/model-access/models?schemaVersion=5` | 显式核实的目录与网关实际授权模型交集 |
| `GET /api/olume/usage` | 原始配额单位、用量与请求数；未换算币种，桌面账单 UI 待接入 |
| `POST /gateway/v1/{chat/completions,responses,messages,embeddings}` | 允许清单内的推理代理，保留流式响应、取消和超时；隐藏上游错误正文 |

访问 JWT 有效期 1 小时，会话最多 30 天。每次访问仍核对服务端会话，所以退出立即生效；同一账户/设备重新登录替换旧会话。重启后已完成登录的会话可恢复，尚在浏览器中的临时授权须重试。未知或未部署业务返回明确错误，不假装成功。

网关 Key 撤销或管理 Cookie 过期返回 `502 / GATEWAY_AUTH_EXPIRED`，不撤销仍有效的 OLUME 会话；用户需显式重新授权后再重试。额度不足、模型不可用与权限拒绝分别输出稳定代码，不透传上游错误消息。网关限流只转发有效的等待秒数，不统一伪造 600 秒；本服务自身登录限流保留原等待时间。不会自动重放可能已计费的推理。完整合同与限制见 [离线 HTTP 实施记录](iterations/account-offline.md)。

客户端按服务分别判定能力；显示名及预设头像使用同一个 profile 合同，预设头像具有独立能力开关，不放开任意图片上传、credit 账单或支付。缺 auth 配置可读原资料但不能保存。`/api/olume/usage` 的原始用量不能直接当作旧账单余额。

预设写入只接受当前 `publicOrigin` 下固定 30 个 `/assets/avatars/<id>.png` URL，不接受 query/hash、未知 ID 或外部 URL。省略头像字段保留旧值，包括自定义或未知旧头像；显式无效头像会使同次显示名修改一并失败。账户服务携带 `resources/avatars/`，按模块位置读取，不依赖进程当前目录；部署源码时必须保留该目录及来源清单。固定素材可以公开缓存一天，不含用户数据。合同、许可及验证见 [预设头像服务](iterations/avatar-presets.md)。

桌面设置的「模型连接」已接入 GET/POST 绑定合同：当前状态读取、显式重新授权/更换通道账户、冲突提示，以及连接恢复。密码只用于本次请求；写入未知结果不自动重发。绑定等待已发送的凭据轮换结束，未知轮换按服务端 sid 保持屏障，真正的新登录会话可恢复；详见 [客户端绑定与竞态验证](iterations/gateway-binding-ui.md)。此处是源码与合成合同交付，真实桌面/网关联调仍未验收。

现有旧版仍在线。新版服务的部署与状态迁移仅针对自身独立目录，不能修改旧版账户库、撤销旧网关令牌或切换生产路由。共用网关的登录、令牌创建、额度和容量影响须独立核验，具体见 [新旧并行约定](COEXISTENCE.md)。

独立身份、网关绑定、兼容迁移及离线运维的精确合同见 [第二批实施记录](iterations/account-identity.md)。新账户使用 UUID；旧版 account-service 的 V1→V2 仅迁移本服务自有密文，保留客户端 membership/passportId 和现有会话归属，迁移前原子备份。不同部署同号或同名用户不自动合并。恢复会撤销快照中的会话，避免复活已退出的凭据。

## 存储与运行约束

- 单实例、串行事务、AES-256-GCM 加密文件，目录在仓库之外，文件权限 0600。密钥与文件分开备份，丢失密钥不能恢复。
- 独占锁防止多进程覆盖，文件损坏或错误密钥拒绝启动。异常终止留下锁时，先确认旧进程退出、备份数据，再手动移除该目录的 `service.lock`。
- 写入采用临时文件 fsync 与原子替换；目录同步为尽力而为，宿主卷的断电耐久性未实测。
- CN/Global 使用不同进程、数据目录、密钥和对应网关，不合并用户数据库。
- 默认监听 `127.0.0.1:8787`；正式环境通过 HTTPS 反向代理暴露。公网 HTTP、带凭据或查询的服务基址、仓库内数据目录均拒绝。
- 当前限流使用直接连接地址与账户哈希；不信任客户端伪造的转发头。反向代理下需配置边缘限流；单实例内存限流、文件存储和万级会话上限适用于初期联调，不能直接当作多副本生产部署方案。

运维 CLI 的 `preflight <候选配置绝对路径> [参照配置绝对路径]` 可只读核验操作者提供的配置、目录/密钥/issuer/namespace 隔离关系、模型目录和候选状态；不继承进程配置、不扫描旧服务、不读取参照的状态文件。`checked` 仅表示离线检查通过；共享网关额度、反代限流、容量与真实模型仍需独立核验。命令、退出码、实际影响、灰度观察和回退步骤见 [部署准备与预检](iterations/account-rollout-preflight.md)。

## 本机联调准备（尚未执行真实联调）

1. 将 `apps/account-service/.env.example` 复制到仓库之外，分别生成两把 32 字节密钥，配置独立 origin、目录和对应区域测试网关，显式填写 `OLUME_GATEWAY_DEPLOYMENT_ID`。不要先使用真实用户密码或生产网关来验收。
2. 配置经过核实的 `schemaVersion: 5` 模型目录。网关 `/v1/models` 只提供 ID，无法据此推断上下文窗口、引擎协议、价格；缺少目录时模型接口返回 `MODEL_CATALOG_NOT_CONFIGURED`。目录格式沿用 `packages/model-providers/src/modelAccessBean.ts` 和现有 validator，不新增一套模型协议。
3. 在 `apps/account-service` 中运行 `node --env-file=/absolute/private/account.env --import tsx src/server.ts`（Node 22.22.3 / pnpm 10.33.2）。生产应由进程管理器注入环境变量；不要把密钥直接写到命令行。
4. 桌面开发时使用现有文件端点覆盖能力：`XDT_ENDPOINT_MANIFEST_FILE` 指向 `config/endpoint.olume-local.example.json`，构建区域对应 `global`。该模板只设置本机账户/模型服务；其它云服务为空。**启动真实桌面/浏览器前仍须维护者批准。**
5. 正式域名确定后，账户与模型服务端点填 OLUME 账户服务，`authDesktopCallbackUrl` 继续留空以使用已有 loopback。仅支持 loopback 的首版不能填写托管回调 URL。

## 后续决策与缺口

独立注册/找回/MFA、失去网关且无有效会话时的身份恢复、正式域名、法律页面、生产部署与共享资源联调尚未完成。稳定身份、显式绑定与桌面入口已实现，合成数据的备份恢复已验证。账单充值、组织权限、云同步、文件云存储、语音等原在线功能尚无替代后端；当前不启用。账户注销接口明确声明不可用。登录页先提供已有账户说明与本地模式入口，不记录不存在的协议同意。

## 验证

身份与恢复批次的 `pnpm --filter @olume/account-service exec vitest run --maxWorkers=2 --minWorkers=1` 与类型检查通过，共 65 项。测试涵盖 PKCE、CSRF、刷新/撤销、加密持久化/重启、稳定身份/绑定、迁移/备份恢复和网关错误；其中 16 项通过真实生产 Node HTTP 桥、共享 auth-client 与本机假网关，验证登录→目录→SSE、断连取消和凭据恢复。其余使用内存替身，均无生产请求；不等同于部署后或桌面登录验收。

0.0.4 预检批次新增 12 项，连同原配置/存储/服务/适配器共 61 项定向验证及类型检查通过；包含四个 CLI 子命令的合成 smoke。本批未重跑会监听端口的 HTTP 文件，不能把历史 HTTP 结果称为本次部署验证。精确命令见部署预检报告。
