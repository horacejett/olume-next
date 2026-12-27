# 统一云服务部署

本目录保留可审查的通用模板。新Ubuntu c.olume.cn已用独立身份部署，逐版本结果和固定运维入口见 [实际部署记录](../docs/alicloud-deployment-2026-11-02.md)；模板本身不证明某项能力已上线。只部署新实例，旧 OLUME 的 DNS、路由、账户库、额度、密钥、令牌、更新源和在用 IM 保持原状。

## 本地产物

在服务仓使用锁定 Node/pnpm 安装，然后运行 `pnpm typecheck`、`pnpm test`、`pnpm smoke:deployment`。以 `pnpm build:release /absolute/new-release` 生成仓库外的新目录；运行只需要 Node 22，不需要 pnpm/tsx/node_modules。`release.json` 保存源码 SHA、dirty、版本、实际依赖许可证和文件散列，dirty 产物只用于开发检查。

从 macOS 打包给 Ubuntu 时，用 `COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -C /absolute/new-release -czf /absolute/release.tgz .`。在停止服务之前，从目标机核对解包后的完整文件集合、散列、所有者和写权限，同时预检安装和回退脚本引用的所有载荷。 [云 0.1.39 实施记录](../docs/cloud39-public-balance-2026-11-16.md)

`start.mjs` 是统一宿主，账户 `/api/auth/*`、模型 `/api/model-access/*` 与 `/gateway/*`、设备 `/api/device-link/*`、伙伴 `/v1/*` 使用同一身份库和监听端口。各模块未实现路径仍明确拒绝，`/healthz` 不代替全云健康检查。账户独立入口位于 `apps/account-service/src/server.mjs`。

使用 `../apps/account-service/.env.example` 作为变量名模板，实际 env 文件放在仓库和发布目录外；密钥独立生成，不使用示例或旧服务值。保留 `OLUME_ACCOUNT_*` 变量名兼容现有配置，`OLUME_ACCOUNT_DATA_DIR` 现在也是全服务根目录，包含账户密文、device-link 设备目录、companions 数据及其锁。业务资料/消息文件当前不是加密库；磁盘权限 0700/0600 不能代替磁盘与备份加密。

## 新实例部署核对顺序

1. 确认独立区域、域名/TLS、系统用户、数据卷、Node 运行环境和密钥管理；不复用旧生产写入资源。首次仍单实例，不启动第二副本共用文件。
2. 上传已核实散列的产物，填入新环境配置，先运行 `node operations.mjs preflight /outside/cloud.env`（preflight 只读取显式文件参数，不读取进程环境）；随后可用 `node --env-file=/outside/cloud.env operations.mjs check` 检查账户存储。该预检只覆盖账户配置与存储，不替代伙伴/中继与卷耐久性验证。
3. 按新机器实际目录填写 systemd/nginx 模板，核对目标 nginx 语法。WebSocket 需保留 Upgrade/Connection，SSE 不缓冲/缓存，POST 不自动重试；c.olume.cn已验证TLS、反代和Linux生命周期；其他部署仍须独立验收。
4. 使用独立合成/测试账号核验授权、刷新/退出、设备发现/中继、伙伴消息恢复、SIGTERM 与断线重连。真实网关、模型、ASR、IM 另设具体账号和费用边界。手机授权、WebRTC/ICE/TURN 和系统权限仍各自验收。
5. 再确定允许的客户端名单、观察时段、错误/延迟/费用阈值与回退人。正式客户端端点在此之前保持未部署状态。

可信回环代理功能默认关闭；新机显式开启，并由Nginx覆盖X-Real-IP/XFF，已验证来源限流和伪造头隔离。其他代理拓扑不能照抄信任条件。容量、可观测性、定时备份和异地保留策略仍需补齐。

可选 `OLUME_TURN_CONFIG_FILE` 与 `OLUME_PUSH_CONFIG_FILE` 只接受仓库外显式配置；未提供不会启用对应能力。APNs需要自有应用topic/签名P8，不能复用上游身份。配置应采用私有权限；全冷备会保留显式配置并在恢复时重定位，秘密不得写入发布包或Git。

## 移动 H5 录音上传

录音和群聊配置独立发布，保留原有录音路径。

原声消息候选部署时，在 `m.olume.cn` 的 HTTPS 虚拟主机内引入 [录音上传配置](alicloud/nginx-h5-mobile-audio.conf)。H5 网关最多接收 8 MiB 的录音字节和相应 Base64 JSON。Nginx 仅给录音的精确路径放宽到 11 MiB，沿用虚拟主机的代理请求头和连接设置。

