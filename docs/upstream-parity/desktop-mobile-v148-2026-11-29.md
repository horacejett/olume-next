# 2026-11-29 上游跟进与桌面更新验收

GitHub 最新正式版核验为 [v0.1.148](https://github.com/makecindy/cindy/releases/tag/v0.1.148)，commit `a5029cae95a0b1bf9578c554df5035fa8e95d6fc`，发布时间 2026-11-26 07:19 UTC。Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。此次按能力移植，完整历史基线继续见 [BASELINE](BASELINE.md)。

## 桌面已移植能力

| 上游 | 采用路径 | 行为 |
| --- | --- | --- |
| [#12877](https://github.com/makecindy/cindy/pull/12877) · `77f1fe8eea50` | `useMessageViewport.ts`、`messageViewportVirtualization.test.tsx` | 长会话仅额外挂载被选中的行，保留跨屏复制以及已验证的 Tab、全选和读屏路径 |
| [#12888](https://github.com/makecindy/cindy/pull/12888) · `d802125d682d` | `sessionTurnLease.ts` 与回归 | 写入回执不明时复核同轮租约，只收敛原操作，保留其他进程租约 |
| [#12901](https://github.com/makecindy/cindy/pull/12901) · `0d8f49a2f65a` | `maker-orchestration/fork.ts` | 侧问复制长会话时使用原生 UUID，降低主进程计算 |

三套定向测试 143 项通过。上游 OpenAI 账号池 #12818 同时变更凭据、选择和任务宿主，需与 OLUME 两地登录及供应商凭据所有者隔离合同对照；共享模型写盘 #12846 涉及已上线直连回执和路由持久化合同，需复用可分离聚合并独立验证，不整段覆盖。本批没有变更这些合同。

## 关于与更新入口

- OLUME 自身自动更新仍由产品发行清单控制。CN 和 Global 的随包发行 CDN 目前为空，与本地下载包可安装是两个交付项。
- Claude Code 和 Codex 的版本检查原先依赖同一产品清单。现分别查询 npm 官方发行元数据和 OpenAI GitHub 正式发行标签，清单可提供经过版本、平台、哈希、大小校验的 OLUME 托管候选。仅得到上游信息时可查官方发行页。
- Pi 查询官方发行独立运行。OLUME 托管清单不可用时保留上游比较，恢复托管版本继续要求发行清单。
- Computer Use 的 GitHub matching-refs 全量响应在第 1、2 页均为同一批 267 项，且无分页头。改为一次获取完整标签集合，并继续验证当前平台的发布产物。组件更新入口独立于 OLUME 应用更新。
- 定向 7 套 301 项通过、1 项默认跳过。在隔离 Electron 的可信窗口与 preload 中调用真实版本 IPC。Claude Code 2.1.332、Codex 0.172.0、Pi 1.7.0 与 Computer Use 0.68.0 均返回。驱动检查只请求一次匹配标签和一次该版本资产；用本地合成 `--version` 命令验证比较，未安装或调用模型。

## 品牌

修正 X 指南、五种语言、内置帮助的插件及会话链接说明。核对十项预制 BOT 已使用旧 OLUME Notionists 头像库。0.5.3 保留已核验的头像字节，更新名称、说明及相关技能摘要并保留现有导入守卫。定时任务编辑器、生成模板和 Agent 工具说明使用 `olume-script/1` 与 `OLUME_PRECHECK_OK`。旧脚本沿既有协议读取，宿主按首帧已协商的版本答复，拒绝运行中切换协议。真实 Python 脚本三代协商及相关桌面和 MCP 回归共 220 项通过。历史兼容识别与开源声明仍按既有约定。

移动 H5 0.1.21 直接复用 v0.1.148 的 `d035dd080a27206e2b0c42beabebed53ee996b73` 图片缩略图防闪动及原测试，移除 Expo Web 构建公开携带的 14 个上游登录图，并通过 Chromium 的任务、审批、BOT、设备与图片链路。候选源码已推送为 `219222b9bee1b7f2cef6d59ee6995454601c53ce`。公开构建素材和生产状态在[独立移动仓](https://github.com/horacejett/olume-mobile)记录。

发行脚本、应用身份和正式端点门禁通过 41 项。品牌扫描、帮助生成一致性及十个预制 BOT 完整证据通过。

使用隔离桌面和 Playwright 打开「设置 → 关于」实测。Claude Code 和 Codex 菜单分别显示官方 2.1.332 和 0.172.0，点击「检查更新」可刷新；Pi 菜单显示可用 1.7.0。Computer Use 通过隔离 Electron 的实际出站检查验证。

## 22:15 移动网页正式上线

`m.olume.cn` 已发布 H5 0.1.21。线上入口、三个启动脚本、匿名会话 401 和 OLUME 登录 PKCE 回跳通过；旧登录图 14 个原 URL 均为 404，两份 OLUME 字标与发布归档逐字节一致。手机尺寸 Chromium 能打开两类账号的 OLUME 登录页。22:15:24 云助手任务 `t-sz074kyk0vytips` 退出码 0，留存 0.1.20 供回滚。详见 [移动发布记录](https://github.com/horacejett/olume-mobile/blob/c7d3a12e00a31324f8d747c2da2373ec6600ecdc/docs/HTTPS-H5-AUTH.md#正式移动入口)。

H5 发布沿 v0.1.130 基线加 v0.1.148 图片补丁。整版 v0.1.148 已在隔离目录恢复 H5 自有端点、浏览器滚动锁、收件箱状态、审批权限和菜单边界，导出 57 个 JS 分块，并通过品牌、任务控制和图片的合成 Chromium 回归。设备回归发现旧 BOT 会话可缺少 `model`，直接格式化会白屏，隔离修正沿既有空模型处理并通过定向用例。重新导出后的 Chromium 通过设备详情、刷新、缺失设备、重试、旧 BOT 消息渲染和触屏滚动。整树类型检查仍有 `apps/mobile/app/settings/handheld.tsx:62` 与 Expo 原生依赖类型解析错误，完整候选留在隔离目录。

## macOS arm64 安装包

从 `40de4a2741ce5bf37f4137efdc027b99eb952010` 构建 0.0.53。真机隔离烟测退出码 0，数据库 schema 129 与 130 条 SQL 迁移匹配，内置版本端点核验通过。检查 198 个编译脚本及十个内置 BOT 资源目录。Developer ID 已签名且 App 深层签名核验通过，Apple 已登记 App 公证 `7929d190-2e9c-47cc-bdef-a114c783332e`。首轮等待超时。11-30 00:09（北京时间）Apple 仍返回 `In Progress`。本机在 `.codex-audit/desktop-update-v148/resume-notary.sh` 接续原编号，流程在 App 获批后核对上传 SHA、装订 App，再创建和单独公证 DMG。最终发行目录须通过票据、Gatekeeper 及只读挂载验收后才归集。


2026-12-01 使用同一钥匙串配置复查，旧提交已从 Apple 历史中消失，按编号查询返回记录不存在或不属于当前团队。此配置仍可查询上一版已验收回执。0.0.53 的 App 深层签名校验通过，原上传包 SHA-256 为 `c6cd425ce75cba23502fdccf84b93ac05d17198f97c9a01570268241fc7558bd`。同一归档经 Apple 区域上传入口重提，新编号为 `35fa2968-1df4-4a95-8eb3-6715b328a72d`。复查时上传仍在进行，正式 DMG 路径为空。本机接续脚本 `.codex-audit/desktop-update-v148/resume-notary-20261201.sh` 等待实际上传回执和 App 的 Accepted 状态后执行票据、签名镜像及其核验流程。


12-01 再查原 App 重试，发送端在收到 86 个分片确认后因连接超时退出，未完成上传。由同一 Developer ID 签名 App 构建国内 macOS arm64 DMG，按 [Apple 的外层分发容器公证流程](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution) 直接提交 DMG。镜像已通过 Developer ID 签名校验，Apple 分配编号 `4eaf174c-a91b-404f-ab17-f844c34ab66f`，装订前归档 SHA-256 为 `b3bb17d8945708d6ec1006190767dc11599047b301c185c60d0574f22e1b6a46`。分片上传与回执处理通过 `.codex-audit/desktop-update-v148/notarize-distribution-dmg-20261201.sh` 接续。正式归集须有 Apple Accepted、原归档摘要匹配、DMG 票据及挂载后的 App Gatekeeper 校验。


12-01 17:42（北京时间）完成正式 DMG。534,487,852 字节的签名归档已完整上传，Apple 对 `4eaf174c-a91b-404f-ab17-f844c34ab66f` 返回 Accepted，回执归档 SHA-256 匹配且无问题项。DMG 票据装订与验证、Developer ID 签名、镜像校验和 Gatekeeper 均通过。实际只读挂载确认 Applications 链接与 OLUME App，内层 App Gatekeeper 通过。独立热修复 ZIP 的 App 票据也完成装订和验证。

最终安装包 `apps/desktop/release/artifacts/cn/0.0.53/darwin-arm64/olume-next-0.0.53-arm64.dmg` 为 534491096 字节，SHA-256 为 `baa5e917feb842b37735f71259e0b6c53f2ac081e49b4fd1372828f904a49a80`。同目录 `build-info.json` 记录源码提交、包大小和摘要。
