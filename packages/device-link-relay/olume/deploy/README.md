# c.olume.cn:8443 独立中转部署候选

2026-11-02；上游最新正式版再次核验为 v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，原服务代码仍不改。总控负责新机部署，本目录仅本地候选，未安装到线上。

| 资源 | 自建中转 | 与账户宿主的边界 |
| --- | --- | --- |
| 对外入口 | `https://c.olume.cn:8443`，WS 同端口 | 443 的账户 API/设备中继不变；不新增 DNS |
| Node 监听 | `127.0.0.1:47820`，HTTP | 不对外放行该端口 |
| 发布目录 | `/opt/olume-self-hosted-relay/releases/<版本-SHA>`，`current` 指向选定版 | root 管理程序文件，olume 只读，不覆盖 cloud/current |
| 数据目录 | `/var/lib/olume-self-hosted-relay`，olume:olume，0700 | schema 2 的 relay-state.json 和 media；不导入账户目录 |
| 进程 | `olume-self-hosted-relay.service`，User/Group=olume | 与账户服务分开停止/重启；共用 UID，不声称不同用户的 OS 隔离 |
| 锁 | `/var/lib/olume-self-hosted-relay/instance.lock` | flock --no-fork；不删除/替换锁文件，所有同目录实例必须遵守该锁 |
| TLS | Nginx 8443 终止 TLS，共用 c.olume.cn 证书 | 不给 Node 证书私钥；不运行上游自动接管 Nginx 的命令 |

## 部署顺序（由总控在新机执行）

1. 核对 `/usr/bin/node` 为已核验 Node 22、`/usr/bin/flock` 可用，47820/8443 未占用；核对实际证书路径和有效域名。模板使用 Certbot 常规路径；若总控采用别的签发目录，只改本模板证书两行。不要创建第二套相同域名的 ACME 签发/80 端口监听。
2. 发布已核对 `release.json` 散列的 relay.mjs、LICENSE、NOTICE、ws LICENSE 和 UPSTREAM.json 到独立 release 目录，再选择 current。程序及父目录由 root 拥有且 olume 不可写。数据目录单独创建为 olume:olume/0700。
3. 由真实主人设备生成中转 UUID、主人凭证、Ed25519 密钥和主人证书，经原 CLI `init` 初始化。服务器仅接收 ownerCredentialHash、ownerPublicKey、ownerCert 等公开初始化值；ownerUserId 要与两端 OLUME 当前登录返回值一致。不要用 smoke 的合成账户/密钥作生产初始化。未初始化时 unit 的 ExecStartPre 失败，这是预期保护。
4. 单独安装 unit 到 `/etc/systemd/system/olume-self-hosted-relay.service`，执行 `systemd-analyze verify`、daemon-reload，再启动本服务。先检查 loopback `/api/device-link/relay/info` 的 relayId/relayVersion 是否为预期，以及 Bearer 账户 token 不被此服务认可。
5. 将 nginx-8443.conf 作为一个新文件放入 Nginx http include 目录，核对原 443 配置未改；`nginx -t` 成功后 reload。安全组/系统防火墙只增加 TCP 8443；47820 保持 loopback。不开放额外 DNS/80 监听。
6. 实际客户端加入链接使用 `https://c.olume.cn:8443`。走一次性码、主人核对/签名审批；核对 HTTPS/WSS、媒体签名 URL 保留 `:8443`、Range 下载、重启恢复、删除设备 4410，以及账户 443 仍正常。须用授权的测试身份，不在终端历史或日志打印凭证。

8443 不是新的账户登录地址。原账户 token/refresh 撤销与自建中转凭证各自管理；退出账户不会自动删中转主人签发的成员凭证。上游单主人同账户提示不是多租户 JWT 授权，不能把该实例当所有账户共用的公共中继。

## 续期、停机与回退

- 证书沿用 443 已配置的签发/续期任务。续期成功后由原任务执行 `nginx -t` 后 reload，使两个 TLS listener 同时更新；不重启 relay、不复制私钥到其数据目录。此 hook 由总控核对，只增补缺少的 reload，不并排造第二个续期任务。
- Node SIGTERM 会关 WS（暂时退出 1001，客户端可退避重连）并 flush 目录。systemd 等待 45 秒，服务停机不停止 Nginx/账户；未响应 peer 仍受 ws 关闭超时限制。
- `flock --no-fork` 让 Node 接替锁进程并持有锁，systemd 直接管理 Node；服务退出自动释放锁，不能通过删除锁文件“解锁”。这是部署层防重复实例措施，不修改原 store。命令语义见 [util-linux flock 手册](https://man7.org/linux/man-pages/man1/flock.1.html)。
- 关闭或回退时先停 `olume-self-hosted-relay`，只禁用这个 8443 站点并校验/reload Nginx，绝不删除/改写 443 站点。需要回滚二进制时，停机后选择匹配 schema 2 的旧 current；状态回滚必须使用完整一致快照，不能将旧快照覆盖正在增长的状态。
- 不运行 `relay nginx --action ...`：该上游自动部署器固定 cindy-relay 系统路径并可能接管 80/443。本候选只复用其代理配置语义，避免与总控已有入口冲突。

## 验证边界

本轮在 macOS 用真实 bundle + loopback 验证 `--public-url https://c.olume.cn:8443 --trust-proxy`，但所有网络请求仍指向临时回环服务：预签名 URL 带正确 HTTPS/8443，伪造转发 Host 不能覆盖，上传/Range 下载可达。没有访问该公网地址，没有修改远端文件。

Nginx 配置沿用固定原 src/nginx.ts 的 WS、来源头、流式媒体和日志保护，新增独立 listener/命名与 `proxy_next_upstream off`；systemd 沿用原 Desktop selfHostedRelayDeploy.ts 的 Node 启动、Restart=always、只读系统和可写数据目录，再增加独立路径、初始化检查、flock 和 45 秒停机等待。这两项属于 adapted-port 部署适配。原服务的 23 文件保持 direct-port。Linux 的 nginx -t、systemd-analyze、flock/权限、安全组、证书续期、真实客户端仍由总控部署时验证；本机没有 nginx/systemd-analyze 和可用 Docker daemon，不能声称这些已通过。
