# OLUME 公网拨测

从深圳云主机之外使用 Node 22 执行 `node deploy/alicloud/olume-public-probe.mjs`。输出一行 JSON，任一项失败时退出码为 1。五项检查覆盖账户健康、服务商发现、官方模型的匿名授权门槛、移动网页入口及其主脚本。域名按公网 DNS 解析，TLS 使用系统信任链，探测拒绝重定向。匿名拨测没有用户登录、推理或媒体请求，也不会输出请求或响应内容。

建议独立运行器每五分钟执行。告警条件用同一探测点连续两次失败，恢复时复验两次，通知目标沿用已批准的维护联系组。可直接以退出状态接入已有的运行器，无需将令牌放进配置或本仓。模型授权门槛通过表示公网拒绝匿名模型请求；真实认证、推理和设备会话各需专用的隔离验收。

`olume-public-monitor.mjs` 调用相同探测，接收运行器私有状态文件的绝对路径。它以两次连续采样确认故障或恢复，发出 `incident_opened` 或 `incident_recovered`，同一阶段只生成一次事件。退出码 1 表示新故障、2 表示拨测运行异常。状态目录为 0700，单个状态文件交给一个调度器。

2026-12-07，维护者确认 Codex 仅用于短期发布验收。多轮五项公网探测通过后，已将本机「OLUME 公网健康拨测」暂停。状态文件留存以供短期验收。独立常驻拨测和告警仍待开通及通知验收。

## 免费常驻监测

- 阿里云已有 ECS 的基础云监控可补 CPU、内存、磁盘和系统事件告警，优先使用邮件并核对现有实例及通知接收人。主机指标和实例事件无法反映 Nginx、公网 TLS 或应用端点是否正常。云监控 2.0 的公网定时拨测仍引用网络分析与监控的按量计费，旧版站点免费额度已结束。 [ECS 监控](https://help.aliyun.com/zh/ecs/user-guide/monitoring-and-logging) · [事件订阅](https://help.aliyun.com/zh/ecs/user-guide/configure-event-notifications) · [公网拨测](https://help.aliyun.com/zh/cms/cloudmonitor-2-0/detection-based-on-pc-over-internet) · [现行计费](https://help.aliyun.com/zh/cms/cloudmonitor-1-0/product-overview/pay-as-you-go)
- 免费第三方站外方案可先用 UptimeRobot 监控 `https://c.olume.cn/healthz`、`https://c.olume.cn/api/auth/providers`、`https://m.olume.cn/`。免费档支持五分钟间隔和邮件告警，无需信用卡。境外节点能发现从境外观测到的可用性及证书异常，国内运营商线路和原脚本的五项精确断言仍需其他独立探测点，尤其是预期 401 的授权接口和会随部署改变的 H5 脚本。 [免费版边界](https://help.uptimerobot.com/en/articles/11604710-who-should-use-uptimerobot-s-free-plan) · [探测节点](https://help.uptimerobot.com/en/articles/11358522-understanding-uptimerobot-locations-and-multi-location-feature)
- 若有获准使用的现有独立大陆主机，可复用本仓两份脚本，交给该机的 systemd timer，并使用已有告警通道。节点应在生产机之外，能解析公网域名。确认无新增实例、托管或流量费用后开始。上线后用临时合成端点实际验收一次故障和一次恢复通知，无需停止生产服务。
