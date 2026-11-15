# 正式发布需要维护者提供的输入

2026-11-15（北京时间）。维护者确认首发统一从国内深圳新服务器发布，国际后续独立迁出。旧版在线服务为 `api.olume.cn` 和 `api.olume.ai`。

| 事项 | 当前状态或动作 |
| --- | --- |
| 新版云 | `c.olume.cn` 尚未正式上线，可随时维护。现有非 root SSH 和阿里云单次运维入口可用，无需另约时间或扩大 sudo。已部署云 0.1.35 并验证国内账号、官方模型与 H5。 [实际云记录](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/cloud35-domestic-actual-2026-11-15.md) |
| H5 域名 | `h5.olume.cn` 用 A 记录直指 `120.76.219.42`，两台权威 DNS 返回一致。独立 HTTPS、公网真实登录回跳及退出已验证。 |
| Apple 公证 | 维护者已接受协议。初次复查仍为 HTTP 403，随后旧版 App Store Connect 凭据能读到已通过的公证记录，构建机钥匙串 profile 实测可用。已恢复权限，接续带版本的 Developer ID 签名、实际启动、公证及装订。 [Apple 公证流程](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) |
| 下载与自动更新 | 深圳新机是首发承载目标。新版采用独立的发布路径与实际产物校验，最终下载地址与更新清单随可分发包一同验收。 |

当前验证与待办见 [正式发布验收](FORMAL-RELEASE-ACCEPTANCE.md) 和 [新旧并行约定](COEXISTENCE.md)。
