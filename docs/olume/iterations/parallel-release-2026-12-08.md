# 2026-12-08 BOT 群话题、H5 待发与 Antigravity

开工时复核正式上游 v0.1.166 `2a2451a9c597d63e103ba15025ddc2d1e80a471f`。v0.1.167-beta 为预发布。 [正式版](https://github.com/makecindy/cindy/releases/tag/v0.1.166)

## BOT 群话题

云候选 `66dd629d0d` 和现网基线 `f787524baf` 已在 Ubuntu 真正运行并以实际认证桥联调。同库升级和回退保持两份 SQLite 的 inode，旧版能读取候选期间新增的回复与附件并继续写入。账户 PID 持续相同，健康及既有会话探测分别通过 50 次。固定发布器 `40fd65f62e` 已同步云分支，Node 22 类型检查和 macOS、Ubuntu 各 21 项安装器测试通过。 [云端回退记录](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/bot-sqlite-release-2026-12-08.md)

北京时间 11:55:33，深圳独立 BOT 生效 `0.1.49-66dd629d0`。登录、模型进程保持。切换前后回环七项成功，12 轮公网五项成功，两个旧模型站点主页 200。现网回退保留上一版与当前 SQLite。实际用户群会话尚未验证。最近已核验统一冷备仍早于 SQLite 首切，当前发布清单的冷备接线单独补齐。 [生产台账](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/bot-sqlite-release-2026-12-08.md#深圳生产发布)

国内 Apple 芯片桌面 0.0.62 从已公证 0.0.61 加入群话题分页和搜索。分支 `codex/desktop-bot-topics-062` 的精确打包提交为 `fb948c176401c6a7f35c19ca2e4e3a4323251b78`。桌面类型检查、568 项相关测试、发行构建品牌与端点检查通过。Developer ID 签名、Apple 公证、票据装订、Gatekeeper、只读挂载以及隔离空数据启动均通过。

- 文件名 `olume-next-0.0.62-arm64.dmg`，534,365,961 字节，SHA-256 `b83a139d9ddd710e9ee90e0bd3dc45f4b4970f94d35389b1567d3e43d45d78c2`。
- Apple 公证回执 `d6083bb1-e405-4619-b0f5-27999bdec975`。桌面自动更新的发布指针沿用现状。
- 桌面根据服务端 `groupThreadIndex=1` 开放话题索引。在配套服务上验收群内搜索及分页，继续确认实际群会话。 [打包源码](https://github.com/horacejett/olume-next/tree/fb948c176401c6a7f35c19ca2e4e3a4323251b78)

## H5 待发消息

北京时间 11:40:30，`m.olume.cn` 已切换到 0.1.31 `a8669e7ac58186ed8eec2dd032d24be49b2ce25f`。用发行构建和合成桌面，在手机视口 WebKit 验证放弃确认时没有写入，确认后只取消选中的消息，其他队列项刷新后保留。H5 类型检查、43 项本地测试与 21 项原上游测试通过。线上页面、深链、资源摘要及认证门槛复验通过，同机其他服务进程持续运行。0.1.30 留作回退，真实 iPhone 和维护者桌面实测待补。 [H5 发布记录](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md)

## Antigravity

已引入正式上游 ACP 清单、显式执行授权和安装回执。市场、本地导入及自动更新均核对授权，同 ID 改变入口、协议、模型路由、独立身份或来源须重新授权。原回执可兼容读取。插件协议和桌面类型检查及 248 项相关测试通过。宿主 stdio、运行路由、历史会话和官方插件实测仍按专项推进。当前环境尚无可执行的 Google `agy` 登录链路证据。
