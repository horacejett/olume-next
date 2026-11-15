# OLUME 双区旧账号与模型真实联调

2026-11-15（北京时间）。在 macOS 本机运行已入库云 0.1.33 的同一固定产物 `6d68b0a22fd0c5f24a3e0141a67d0b4932edd6a8`，分别接入维护者授权的国内 `https://api.olume.cn` 和国际 `https://api.olume.ai` 专用测试账户。两区使用独立的随机回环端口、数据目录、issuer、部署 ID 和密钥。域名已核对旧客户端 `26227bf6` 的 `packages/shared/src/types/olume-service.ts:26,32`，登录消费者见 `apps/electron/src/main/lib/olume-api-client.ts:168,302`。维护者随后确认国内为 `.cn`，此前的 `.com` 未接收凭据。 [前序固定产物与合同](cloud33-domestic-pilot-2026-11-15.md)

| 检查 | 结果 |
| --- | --- |
| 真实旧站登录 | New API RC21 验证通过，OLUME 托管表单完成 PKCE 回跳和设独立密码，随后用新密码登录并取得同一 membership。仅身份配置关闭模型绑定。 |
| 模型切换 | 有界切换为模型模式，保留试验 issuer、数据、密钥与部署 ID。已有会话续期保留 membership。显式绑定创建试验专属令牌。经授权的计价目录与模型目录交集只选有权限、明确按量计价的 `deepseek-v4-flash`。 |
| 国际模型 | 首个 8 token 上限请求获响应，未满足正文和结束联合断言，New API 消费日志显示 34 输入、8 输出、6 个原始配额单位。第二次关闭思考并设置 16 token 上限，HTTP 200，收到正文及 SSE `[DONE]`，结束原因为 `stop`。消费日志为 8 输入、1 输出、1 个原始配额单位。 [DeepSeek 请求参数](https://api-docs.deepseek.com/guides/thinking_mode/) |
| 国内模型 | 同一产物完成国内旧账号设独立密码、重登、同一 membership 续期及显式模型绑定。通过授权目录选择同一 `deepseek-v4-flash`，仅发送一次推理。HTTP 200，收到正文及 SSE `[DONE]`。即时账户汇总未变化，随后通过该测试账号的 New API 消费日志核实 8 输入、1 输出、1 个网关原始配额单位。 |
| 清理 | 每轮退出临时 OLUME 会话，按试验命名空间删除本轮新建的令牌，并重新查询确认已无对应令牌。临时进程和数据已清理。 |

两区测试合计 3 次请求、60 token。配额按各自 New API 的消费日志记录，未做货币换算。该证据覆盖双区旧账号、会话及推理的服务端链路。正式云配置、国际登录 origin、目标桌面安装包和 HTTPS H5 仍待部署及验收。现网 `c.olume.cn` 未切换。
