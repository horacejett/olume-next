# 空库本地身份初始化与禁用网关（2026-11-02）

基于账户移动合同提交 `0cd0e8e3264b43b6ebcf2e3d0a46c26fd05b9458`，账户包 0.0.12。完成受控离线初始化与明确禁用网关的最小服务路径；未在新 Ubuntu、真实域名或生产配置上执行。本批不开放公共注册、不使用默认账户、不导入旧网关凭据，也不替总控部署。

## 源码约束与实施依据

已有 `sessions.enrollPassword` 要求重新验证历史 `loginIdentities`；新空库没有身份，不能通过这个入口首次创建账户。`config.readConfig` 原来强制提供网关 URL/部署 ID。已有 V4 schema 则允许 `loginIdentities: []` 与独立 `passwordCredential`，`passwordLogin`/`issue` 能在无模型绑定时签发同一固定 accountId 的会话。因而无需虚构 gatewayUserId、扩充数据库或迁移格式。

| 行为 | 复用与修改 |
| --- | --- |
| 独立身份锚点 | 生成 accountId、membership.id、passportId UUID；空网关 loginIdentities，固定 region，本地 scrypt credential；不按用户名/模型绑定自动认领旧身份 |
| 密码规则 | 复用 `passwords.ts` 的登录名规范化、NFC、15–128 字符密码检查、随机 salt/revision、scrypt-v1 参数和并发预算 |
| 受控写入 | 新 `account-bootstrap.ts`；复用 `lockDirectory`、V4 schema、AES-GCM 和 `writeAtomic`；持锁后确认 accounts/sessions/bindings 均为空再写一次 |
| 运维入口 | `operations-cli.ts` 新增 bootstrap-account，配置文件必须显式指定绝对路径，秘密仅从最多 4 KiB 的 stdin JSON 读取，拒绝 TTY 与额外参数；不输出输入、哈希、路径或 env |
| 禁用网关 | `config.ts` 显式 gatewayMode；部署/地址可缺省仅限 disabled。`new-api.ts` 无地址时返回无网络 transport 的拒绝适配器；sessions 在模型路径要求真实 deployment |
| 页面与接口 | disabled 页面直接展示独立密码表单，隐藏通道登录/设置旧身份密码；伪造网关表单提交仍拒绝。账户、资料、refresh/logout 可用；模型/用量/绑定写入返回 HTTP 503 GATEWAY_NOT_CONFIGURED |
| 旧数据与迁移 | 禁用仅停止使用模型绑定，保留原数据；无网关不能迁移非空 V1。bootstrap 不迁移任何旧版本、不覆盖非空 V4，也不删除锁 |

此增量是 OLUME 运维与身份实现，不声称复用私有后端。公开手机合同基线仍为 Cindy v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，来源与移动入口未完成项见 [移动认证报告](mobile-auth-2026-11-02.md)。

## 给部署总控的配置合同

在新服务自己的配置文件内显式设置：

```dotenv
OLUME_GATEWAY_MODE=disabled
```

同时移除/留空 `OLUME_GATEWAY_URL`、`OLUME_GATEWAY_DEPLOYMENT_ID`、`OLUME_ACCOUNT_MIGRATE_V1_FROM`、`OLUME_MODEL_CATALOG_FILE`。若混用，启动直接拒绝；不接受填占位网关来假装有模型能力。public URL、区域、独立签名/存储密钥、绝对数据目录等仍需按新部署真实配置。`c.olume.cn` 的真实配置与秘密由部署总控管理，本专项没有读取。

省略 mode 时仍按原 `new-api` 校验，网关地址/ID 缺失继续报错，避免旧环境因漏配静默禁用。未来启用真实网关时改为 new-api、填写真实 URL/独立部署 ID 与已核验模型目录，再由用户显式绑定自己的模型账户；本地 identity 不改变。

`readConfig` 新增 `gatewayMode: 'new-api' | 'disabled'`；`gatewayUrl`、`deployment` 在 disabled 为 undefined。统一宿主仍可沿现有代码将 `config.gatewayUrl` 传入 createNewApiAdapter，函数已支持明确拒绝的 disabled 分支；本分支未改公共宿主。根 TypeScript 检查已通过。

预检在 disabled 不再把缺少模型目录列为阻断，输出 `gatewayMode: disabled` 与 `catalogModelCount: 0`，仍保留锁、密文、配置隔离、TLS/密钥/灰度等核验。此 checked 只是配置检查，不等于模型或全部云能力就绪。

