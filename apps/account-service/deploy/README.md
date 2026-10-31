# 独立 Node 部署候选（未启用）

本产物仅包含账户/模型服务；统一宿主和其它业务服务须另外整合验收。

运行环境沿用仓库 Node 22 / pnpm 锁定版本。构建机使用已有依赖；目标机器只需要 Node 22，无需 pnpm、tsx、node_modules、Electron 或客户端源码。未执行目标服务器、systemd、nginx、容器、真实网关或付费模型验收。

## 构建与本地演练

在已按锁文件准备依赖的源码根目录执行：

```sh
pnpm --filter @olume/account-service build:release /absolute/new-release-directory
pnpm --filter @olume/account-service smoke:deployment
```

构建路径必须绝对、父目录已存在、仓库外且目标不存在。构建失败不会覆盖或删除已有产物。`release.json` 保存源码 commit/dirty 标记、构建器版本、依赖来源/许可证与逐文件 SHA-256；dirty 产物只作开发验收，正式交接应从已提交版本重建。散列用于传输校验，不代替签名。产物保留 `apps/account-service/src/` 和 `resources/` 相对布局，使头像地址与代码目录隔离检查在源码及 bundle 中一致；搬动时复制整个目录。

smoke 无参数，不读取真实 env。它在 OS 临时目录构建，用纯 Node 从仓库外启动产物；创建合成网关和随机 loopback 端口，验证 PKCE 登录、模型目录、头像、SSE 首帧/结束/主动取消、单实例锁、SIGINT/SIGTERM、重启/刷新、网关离线独立密码、备份恢复撤销旧会话、日志不含秘密。挂起 SSE 的停机案例会实际等候约 10 秒。finally 关闭合成服务/子进程并删除临时目录。它不是 nginx、TLS、外部网关或容量验收。

## 经授权后部署到独立环境

1. 分配新服务专用 OS 用户、代码目录、数据卷、env/模型目录与两把独立密钥；绝不复用旧服务 issuer、目录或密钥。env 用 `account.env.example`，填写绝对数据/目录文件路径，权限 0600。代码目录只读，数据目录 0700，密钥与密文分开备份。不把真实秘密复制到源码、日志或命令参数。
2. 使用明确提供的配置做离线预检：

   ```sh
   node /absolute/release/operations.mjs preflight /absolute/private/account.env
   # 只有获准读取的参照配置才能作为第二参数；工具不发现或扫描旧服务。
   node --env-file=/absolute/private/account.env /absolute/release/operations.mjs check
   node --env-file=/absolute/private/account.env /absolute/release/start.mjs
   ```

3. `olume-account.service.example` 和 `nginx.conf.example` 仅供审核，替换路径/用户/域名/证书后再由操作者安装；本交付不执行 enable、restart、reload。systemd 无 Install 段、Restart=no，避免异常终止留下锁后循环启动。数据目录、代码、env 必须与模板 ACL/ReadWritePaths 一致。资源至少容纳两个 scrypt 工作集与服务基础开销；生产容量需要实测。
4. `/healthz` 只检查进程存活/区域，不登录网关、创建 token、调用模型或探测付费能力。模型目录/授权与流式调用必须用指定测试账户单独验收。
5. nginx 模板关闭响应/请求缓冲、gzip、缓存、POST 重放与错误页拦截；断连传递给上游。910 秒为代理相邻读操作的空闲上限，服务推理仍有 15 分钟总上限，管理请求 15 秒。输入桥上限为普通请求 16 KiB、推理 32 MiB；请求接收 30 秒、header 15 秒。模板未执行 nginx -t 或 TLS，不能写成反代已验证。
6. Origin/Cookie/Authorization/Set-Cookie 保持原语义。应用仅信任 socket 地址，代理后所有用户共享内部来源桶；边缘 1 r/s 样例不能消除内部 10 分钟总上限，试点人数/预算必须据实限制。不可临时信任任意 X-Forwarded-For 来绕过总桶。
7. 模板访问日志只保留方法、状态、耗时，不记录完整 URL query、头、正文。nginx error 日志可带 request/query，模板关闭该日志；外层进程/状态码监控需另行配置，禁止通过 debug 日志排错泄漏授权码、Cookie 或令牌。模板中的日志策略需运维确认，尚无 metrics/告警服务。

## 单实例更新、恢复与回退

停止新版新请求后 SIGTERM；10 秒排空期限可能打断推理，不能承诺零中断。确认进程退出和锁释放后再启动另一版本；禁止同一数据卷并行多副本。强杀遗留锁须先确认原进程确已退出并留存密文，工具不自动删锁。

停机后用 `operations.mjs backup <新备份绝对路径>` 保存密文；`restore <指定备份>` 会保留恢复前副本并清空所有快照会话，之后须重新登录。先恢复到独立测试目录、核对原 owner 与模型绑定，不把恢复覆盖生产数据当演练。密钥丢失无法恢复。V4 不可直接交给旧二进制；降级恢复升级前密文会丢失之后变更。V2 原始身份缺失仍须人工确认映射可信。

灰度回退优先撤回新版入口/测试名单，保留旧服务；不要改旧 DNS、额度、token 或用户数据库。待填写：独立区域/domain/TLS 与卷负责人；网关真实版本/会话策略和 token 创建范围；独立测试账户/模型预算；旧资源清单；客户端版本/设备/观察窗口；错误、延迟和费用阈值；灰度及回退责任人。完整条目见源码根 docs/account-deployment.md；当前没有真实部署结果。
