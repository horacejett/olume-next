# 2026-12-02 BOT 会话内联音频

H5 0.1.22 的取件只覆盖结构化媒体。现场 BOT 将工作区 MP3 写进了助手 Markdown，原页面显示源地址。0.1.23 沿用移动会话的链接解析和浏览器播放器，打开时由 H5 同源网关按会话授权取件。

桌面 0.0.55 从当前账号数据库核验同会话可见的助手消息、真实 Markdown 链接、个人 BOT 工作区和设备权限。旧路径仅作为原始消息引用。桌面检查文件路径、实际音频类型和大小，通过已授权中继传输。0.0.54 缺少此按消息授权的入口，需更新桌面。桌面 typecheck 及 306 项定向测试通过。

维护者要求以授权真实账号复验反馈中的会话，记录登录、打开会话、点击实际链接及播放进度。测试账号和现场会话资料不得写入仓库。此前合成账号测试的覆盖范围独立记录。

同日核验上游最新正式 v0.1.153，tag 提交 `ba930fa8703cf5881da4c99479db42bc0888a097`，Apache-2.0。本批沿用已验收的移动 Web 基线。 [正式发行](https://github.com/makecindy/cindy/releases/tag/v0.1.153) · [许可证](https://github.com/makecindy/cindy/blob/v0.1.153/LICENSE)

## 验收与上线状态

- Desktop 源码 `8c609a28a542`，启动冒烟、正式国内端点门禁及 Developer ID 签名通过。Apple 公证任务 `fbe1af8e-5d65-40e8-8ed0-c001463338c9` 已返回 Accepted，回执上的提交前 SHA-256 为 `45cab0c3b49197546fbfaff4ffa40a053af4d54352549ee8fede62827b05219d`。装订后执行票据、镜像完整性、只读挂载及 Gatekeeper 验证，DMG 与内含 App 均通过。正式本机产物为 `apps/desktop/release/artifacts/cn/0.0.55/darwin-arm64/olume-next-0.0.55-arm64.dmg`，装订后 SHA-256 为 `75425b6a0d9cdc1b76288d4370880ec4a7b7a300dbc1581a99b307ab5eee8115`。
- H5 0.1.23 源码 `4998bbaecb98`，类型检查、22 项回归、正式 Expo Web 守卫和独立 HTTPS 构建闭环通过。使用合成个人 BOT 对话，从两种手机视口完成 Markdown MP3 实际解码、播放进度推进、原图与结构化音频回归。归档 SHA-256 为 `58317cab3863963344588ac6c38d0402152e2cd48d811fcdceabdb244f1e6bf3`。北京时间 18:46:10 在 `m.olume.cn` 切换完成，云助手任务 `t-sz074v59d5b1fy8` 成功退出。独立 SSH 和公网核对 0.1.23 服务、首页、三个启动资源、匿名 401 和登录回跳。旧 H5 与账户服务进程正常，0.1.22 为回退版本。 [移动证据](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md#0123-bot-会话内联音频)
- 使用维护者此前提供的正式账号实际走 HTTPS 表单和回跳，`/api/olume-pilot/session` 与本次会话退出均返回 200。查询当时在线且授权的桌面数为 0。实际目标会话未读取，最终点播验收待新版桌面使用同账号上线并保持原有远控授权，再在正式 H5 上复验。浏览器合成播放与正式账户认证为独立证据。
