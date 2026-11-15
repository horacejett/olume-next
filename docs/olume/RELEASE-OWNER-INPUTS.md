# 正式发布需要维护者提供的输入

2026-11-15（北京时间）。维护者确认首发统一从国内深圳新服务器发布，国际后续独立迁出。旧版在线服务为 `api.olume.cn` 和 `api.olume.ai`。

| 事项 | 当前状态或动作 |
| --- | --- |
| 新版云 | `c.olume.cn` 尚未正式上线，可随时维护。现有非 root SSH 和阿里云单次运维入口可用，无需另约时间或扩大 sudo。已部署云 0.1.35 并验证国内账号、官方模型与 H5。 [实际云记录](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/cloud35-domestic-actual-2026-11-15.md) |
| H5 域名 | `h5.olume.cn` 用 A 记录直指 `120.76.219.42`，两台权威 DNS 返回一致。独立 HTTPS、公网真实登录回跳及退出已验证。 |
| Apple 公证 | 已找回旧版用过的 Developer ID 证书和 App Store Connect 公证材料。Apple 实测返回 403，提示团队有未签或过期的协议。**请 Account Holder 登录 [Apple Developer 账户](https://developer.apple.com/account/) 处理待签协议，完成后告知。** 原有材料在构建机重新核验后可接入新版。 [Apple 官方说明](https://developer.apple.com/help/account/access/resolving-access-issues/) |
| 下载与自动更新 | 深圳新机是首发承载目标。新版采用独立的发布路径与实际产物校验，最终下载地址与更新清单随可分发包一同验收。 |

当前验证与待办见 [正式发布验收](FORMAL-RELEASE-ACCEPTANCE.md) 和 [新旧并行约定](COEXISTENCE.md)。
