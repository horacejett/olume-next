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

## 0.1.5 实际启用

已部署 clean `0.1.5 @e9f1b6d8eef77f081bc60c90abef2b2b07a42ecf` 到 `/opt/olume-cloud/releases/0.1.5-e9f1b6d8e`，`current` 指向此版本。该包单独在 Ubuntu 以 olume 运行相同全套发布 smoke，通过；没有借用前一版结果。

- 正式数据目录为 `/var/lib/olume-cloud/data`。初次 preflight 拒绝把数据直接放在 olume 的 HOME `/var/lib/olume-cloud`；在任何状态写入前改为子目录并重新通过预检，原目录保护不变。
- 新机器生成相互独立的签名/存储密钥，保存在 `/etc/olume-cloud/cloud.env`（olume 所有、0600）；没有读回或打印秘密。区域 cn、公开 origin `https://c.olume.cn`、监听127.0.0.1:8787、gateway mode disabled。
- 空库离线 bootstrap 已由运行用户执行成功。首个独立账户凭据只存维护者本机 `/Users/horacejett/.config/olume-cloud/c.olume.cn/initial-account.json`，0600；不在本文件列密码。没有创建默认弱密码或使用旧生产账号。
- `olume-cloud.service` 已启用，实际 `User=olume` / `Group=olume` / active。Nginx 从 preparing 候选切到 `deploy/alicloud/nginx-cloud.conf`，语法检查通过；公网站点 `/healthz` 返回200且TLS校验成功。
- 通过固定原 `CindyAuthClient` 在 HTTPS 上执行 mobile PKCE 合同、独立密码、资料、refresh/logout、未配置模型显式503，并以真实WSS验证设备hello及DELETE撤销。临时验证device已删除，会话已退出；未运行Electron/手机UI或真实模型。
- 这里上线的是已实现的账户/设备/伙伴宿主。独立8443证书relay尚未初始化或启动；TURN、群聊、市场、托管语音等仍缺。不可把域名200称作完整云对齐。

当前新实例没有旧生产用户。失败回退先停止 olume-cloud 并恢复 nginx-preparing.conf，再保留完整数据与密钥排查；0.1.4不支持disabled网关配置，不能直接切回它并假定兼容。引导sudo收窄、完整备份恢复与可信反代限流仍列待办。

## 0.1.6 实际启用与下一批

clean `0.1.6 @7cfbb792f059299b51d3465af416ae6fba7e1ff9` 已核实GitHub、生成55文件发布包，上传后逐文件SHA-256一致。Ubuntu以olume执行同一完整发布smoke通过，然后切换current到 `/opt/olume-cloud/releases/0.1.6-7cfbb792f`；preflight、Nginx语法及实际User/Group/active检查通过。

升级前停止服务，在root专用0700目录 `/var/backups/olume-cloud/pre-0.1.6` 保存整套data与cloud.env冷副本，没有读回或输出秘密。它是同机回退副本，不是已演练的异地灾备；A的完整加密冷备恢复工具继续开发。新版本范围、失败边界与原数据兼容已经审查，未回滚或覆盖旧生产。

- 显式启用 `OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY=true`，监听仍为127.0.0.1:8787。真实Nginx TLS请求反复伪造不同X-Real-IP/XFF，前60次授权页200，第61次仍429，证明前端覆写生效，不能靠伪造头换桶。
- 公网HTTPS账户canary重新通过（独立密码、mobile PKCE合同、资料、refresh/logout、gateway disabled、WSS与设备撤销）；临时device清理。公网healthz 200/TLS0。
- Range/HEAD/取消与头像发布已随本版上线，证据仍为本地原消费者及Linux产物测试，未把真实用户媒体上传列为已验收。头像retention仍retain。
- 独立relay bundle新增8443签名链接/Range/重启/信号测试通过；它尚无正式主人初始化，8443仍未启动。
- 19:14再次核验上游正式v121及commit未变，main快照为 `93510e02816196e577a40a660cd6e17322a514da`，不直接上线main。下一批接TURN临时凭据、全备恢复及管理sudo收窄；客户端自有CN域名另批接入。原生手机身份候选按冷更规则待维护者明确确认，其他工作继续。

TURN准备：核对Ubuntu候选coturn4.6.1后，采用官方4.18.0固定源码 `23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b`，BSD-3-Clause；正在独立构建，尚未启动或下发TURN配置。构建依赖使用已查询Ubuntu源的cmake3.28.3-1build7、pkg-config1.8.1-2build1、libssl-dev3.0.13-0ubuntu3.16、libevent-dev2.1.12-stable-9ubuntu2.2，无全系统升级。来源：[coturn发布](https://github.com/coturn/coturn/releases/tag/4.18.0)。
