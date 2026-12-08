# 2026-12-08 BOT 群话题、H5 待发与 Antigravity

开工时复核正式上游 v0.1.166 `2a2451a9c597d63e103ba15025ddc2d1e80a471f`。v0.1.167-beta 为预发布。 [正式版](https://github.com/makecindy/cindy/releases/tag/v0.1.166)

## BOT 群话题

云候选 `66dd629d0d` 和现网基线 `f787524baf` 已在 Ubuntu 真正运行并以实际认证桥联调。同库升级和回退保持两份 SQLite 的 inode，旧版能读取候选期间新增的回复与附件并继续写入。账户 PID 持续相同，健康及既有会话探测分别通过 50 次。固定发布器 `40fd65f62e` 已同步云分支，Node 22 类型检查和 macOS、Ubuntu 各 21 项安装器测试通过。 [云端回退记录](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/bot-sqlite-release-2026-12-08.md)

北京时间 11:55:33，深圳独立 BOT 生效 `0.1.49-66dd629d0`。登录、模型进程保持。切换前后回环七项成功，12 轮公网五项成功，两个旧模型站点主页 200。现网回退保留上一版与当前 SQLite。实际用户群会话尚未验证。最近已核验统一冷备仍早于 SQLite 首切，固定冷备工具已兼容现行发布清单并通过生产只读验证。实际冷备需要另择账户与 BOT 短暂停写窗口。 [生产台账](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/bot-sqlite-release-2026-12-08.md#深圳生产发布)

国内 Apple 芯片桌面 0.0.62 从已公证 0.0.61 加入群话题分页和搜索。分支 `codex/desktop-bot-topics-062` 的精确打包提交为 `fb948c176401c6a7f35c19ca2e4e3a4323251b78`。桌面类型检查、568 项相关测试、发行构建品牌与端点检查通过。Developer ID 签名、Apple 公证、票据装订、Gatekeeper、只读挂载以及隔离空数据启动均通过。

- 文件名 `olume-next-0.0.62-arm64.dmg`，534,365,961 字节，SHA-256 `b83a139d9ddd710e9ee90e0bd3dc45f4b4970f94d35389b1567d3e43d45d78c2`。
- Apple 公证回执 `d6083bb1-e405-4619-b0f5-27999bdec975`。桌面自动更新的发布指针沿用现状。
- 桌面根据服务端 `groupThreadIndex=1` 开放话题索引。在配套服务上验收群内搜索及分页，继续确认实际群会话。 [打包源码](https://github.com/horacejett/olume-next/tree/fb948c176401c6a7f35c19ca2e4e3a4323251b78)

## H5 待发消息

北京时间 11:40:30，`m.olume.cn` 已切换到 0.1.31 `a8669e7ac58186ed8eec2dd032d24be49b2ce25f`。用发行构建和合成桌面，在手机视口 WebKit 验证放弃确认时没有写入，确认后只取消选中的消息，其他队列项刷新后保留。H5 类型检查、43 项本地测试与 21 项原上游测试通过。线上页面、深链、资源摘要及认证门槛复验通过，同机其他服务进程持续运行。0.1.30 留作回退，真实 iPhone 和维护者桌面实测待补。 [H5 发布记录](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md)

## Antigravity

已引入正式上游 ACP 清单、显式执行授权和安装回执。市场、本地导入及自动更新核对授权，同 ID 改变入口、协议、模型路由、独立身份或来源须重新授权。旧回执可读取。主进程 broker 对已授权包完成 STDIO 握手，保留进程退出和撤权检查。本机内部入口支持建立、恢复和关闭会话，绑定用户、插件实例、获批包与工作目录。失败保留原会话，调用层按引擎能力选 `resume` 或 `load`。插件协议 193 项、初始权限相关 55 项、最终主进程相关 129 项分别通过，最后一组含早期 120 项。主进程和相关包类型检查通过。

通过 Git 固定源码校验官方 0.7.2 插件 ACP 入口的 13 个文件。按 Google 发布 manifest 核验 macOS arm64 `agy` 1.5.26 归档 SHA-512 和 Google Developer ID 签名。在临时目录以 OLUME STDIO 传输和 JSON-RPC 实际连接插件及 CLI，握手得到 ACP 1 和历史加载能力，退出后 CLI 进程已释放。未登录时真实 `session/new` 返回 `-32000` 要求登录。此验证只启动本地程序和握手，不进行 Google 授权、推理或真实续聊。 [官方插件源码](https://github.com/makecindy/cindy-official-plugins/tree/e76f58226bba0788130650f0e7ce9ba4a6ab25e8/cindy-antigravity-acp) · [Google ACP 文档](https://antigravity.google/docs/ide/extensions/acp/)

桌面任务库沿用原有 provider、SDK 会话 ID 和工作目录，加一列记录批准身份。0130 迁移采用同一份原生 SQLite 验证关闭重开后带同一 SDK ID 请求 `session/load`、旧 Codex 任务不变、换号和并发删除失败关闭。整合分支使用 Node 22 通过桌面类型检查、Drizzle 结构检查与六组共 156 项回归。产品入口仍未创建 ACP 任务行。旧 0.0.62 对新列可继续读取原有任务，但对实际 ACP 行的引擎判定仍缺兼容，正式开放前须验收升级和回退。

下一批复用上游完整任务执行，接通模型选择、Google 账号和插件注册，再做登录、首轮问答和重启原任务续聊。工作区权限、跨设备和中断自动续跑各自验收。相关代码为开发分支成果，0.0.62 安装包只覆盖本轮 BOT 群话题。
