# 新阿里云部署执行记录

**最新部署：0.1.26 @aadb8983c217b9f3194b6151efa3e4d8cd6f6d35（2026-11-03 02:58）。** 同SHA双平台完整市场/发布/冷恢复和公网新旧合同通过；固定运维/备份已验证，宽sudo已撤销。TURN三传输独立公网矩阵通过、ICE已启用；九条市场审核委派和128MiB上传代理安装仍待维护者执行。下文历史快照不代表当前状态。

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

## 0.1.7 实际部署与冷备恢复

clean源码 `7376716bc6635ef852a30716f75db98538e2f7d2` 已精确同步GitHub，56文件发布物逐项SHA-256一致，路径 `/opt/olume-cloud/releases/0.1.7-7376716bc`。新Ubuntu以olume运行同版完整smoke通过，包含全冷备CLI、恢复后重新启动、登录及撤销旧令牌。打包测试助手首轮误将构建模块打入导致找不到esbuild；修正为保留未执行的动态构建导入后重跑成功，没有在运行机器安装构建依赖或修改产物断言。

真实新实例在明确停机窗口以新工具create/verify/restore成功：档案 `/var/backups/olume-cloud/encrypted/cold-0.1.7-20261102`，恢复候选 `/var/lib/olume-cloud-restores/cold-0.1.7-20261102`。当前新实例仍几乎为空（4文件1625字节），这个结果不冒充大规模数据恢复；多伙伴/媒体完整内容由合成BDD另证。恢复副本在127.0.0.1:8877启动健康200，随后正常SIGTERM退出；未替换原数据，原8787实例继续运行。预检首次因活跃实例锁拒绝，按设计停服务后通过，没有清锁绕过。

加密档案已复制到维护者本机 `/Users/horacejett/.config/olume-cloud/c.olume.cn/backups/cold-0.1.7-20261102.tar.gz`，SHA-256 `4cbbe6ca81a0d94abe41b8ed89a17766b083cd852b4ded3350aa1c8c99a9ff11`，本机独立verify通过。解密密钥单独0600文件保管，不入Git/聊天/命令参数；同机备份及密钥不能抵御整机失陷。没有声明自动定时备份、异地保留策略或恢复时间目标已经完成。

current已切0.1.7，olume-cloud active/User=olume。HTTPS PKCE/独立密码/资料/refresh/logout、网关明确503、Nginx WSS及设备撤销再次通过；临时device已删。无真实模型或桌面/手机UI验收。

## TURN 基础部署（公网转发待验）

- 官方coturn4.18.0固定源码 `23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b`；归档SHA-256 `7a0a7aaf4ff97ab53ada0053af5735e7b2a9877cef348fcfee21b4bdd2f47002` 两端一致。CMake先遇MicroHTTPD及pkg-config配置问题，未宣称CMake通过；改用官方configure/Makefile，无源码重写。`make check` RFC5769与OAuth测试通过，实际binary版本4.18.0。仅安装已查询的构建依赖（另含libmicrohttpd-dev1.0.0-2.1ubuntu2），无全系统升级。
- root拥有的二进制 `/opt/olume-turnserver/releases/4.18.0-23c6c1d32/bin/turnserver`；`olume-turnserver.service`以专用 `olume-turn` nologin用户运行，已启用开机启动。无root应用、无CLI管理端口、DTLS未启用。
- 服务监听内部NAT网卡10.0.0.30的UDP/TCP3478及TLS5349，UDP中转池49160–49259。内部external-ip映射120.76.219.42仅用于NAT声明；客户端URL全部c.olume.cn。单身份8分配/总40，单会话1MiB/s/总4MiB/s，属于初始保护上限，未做容量压测。
- 私密TURN配置 `/etc/olume-turnserver/turnserver.conf`，独立随机shared secret仅服务器生成；`/etc/olume-cloud/turn-issuer.json` 当前enabled=false，宿主环境尚未引用，客户端仍收到空ICE。
- 专用UID的防火墙原子设置自有链；只限制TURN新的对端转发，不修改全局策略或其他用户。私网、回环、元数据与IPv6拒绝；自己的公网地址仅允许中转UDP端口池，保留已建立客户端连接的响应。真实olume-turn进程对127.0.0.1:8787、169.254.169.254及100.100.100.200访问已拒绝。
- 本机UDP/TCP/TLS无凭据Allocate均返回401，TLS校验c.olume.cn证书通过。续期hook固定复制证书到root:olume-turn的私有目录后仅重启TURN，续期dry-run结果后续补记。
- 本机以外连接3478/5349超时；已请维护者为这台新实例放行TCP3478/5349、UDP3478/49160–49259。没有把超时直接写成已确认安全组原因，也没有用这些本机检查冒称公网转发、NAT穿透或手机可用。

下一步：原官方工具隔离中转数据验证、实际公网认证转发、开启ICE配置、sudo收窄。独立8443 relay仍待真实主人初始化；模型网关disabled、其他云矩阵缺口继续推进。

## 20:27 运维与 TURN 增量（0.1.7仍在线）

