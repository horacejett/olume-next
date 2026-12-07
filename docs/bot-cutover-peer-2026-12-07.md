# 临时账户转发的上游身份和停止门禁

临时转发候选用独立 `olume-cutover` 用户承接放行后才可投递的请求。根代理只交换 Unix 控制消息和文件描述符。代理在送出 TCP 描述符前，核对回环连接服务端 inode 是否由固定账户服务 MainPID 持有，并核对同一 PID 的启动代次、运行 UID 和 systemd cgroup。描述符所指向的连接在交付后不会因其他进程监听原端口而换目标。代理自身无法访问账户和 BOT 的配置及存储。 [根代理](../deploy/alicloud/bot-cutover-peer.py) · [转发器](../deploy/alicloud/bot-cutover-gate.py)

控制路径由 root 管理。`/run/olume-bot-cutover/account.json` 是从已验证的服务状态及 `/proc` 启动计数生成的 0600 文件。创建 `pause` 后根代理停止发放新连接。`bot-cutover-peer.py assert-drained` 通过 Unix 对端身份再次确认回答者是根代理 systemd 主进程，只在暂停和零在途同时成立时成功。描述符每次发放都绑定控制连接，转发进程完成后才释放该计数。正式编排须同步核对根代理在阶段转换期间保持同一进程代次。新上游经固定账号服务和发布校验后更新进程 pin，再解除暂停。 [根代理单元](../deploy/alicloud/olume-bot-cutover-peer.service) · [转发器单元](../deploy/alicloud/olume-bot-cutover-gate.service)

## 已取得的证据

- 13 个本机测试通过，覆盖暂停与取消、连接和字节预算、只投递一次、进程启动代次解析、旧 worker 退出时限、签发观察期限及失败恢复原路由。
- Ubuntu 24.04 与 systemd 隔离环境中，暂停且零在途后重启已批准服务。解除暂停时，待转发的合成 POST 返回 200，源端只接到一次。随后让同一 UID 的另一 systemd 单元监听旧端口，批准单元保留在其他端口。待投递请求超时返回 503，错误进程收到的请求正文数为零。
- 在同一隔离环境加载准确生成的 Nginx HTTPS 路由。运行中的 token 请求与跨停止重启排队的 refresh 请求均返回 200，合成账户源端各接收一次。观察日志只包含路由类别与时序状态。

## 首切使用前的约束

候选安装器通过 `--auth-observer` 显式生成临时转发版本，共用 `/run/olume-admin.lock`。临时 Nginx 配置只代理五条签发、兑换与刷新路由。安装器先核对原一代 Nginx worker 退场证明与连续 306 秒无签发证明，发布临时路由后最多等待 360 秒排空上一代 worker。等待时账户服务仍在线，逾期恢复原配置。暂停再复核签发与零在途连接，门禁通过后才创建固定安装目录。阶段健康检查通过后更新账户进程证明、解除暂停并恢复直连路由；其他端点在首次停启期间仍可能发生短时失败。执行两阶段全链验收前，候选保持未启用。 [首切编排](../deploy/alicloud/bot-cutover-deployment.py)

单条请求最多等待新 TCP 上游 12 秒，超出返回 503。交给旧进程的请求最多尝试一次，旧 WebSocket 仍可能重连。2026-12-07 深圳数据树 270,658,086 字节，其中嵌入 BOT 268,468,616 字节。此前最近一次可读的已验证冷备为 188 文件、206,854,727 字节，由备份 ID 时间到落回执约 9.9 秒。假设吞吐不变，当前规模仅加密冷备就约 13 秒。合成门禁成功暂不能代表生产窗口；首切需在短暂停写中捕获一致快照，并在服务恢复后加密、核验。 [首切约束](https://github.com/horacejett/olume-next/blob/adeab12224ef6f5264e07fe953b21d0d21945024/docs/bot-cutover-continuity-2026-12-07.md)

## 短停写快照与在线归档

安装材料额外固定 `--backup-tool` 的干净构建和 `--backup-capture` 的既有统一备份捕获器。预检核对同卷及磁盘空间。账户停写后，最多给一致快照和文件系统同步 7 秒。账户和 BOT 验证就绪、临时转发放行并恢复正常路由后，再以账户 UID 加密和独立核验同一快照。归档仍绑定停写时的旧版发布，继续使用现有冷备密钥和格式。与本次归档有关的账户配置通过摘要锁定，续跑发现配置变化会暂停并保留私有快照。 [快照编排](../deploy/alicloud/bot-cutover-cold-snapshot.py)

在线归档被中断时，使用已安装的 `bot-cutover-deployment.py resume-backup`。已有快照先等核验回执落盘，再回收明文副本。SQLite 第二阶段核对回执并确认已无等待核验的快照。独立 Ubuntu 按深圳已观测 270,658,086 字节和 188 文件合成媒体，停写捕获加同步共 0.509 秒。调整源文件后，副本所有散列仍精确一致，瞬时登录目录未进入副本。

## 等待既有连接自然退场

使用 `--async-drain` 生成精确候选。`prepare-drain` 安装临时认证路由并固定 Nginx 主进程、此前所有 worker 的 PID 和启动代次、产物摘要和启动标识。原账户服务、运行中的旧请求和自动恢复继续工作。`drain-status` 可跨运维会话查看剩余旧 worker，重复准备不会覆盖现有记录。记录含六小时最大时限，逾期或执行 `cancel-drain` 会恢复原路由。`install` 复用同一份记录，旧 worker 自然结束并再次核对连续 306 秒签发窗口之后，才暂时暂停新认证连接。 [退场编排](../deploy/alicloud/bot-cutover-drain.py)

主机重启会清除 `/run` 标志，临时配置随即通过原账户直连处理请求。准备期间由 systemd 定时检查。旧账户按照原恢复策略换进程时，暂时撤临时标志，核对同一发行包、进程和账户健康后重设 pin；核对失败则撤销准备。HTTPS 不依赖旧连接配合强制退场。带心跳的旧 WebSocket 可以超过六小时，截止时留待下一次合规窗口。 [Nginx 平滑重载](https://nginx.org/en/docs/control.html) · [WebSocket 空闲期限](https://nginx.org/en/docs/http/websocket.html)

隔离 Ubuntu 留住真实认证的合成旧 WebSocket 后，`install` 因旧进程仍活动而拒绝。客户端主动以 1000 正常关闭，随后同一产物首切成功。270,033,196 字节停写捕获耗时 0.431 秒，账户恢复后加密验证 199 文件、270,033,699 字节，SQLite 转换与就绪检查通过。另确认实际 systemd transient 计时器可在一次性服务退出后重复触发。测试数据与线上记录独立。