## 离线操作合同

服务必须停止并释放共用数据目录的 service.lock。用有该数据目录和配置读取权限的运行用户执行，不要求 root。示意路径须替换为总控已确认的新服务器路径：

```sh
node /absolute/release/operations.mjs bootstrap-account /absolute/private/account.env < /absolute/private/bootstrap-input.json
```

输入是一个 JSON 对象，且只允许三个必填字段：`login`、`password`、`displayName`。登录名 3–64 个英文字母/数字/点/下划线/短横线，显示名最多 80 字符，密码遵守已有规则。没有默认值，不从 env 猜测身份。由操作员的受控工具或密码管理器生成输入；如使用文件，置于仓库外的私密临时目录、权限 0600，执行后按其秘密处理流程销毁。不要把内容写进 Shell 命令参数、history、聊天、日志或 Git。也可直接通过匿名管道交付 JSON，无需落盘。CLI 不接受直接在终端回显输入。

成功只输出 `operation/status/region/localAccountCreated`。它不创建登录会话或管理权限；`membership.role=owner` 是个人 membership 合同，不是云服务管理员。随后通过原授权页面的独立密码入口登录。重复命令、非空库、旧格式、错误密钥、现有锁、弱密码或格式错误均退出 1，并保留原始密文；没有自动覆盖/清锁/重置密码选项。通用报错不回显秘密。

账户文件仍为 V4。bootstrap 是首次空库初始化，不是多用户注册或找回方案；第二个身份、密码重置与公共注册均不在本批开放。

## HTTP 与迁移边界

- GET `/api/olume/gateway-binding`：已登录时返回 `{ deploymentId: null, binding: null, configured: false }`；启用网关时保留原响应形状。
- 已鉴权的模型凭据读取/轮换、模型目录、用量、绑定写入，以及有效推理 token 的调用，disabled 均返回 503 `GATEWAY_NOT_CONFIGURED`。未鉴权请求仍先按原身份边界拒绝。
- 新身份没有模型 token 的公开获取能力；内部会话字段沿用既有格式，不代表可用的网关凭据。
- 关闭已配置的网关不删除原 bindings/deployments，不影响固定 owner；已有认证仍核验签名、issuer、区域、session 与撤销。再次启用时需验证实际部署一致。
- 反代后 source 限流目前仍以 socket 地址分桶。可信回环代理头策略作为后续专项登记：需显式可信代理地址/边缘覆盖来源头、解析与伪造测试；本批未信任公网 X-Forwarded-For。

## 验证与限制

Node 22.22.3 / pnpm 10.33.2 / macOS，纯合成配置与 OS 临时目录：

```sh
pnpm --filter @olume/account-service typecheck
pnpm exec tsc -p tsconfig.json
pnpm --filter @olume/account-service test --maxWorkers=1
# 11 文件 / 154 项通过
pnpm exec vitest run apps/account-service/src/__tests__/account-bootstrap.test.ts --maxWorkers=1
# 6 项通过，包含原 build-release.mjs 生成的独立 Node bundle CLI
```

新增验证覆盖：配置 fail closed、无网络调用、浏览器标准 Request/Response 合同+真实 CindyAuthClient 消费、本地密码、重启加密文件/refresh/logout、全部模型入口拒绝、空 V4/旧版本/非空库/锁/错误密钥、凭据输入上限、无日志回显、同名网关身份隔离、再次禁用保留绑定。CLI 用实际发布构建器产物从仓库外由纯 Node 启动；没有 tsx/node_modules 运行依赖。HTTP 部分是标准 Request/Response 合同测试，未把它写成 Ubuntu 或手机实测。

根类型检查最初发现该工作树遗漏 `packages/device-link/node_modules/@cindy/device-link-protocol` 的 workspace symlink；仅恢复这个已声明的本地链接后检查通过，未安装新依赖、改 lockfile 或协议源码。code-simplifier 复核仅本批：独立 bootstrap 模块复用密码与存储边界，requireDeployment 集中禁用条件，保留原错误与鉴权顺序，无通用注册框架。

未修改总控负责的部署 smoke 脚本、共享合同或宿主。真实 Ubuntu/HTTPS/浏览器/生产数据验证由总控在整合后继续；未接网关的云实例不具备模型、额度或真实推理能力。