- 实际current为 `/opt/olume-cloud/releases/0.1.7-7376716bc-portable`。Mac归档使用 `COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs`，严格逐文件校验通过；保留最初含AppleDouble附加项的旧目录，未把附加项加入白名单。
- `/etc/olume-cloud/cloud.env` 已改root:olume 0640，显式引用 `/etc/olume-cloud/turn-issuer.json`；issuer仍false。固定 `olume-admin configure-turn disabled` 实机返回unchanged，未启用ICE。Nginx仅为字节路由准备2GiB限制；0.1.7尚无该媒体后端。
- `certbot renew --dry-run --run-deploy-hooks` 已成功，日志 `/home/olume-admin/cert-renew-0.1.7.log`；证书复制/TURN重启及Nginx重载hook通过。
- coturn官方4.18.0测试客户端在Linux退出时先关socket再flush，产生两个控制报文发送失败。基于固定源码仅在独立副本给uclient增加关闭前flush，来源和最小复现见 [专项记录](turn-loopback-smoke-2026-11-02.md)。生产turnserver未修改。
- Ubuntu真实隔离实例复跑：UDP、TCP及错密钥拒绝后的再次UDP均发送20/接收20/lost0/dropped0，错密钥明确拒绝。测试客户端SHA-256 `80f7c93cf6cde283c730f38102bfbbd35abcfe2915d9cf820d59f7cc5db4a5ba`，原服务端SHA-256 `116162752b8c0dba5752250480f646b792be626c07b48265adc980bb7e0307d3`。仅临时端口、临时配置和合成密钥；所有子进程清理。不能等同公网/NAT/手机验证。
- 受限helper已通过服务状态/启停、portable发布切换、Nginx检查重载。临时宽sudo仍存在；固定备份委派验收后再撤销，保留此未完成状态。

## 20:35 固定备份与最终收权

固定 `/usr/local/libexec/olume-cloud-backup` root:root0755及新sudoers已安装，全局visudo检查通过。以olume执行真实停机create/verify成功，档案ID `cold-20261102T123211Z-63c6c9c35a4543e0bb26842f4512f76a`，5文件1929字节，包含显式TURN配置；随后原0.1.7服务正常启动。加密副本已保存本机私有backups目录，SHA-256 `44bb99eaf9781dd13c5e7f5aea5003f67decd3717f94415a0104032bcb5a15f5`，本机独立verify通过。未读取明文配置或复制秘密到Git。

核实bootstrap文件只含 `olume-admin ALL=(ALL) NOPASSWD: ALL` 后，删除准确的 `/etc/sudoers.d/olume-bootstrap`；全局visudo再次通过。独立新SSH会话验证：云服务状态和Nginx检查成功；root shell、其他服务的systemctl、任意olume Node、backup restore均拒绝。olume-admin不在sudo组，不能直接读取cloud.env。

为保留正常发布能力，仅 `/opt/olume-cloud/releases` 父目录交给olume-admin:olume-admin0755，既有root发布不递归改权；`/opt/olume-cloud`及current仍root控制。新包经既有helper散列/权限校验后由olume运行。没有给root解释器或通用文件写入授权。固定备份不含restore、自动定时、异地保留管理；这些仍需独立实现/验收。

## 20:39 0.1.9 实际启用

clean `4348732580c038f4d67a134da98449c614af8559`（0.1.9 / 账户0.0.17）70文件发布包已精确核验GitHub。macOS和新Ubuntu对同一产物运行全发布smoke通过，新增群消息与中继附件完整冷备恢复后的读取。Ubuntu此次合成smoke由olume-admin在临时目录执行；正式systemd继续User/Group=olume，不把两种身份混写。

撤销宽sudo后，新SSH只用固定helper执行stop → olume备份create/verify → activate-cloud，成功切到 `/opt/olume-cloud/releases/0.1.9-434873258`。升级前档案ID `cold-20261102T123845Z-b831e41b360742bb9520c92e851613d0`（5文件1929字节），证明收权后的备份/部署动作仍可用。helper逐文件散列与权限检查通过；应用active。

真实HTTPS合成canary通过：独立密码、mobile PKCE合同、资料、refresh/logout、未配置模型503、Nginx WSS及设备撤销，新增1MiB预签名PUT、Range206、HEAD长度和DELETE。临时媒体已删除、临时device已移除。公网健康与TLS正常；未启动Electron/手机、模型/ASR/IM。群聊部署的行为证据仍为同产物Linux合成链，不冒充实机聊天演示。

TURN公网TCP3478/5349复查仍超时，issuer保持false；旧生产未动。APNs、讨论/分工与桌面直连新候选留下一批；0.1.9尚不等于完整上游云对齐。


## 21:03 0.1.10 实际启用

clean `e13e79dc2d465243d661ed3f1d0ac796664c0633`（服务0.1.10 / 账户0.0.18）70文件发布包已精确同步GitHub。同一产物在macOS与Ubuntu的独立发布smoke通过，包含proposed分工卡/计划、群消息和中继附件全冷备恢复；Ubuntu合成演练由olume-admin运行，正式服务仍为olume。

