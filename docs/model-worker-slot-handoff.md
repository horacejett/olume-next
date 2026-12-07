# 独立模型进程平滑换版

主槽 `olume-model.service` 继续使用 `127.0.0.1:8790` 和 `/opt/olume-model/current`。备用槽 `olume-model-standby.service` 使用 `127.0.0.1:8795` 和 `/opt/olume-model/standby`。两者以同一独立低权用户运行，各有自己的 768 MiB cgroup 上限，复用现有只读模型配置及 `127.0.0.1:8789` 授权桥。既有公网地址和调用协议继续由 Nginx 提供。8794 保留给账户首切门禁。

## 切流前

- 使用干净提交的发布产物，核对模型入口、编译包及其 SHA-256。仅在不承接公网流量的槽位安装该版本，保持该发布目录及链接由 root 管理。核对备用槽端口空闲、模型运行身份、现用 Nginx 配置摘要及两个槽位的启动材料。首次安装备用 unit 后，先 `daemon-reload`，再启动备用槽。Nginx 仍向原槽转发。
- 同时采样 `/proc/meminfo` 的 `MemAvailable` 和账户、BOT、模型的 cgroup 用量。至少保留完整备用模型预算 768 MiB、原模型及 BOT 到各自上限的剩余容量，再预留 256 MiB 给系统。账户接近资源上限或主机出现回收压力时暂停双运行。上线前再采样一次。有两套槽位模板并不表示可以长期同时运行两个模型实例。
- 确认备用槽监听源为 `127.0.0.1:8795`，其 `/healthz` 返回 200；匿名模型接口在两槽均返回 401，授权桥匿名访问仍返回 401。健康 200 仅证明工作进程启动，无凭据探测不调用上游模型。保留 `proxy_next_upstream off`，避免重放推理请求。

## Nginx 切流、排空和回退

1. 从实际 `c.olume.cn` 配置生成只变更 11 条现有模型转发的候选。按共享生命周期锁安排变更，记录现有 Nginx master 及每个已有 worker 的 PID 和启动时间，保留站点原件。使用 `python3 -I deploy/alicloud/prepare-model-worker-install.py switch-slot <站点快照> primary standby <新文件>`，先核对差异，然后将现役站点替换为候选，执行 `nginx -t` 和 `systemctl reload nginx`。首次切换前先确认 standby unit 可在系统重启后启动。
2. 保持原模型进程运行。确认新配置的 worker 已持有 HTTPS 监听 socket，旧 worker 已停止持有该监听，再从新连接复核公网的模型拒绝、登录、BOT 与普通健康路径。用管理员身份查看 `ss -Hlnpt 'sport = :443'` 中现行和原 worker 的 PID。一出现新 PID 就请求仍可能由原 worker 接收。Nginx 原有 worker 可把已接收的请求继续交给原模型。Nginx 站点内不得新增会提前强制结束旧 worker 的 shutdown timeout。
3. 只有原 Nginx worker 进程身份均退出，且原模型监听端所有已建立连接均归零，才可以停止原模型并停用其开机启动。只看 `ss` 的瞬时数字无法确认没有已接收、尚未建立上游的请求。其他业务的长 WebSocket 可能延迟旧 worker 退出。到达维护观察上限时让两套实例继续服务并观察资源，或按下项把流量重新导回原槽。不要强制结束旧 Nginx worker 或发送 SIGTERM 给仍承接流式请求的模型。
4. 发现故障先确认原槽已启动且健康，再将 Nginx 恢复为原有精确站点快照，测试并 reload。保持两槽直到回退前的那一组 Nginx worker 和备用槽连接都排空，再停备用槽。以后可把新发布先装入停止的槽位，再按同一流程往返切换。两条指针分别标记各槽已安装版本，实际服务槽位以已生效的 11 条 Nginx 转发及运行 unit 为准。

本流程需要现行的正常 bridge 和 Nginx，无须改账号服务配置。模型进程收到 SIGTERM 会终止待处理流，因此停止服务前的排空证据必须来自边缘 worker 与旧槽 TCP 连接两处。 [Nginx 配置重载](https://nginx.org/en/docs/control.html#reconfiguration)

## 深圳首轮固定管理入口

管理员将核验过的 `deploy/alicloud/model-slot-handoff.py` 放入同一版 root 私有目录并复算摘要。通过 `sudo -n /usr/bin/python3 -I /root/olume-model-standby-0.1.49-7a3687519b/model-slot-handoff.py <动作>` 执行。每次只执行对应的一个动作。各动作共用生命周期锁，过程只修改其负责的 unit、备用指针和 11 条模型路由。

- `start-standby` 复核原槽仍向公网提供服务，按包括计划 BOT 在内的内存余量决定是否开放备用槽，只在回环启动候选。此动作不 reload Nginx。
- `forward` 在独立 BOT 就绪后再次核对内存，启用备用运行单元，将 11 条路由交给它，验证新 Nginx 接入及回环 HTTPS 上的公网路径。失败时将站点恢复到先前字节，两个槽位继续运行以排空已接收请求。
- `rollback` 使 11 条路由返回原槽。原槽已退休时先复核内存并重新启动它。在成功取得新接入证据前不停止备用槽。
- `retire-primary` 和 `retire-standby` 按对应方向显式退休。原边缘 worker 未退出、原槽有连接、配置摘要改变或现役槽不健康时退出，保持两槽。

## 隔离验收

- Typecheck、6 项模型合同和 18 项安装器测试通过。备用 unit 在 Ubuntu 通过 `systemd-analyze verify`。候选 `0.1.49-7a3687519b` 发布清单 SHA-256 为 `077d0581b7e32bea7714785092d82d8bb3597f164be5cefe37cce0f1acadc4e3`。
- Ubuntu Nginx 1.24 和 TLS HTTP/2 环境使用现网精确原模型包 `0.1.46-c15965f7` 与备用候选。用实际授权桥协议完成 7 次合成授权，由本地假上游返回数据。前向切流、回退及再次切流期间的 3 条旧 SSE 均收齐结束帧。回退前已从备用槽接收的 SSE 也完整完成。确认旧 Nginx 进程全部退出、原模型端口连接归零后才停止原模型，备用仍能处理新请求。
- 隔离演练确认 HUP 后的新旧 worker 可短时共同持有监听。以监听归属作为入口验收条件，以旧进程退出及模型连接归零作为退场条件。深圳真实发布及付费模型推理另行验证。