启用前用 `nginx -t` 验证，切换后复测手机发送、授权和其他入口的原 16 KiB 上限。回退时移除该 include、验证语法并重新加载 nginx。部署必须搭配能接收录音的桌面版本和已启用的 H5 会话媒体能力。

## 移动网页群聊与附件

在 `m.olume.cn` 的 HTTPS server 内引入[单聊附件配置](alicloud/nginx-h5-mobile-attachment.conf)。该路径和录音都用 Base64 JSON，网关限制原始附件为 8 MiB。上线时检查同源 24 KiB 匿名请求到达网关返回 401，跨站请求返回 403，其他路径继续使用默认限制。群聊与附件需通过具备分流规则的 `c.olume.cn` HTTPS 站点。拆分部署中，直接向账户进程的 8787 端口请求群聊会收到 503。

在支持群附件的 H5 网关通过同源验证后，仅在 `m.olume.cn` 的 HTTPS server 内与录音配置并列引用[群聊配置](alicloud/nginx-h5-mobile-chat.conf)。发送前核实该站点已有 HTTP/1.1、Host、X-Forwarded-Proto 和清空 Connection 的代理头配置。网关继续用 `127.0.0.1:4181`。不要修改旧登录站点、`h5.olume.cn`、16 KiB 的默认值及录音配置。

- 群消息请求上限 272 KiB，包含 256 KiB 正文和封装。原始文件上限 100 MiB，上传下载均不缓冲。查询串、账号归属和范围头原样传递，停用缓存与请求日志。登录、成员资格、取件凭据和大小校验由服务端执行。
- 在安装 Nginx 的隔离 Linux 以普通用户运行 `python3 -B deploy/alicloud/test_h5_mobile_chat_proxy.py -v`。测试仅启用临时本机 HTTP 监听，用接收端核对流转。线上还需单独验证 HTTPS、授权、重连和非成员拒绝。
- 切换前保留站点配置并运行 `nginx -t`。重载后验证网页会话、群文字、图片、文件的 206 下载和录音。失败则撤销本次精确引用、复核语法并重载，必要时恢复上一版 H5。无需重启账号或 BOT 服务。

## 停止、备份与回退

SIGTERM 先停止新接入并关业务连接，HTTP 最多排空 10 秒，然后取消挂起流；退出后再操作文件。异常崩溃遗留的锁不自动删除，先确认进程已退出和卷未被其他实例占用。

`full-backup.mjs` 已提供停机后的全服务create/verify/restore，覆盖数据目录、显式外置配置及受独立管理的密钥。新机仅委派固定create/verify；restore须针对目标和兼容性另行审查。`operations.mjs backup/restore` **只处理账户密文**，不能当成设备/伙伴消息的全服务备份；恢复账户快照会撤销其中的会话，但不会同步回退伙伴记录。禁止把账户备份成功写成整套数据恢复成功。

候选更新使用新发布目录，失败时先停新版、保留当时数据和日志，再按已核验 schema 选择旧二进制或恢复完整快照。恢复旧快照会丢失快照后的新数据，不能未经评估覆盖仍增长的服务数据。撤回新版入口不影响旧版服务。

## 独立公共模型目录

按[目录部署与回退](../docs/upstream-parity/cloud-v206-model/public-catalog.md#2026-12-28-独立运行验证)确认服务已在本机 8796 就绪。当前工具只处理固定的站点模板，不能在模型切换至退场之间使用。管理员操作时须独占 `/run/olume-admin.lock`，确认无未完成的 BOT 交接记录、交接目录和待退出的模型槽。先保存原件，使用不同文件作为输出。

```sh
python3 -IB deploy/alicloud/public-catalog-site.py attach "$desktop_snippet" < "$site" > "$candidate"
python3 -IB deploy/alicloud/public-catalog-site.py detach "$desktop_snippet" < "$candidate" | cmp - "$site"
```

只在无桌面更新片段的原始站点省略最后一个参数。原子替换后执行 `nginx -t`，检查通过再平滑重载，失败则恢复原件。复验旧版五种正文和 ETag、新版完整能力请求、HEAD 和 304，核对账户、BOT、桌面下载和 H5 入口。目录和账户进程独立启停。

**后续维护**　BOT 交接、同库回退、桌面限速配置变更前，按同样流程以 `detach` 恢复精确原站点并复核哈希。BOT 交接须使用主模型槽，交接前所有旧 Nginx 工作进程均须已退出。完成对应操作后重新验证并挂回目录。临时摘除路由时，客户端可用已有缓存。永久回退目录内容须按更高修订号发布。