受限管理入口完成stop → olume固定冷备create/verify → activate-cloud。升级前档案 `cold-20261102T130153Z-2c6ab3029773411c8ee989041c4eb990`（5文件1929字节）保存0.1.9状态；current切到 `/opt/olume-cloud/releases/0.1.10-e13e79dc2`，状态active/running。未恢复宽sudo、未修改旧生产。

公网HTTPS/WSS复验通过：密码与mobile PKCE合同、资料、刷新/退出、未配置模型明确503、设备移除撤销、1MiB媒体PUT/Range/HEAD/删除。另核实 `/v1/me` 声明groupSingleSpeaker=1，WSS hello未声明notify。临时设备和媒体已清理；没有在真实账户建立测试群或调用模型。

讨论/分工的行为证据为真实账户合同下的本地集成与同SHA Linux合成发布演练；不是Electron/手机交互验收。APNs源码与加密注册已接入，但主机没有推送配置/Apple凭据，仍关闭；TURN issuer仍false，公网转发待验。账户create/revoke CLI在产物中，主机固定管理入口尚未授权这两项，不能冒称可直接运维开通。


## 21:40 TURN专用安全组与公网入口

维护者授权操作Safari阿里云控制台；发现新实例与旧业务共用安全组，未在共享组增加端口。克隆原五条规则到 `olume-cloud-next-turn / sg-wz93j6nej7x2uakacafk`，同VPC `vpc-wz9bxkzvjgdgl87itwhbx`；只给新实例 `i-wz9gf2yiw5gjt5cgmqm6`（120.76.219.42）更换绑定。阿里云要求短信验证，由维护者在浏览器完成，随后页面确认新组占用1、规则9；原 `sg-wz9cmh8103ypbmezwhw0` 仍占用2、规则5，旧业务绑定/规则未改。

新增规则仅允许来源0.0.0.0/0的TCP3478、TCP5349、UDP3478、UDP49160–49259，逐条预览再提交。原SSH22/HTTP80/HTTPS443/RDP3389/ICMP继承；未新增3389监听。新实例不再与旧实例同组互通，当前服务不依赖该内网通路。

本机公网重新连接22/443/3478/5349成功；TLS5349校验c.olume.cn证书，协商TLS1.2。随后标准Allocate请求通过UDP3478、TCP3478、TLS5349均得到与请求transaction一致的401，证明入口可达且未认证请求拒绝；不是认证中转/端口池可达或手机验证。issuer仍disabled；待短期账户凭据认证分配、真实收发、负向拒绝与释放后再决定正式启用。


## 21:49 0.1.11 V5实际部署

clean `98f486668db2241a2dcf0ed68fb19f92654a28db` 已精确同步GitHub。相同70文件产物先在macOS、再在Ubuntu以olume-admin运行全发布smoke通过，新增停用账户全冷恢复/明确恢复登录/旧令牌失效链；实际systemd仍由olume运行。路径 `/opt/olume-cloud/releases/0.1.11-98f486668`，helper全文件散列/权限核对通过。

固定入口顺序：stop→旧0.1.10工具冷备create/verify→activate-cloud→stop→新V5工具冷备create/verify→start/status。升级前档案 `cold-20261102T134838Z-40a724c822b04da6abb7bcd275a24aa5`（5文件1929字节）；升级后 `cold-20261102T134840Z-d95029a4c175462dbbf9d0f00f7ada87`（6文件2650字节）。迁移保留V4密文，第二次备份通过准确V5门禁；未读出账户状态或密钥，未对真实账号执行disable/enable。

公网HTTPS合成canary再次通过：独立密码/mobile PKCE合同、资料、refresh/logout、模型未配置503、WSS设备移除撤销、1MiB附件PUT/Range206/HEAD/DELETE及groupSingleSpeaker=1、notify缺省关闭；临时设备/媒体清理。healthz200。0.1.10只保留作为旧V4档案隔离恢复工具，不允许直接回切读取V5。新快照后的安全决策仍须在灾难恢复开放前核对；本批没有新增固定账户管理授权、Electron/手机或模型调用。

## 22:06 公网TURN严格数据验收失败与回退

仅通过固定helper暂启ICE，使用新版验收身份经HTTPS/PKCE领取短凭据，退出后旧JWT无法再领取。原响应存仓库外0600文件，验收结束删除；不读取shared secret。第一次本地脚本含无用ws导入引发ESM打包错误，未发转发请求即回退；移除后第二次进入真实coturn探针，报INCOMPLETE_TRANSFER，未满足20/20门槛。两次均自动configure-turn disabled且健康检查通过。当前ICE关闭，正在增加仅含统计的失败诊断；未声明手机远控完成。

工具复用固定coturn4.18.0 + 已审私密stdin/TLS/释放回执补丁，本机binary SHA为30a8f3d4fd19d01b1ab68b540f0eb206c33c144457676325eb738b9b5c7d8148。未降低判据、开放额外端口或改变旧服务器。

