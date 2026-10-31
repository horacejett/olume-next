# 账户/模型服务独立产物与鉴权适配

2026-10-31，专项 A。服务基线 `c47b3a077279cf18fec3f968a356e0d94a04d13b`，工作树 `/Users/horacejett/Documents/OLume-cloud-worktrees/account`，分支 `codex/cloud-account`。账户包 `0.0.8`。本次为本地候选，未部署服务器/容器、启动 Electron/手机、联系真实网关或使用用户凭据与付费模型。

此前在客户端候选 `codex/account-deployment-candidate` / `d6f5ebc000a4048ef5a6936c63d47f7a73e99915` 开发的选定文件迁入本服务分支，没有合并整条客户端分支，也没有覆盖服务初版的固定依赖或头像摘要 fixture。旧工作树 WIP 保留供溯源，不再作为后续提交或执行入口；本批不回合客户端主线。根版本、CHANGELOG、锁文件、共享合同和宿主由总控整合。

## 已交付范围与源码映射

| 行为 | 实现 / 验证 |
| --- | --- |
| 从干净源码构建纯 Node 运行目录 | [build-release.mjs](../apps/account-service/scripts/build-release.mjs) 使用根已锁定 esbuild `0.28.1`，打包真实 `server.ts` 与 `operations-cli.ts`，复制固定头像及来源、许可证和未启用模板。根 `start.mjs` / `operations.mjs` 只导入对应 bundle，运行不依赖 tsx、pnpm、node_modules 或客户端工程。 |
| 可搬移资源与代码/数据隔离 | 保留 `apps/account-service/src` 与 resources 相对结构，复用原路径检查，数据目录在产物之外。输出要求仓库外新绝对路径，既有目录拒绝覆盖；不扫描或复制真实 env。 |
| 可追溯产物 | `release.json` 记录源码 commit/dirty、包版本、构建器、实际进入 bundle 的依赖/许可证及 SHA-256 文件清单。dirty 只用于开发，不冒充可复现发布；散列不是签名。 |
| 停机和流取消修复 | [http-server.ts](../apps/account-service/src/http-server.ts) 在 abort 时直接 `reader.cancel()`，解除挂起的 read；[server.ts](../apps/account-service/src/server.ts) 合并停机信号，10 秒排空后取消在途请求并关闭连接。成功停止释放独占锁；端口冲突关闭刚创建的锁。没有强行 process.exit 来掩盖泄漏。 |
| 单命令演练 | [deployment-smoke.mjs](../apps/account-service/scripts/deployment-smoke.mjs) 在 OS 临时目录构建、由独立 Node 子进程从仓库外启动。环境仅合成值，不继承 OLUME/代理/NODE_OPTIONS；HTTP 客户端只准 loopback，随机端口、有界等待，finally 关闭进程/服务器并删除临时目录。 |
| 同宿主鉴权注入 | [cloud-authenticate.ts](../apps/account-service/src/cloud-authenticate.ts) 的 `createCloudAuthenticate(sessions)` 符合 [CloudAuthenticate](../services/cloud-contract.ts)，逐次调用原 `sessions.authenticate`；返回 ownerId/region/sessionId/deviceId/expiresAt，不暴露 membership、网关 Cookie/Key、refresh 或 JWT payload。 |
| 同宿主 Node 请求接管 | `createAccountHttpServer` 新增可选 `beforeHandle(incoming, outgoing): Promise<boolean>`；先验证 origin-form target，再调用模块，随后才走账户正文收集。true 由模块接管，false 沿用账户路由；保留 shutdownSignal。32 KiB 合成附件不再提前触发账户 16 KiB 限制。 |
| 到期与撤销语义 | [sessions.ts](../apps/account-service/src/sessions.ts) 仍做 HS256、issuer、audience、区域、sub/sid 与存储会话核对；新增要求 `exp` 是有限数字，原颁发器均已包含 exp。expiresAt 为已验证 JWT exp 与会话 expiresAt 的较早值（毫秒）。固定 owner 来自 session.accountId，不随模型换绑改变。 |
| 未启用的独立环境模板 | [deploy/README.md](../apps/account-service/deploy/README.md)、[systemd](../apps/account-service/deploy/olume-account.service.example)、[nginx](../apps/account-service/deploy/nginx.conf.example)：单实例、loopback、独立 env/卷/用户、无自动删锁/重启循环；反代禁缓冲/缓存/POST 重放，保留 Origin/Cookie/鉴权。未运行 systemd 或 nginx -t/TLS 验收。 |

本批继承既有协议实现，不从客户端猜测私有后端。原来源 Cindy `6e12261af3121a1fc8f56a23481f3b99bb32787c` 与 New API 协议基线仍见 [SOURCES](SOURCES.md)；新增构建/生命周期修复/内部适配为 OLUME 自有增量，不宣称移植上游服务端。

## 真实发现与验证

旧 `server.ts` 在挂起 SSE 时收 SIGTERM，10 秒后虽关闭入站连接并释放锁，子进程仍持有上游 socket，15 秒内不退出。演练的 `active-shutdown-stop` 阶段失败。单独传播 AbortSignal 仍失败；直接取消 reader 后，阻塞的 read 结束、假网关连接关闭、进程正常退出。该实际子进程场景保留在 smoke，不能用只返回一段完整 JSON 的 mock 代替。

服务根提取后，原包内 `vitest run` 的相对 include 找不到文件；包 test 脚本改为显式根路径并限定账户源码。没有删测试、放宽断言或修改根 Vitest 配置。

