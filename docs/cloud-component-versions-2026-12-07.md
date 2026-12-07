# 深圳独立模型、移动网页与 TURN 版本验收

2026-12-07 的候选核对与 TURN 独立发布记录。版本以运行中的入口和完整 SHA 为准。

| 组件 | 当次线上核对 | 候选与验收 |
| --- | --- | --- |
| 独立模型 | `0.1.46-c15965f7`，`/opt/olume-model/current`，内网健康返回 200 | 原 worker 可继续服务新账户；`0.1.49-f787524baf` 已在隔离环境验证独立切换与回退。 |
| 移动网页 | `0.1.29-a9feaad`，`/opt/olume-h5/0.1.29-a9feaad` | 移动仓远端 `main` `d4948fe4c420be30e4a4feb449f0d053ed01e117` 相对于发布源只有文档变化，仍为 0.1.29。 |
| TURN | `4.19.2-32d62f3b`，独立 `olume-turnserver.service` | 18:57 切换完成，深圳本机和公网匿名三传输通过。 |

## 独立模型

用线上同 SHA 的 `0.1.46-c15965f7` 模型发布产物和候选 `0.1.49-f787524baf0f3c197568262934a50b01852266f5` 进行 Ubuntu 回环集成测试。New API 域名只解析到隔离 TLS 夹具，登录、凭据、额度与 SSE 都用合成数据。记录中不含生产凭据和用户数据。

1. 新账户签发原生登录授权码，重启账户后成功兑换。原模型进程持续运行，未绑定时模型目录返回 409，绑定后目录与余额返回 200，凭据继续指向 `c.olume.cn/gateway`，SSE 正常结束。
2. 单独切换新模型进程。原账户进程始终健康，新模型接收切换前的会话与模型凭据，并产生一次本地运行状况采样。
3. 单独回退原模型，切换前会话仍可读取目录。注销后，模型目录与推理返回 401，未再调用合成上游。

账户与 BOT 首切稳定后，可将模型发布单独排期。先核对最终产物 `model-gateway.mjs` 及其依赖与验收版本的差异。切换仅涉及 `/opt/olume-model/current` 和 `olume-model.service`，沿用已有环境、桥接密钥与代理路径，保留之前的 release 指针。依次复验账户健康、目录与授权边界，使用已批准的合成凭据验证调用。若失败，仅恢复模型指针并重启模型进程。模型进程替换期间已有推理连接可能需要重试。

## TURN 4.19.2