## 22:17 0.1.12 群邀请实际部署

clean `d7e39c4147965efdbe354c67c35b6eb02e3d3e49` 精确同步GitHub；同一发布包在macOS与Ubuntu通过包括邀请创建、全冷备恢复后同token回执/预览的完整演练。真实账户hook及严格代次已打入产物。固定入口stop→V5冷备create/verify→activate-cloud→status成功，目录 `/opt/olume-cloud/releases/0.1.12-d7e39c414`，运行仍为olume。升级前档案 `cold-20261102T141634Z-e1766c1e1e4b490f8f9d56429b570c44`，6文件2676字节。

公网HTTPS/PKCE/密码/refresh/logout、WSS设备移除撤销、1MiB媒体PUT/Range/HEAD/DELETE复验通过，临时device/media清理。邀请双账户和停用恢复证据来自同源码HTTP集成与Linux发布演练，没有在真实身份下创建测试群，未做Electron/手机验收。

22:18使用新增脱敏诊断再次短时开启ICE并领取新凭据，实际UDP结果为exit0、sent20、received0、lost20、dropped0、认证Allocate3、释放ACK3。失败后固定helper关闭ICE，私密临时文件删除。源码表明同一server的public/private映射会把peer转回本机10.0.0.30；当前UID规则拒绝10/8，候选修复须仅允许精确本机地址与UDP relay池互通。尚未安装，不能写成已证实修复；公网外部peer端口池还须另验。旧业务无变动。

## 22:37 0.1.13 消息反应与引用实际部署

clean `fd6e5e210182bb9b6dbcf858797b7e95c9ec8eb0` 已精确同步GitHub；同一产物先后在macOS与Ubuntu完成全发布smoke，覆盖反应、引用、邀请、分工卡的完整冷恢复。固定入口stop→冷备create/verify→activate-cloud→status成功，实际路径 `/opt/olume-cloud/releases/0.1.13-fd6e5e210`，服务active/running，由olume运行。升级前V5档案 `cold-20261102T143733Z-6e3eed44372047c1baa14fa4743d01d3`，6文件2676字节。

公网HTTPS/PKCE/密码/资料/refresh/logout、网关明确503、WSS设备移除撤销、1MiB媒体PUT/Range/HEAD/DELETE复验通过，临时device/media已清理。新反应/引用的功能证据来自同SHA合成HTTP与Linux发布演练；没有真实群或手机/Electron验收。普通群消息取消旧轮次与v121排队尚有差异，不据本批声明完整群讨论。

TURN防火墙安装脚本已上传并核验固定SHA，等待管理员控制台执行；尚未收到安装完成，不重新开启ICE。跨账户分享/JWKS、Thread/附件水位及客户端候选仍分别推进，未借部署包替代这些验收。


## TURN安装核验修正（2026-11-02 23:00）

维护者回复第一次安装完成后，SSH核验目标仍为旧脚本：实际旧SHA为8db732ff11d901195bc45497772dad29ed62f14d7e94e45c98969fabc0073b91，原安装器误写b7fef4b33，导致安全停止，没有替换规则。候选SHA仍a03118bf4c078118a3e7c02576c49956daf6a6a504bd3cea94589faa02f6423d。总控修正仓库安装器，独立r2 staging/临时路径，不复用首次失败目录；上传/home/olume-admin/install-turn-local-relay-pool-20261102-r2.sh并核验SHA84e035cf2570708ce9849f2e38e32a73d62e2ede66e6ea12c45ef2f18279ef20。需要管理员控制台执行；当前固定helper没有替换权限，未绕过限制或恢复宽sudo。浏览器正被用户使用，未抢占。尚未安装/复验成功，ICE仍关闭。


## 0.1.14实际部署（2026-11-02 23:10）

干净源码08ec661e4ba58fbe22f6855f3a2ac68a8323f84d / sourceDirty=false，GitHub同SHA已核验。/opt/olume-cloud/releases/0.1.14-08ec661e4；release.json SHA77235595941d64c2e13288e2330b2e492ea8b483a33bd2e3b427aa50b4470451。本机macOS及新机Ubuntu Node22完整发布/恢复演练通过，包含真实CLI、群Thread历史/水位/冷恢复与身份密钥CLI。

既有固定helper停服后创建并verify冷备cold-20261102T151047Z-19489a2d24e04c5091a6ef61a6f88090（6文件2676B），随后activate-cloud并确认active/running。公网canary验证TLS、PKCE/独立密码、资料、刷新/注销、明确网关503、Nginx WSS、移除设备撤销、1MiB媒体PUT/Range/HEAD/DELETE、groupSingleSpeaker及APNs关闭；临时设备删除。没有触碰旧生产或启动实际客户端。

keyring未初始化，sharing不开放；A fixed账户/key wrapper未安装。当前普通同owner非scoped路由仍有与scoped类似的目的注销竞态，B已优先接续修复，不能将本批撤权证据扩大到该路径。TURN脚本仍旧SHA8db...，r2待管理员执行；不以服务更新推断防火墙已替换。


