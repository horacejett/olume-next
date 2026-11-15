# 国内 OLUME 阿里云私有试用

2026-11-15 北京时间。用户已同意先搭限人环境、测试指定国内账号和 DeepSeek，再重打桌面试用包。使用 [固定云 0.1.35](cloud35-domestic-canary-2026-11-15.md) 和移动 [H5 独立运行包](https://github.com/horacejett/olume-mobile/blob/28f6cb3ded65a107e3090e362e01a8e8f19a1bef/docs/HTTPS-H5-AUTH.md)。

## 环境与边界

| 组件 | 实际配置及证据 |
| --- | --- |
| 云 | 固定 `0.1.35-2c09bc44d`，从阿里云待发布目录逐个重验 144 项散列，非特权用户独立实例 |
| H5 | 固定 `0.1.9-417287e7d` 的 125 个静态文件。Node 22 运行包 `0.1.10-28f6cb3ded` 的入口 SHA-256 为 `363b767de90353ef2dbde95b8b4059a5cabdf8df7e0f548217ebf3ac724d6607`，本机和服务器逐文件校验 |
| 专用入口 | `pilot-auth.olume.cn` 和 `pilot-h5.olume.cn` 是此试用的逻辑域名。私用 Nginx 只听云机 `127.0.0.1:18443`，由既有 SSH 账号访问。账户和 H5 分别监听云机回环 18479 和 18481。H5 服务端以专用回环连接账户和中继，浏览器经 HTTPS，回跳为 `https://pilot-h5.olume.cn/auth/callback` |
| 运行与回退 | 三个独立的用户级单元 `olume-pilot35-edge`、`olume-pilot35-models`、`olume-pilot35-h5`，上限 8 小时；`olume-pilot35-account` 是已停的仅身份阶段。私用配置、证书和数据库位于 `/home/olume-admin/domestic-pilot35.uTrHvm`，系统配置、外网监听及 DNS 无变化 |
| 现网 | 现网 `current` 为 `0.1.26-aadb8983c`，云宿主的 PID 及 TURN 状态前后核对一致 |

从受信 Mac 本地复跑时，将 SSH 本地 `127.0.0.1:28443` 转发到服务器该私用 TLS 端口。受控代理仅把上述两个域的 HTTPS CONNECT 送入该转发。TLS 只信任试用证书且保持域名校验。源码、脚本和运行证据分别留在三个仓及云本机 `.codex-audit/domestic-pilot35.QxOYDF/`。证书有效期和 SSH 会话独立于正式公网，试用期间勿发布到对外下载渠道。

关闭试用使用 `systemctl --user stop olume-pilot35-h5 olume-pilot35-models olume-pilot35-edge`。若保留试用登录但停模型，先停私用模型单元，再以同一目录签名、存储和部署 ID 启动原 `identity.env`。现网升级与完整冷备仍按 [固定云部署执行单](cloud35-domestic-canary-2026-11-15.md#国内放行顺序)。

## 真实验收

- 指定国内测试账号经 `api.olume.cn` 旧站验证、绑定独立 OLUME 登录。验证设密后同一 membership、H5 托管回跳和退出，且仅身份模式关闭模型绑定。原可用会话在私用进程切至模型阶段后成功续期并保持同一 membership。
- 指定测试账号显式绑定模型。试用目录仅列 `deepseek-v4-flash`，Pi 协议为 `openai-completions`。单次实际流式请求返回正文和 `[DONE]`，响应记录 9 输入、1 输出、合计 10 token。试用专属模型令牌已删除并复查为空，临时授权会话已退出。
- H5 浏览器从阿里云实际静态页面发起独立登录，Secure/HttpOnly/SameSite=Lax Cookie、设备目录与退出撤权通过。浏览器记录只有上述两条业务域；另用指定真实账号验证 H5 会话接口。公开 HTTPS、真机和手机写操作仍分别放行。
- macOS arm64 从实际试用 ZIP 解包并核对 ad-hoc 签名，用独立 App ID、目录、钥匙串和深链启动。真实浏览器授权回跳后工作台打开。设备中继的 Node TLS 单独通过精确试用 WSS 地址、证书与主机名验证。对签名 ZIP SHA-256 `276baf87a007c6a639ca300a334d84341db370203de610885453d513fb8c651c` 完成实机重启并观察中继在线。使用同一账号的 H5 浏览器在设备目录看到真实 macOS 在线，退出后会话拒绝访问。正式包保持 Electron 证书注入开关的限制。 [Electron 打包开关](https://www.electronjs.org/docs/latest/tutorial/fuses#nodeoptions)

## 后续验收

继续验证桌面设备在线和双端会话，按权限扩展 H5 写操作、审批、文件和远控，正式签名包单验原生输入。对外限人 H5 和桌面安装需要受信证书及运维配置，远端的普通运维 SSH 仅能启动隔离试用和执行既有固定管理动作。生产操作继续保留停止条件、冷备与恢复顺序。
