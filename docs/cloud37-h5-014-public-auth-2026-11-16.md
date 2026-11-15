# `m.olume.cn` H5 0.1.14 正式登录验收

2026-11-16 北京时间。受限 SSH 确认 `olume-h5-m.service` active，运行 `/opt/olume-h5/0.1.14-b2ef4901/runtime/serve.mjs`，`c.olume.cn` 当前运行云 `0.1.37-8ae6f561`。用获准的独立 OLUME 测试账号经公网 HTTPS 执行实际浏览器协议。

| 检查 | 结果 |
| --- | --- |
| 登录 | 匿名会话 401。`/auth/start` 返回 c 账户服务的 PKCE S256 请求。提交独立密码后，精确 `https://m.olume.cn/auth/callback` 成功换码并回首页。相同回跳重放返回 401。 |
| 浏览器 Cookie | 登录绑定与会话 Cookie 均以 `__Host-` 开头，具有 `Secure`、`HttpOnly`、`SameSite=Lax`、`Path=/`，无 `Domain`。 |
| 会话和设备 | 认证会话返回 200，识别为个人身份。设备目录返回 200，仅记录一个条目的计数。 |
| 只读边界 | 实际认证会话未宣告 `textSend` 或 `taskStop`。带正确 `Origin` 及不合格式、确认不存在的合成设备 ID 请求文字和停止，两项均返回 403 `PILOT_READ_ONLY`。 |
| 退出 | 本轮会话退出返回 200，并清除 Cookie（`Max-Age=0`）。重放原 Cookie 读取会话和设备目录均返回 401。 |

这次验收到认证设备目录。任务控制、真实设备交互和移动浏览器界面没有进入验收。临时会话的回执已脱敏保存在发布工作树的 `.codex-audit/cloud37-native/m-h5-014-live.log`。 [云37固定包与验收范围](cloud37-native-account-rollout-2026-11-16.md)