## 23:29受限管理及名片密钥启用

维护者执行安装后，已核验wrapper SHA31cb7e62...、root:root0755单链接与sudo规则仅七条olume命令。sudo -l检查root shell、任意Node、restore均拒绝；在线identity-key-check返回ACCOUNT_LOCK_PRESENT，未操作数据。

固定helper停服→冷备cold-20261102T152905Z-bfcb676843c9476b920fc4fe16387890（6文件2676B）→check disabled→init/check ready revision1→冷备cold-20261102T152908Z-97cb0f40e93d49678ef8561d1e246803（8文件6070B，包含keyring/marker且verify）→start active/running。未改cloud.env/登录签名或任何旧用户，未输出私钥。公网canary验证JWKS只含公钥、RS256卡的issuer/aud/purpose/nonce/membership/五分钟期限、access仍HS256、logout后401。首次紧接start的canary在login断言失败；服务health200后重试通过，启动状态不替代HTTP就绪。启用前canary最初误期待公开JWKS404，实际按无材料代码分支返回401；修正准确断言后缺材料401/已登录签发404通过。没有隐去这些验收脚本假设错误。

## 23:38 TURN r2与公网复验

用户执行r2后，目标脚本已确认SHAa03118bf4c078118a3e7c02576c49956daf6a6a504bd3cea94589faa02f6423d，firewall active/exited、turnserver active/running。首次完整矩阵UDP提前exit255（认证2/释放1，无数据总结），ICE自动关闭；随后fresh凭据只测UDP诊断完整20发20收、lost/drop0、认证/释放各3、无STUN错误码；再次完整矩阵UDP提前exit255（认证1/释放1），继续定位。每次使用新短凭据并清理私有临时文件，全部finally关闭ICE。单次UDP成功仅证明该次公网控制/c2c UDP relay链，不替代持续三传输/独立外部peer、手机或公网整个relay池验收。


## 0.1.16实际部署（2026-11-02 23:57）

干净源码277fbd9ed94ffa35faf866123f6cca3351db6308已精确同步GitHub，85文件发布包sourceDirty=false。macOS与Ubuntu同SHA全发布/恢复演练通过，新增访客授权模式/revision冷恢复断言；实际目录/opt/olume-cloud/releases/0.1.16-277fbd9ed，release.json SHA6b5da429b6bb62effbadb0768aa58e9a5eb7c3c41cb19dacce7c78abfabafa3c。

固定helper stop→冷备create/verify cold-20261102T155654Z-128dfad2dec14e98b03bcfd44b9a50bb（8文件6070B，含keyring）→activate-cloud→active/running。公网HTTPS密码/PKCE/profile/refresh/logout、网关503、WSS设备移除、1MiB媒体PUT/Range/HEAD/DELETE、groupSingleSpeaker/APNs关闭复验通过；JWKS公开字段/RS256名片/HS256登录及注销再验通过。没有开启付费模型或原生客户端。

## 2026-11-03 00:00独立公网peer验收

使用72a0bcb22固定生产profile、uclient SHA64fb211e...、peer SHA73d9ba1b...；仅新机固定helper暂启ICE，短期凭据仓库外0600临时文件经stdin传入，退出账户后旧JWT不能领取。UDP/TCP分别正向→错误密码拒绝→恢复全通过，四次正向各20/20、无lost/drop、认证/释放各2，双同fd STUN、nonce PUNCH、精确relay返回及20唯一回显通过。确认这次独立公网链实际使用批准EIP/49160–49259池，不扩大为所有网络或手机验收。

TLS第一正向exit0但20发15收、lost5，peer记录20唯一回显、无拒绝、认证/释放各2、双映射和精确往返通过，无486；EXTERNAL_INCOMPLETE_TRANSFER使整矩阵失败。finally关闭ICE成功、临时凭据删除。当前publicRelayPoolVerified=false；A正在以受控TLS合包/拆包复现官方uclient分帧，不先增加等待或降低判据。日志.codex-audit/turn-independent-public-0.1.16.log。

同生产user8/total40/max-bps1048576/cap4194304的本地coturn对照证实：Refresh(0)成功回执后配额约1秒以后才由timer扣减，连续c2c测试会在4份带宽预留耗尽时得到486；独立peer少一份actual allocation。本地明确区分数量/带宽两类486；生产未开放reason-string，不能断言此前每次486都来自同一分支。没有改生产配额或恢复宽sudo。


## 0.1.17 实际部署（2026-11-03 00:14）

干净源码 `d5e669bc52f7f7795d4479c0147537cc4d043256` 已精确同步GitHub。同一发布包在macOS与Ubuntu通过全发布/冷恢复演练，新增入群/个人隐藏/群解散、SharedTask双合成账户邀请加入、独立附件传输及完整冷恢复撤权；`server.ts`明确启用sharedTasks，runtime库默认仍关闭。真实目录 `/opt/olume-cloud/releases/0.1.17-d5e669bc5`，release.json SHA256 `8e3de77d43b340d5fd8af9bacd4e7f4f5797f624fa58a1863bd254837760dd2b`。

