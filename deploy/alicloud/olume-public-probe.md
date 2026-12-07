# OLUME 公网拨测

从深圳云主机之外使用 Node 22 执行 `node deploy/alicloud/olume-public-probe.mjs`。输出一行 JSON，任一项失败时退出码为 1。五项检查覆盖账户健康、服务商发现、官方模型的匿名授权门槛、移动网页入口及其主脚本。域名按公网 DNS 解析，TLS 使用系统信任链，探测拒绝重定向。匿名拨测没有用户登录、推理或媒体请求，也不会输出请求或响应内容。

建议独立运行器每五分钟执行。告警条件用同一探测点连续两次失败，恢复时复验两次，通知目标沿用已批准的维护联系组。可直接以退出状态接入已有的运行器，无需将令牌放进配置或本仓。模型授权门槛通过表示公网拒绝匿名模型请求；真实认证、推理和设备会话各需专用的隔离验收。

`olume-public-monitor.mjs` 调用相同探测，接收运行器私有状态文件的绝对路径。它以两次连续采样确认故障或恢复，发出 `incident_opened` 或 `incident_recovered`，同一阶段只生成一次事件。退出码 1 表示新故障、2 表示拨测运行异常。状态目录为 0700，单个状态文件交给一个调度器。

2026-12-07，本机 Codex 对话已启用「OLUME 公网健康拨测」，每 30 分钟执行一次，状态位于当前 Mac 的应用支持目录。首次真实五项采样通过，连续失败、恢复及去重通过合成测试。运行依赖此 Mac 和 Codex 调度，独立常驻探测点接管后暂停此任务。目前实际故障通知交付仍待验收。

使用阿里云云监控时，为 `c.olume.cn/healthz`、`c.olume.cn/api/auth/providers`、`m.olume.cn/` 建立独立 HTTPS 拨测。配置实际的 200 响应断言、开启证书验证，并为 H5 带 `Accept: text/html`。站点监控按探测次数计费，现网开通情况、批准的探测点及联系组以阿里云账号内实际配置为准。服务端自愈失败、内存压力和整机不可用可另按已有主机和日志告警处理，启用后须验证维护者收到故障与恢复通知。 [站点监控](https://help.aliyun.com/zh/cms/cloudmonitor-1-0/user-guide/create-a-site-monitoring-task) · [计费](https://help.aliyun.com/zh/cms/cloudmonitor-1-0/product-overview/pay-as-you-go)