Node 接管入口先补行为测试：旧桥返回 413，断言预期 200 而失败；加入口后通过。同一用例还验证 true 不调用账户 handler、false 回退账户 handler，以及非法 `//` target 在模块前拒绝。

运行环境：macOS arm64、Node `22.22.3`、pnpm `10.33.2`、Vitest `3.2.7`；服务工作树独立安装，未共享 node_modules。命令前 PATH 为 `/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH`：

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @olume/account-service typecheck
pnpm --filter @olume/account-service test --maxWorkers=2 --minWorkers=1
pnpm --filter @olume/account-service smoke:deployment
# 生成保留的运行目录时，父目录必须存在、目标尚不存在：
pnpm --filter @olume/account-service build:release /absolute/new-release-directory
```

- 安装：6 workspace / 221 包，锁文件匹配，下载 0；沿用服务根固定版本，没有增加依赖或变更锁。
- typecheck 通过。账户回归 8 文件 / **124 项通过，5.07 秒**，包含新增统一鉴权 4 项和 Node 请求接管 1 项；其余 119 项为既有行为回归，不累加历史测试数量。
- 独立产物真实子进程演练通过：preflight、第二实例拒绝、端口冲突清锁、头像读取、PKCE 登录、模型目录、SSE 完成/取消、SIGINT/SIGTERM、重启刷新、网关离线独立密码、备份/恢复旧会话失效而 owner 保留、活动流排空、日志/密文无合成明文秘密。主动停机等待约 10 秒属于集成演练，不放进快速 unit suite。
- 产物在无 node_modules、非仓库 cwd、无 tsx 的真实 Node 中运行；每个 manifest 散列核验，已存在的输出目录拒绝覆盖。日志只保留阶段/固定错误，没有打印原异常消息或 bearer；合成临时目录最终删除。
- code-simplifier 复核限定本批：复用原 `sessions.authenticate`，适配器仅映射五字段；取消 signal 在桥中统一供 Request、pipeline 与 reader；请求接管只增一个明确的短路入口。演练共用合成独立密码常量，日志核验也覆盖刷新和恢复后颁发的令牌。原配置/存储/运维/身份模块继续复用，没有新增框架、账号库或远程 introspection。

## B/C 与统一宿主接线

由总控创建与账户路由**相同 store、signingKey、issuer 和 region** 的 sessions，再注入：

```ts
const sessions = createSessions({ ...config, issuer: config.publicUrl, store });
const authenticate = createCloudAuthenticate(sessions);
// Device Link / companion-cloud 只接收 authenticate，不接收 key 或 store。
```

同设备重新登录、退出、密码设置撤销、运维恢复均让下一次校验立即失败；refresh 保持 sid。长连接不得永久缓存首次认证，须按共享身份合同在消息/敏感操作、重连及到期处重新校验并清理。`expiresAt` 是本次校验的上界，不承诺会话在此之前不会撤销。迁移期旧 sub 仍受原宽限校验，返回的 owner 始终是固定 UUID。

统一宿主可将 Node 模块路由注入 `beforeHandle`。返回 false 前不得消费 incoming 正文或写 outgoing；返回 true 的模块负责自己的正文限额、响应、取消和错误边界。接管不会解除 Node server 的接收/headers 超时。宿主负责先关闭 WS/业务模块，再关闭 HTTP/store，并把停机信号传入桥；独立账户入口不自动挂载 B/C。

本产物只运行账户/模型服务；统一宿主与 Device Link/伙伴路由的实际接线和共同产物由总控后续验收，不能将账户 smoke 当作它们已经可用。手机 PKCE 合同仍有缺口，本批不声称支持手机登录。

## 部署前仍需提供与实测

- 独立测试域名/区域、TLS、宿主用户、可写独占卷、密钥托管与密文备份责任人；先核对与旧服务资源不共享。数据目录、env 和 code 挂载要与模板 ACL 对齐。
- 实际网关版本、管理协议和会话策略，专用测试账户、token 创建许可、模型 ID/目录依据及费用上限。现有产品 token 可共享账户总额度，不能把独立 token 当独立预算。
- nginx/systemd 模板的目标版本语法、真实 TLS/反代 SSE 首帧与取消、请求尺寸/超时、卷耐久性、容量和监控；Windows/Linux 未实测。现有直接 socket 限流在反代后仍共享来源总桶，边缘限流不能消除该限制。
- 具体灰度客户端/服务 commit、设备/名单、观察时间、错误/延迟/费用阈值与回退负责人。只撤回新版入口或测试名单，不修改旧 DNS、旧更新、旧账户/密钥/额度/token。

反代约束依据 [nginx proxy module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)：缓冲、客户端断连和自动上游重试分别控制；`proxy_read_timeout` 是相邻读取的空闲限制。模板采用 910 秒而服务仍有 15 分钟总推理期限，尚需真实链路验收。[Node HTTP](https://nodejs.org/docs/latest-v22.x/api/http.html) 的 close/closeAllConnections 仅描述入站连接关闭，不能代替应用层取消上游读取；本批以实际回归校验。

`/healthz` 不探测网关、目录权限、磁盘写入或付费模型。密码修改/找回、注册/MFA、完整弱密码库/安全通知未实现；V2 原始身份缺失与 V4 回退限制保留。单实例更新可能打断长流，不能承诺零中断或多副本。以上均为明确待办，不是当前合成验证已证明的生产能力。