固定helper stop→冷备create/verify `cold-20261102T161427Z-f84df974f6984bcba5adbf6d0392ae67`（8文件6070B）→activate-cloud→active/running。公网原账户/PKCE/WSS/媒体/名片canary通过；新验证SharedTask鉴权列表200、公开OLUME邀请页200及CSP connect-none、hello shared-task-v2、伙伴groupLifecycleVersion/conversationListStateVersion。未在公网建立双真实账户执行任务，双账户字节/冷恢复证据来自上述同SHA隔离发布演练，未启动原生应用。

第一轮新增解散恢复断言误用room.dissolvedAt，实际wire为room.dissolved_at；仅修正测试字段后重跑通过，没有改服务响应。B在下一轮受额度限制停止且工作树干净，实际入口及完整冷恢复由总控接续完成，不能把B记为持续运行。

## TURN 公网验收通过并正式启用（2026-11-03 00:17–00:22）

官方coturn服务端及生产配额未改。客户端测试工具采用固定4.18.0来源及最小TLS分帧修复：官方长度解码器处理SSL_read中的合帧/半帧，保留未消费字节；本地4项控制TLS测试包括故意丢1包仍失败，13项独立peer/配额回归通过。源码与原始失败见 [TLS专项](turn-tls-framing-2026-11-03.md)。修正uclient SHA256 `c37b03fed1c9109a17f8f39e16da23ecb19ff882d3072b5ec30c66fe7db43ab2`，peer SHA256 `73d9ba1b70806ff0fa0d3a8af59c69e8b66fa41e06333d1e2b8118291f89c0d1`。

总控使用新短期凭据复跑独立公网peer全矩阵：UDP、TCP、TLS各正向→错密拒绝→恢复，六个正向阶段全部sent20/received20/lost0/dropped0；每阶段认证Allocate及Refresh(0)ACK各2，同socket STUN检查2次，nonce PUNCH、精确relay返回和20个唯一回显全部通过，TLS校验c.olume.cn主机名。结果publicRelayPoolVerified=true；只证明本次在批准地址/端口池上的独立公网链，不证明池中每个端口、任意NAT或手机可用。日志 `.codex-audit/turn-independent-public-tls-fixed-0.1.17.log`。

探针finally首先关闭ICE；验收通过后总控使用固定helper正式configure-turn enabled，再领取UDP/TCP/TLS短期ICE，注销后旧JWT领取被拒绝，healthz200。最终ICE已开启，APNs/模型仍关闭。没有扩配额、放宽超时/20包标准、开放新端口或修改旧生产。回退仅固定configure-turn disabled停止新凭据发放；已经发放凭据仍按短有效期到期，不能宣称瞬时撤销所有TURN分配。手机原生仍明确暂缓，手机远控端到端验收未执行。


## 0.1.18 实际部署（2026-11-03 00:29）

干净源码 `b771c43322f38619449619311e8049dc9c23bfb7` 已精确同步GitHub，99文件同版发布包通过macOS/Ubuntu全发布演练，新增真实入口写群昵称/头像、完整冷恢复后的群投影与头像原字节检查。目录 `/opt/olume-cloud/releases/0.1.18-b771c4332`，release.json SHA256 `5758c7f3795c33b6da79006668f16851cfcc4c23f2646cd9f128d34450949117`。

固定helper停服→冷备create/verify `cold-20261102T162930Z-c070787b03b14b7988547b8c6cb578b8`（8文件6069B，包含当前已启用TURN设置）→activate-cloud→active/running。公网账户/PKCE/WSS/共享任务声明/媒体复验通过，并核实groupMemberAvatar=1、独立RS256名片/HS256登录；新短ICE和注销拒绝再次通过，TURN保持启用。没有在实际账户创建演练群，群资料字节证据为同SHA隔离发布链，不冒称真实UI验收。

首轮公网canary本地打包遗漏createRequire兼容banner，在ws装载时报错且未访问服务；按既有Node22及banner重打包后通过。部署和服务未因本地脚本错误回滚。旧生产、手机原生、模型/APNs配置均未改。


## 0.1.19 实际部署（2026-11-03 00:47）

干净源码 `0e9b8024a69efde7ca08cd6a15dc79f03ae9db2d` 已精确同步GitHub。同版macOS/Ubuntu完整发布/冷恢复通过，匿名V6/V5目录与账户未认证401新增断言通过；发布目录 `/opt/olume-cloud/releases/0.1.19-0e9b8024a`，release.json SHA256 `aef52d93b10e25fcc9f2e5f5c35e31fc995b1273c9793fbceb89b465e77be433`。

固定helper停服→冷备create/verify `cold-20261102T164735Z-a199b34a91034ad8ba2ce5341d90f9fe`（8文件6069B）→activate-cloud→active/running。公网原账户/密码/PKCE/WSS/媒体/名片canary通过，既有TURN配置保持。

