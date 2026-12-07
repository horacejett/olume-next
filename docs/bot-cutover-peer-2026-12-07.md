# 临时账户转发的上游身份和停止门禁

临时转发候选用独立 `olume-cutover` 用户承接放行后才可投递的请求。根代理只交换 Unix 控制消息和文件描述符。代理在送出 TCP 描述符前，核对回环连接服务端 inode 是否由固定账户服务 MainPID 持有，并核对同一 PID 的启动代次、运行 UID 和 systemd cgroup。描述符所指向的连接在交付后不会因其他进程监听原端口而换目标。代理自身无法访问账户和 BOT 的配置及存储。 [根代理](../deploy/alicloud/bot-cutover-peer.py) · [转发器](../deploy/alicloud/bot-cutover-gate.py)

控制路径由 root 管理。`/run/olume-bot-cutover/account.json` 是从已验证的服务状态及 `/proc` 启动计数生成的 0600 文件。创建 `pause` 后根代理停止发放新连接。`bot-cutover-peer.py assert-drained` 通过 Unix 对端身份再次确认回答者是根代理 systemd 主进程，只在暂停和零在途同时成立时成功。描述符每次发放都绑定控制连接，转发进程完成后才释放该计数。正式编排须同步核对根代理在阶段转换期间保持同一进程代次。新上游经固定账号服务和发布校验后更新进程 pin，再解除暂停。 [根代理单元](../deploy/alicloud/olume-bot-cutover-peer.service) · [转发器单元](../deploy/alicloud/olume-bot-cutover-gate.service)

## 已取得的证据

- 7 个本机测试通过，覆盖暂停与取消、连接和字节预算、只投递一次、进程启动代次解析，以及内核套接字行的身份匹配。
- Ubuntu 24.04 与 systemd 隔离环境中，暂停且零在途后重启已批准服务。解除暂停时，待转发的合成 POST 返回 200，源端只接到一次。随后让同一 UID 的另一 systemd 单元监听旧端口，批准单元保留在其他端口。待投递请求超时返回 503，错误进程收到的请求正文数为零。

## 首切使用前的约束

候选尚未接入生产拆分安装器。使用前先在全链验收中证明 Nginx 的受控转发路径在首切中持续有效，旧边缘工作进程已经退出或无法继续服务对应的签发路由。必须在旧程序现场单独完成登录表单的最长 5 分钟窗口和签发码的最长 1 分钟窗口，必要时延长等待时间并重新观察。等待新 TCP 上游的单条请求最多容忍 12 秒，超出会返回 503。已交给旧进程的请求最多尝试一次，旧 WebSocket 在旧进程退出时仍可能重连。 [首切约束](https://github.com/horacejett/olume-next/blob/adeab12224ef6f5264e07fe953b21d0d21945024/docs/bot-cutover-continuity-2026-12-07.md)
