# 新阿里云部署执行记录

用户授权自主部署，明确这是全新 Ubuntu，正式访问统一使用 `c.olume.cn`，不直接使用 root。2026-11-02 DNS 核对指向用户提供的 `120.76.219.42`；IP 仅作首次身份与解析核验，不写入客户端服务地址。

## 已执行

- 用户在阿里云控制台建立 `olume-admin`（SSH 管理）及 `olume`（nologin 运行用户）。专用 SSH 密钥只留本机，仓库不包含私钥、密码、账户令牌或实际环境文件。
- 接续用管理账号 `olume-admin@c.olume.cn:22`，本机专用密钥路径 `/Users/horacejett/.ssh/olume_cloud_ed25519`；只引用路径，不复制或输出私钥。SSH 首次主机键已登记到本机 known_hosts，后续保持严格核对。
- SSH 以 `olume-admin` 登录，只读核对 Ubuntu 24.04.5 LTS / x86_64，约 4 GiB 内存、40 GiB 根卷（32 GiB 空闲），初始只有 22/DNS 监听及阿里系统服务，没有已有应用或 80/443 业务。未停止或修改阿里系统进程。
- 根据 Ubuntu 官方包信息安装 nginx `1.24.0-2ubuntu7.19`、certbot `2.9.0-1`；没有全系统升级。Node `22.22.3` 与本地验收版本一致，官方 Linux x64 tar.xz SHA-256 `2e5d13569282d016861fae7c8f935e741693c269101a5bebcf761a5376d1f99f` 核对通过，放入 `/opt/olume-runtime/node-v22.22.3-linux-x64`。
- 用新机器 HTTP-01 为 `c.olume.cn` 签发 TLS 证书，期限至 2027-01-31。首次公网 `https://c.olume.cn/` 校验 `TLS_VERIFY=0`，返回明确 `503 {"service":"OLUME","status":"preparing"}`，不伪报云功能就绪。
- `deploy/alicloud/nginx-preparing.conf` 已在新站点启用；仅证书路径与准备中响应。证书私钥仍在服务器 `/etc/letsencrypt`，未读回本机或入 Git。
- `/opt/olume-cloud/releases`、`/etc/olume-cloud`、`/var/lib/olume-cloud` 分别存放发布、配置、持久数据。候选 systemd 单元固定 `User=olume` / `Group=olume`，使用只读系统、独立 tmp 和受控数据写路径；单元当前 inactive/disabled，没有以 root 启动应用。

来源：[Node 官方散列](https://nodejs.org/download/release/v22.22.3/SHASUMS256.txt)、[Ubuntu nginx 安装](https://ubuntu.com/server/docs/how-to/web-services/install-nginx/)、[Ubuntu 用户管理](https://ubuntu.com/server/docs/how-to/security/user-management/)。安装版本以实际 apt policy 和运行结果为证据，不以文档示例版本代替。

## 当前部署门槛与下一步

证书 `certbot renew --dry-run --run-deploy-hooks` 已通过，部署 hook 执行 nginx -t 与 reload 成功，certbot.timer 已启用。

1. A 正在实现空库的受控本地身份初始化与明确未配置网关状态。不能填入虚假网关或复用旧生产凭据来宣称独立登录已可用。
2. C 对象/账户资料和主力资格接线集中验收后生成 clean SHA 发布包，校验所有散列再上传。已有合成测试不能代替此产物在 Linux 的启动、停机和恢复检查。
3. 账户/伙伴与自建中转身份不同；拟用 443 统一账户宿主、8443 独立 relay，同域名证书但独立进程/端口/数据。独立 relay 尚需主人设备按原协议初始化，禁止把合成 owner 凭据留作生产配置。
4. 证书定时续期及 reload hook 要做 dry-run 验证；业务开放前验收 Nginx HTTP/WS/SSE、正文预算、公开入口限流与日志脱敏。
5. 引导期 `olume-admin` 暂有 sudo 权限；完成初次部署后收窄为明确的 OLUME 运维动作，不能忘记保留此待办。运行用户无 sudo、不可登录。
6. 完整备份、恢复、异常锁清理和回滚仍须验证；当前账户 backup/restore 不等于伙伴/附件全数据快照。

旧版 DNS、账户库、密钥、额度、令牌、更新源、IM 和真实用户数据均未使用。尚未执行 Electron/手机/真实模型/付费 ASR/IM。以上是基础环境准备证据，尚不是全部云服务已部署可用。

## Linux 发布包验证

已上传 clean `0.1.4 @5faa4d4a6711c38860a531be719dfaee219fb103`，54 个文件散列逐项一致，无 node_modules；新机器目录 `/opt/olume-cloud/releases/0.1.4-5faa4d4a6`，产物 root 只读拥有，应用测试以 `olume` 运行。复用原部署 smoke 的 `--release` 模式，HTTP/WS/SSE、取消、PKCE、账户备份恢复、持久化/刷新、双开拒绝、SIGINT/SIGTERM/未认证连接停机与日志检查全部通过；假网关、随机密钥和数据均在临时目录，结束清理，没有写正式数据目录。

首次 Linux 验证在 preflight 失败：fixture 把 `HOME` 与配置父目录设为同一个临时根，触发“配置不可直接放 HOME”的既有保护；macOS canonical 路径差异掩盖了这个问题。仅把测试 HOME 改为临时根下 `home/`，不放宽产品校验，重跑同一 clean 产物通过。修正后的测试入口随下一批提交保留。

空库身份代码已由 A 交付并整合，正在验证 0.1.5；此记录不把 0.1.4 的 Linux 结果移记到新产物。