匿名真实HTTPS目录使用**当前正式客户端源码的parseCatalog、projectRegistryV5和loadCatalogWithSource**复验：V6 revision `2026-10-27T15:16:20.193Z`、67个interfaceProfiles；V5与原精确投影相等，ETag304/HEAD字节长度通过。原消费者单次V6请求命中remote，合成断网重建IO从按URL隔离LKG恢复同快照；账户models及credentials未认证仍401，无模型调用。记录 `.codex-audit/public-catalog-0.1.19.log`；这是实际公网+原纯逻辑消费者，不是Electron UI运行。

旧私有V1–V4冻结产物仍未知、Global未部署、网关/APNs未配置；没有因公共目录上线宣称账户模型推理或所有上游版本完成。客户端39独立公共目录字段接此服务，modelAccess保持空；旧生产和手机原生未动。


## 0.1.20 实际部署（2026-11-03 00:58）

干净源码 `0138012502f8d3477e9253ef4f393f2b5d414efb` 已精确同步GitHub。99文件同SHA包在macOS与Ubuntu完成完整发布/冷恢复，新增双合成账户转让、原宿主及其伙伴离群/旧邀请撤权、恢复后新主解散与手机changes.head断言。目录 `/opt/olume-cloud/releases/0.1.20-013801250`，release.json SHA256 `7fa8688fd8d9e1e329a975d3efa3178ec9c00ff7f1552efb88034ebc19f2e16e`。

固定helper停服→冷备create/verify `cold-20261102T165830Z-d7788252f4724f4e8b5dd1939dd58a01`（8文件6069B）→activate-cloud→active/running。公网原账户/PKCE/WSS/1MiB媒体/名片和公共目录复验通过，追加当前身份的changes.head数值游标及head≥分页cursor检查。临时设备/媒体清理，未修改真实群成员或生产用户资料；群交接行为证据来自同SHA隔离发布演练，不能当成手机/Electron已验。

TURN配置保持启用，APNs/模型仍关闭。新owner存储形态不能由旧binary直接加载，回退只能采用兼容修复版或审阅完整恢复，禁止盲目降级。日志 `.codex-audit/{build-clean,smoke-clean,smoke-ubuntu,deploy,https-canary,identity-card-enabled,public-catalog}-0.1.20.log`。旧生产和手机原生未动。


## 0.1.22 实际部署（2026-11-03 01:24）

干净源码 `81a8d61c3828c6317f3de5de09dc679954da73b5` 已精确同步GitHub。21与22合为一次部署，21没有单独启用。99文件同SHA发布包在macOS/Ubuntu完成完整发布及冷恢复，新增外部伙伴真实归属/本人授权保持、第三个合成账户改密/全部退出/恢复后新密码与身份保持、旧access/refresh失效。目录 `/opt/olume-cloud/releases/0.1.22-81a8d61c3`，release.json SHA256 `3cc9cce70865df0fe9d9a6cb64b141c9f657537c5e60772da9fdd1e28efbf958`，sourceDirty=false。

固定helper停服→冷备create/verify `cold-20261102T172437Z-6e19eba0285944e9a43a7c82ae3221c6`（8文件6069B）→activate-cloud→active/running，healthz200。公网独立密码/PKCE/profile/refresh/logout、WSS/移除设备撤会话、1MiB PUT/Range/HEAD/DELETE、SharedTask公开入口/CSP和能力声明、changes.head与分页cursor均通过。两个账户安全接口使用空正文均400，之后当前会话仍200；没有改变实际初始账户密码或撤销其所有会话，密码写行为仅在同SHA隔离演练验证。临时设备和媒体均清理。

公网JWKS仅公钥、RS256名片与HS256登录分离及注销401通过；匿名V6的67个interfaceProfiles/revision2026-10-27T15:16:20.193Z、精确V5、ETag304/HEAD、当前客户端原parser/source及断网LKG恢复均通过。账户模型/凭据保持鉴权，模型/APNs仍未配置；TURN启用配置保持，未改生产coturn或配额。日志 `.codex-audit/{build-clean,smoke-clean,smoke-ubuntu,deploy,https-canary,identity-card-enabled,public-catalog}-0.1.22.log`。

01:22:35官方GitHub API再次核验最新正式release/tag仍v121/727afb1ad6902176e2ec55254154b900c489a998。旧binary不兼容新群owner/外部伙伴状态，不能盲目降级；账户原地恢复拒绝当前密码凭据差异，空目录灾备须另核对快照后改密/停用/撤权。旧生产、手机原生未动，账户安全客户端入口及跨账户实际应用操作尚未验收。


## 0.1.23 实际部署（2026-11-03 01:38）

干净源码 `67b6ea09e293a5726f540dd55c768d4979cd10b0` 已精确同步GitHub。同SHA99文件发布包在macOS/Ubuntu完成所有发布与完整冷恢复，新增外部真人创建跨主人计划、恢复后重新登录并按chat→owner领取/交付/继续到done，公共响应不泄露内部授权证明。目录 `/opt/olume-cloud/releases/0.1.23-67b6ea09e`，release.json SHA256 `05dce9a45a792eee80da3002304e8500fed3149f8f888a1b0a222a21a5f7f726`，sourceDirty=false；没有模型调用。

