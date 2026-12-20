# 桌面 0.0.65 与正式上游 v0.1.192 的差异

核对日期为 2026-12-20。安装包取自 `codex/desktop-upstream-065` 的 `756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b`，沿用工作台主线 `a71ee1df0a`。上次已发行桌面 0.0.64 为 `9d35f070a2`。本次没有切换在用更新源、旧站账户和路由，也没有复制上游业务云。

[正式版发布页](https://github.com/makecindy/cindy/releases/tag/v0.1.192) · [上游源码](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) · [许可](https://github.com/makecindy/cindy/blob/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/LICENSE)

## 桌面安装包交付记录

国内版 macOS Apple 芯片，应用版本 0.0.65，应用标识 `com.olume.next.cn`。交付文件位于本机「下载」目录，未切换自动更新渠道。

| 项目 | 核验结果 |
| --- | --- |
| 文件 | `olume-next-0.0.65-arm64.dmg`，536,045,772 字节 |
| Apple 公证 | `Accepted`，提交号 `fb216ea0-ffff-4c35-9baa-46dd3695e239` |
| 提交 Apple 时的 SHA-256 | `53b0389c00e59906c2266c093ff73ed0ce1088cfa6a594ef0293774fb03f353a` |
| 装订票据后交付文件的 SHA-256 | `7890d4358973283753a5ede54dc2e7d0c831536b8fa3a072bbf691748f7d2c91` |

首次经代理上传未完成。随后对同一签名镜像单独放行 Apple 上传域名，提交后已核对 Wi-Fi 原代理例外列表恢复。核验 Apple 回执的提交号和装订前摘要，再装订并验证 DMG。镜像通过 Gatekeeper 和磁盘校验，只读挂载后核对应用版本、签名 CDHash、执行评估及 Applications 目标。下载目录副本与成品逐字节一致，并重新通过签名、票据和 Gatekeeper 检查。此票据对应 DMG。

应用内钉钉 SDK 自动重连在签名包主进程脚本中已关闭，由 OLUME 按连接重建实例。用本地 WebSocket 模拟慢握手和断线恢复通过。未在真实钉钉中模拟用户网络切换。

## 如何看待进度

本轮查到的正式版为 v0.1.192。相对上轮 v0.1.184，合计 727 个提交，净变更 4,051 个路径，分布于 39 个目录分组。桌面 2,241、移动 790、独立 Host 372。由于历史结构差异、独立的移动仓和自有云，按文件名或大小统计会高估或低估功能进度。当前没有实现全功能等价。已直接复用能接入的公开实现及测试，对 OLUME 的产品名、路由、数据库编号、账户和兼容行为做适配。

- [模块差异](modules.tsv)、[本轮 727 条提交](commits-184-192.tsv.gz)、[本轮 4,051 个路径](delta-184-192.tsv.gz) 使用 v184 和 v192 两端及桌面 a71ee1df0a、756e9dc19a，比对 Git 文件模式和对象号。未对改名做猜测。相同只代表文件匹配。本版缺少同路径也可能有旧版实现，需沿调用入口复核。
- [稳定版清单](stable-refs.tsv)、[版本统计](versions.tsv)、[汇总](summary.json)、[路径表](paths.tsv.gz)、[历史补丁](patches.tsv.gz) 用 scripts/audit-upstream-patches.mjs 生成，按既有 v115 起点、历史基线 fd4657b00c、已发版 9d35f070a2 和本版 756e9dc19a 复核。共 35 个正式版检查点，19,420 个可达提交，第一父链 7,477 个。[最近一版增量](recent.tsv) 只覆盖 v190 到 v192 的 226 条。不要把两个区间相加。
- 自有云、H5 和业务插件各自独立验证及发布。桌面仓的移动或插件快照不代表线上状态。Apache-2.0 来源和许可保留，品牌检查区分内部互操作标识、历史记录和用户可见输出。TapDB 禁用。

## 按入口复核

| 模块 | 本包接入与证据 | 仍需处理 |
| --- | --- | --- |
| 文件及编辑 | 本地、SSH 与设备文件服务检查写入目标，避免覆盖已改向的路径。后台编辑器不再抢保存，Markdown 表格可检索。共享任务预览按 #19540 在每次取件时重新检查权限。文件组合回归 395 项，远端协议 3→6 用实际守护进程配合模拟传输。 | 老端不提供路径证明时无法执行同等校验。没有真实 SSH 主机验收。 |
| 会话及插件卡片 | #16820 按体积加载，#21516 快照刷新，#20282 抑制多窗口卡片高度循环。修复拖拽预览生命周期和引用链接。错误提示出现时抑制完成提示。 | 错误显示修复不含完整上游重试协调器。浏览器预览没有覆盖会话主体与文件预览，卡片使用替身。 |
| 浏览器与电脑操作 | 运行库、滚动 MCP、桌面调用及打包依赖统一。#21708 在 macOS 拒绝向自身窗口发送危险后台手势，不自动改为前台。5 项先失败，修复后模块 208 项通过。 | 未在真实电脑对应用自身注入手势。独立 Host 的 RPC 和新浏览器扩展另验。 |
| 模型与恢复 | 参数刷新、Pi、Luna、Ollama、Antigravity 预算、自定义档位、本机切换回声、千问 3.8 已保存推理设置与 MiniMax 分组。#21440、#21441 和 #20076 保护交接摘要与 Codex 请求编码。真实 Pi 进程使用回环网关与临时文件。 | 模型组、账号池、套餐余量和独立 Host 导入链待接。没有使用真实付费模型。 |
| IM | 飞书合并转发、引用附件与半开恢复，Telegram 个人通道媒体回退，Telegram 和 Slack 分块流程按服务端声明协商。IM 953 项，协议 182 项。钉钉本地回环恢复正常。 | 未实连企业 IM。飞书和 Discord 的官方附件通道、话题回执账本与跨平台审批仍缺成组验收。 |
| BOT 与移动 | [私聊原图、主力接管及回环](dm-images-companion.md)。新增的 7 项双设备用例由专门脚本连接本地云源码执行。 | 只有新云合同支持安装代次核验，旧云有竞态。移动独立发行，未用真实手机读写私人会话。 |
| 数据库 | [备份、恢复、后台预览与迁移](../v192-database-2026-12-20.md)。原迁移 0000–0131 保留，新增 0132、0133。 | 升级前保留旧版完整备份。禁止旧程序直接打开升级后的库。新增字段不等于完整收件箱。未验证真实用户库、应用内 Beta 回退或 Windows。 |
| 协同与消息 | 复用 Orca 工作流及队列。#21743、#21873 收件箱核心及测试放在 codex/peer-inbox-v192，未打入本包。 | 跨用户收件箱尚需权限、入队与回执、IPC、侧栏入口和双账号真实验证。独立 Host、完整团队远控和多屏待接。 |
| 语音与其他平台 | 保留 OLUME 既有语音和 H5 接口。 | 端云混合语音、原生移动端、手表、Harmony 和 Windows/macOS 远控差异分别复核。未开放供应商或新计费。 |

## 验证口径

在 Node 22.22.3、pnpm 10.33.2 的隔离工作树中执行。桌面整合后 typecheck、受影响共享包检查通过。常规桌面 Vitest 89 文件通过 4,942 项，7 项按设计跳过，随后在双设备回环单独通过。58 项打包、迁移冻结工具、品牌配置和端点脚本回归通过。项目知识包使用自身的 Node 测试命令，15 项通过。浏览器运行库 330 项。其他独立包包括远程文件 52 通过 2 跳过，Anthropic 转换桥 125 通过 9 跳过。并行专项和整合用例存在重叠，不相加。

首轮 Chromium 组件检查覆盖变更当时匹配的 534 个明暗主题用例。另跑模型 6 项、品牌 10 项，未覆盖全部最终改动。完整应用、H5、第三方平台和上线状态分别记录。后续复验使用 desktop-tests.txt 列出的路径，从仓库根执行。

```sh
pnpm --filter desktop typecheck
pnpm --filter desktop exec vitest run --maxWorkers=3 --minWorkers=1 $(cat docs/upstream-parity/2026-12-20-v192/desktop-tests.txt)
node --experimental-transform-types scripts/companion-loopback-smoke.mjs ../OLume-cloud --install-retirement
node --import tsx scripts/dingtalk-reconnect-smoke.mjs
node scripts/brand-terminology-guard.mjs
```

## 封包时桌面与独立项目的边界

桌面从上轮工作树继续，合入 17 个签署 DCO 的提交。内部试包 `c4460f6dad` 未提交公证。核查 #19540 时，首次读取后撤权仍能从缓存读取共享文件。补入 7 个失败用例，在 `756e9dc19a` 验证重复读取 HTML、脚本和样式全部重新鉴权，普通设备仍能命中缓存。相关预览 342 项通过。

- 在 macOS 上构建国内 arm64，校验 Developer ID 签名、权限声明及包内的 Playwright 1.64.0、Undici 8.14.1。签名成品用隔离目录真实启动，数据库版本 133，未读取用户资料。134 个 SQL 与源码一致。
- 检查包内 200 个脚本块，核对预览 Cookie、预览临时目录、浏览器归属和读取页面的标识。所查旧版标识、上游 API 域名及 TapDB 域名均未命中。兼容字段、许可文件和内部包名保留。此检查不能替代每个动态界面的实测。
- 没有更换客户端自动更新源，没有代用户安装、迁移工作库或切生产。升级前请备份旧版完整数据。回退应退出新版，再使用升级前的备份。

| 独立项目 | 已核对的提交与结果 | 尚缺 |
| --- | --- | --- |
| [移动 H5 0.1.37](https://github.com/horacejett/olume-mobile/blob/03090f697f5de90ebe83b9c1bb5cdcf230fdae24/docs/upstream-parity/2026-12-20-v192/mobile.md) | 790 项差异清单，用户与 BOT 原图、引用草稿及话题。类型检查、75 项 Node、2 项桌面源码对接、9 组 Chromium/WebKit 验证通过。 | 上游隔离测试 11 个文件失败或未加载。待发、历史、设备、共享任务及真实配对未完成，未部署。 |
| [云端 0.1.53](https://github.com/horacejett/olume-next/blob/d16c0638ee227410a7513439244eed4f33c7fdc8/docs/upstream-parity/cloud-v192.md) | 630 项服务测试、95 项中继测试和旧新兼容性复验。桌面双设备回环指向此版源码。 | 未部署，生产能力开关未变。会话查询、旧端接管竞态与真实跨端权限仍需联验。 |
| [三款官方插件](https://github.com/horacejett/olume-next/blob/e994733c0f2c28e575244aa42c94350f705fefff/plugins/.checks/v0.1.192.md) | 会议 0.2.1、外部知识库 0.2.19、连接器 0.3.2。独立测试分别通过 85、296、301 项。 | 未推送插件市场。共享宿主授权和真实供应商仍待验证。 |
| [跨用户收件箱](https://github.com/horacejett/olume-next/blob/b38799b079ee0f395d5f72ce3a66b5ddd1a4ec5d/docs/olume/peer-inbox-v192/README.md) | 167 项通过，含 4 项真实 HTTP 回环，覆盖离线交接、丢失回执和重复请求。身份和队列使用合成数据。 | 未进入桌面包，仍需访客策略、主进程入队、IPC、界面、正式服务和真实多用户验证。 |

## 封包后联验，未收入 0.0.65

[封包后联验](https://github.com/horacejett/olume-next/blob/4f5f12e52e5087272e7bc43e77310a95a8f60aa6/docs/upstream-parity/2026-12-20-v192/integration.md)记录独立分支 `codex/v192-desktop-integration` 截至 `4f5f12e52e` 的整合结果。本机 BOT 模型组、访客授权与入队、房间查询、飞书和 Discord 官方会话分块附件、Pi 特殊路径、语音核心及休眠诊断已有代码。桌面 8,083 项通过，7 项双设备用例另行运行，1 项仅限 Windows，另有共享库 1,830 项通过。

#20305 初次复测 7 项中 6 项失败。随后接入 #21032 主会话轮换和历史权限逻辑，房间查询 7 项全部通过。桌面与[云端房间查询](https://github.com/horacejett/olume-next/blob/c908ff569e19eaca7abbb55e61ad80d18751d9f8/docs/upstream-parity/cloud-v192-rooms.md)的本地 JSON 和 SQLite 双设备回环各通过 7 项，另有 4 项收件箱 HTTP 回环。均使用合成身份，不代表生产开通。独立 Host、订阅账号池、端云混合语音、多屏远控和真实跨用户收件箱仍需验收。原生手机包和 CAD 继续按维护者决定暂缓。

| 封包后的独立进展 | 已重验 | 发布条件 |
| --- | --- | --- |
| [云端兼容](https://github.com/horacejett/olume-next/blob/29033b6fd9463a671812dcc080756c422713c924/docs/upstream-parity/cloud-v192-desktop.md) | 0.0.64、0.0.65、房间查询开发版三组桌面源码，混合用例 68 项、云端 644 项通过。同一安装标识重新认领时，迟到请求不再沿用上次的停用条件。 | 正式协商保持关闭。开启后，旧端缺少安装记录的停用可能收到冲突，需要先验证用户升级引导、备份及回退。 |
| [插件宿主](https://github.com/horacejett/olume-next/blob/c189156899cb1d0904111d823501966429518651/docs/upstream-parity/v192-plugin-host-contract.md) | 独立 Electron 双窗口、本地授权与事件订阅、9 个历史插件包和 6 条升级路径。 | 仍缺远程宿主、插件表单、模型选择器和完整 IM 绑定。本次不更新市场。 |
| [设备与存储](https://github.com/horacejett/olume-next/blob/4f5f12e52e5087272e7bc43e77310a95a8f60aa6/docs/upstream-parity/v192-host-storage-2026-12-20.md) | 设备传输和运行文件同步后 1,175 项通过，隔离 Host 只读存储 23 项通过。仓库脚本 604 项通过，2 项平台相关跳过。 | 新传输还需原生驱动、签发和中继、两端协商。Host 未接管在用数据。 |
| [移动网页 0.1.38](https://github.com/horacejett/olume-mobile/blob/b3b77529923e9160aa10ba56223023a14e6c8019/docs/upstream-parity/2026-12-20-v192/mobile-sync.md) | 对照清单 226 项，其中 127 项两套生成源码与上游对象完全一致，99 项有适配。此前受阻的 11 个测试文件在两套生成工程中均已通过。独立上游源码复验 31 文件 901 项通过，单独统计。打包后浏览器检查 11 组通过。断回应答后刷新时桌面收到一次，历史只显示一条，待发送项已清理。 | WebKit 录音使用模拟音源，未实录，未更新 m.olume.cn。仍需真实配对和端到端验收。 |