- 上游稳定 tag `4.19.2` 对应 Git tag 对象 `6356fe1079ebfc78a115c726e31498b33087b202` 和源码 commit `32d62f3be6180bd9e870e5d5bb4c047075b4627c`。固定 commit 归档 SHA-256 `a1c895fc6fbf1a50c533437f8745de1ec145125233036a7e4391edbdc7d87022`。归档中的 `LICENSE` 为 BSD-3-Clause。GitHub tag 和 commit 没有可验证签名。 [正式发布](https://github.com/coturn/coturn/releases/tag/4.19.2) [固定源码](https://github.com/coturn/coturn/tree/32d62f3be6180bd9e870e5d5bb4c047075b4627c)
- 4.19.1 含此前的安全修复，4.19.2 继续修复 DTLS。深圳现行策略禁用 DTLS，现有 UDP、TCP、TLS 都需要独立验证。 [4.19.1 发布](https://github.com/coturn/coturn/releases/tag/4.19.1)
- 对照线上二进制的动态依赖，候选采用 `TURN_NO_SQLITE=1 TURN_NO_PROMETHEUS=1 ./configure --prefix=/opt/olume-turnserver/current`。Ubuntu 24.04 arm64 和 24.04.5 AMD64 均通过 `make check` 的 RFC 5769 和 OAuth 检查。AMD64 采用通过 Ubuntu CD Image GPG 签名及 SHA 校验的官方 rootfs，在隔离 Ubuntu VM 上用 Rosetta 运行。目标 `libc6`、OpenSSL、libevent 版本，7 个动态依赖和 `/usr/local/lib` RUNPATH 均与深圳现行二进制一致。
- arm64 与 AMD64 分别用已审的 4.18.0 诊断客户端和官方独立 peer 测试同版 4.19.2 服务端。UDP、TCP、TLS 各执行成功 20/20、错密码拒绝、恢复成功 20/20。每组正向两次认证、两次释放确认，TLS 验证证书主机名。AMD64 测试报告的 `sourceCommit` 是 4.18.0 客户端源码，服务端是经过 SHA 校验的 4.19.2 构建。
- AMD64 发布包 `olume-turnserver-4.19.2-32d62f3b-noble-amd64.tar.gz` 的 SHA-256 为 `5bf86974137564dad75f1ae1b80b9e853f885abd42d75a333ff8111de6fd4aef`。包内 `bin/turnserver` 为 `3daac5e8e2ea0a2a56cc7f02722ebea07486d6d2d40de6705019bc2881951d67`，含 `coturn-LICENSE.txt` 和 `SHA256SUMS`。

### 排空与切换

2026-12-07 18:35:35 至 18:36:06，深圳旧 TURN PID 的 7 次采样均为 0 个 relay UDP socket、0 条 TCP/TLS 控制连接。现网采用 `no-tcp-relay`，未配置 multiplex，未开放管理监听。运行单元及专用防火墙均开机自启，专用进程为 `olume-turn`。发布包暂存到 `/home/olume-admin/turn-4192-32d62f3b-stage/`，目录 0700、文件 0600。

固定脚本 `deploy/alicloud/turn-4192-rotation.sh` 先后执行发布包校验、空闲检查、进程排空、切换指针和确认原监听就绪。两版的 `SIGUSR1` 均由上游 `enable_drain_mode()` 拒绝新分配并保留既有分配，等全局分配到 0 后自行退出。现网沿用默认排空门槛 0。隔离 Ubuntu 原服务单元从已空闲到主动退出实测约 7–10 秒，期间新的分配可能返回 403。该时段需错开其他服务发布，客户端可能需要重试。 [上游排空实现](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/relay/netengine.c#L1304)

已验证有活动分配时切换命令拒绝开始。直接进入原厂排空后，新分配收到 403，原分配可续约及释放，日志到 0 才退出。精确 AMD64 包通过实际 systemd 单元正向切换、三传输行为矩阵、手动回退、模拟启动失败的自动回退。Rosetta 下按进程内存映射核对实际二进制，arm64 原生运行则使用脚本正式的 `/proc/<pid>/exe` 检查。前后 IPv4 和 IPv6 防火墙规则匹配，未残留运行状态标记。

1. 由管理用户通过已授权 SSH 对固定产物执行 `prepare`，核对 root 所有者、旧指针与二进制 SHA。该动作只新增版本目录。
2. 取得发布顺序后重新确认零量。`upgrade` 单独触发 TURN 排空，按原 PID 的 systemd 正常退出回执确认下线才换指针，并等待 UDP 3478、TCP 3478/5349 监听。排空超时只保留可继续的状态，重跑 `upgrade` 继续等，保留未结束的分配。
3. 检查账户、模型和 H5 健康状态，按公网上一版已有流程核对短凭据的 UDP/TCP/TLS 独立 peer 往返与释放。真实公网三传输验证仍待本次发布。 [公网探针](turn-tls-framing-2026-11-03.md)
4. 新进程未就绪会自动恢复原指针并验证监听。公开测试失败时可执行 `rollback`，按相同空闲门槛先排空新进程。如果有正常用户正在用中转，先等分配完成再回退。

### 深圳发布结果

第一次试切时原进程已正常退出，现场 journald 没有 coturn 的信息级排空条目，脚本自动恢复旧指针并启动 4.18.0。修正版改为验证原 PID 对应的 `inactive/dead`、`ExecMainCode=1`、`ExecMainStatus=0` 与 `Result=success`，继续依赖 coturn 固定版本的 `SIGUSR1` 和零门槛。相同脚本在原生 arm64 与隔离 AMD64 通过轮转和回退，AMD64 另验证启动故障的自动恢复。现场执行的 root-owned 脚本 SHA-256 `92eecfe50c2cd6df9ace3ca4a9ee8d7f139afc3b2ccca0e3c3ce28ab415d08ee`。

18:57:36 完成切换，旧进程排空耗时 7413 毫秒，`current` 指向 `/opt/olume-turnserver/releases/4.19.2-32d62f3b`，PID `241701` 的运行二进制 SHA 与批准包一致。IPv4 与 IPv6 防火墙规则、账户、模型、H5 和 Nginx 进程在切换时保持。深圳本机和公网 IPv4 的 UDP、TCP、TLS 三个匿名 Allocate 均返回预期 401，TLS 校验证书主机名，账户公网健康接口返回 200。切换前本地客户端的单次公网 UDP 探针超时，切换后的同一视角已收到 UDP 401。隔离环境完成了短期认证、独立 peer 往返与释放测试。真实公网认证流量矩阵待有已登录测试账户的短期 ICE 响应后再复验。