固定helper停服→冷备create/verify `cold-20261102T173809Z-99e5c12fb7b74a1d9281c0074eab36b0`（8文件6069B）→activate-cloud→active/running。healthz、既有22公网PKCE/密码/刷新/退出/WSS/设备移除、1MiB媒体、SharedTask/CSP、changes.head、安全接口空证明拒绝及会话不变、RS256名片/HS256登录、匿名目录V6/V5/ETag/当前客户端LKG均通过。临时设备/媒体清理，没有公网创建演练群、修改初始密码或执行全部退出；共享计划写行为证据来自同SHA隔离发布进程。

TURN保持启用，模型/APNs未配置，手机原生及旧生产未动。旧binary不能直接加载新的外部创建者/步骤证明，恢复须结合完整账户分桶及快照后的改密/撤权核对；不盲目降级。日志 `.codex-audit/{build-clean,smoke-clean,smoke-ubuntu,deploy,https-canary,identity-card-enabled,public-catalog}-0.1.23.log`。仍不声明groupDiscussionParity或原生跨账户完整可用。

## 0.1.24 实际部署（2026-11-03 02:19）

干净源码 `816bd6b494fa8d78571b9a35dd8db60975b41589` 已精确同步GitHub。99文件同SHA发布包在macOS/Ubuntu通过完整发布与冷恢复；每次启动新增discovery GET/HEAD，每次PKCE登录验证公开membership附加字段、内部sub保持不同，未注入组织authority始终503。目录 `/opt/olume-cloud/releases/0.1.24-816bd6b49`，release.json SHA256 `02e84bebf0f97f8573363650a45d11310663e7b6ab0124c76067d3710d11b338`，sourceDirty=false。

固定helper停服→冷备create/verify `cold-20261102T181913Z-836abce4b2b04f72abbffeff091d5bc4`（8文件6069B）→activate-cloud→active/running。公网新增issuer GET/HEAD/no-store、membership与当前profile一致、内部sub保留、Connection关闭503通过；既有独立密码/PKCE/刷新/退出/WSS/设备移除/1MiB媒体/SharedTask/changes.head/无密码证明拒绝、RS256名片与HS256登录分离、公共V6/精确V5/ETag/当前客户端LKG全部通过，临时设备/媒体清理。

没有更改账户持久格式、实际初始密码或组织身份，不生成Connection密钥，不宣称完整OIDC或组织可用；TURN保持启用、模型/APNs未配、旧生产及原生手机未动。市场模块与客户端投稿链尚未整合。日志 `.codex-audit/{build-clean,smoke-clean,smoke-ubuntu,deploy,https-canary,identity-card-enabled,public-catalog,push}-0.1.24.log`；现有全状态/快照后撤权回退边界保持。

## 2026-11-03 02:58：个人市场26正式部署

发布 `/opt/olume-cloud/releases/0.1.26-aadb8983c`，干净源码aadb8983c217b9f3194b6151efa3e4d8cd6f6d35已精确同步GitHub；127文件，release.json SHA256 d5683ff43696b02f330c4aaf030b6d2772b5c76c60db0878e21187a6e1bff846。macOS/Ubuntu完整产物演练含真实包提审/本机审核/上架/字节下载/全冷恢复通过，管理20项最终双平台通过。25在独立复核发现配置问题后未部署；26复用账户URL规范化并支持原localhost开发配置。

首次停机冷备cold-20261102T185743Z-b06845f99cec45e4930dfadd016453e4后，激活被RELEASE_DIRECTORY拒绝；仅上传根继承umask002为0775，current仍24，已立即恢复24。核对精确文件集无附加或缺失、只改新发布根0755；第二次停服→冷备create/verify cold-20261102T185843Z-5684396db421484a81efc151db582f8e（8文件6069B）→activate26→active/running。后续新目录明确mkdir -m 0755，在停服前核验模式和文件集，不放宽管理校验。

公网新验收账户小包prepare/HTTPS PUT/commit/回执/pending不公开/本人撤回通过；合成包不执行、不自动审核上架，保留其撤回记录。原账户/PKCE/资料/刷新/注销/WSS/设备移除/1MiB媒体/共享任务/changes.head、独立名片、公共目录均通过。首轮旧探针断言失败已保留，公开响应正确，重建当前探针后串行通过；未据此改服务。03:00用26固定备份入口实际create/verify cold-20261102T190039Z-5d08882c0119473f9bca42b548f09318（10文件11618B），含市场状态和原包；随后start/status正常。

市场九条受限审核、精确发布批准记录及128MiB Nginx规则已准备上传，安装器5项/代理8项合成及实际nginx语法通过；因现有固定SSH权限不能安装系统规则，已请求维护者一次性管理员执行。当前尚未安装，代理仍100MiB；具体散列、回退和验收见 plugin-market-integration-2026-11-03.md。没有读取旧用户数据、改旧生产、运行Electron/手机/真实插件或付费模型。
