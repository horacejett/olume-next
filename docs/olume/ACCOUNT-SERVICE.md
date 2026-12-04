# OLUME 独立账户服务

2026-11-16。现网深圳云 0.1.42 的官方聊天模型随 New API 授权刷新，专用国际账号实测 14 个聊天模型、DeepSeek V4 Flash 流式和美元余额。已有独立密码继续按过渡方案运行。 [当前交接](HANDOVER.md) · [线上验收](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/cloud40-dual-gateway-login-2026-11-16.md#官方模型随-new-api-授权刷新)

## 目标架构

2026-12-04，认证站负责身份验证、会话和撤权、服务发现及轻量协调。模型代理、协议转换、托管转写和大对象处理在独立业务服务运行。此处的现网过渡说明保留原合同，拆分按 [云服务职责与迁移](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/cloud-service-boundaries-2026-12-04.md) 进行。

- **账号由 New API 管理。** 国内 `api.olume.cn` 和国际 `api.olume.ai` 继续负责本区注册、密码、找回、停用、已配置的二次验证，以及站点自身的角色、分组和额度。新客户端与 OLUME 云业务只调用 OLUME 身份接口。New API 的验证步骤、响应和版本差异由服务端适配器处理；保留已有客户端的登录、换码、刷新和退出合同。
- **OLUME 签发会话并持有稳定的业务身份映射。** 用「固定站点标识 + New API 用户 ID」映射已有 OLUME 业务身份。保留会话、设备、BOT、群和文件所需的归属与撤权记录。同名账号或不同站点的同数字 ID 分开处理。新增业务复用统一鉴权，例如会议转写验证同一个 OLUME 会话，再按会议资源归属和实际用量规则判断访问。New API 的账号状态由适配器复核，验收时明确停用及撤权生效时限。
- **官方模型列表跟随实际通道授权。** 每个账号的列表以对应 New API 站点用该账号通道凭据返回的授权模型为源。OLUME 在服务端把可核实的名称、调用协议、上下文和能力转换成客户端现有 V5 合同；优先采用网关返回的可信字段或复用已有模型元数据。仅为网关缺失的数据补兼容配置，逐步撤除按站维护完整模型名单的做法。协议未核实时保持不可用，不猜测调用方式。自定义供应商沿用自己的模型配置。
- **收敛按兼容迁移执行。** 先核对已有独立密码、纯本地身份及原站绑定；由本人验证原站账号后绑定到原有业务身份，保留现有数据及设备。已有独立登录与会话的退出时机跟随迁移结果。用同一个客户端验收两站登录、MFA、停用、续期、会议鉴权和模型授权增删；用合成网关切换认证合同证明仅修改云端仍兼容。现有生产云和两站账号配置按当前状态运行。

## 现网过渡实现

桌面 → OLUME 账户服务 → New API 适配器 → 对应区域网关。

维护者确认国内 `api.olume.cn`、国际 `api.olume.ai` 的既有账户继续作为各自区域的首次身份来源。旧仓 `26227bf6` 由主进程直接调用 `/api/user/login`，并以对应站点的设备令牌调用 `/v1/models`。两站的公开 `/api/status` 在 2026-11-10 均报告 `v1.0.0-rc.21`。新版两个区域保持独立 issuer、数据和固定部署标识。以部署标识和已验证的用户 ID 定位同一身份，同名或同数字 ID 不触发跨区域合并。 [国内公开状态](https://api.olume.cn/api/status) · [国际公开状态](https://api.olume.ai/api/status)

新客户端只登录独立 OLUME 服务。首次使用旧账户需要原站完成身份校验。之后由 OLUME 保存账号、独立密码和会话，已经设置 OLUME 密码的用户可在上游不可用时登录，既有会话也由 OLUME 续期。云 0.1.32 已将首次验证和模型令牌开通分开，支持一次验证后直接设置独立密码。可先用 `identity-only` 联调旧账户，随后启用模型网关。模型连接显式绑定对应站点的原账户，模型目录由用户实际 `/v1/models` 与已核实的模型元数据求交集。New API 合同变化由服务端适配器处理。 [云源码与验收](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/upstream-parity/account-login-model-separation-2026-11-10.md)

Desktop 0.0.41 在应用内输入账号密码。主进程根据 `/api/auth/providers` 能力选择入口，密码请求限当前区固定的 OLUME HTTPS，禁用重定向和 Cookie，沿用 S256 PKCE、设备绑定、JWT 续期和 safeStorage。通道与独立账号均开放时默认通道账号，可切换至独立 OLUME 账号。旧版服务保留原系统浏览器流程，联合登录、企业 SSO 和 H5 继续使用各自的授权流程。New API Cookie、用户管理和原始网关 Key 都由服务端封装。

当前支持**已有通道身份接入及显式设置独立密码**。通道登录由适配器验证。已有身份可在同一 PKCE 页面重新验证原登录通道密码，为原 owner 设置独立 OLUME 登录名和密码。模型请求失败不会撤销已建立的身份。云26已支持本人改密和撤销全部会话。开放注册、找回、MFA、完整常见或泄露密码拦截及安全通知仍待完成。网关要求二次验证时返回明确拒绝。尚无 OLUME 独立密码且原站永久不可用的用户需要另行核验身份。

固定登录来源不随模型连接换绑改变，不接受 bearer 或新模型账户代替本次原身份验证。设置密码与撤销已有设备会话原子提交，重复设置拒绝覆盖。密码使用异步 scrypt 哈希与随机盐，每进程最多两个并发计算；来源/账户限流及可恢复 HTML 错误保留，页面不回填秘密。完整实现、参数、边界及源码映射见 [独立登录实施记录](iterations/account-independent-login.md)。

`apps/account-service/src/new-api.ts` 封装 New API 普通用户协议，`gateway-errors.ts` 统一转换网关错误。云 0.1.32 的旧账号首次登录只调用身份验证，显式绑定模型后才在对应网关查询或创建产品专属令牌。令牌名由账户服务 issuer 与网关部署 ID 共同派生。自动测试使用假网关；两站及国际模型的实际验证见页首部署记录。

## 已实现的 HTTP 合同

| 入口 | 行为 |
|---|---|
| `GET /healthz` | 存活与部署区域 |
| `GET /api/auth/providers` | 独立账户能力及原生密码方式 |
| `POST /api/auth/account/native/authorize` | 仅 JSON 且不带 Cookie，复用限流与身份验证。返回绑定当前设备和 S256 challenge 的一次性授权码。 |
| `GET /api/auth/account/authorize`、`POST /api/auth/account/submit` | 浏览器旧客户端、H5 和已有身份密码设置。分别校验有效期、CSRF、来源及 Cookie，仅允许该调用的精确回跳。 |
| `POST /api/auth/token` | 一次性授权码、S256 PKCE 和设备绑定 |
| `POST /api/auth/refresh` | 刷新轮换；并发/30 秒内重试返回同一令牌对；上一代令牌过期重放撤销会话 |
| `GET /api/me`、`POST /api/auth/logout` | 稳定身份读取、立即撤销会话及推理凭据 |
| `GET/POST /api/olume/gateway-binding` | 当前网关绑定读取、显式授权替换；部署/绑定冲突不自动覆盖 |
| `PATCH /api/me/profile` | 保存个人显示名或固定预设头像 URL，两个字段整体校验；任意头像 URL、上传及清除不支持 |
| `GET/HEAD /assets/avatars/:id.png` | 公开读取固定 30 款内置 PNG；无凭据、无用户资料，未知路径拒绝 |
| `GET /api/model-access/credentials`、`POST .../credentials/rotate` | 发放/轮换 OLUME 推理凭据，服务端保存真实网关 Key |
| `GET /api/model-access/models?schemaVersion=5` | 按当前网关授权和已核实的聊天模型协议生成，现有文件用于兼容覆盖 |
| `GET /api/olume/usage` | 原始配额单位、用量与请求数；未换算币种，桌面账单 UI 待接入 |
| `POST /gateway/v1/{chat/completions,responses,messages,embeddings}` | 允许清单内的推理代理，保留流式响应、取消和超时；隐藏上游错误正文 |

访问 JWT 有效期 1 小时，会话最多 30 天。每次访问仍核对服务端会话，所以退出立即生效；同一账户/设备重新登录替换旧会话。重启后已完成登录的会话可恢复，尚在浏览器中的临时授权须重试。未知或未部署业务返回明确错误，不假装成功。

网关 Key 撤销或管理 Cookie 过期返回 `502 / GATEWAY_AUTH_EXPIRED`，不撤销仍有效的 OLUME 会话；用户需显式重新授权后再重试。额度不足、模型不可用与权限拒绝分别输出稳定代码，不透传上游错误消息。网关限流只转发有效的等待秒数，不统一伪造 600 秒；本服务自身登录限流保留原等待时间。不会自动重放可能已计费的推理。完整合同与限制见 [离线 HTTP 实施记录](iterations/account-offline.md)。

客户端按服务分别判定能力；显示名及预设头像使用同一个 profile 合同，预设头像具有独立能力开关，不放开任意图片上传、credit 账单或支付。缺 auth 配置可读原资料但不能保存。`/api/olume/usage` 的原始用量不能直接当作旧账单余额。

预设写入只接受当前 `publicOrigin` 下固定 30 个 `/assets/avatars/<id>.png` URL，不接受 query/hash、未知 ID 或外部 URL。省略头像字段保留旧值，包括自定义或未知旧头像；显式无效头像会使同次显示名修改一并失败。账户服务携带 `resources/avatars/`，按模块位置读取，不依赖进程当前目录；部署源码时必须保留该目录及来源清单。固定素材可以公开缓存一天，不含用户数据。合同、许可及验证见 [预设头像服务](iterations/avatar-presets.md)。

桌面设置的「模型连接」已接入 GET/POST 绑定合同：当前状态读取、显式重新授权/更换通道账户、冲突提示，以及连接恢复。密码只用于本次请求；写入未知结果不自动重发。绑定等待已发送的凭据轮换结束，未知轮换按服务端 sid 保持屏障，真正的新登录会话可恢复；详见 [客户端绑定与竞态验证](iterations/gateway-binding-ui.md)。此处是源码与合成合同交付，真实桌面/网关联调仍未验收。

现有旧版仍在线。新版服务的部署与状态迁移仅针对自身独立目录，不能修改旧版账户库、撤销旧网关令牌或切换生产路由。共用网关的登录、令牌创建、额度和容量影响须独立核验，具体见 [新旧并行约定](COEXISTENCE.md)。

独立身份、网关绑定及离线运维的早期合同记录于 V4 实施阶段。云26、31和32 使用 V5，恢复码 V6 仍为独立候选。新身份使用 UUID，保留 membership 和 passportId，按固定 deployment 和 gateway user ID 定位。V2 需要核验既有身份映射。迁移前保存当前格式的加密快照并验证恢复，明确记录切换后的账号、撤销和业务变更。旧 OLume 生产账户库另行维护。 [历史身份记录](iterations/account-identity.md) · [当前云状态](HANDOVER.md)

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

按目标架构迁移已有独立登录，继续沿用 New API 的注册、找回和账户管理。云端 MFA 适配、站点停用后的会话撤销、正式国际入口、会议转写真实联调待验收。图像生成等独立能力仍需接入并按各自协议验收。其他共享资源、用量和上线状态以 [当前交接](HANDOVER.md) 为准。账户注销接口当前声明不可用。

## 验证

0.0.7 独立密码批次：专项 7 文件 / 119 项及类型检查通过；Chromium 明暗主题 × 1280/390 px 四组实际 HTML/HTTP/PKCE 流程通过。主线合入 `d9187c52f` 后再次完成账户类型检查及同一 119 项回归（4.60 s）。含真实 scrypt、临时加密文件、网关离线、模型失败隔离与恢复错误页面；未运行 Electron 或真实外部系统。命令与证据见 [本轮验收](ACCEPTANCE.md)。以下保留较早批次的历史结果，不累加重叠测试数。

身份与恢复批次的 `pnpm --filter @olume/account-service exec vitest run --maxWorkers=2 --minWorkers=1` 与类型检查通过，共 65 项。测试涵盖 PKCE、CSRF、刷新/撤销、加密持久化/重启、稳定身份/绑定、迁移/备份恢复和网关错误；其中 16 项通过真实生产 Node HTTP 桥、共享 auth-client 与本机假网关，验证登录→目录→SSE、断连取消和凭据恢复。其余使用内存替身，均无生产请求；不等同于部署后或桌面登录验收。

0.0.4 预检批次新增 12 项，连同原配置/存储/服务/适配器共 61 项定向验证及类型检查通过；包含四个 CLI 子命令的合成 smoke。本批未重跑会监听端口的 HTTP 文件，不能把历史 HTTP 结果称为本次部署验证。精确命令见部署预检报告。
