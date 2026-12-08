# 2026-12-08 正式上游 v0.1.166 至 v0.1.168 后续整合

开工及 18:03（北京时间）复查 GitHub Latest。正式版为 v0.1.166，提交 `2a2451a9c597d63e103ba15025ddc2d1e80a471f`，v0.1.168-beta 仍为预发行。复查时 main 为 `d828e2ee11ecbe816726537fdb6be681d2b6829e`。固定源树 Apache-2.0 LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`，NOTICE blob `8a0a725caa23a95d89f25fdd6475d847c12501f3`。 [正式版](https://github.com/makecindy/cindy/releases/tag/v0.1.166)

## 已整合

| 能力 | 上游来源与实际验证 |
| --- | --- |
| 桌面标签页轻微移动 | 直接引入 #16254 的 SortableJS 手势阈值设置。测试使用当前 OLUME 实际文件浏览标签，验证 5 px 仍可点选、12 px 拖动。 [源码](https://github.com/makecindy/cindy/commit/ad2a9b07b5fab33171c0b1bf31077c9e3e885f41) |
| Markdown 文档大纲 | 引入 #16233 的标题解析、大纲 UI、键盘与窄栏行为及原测试。接入当前通用文件预览、标签可见性和五语种；沿固定上游的前景浮层 Escape 处理，保留旧的编辑、搜索和文件权限。 [源码](https://github.com/makecindy/cindy/commit/7ad2e204d3013bec3cb8301ec17536ab6b3f33e7) |
| Antigravity 插件源码 | 官方 0.7.2 固定源码及许可证已进入桌面仓。以实际 Forge 导出、安装包检查和语法检查验证。前批提交包含可打包源，宿主和模型入口见下方。市场条目尚未发布。 [引入记录](../../../plugins/olume-antigravity/README.zh-CN.md) |
| 云托管语音正常关闭 | 参照上游 #16068 的原策略补正常关闭握手与 1 秒兜底。合成环回验证供应商收到 1000、异常断线继续立即终止。云 Node 22 类型及 1,537 项测试通过，106 项按环境跳过。 [云端验收](https://github.com/horacejett/olume-next/blob/51be0acad59b06f62d76a62315efcd09e29f9e12/docs/upstream-parity/speech-close-v166.md) |

桌面 Node 22 typecheck 通过。标签手势、文件工作区及官方插件打包合计 9 组 91 项通过，包括大纲在宽窗停靠、窄窗浮层、编辑时更新、前景覆盖层和隐藏页释放 Escape。桌面仍以已单独发行的 0.0.62 为现行下载包，云候选尚未部署。

## 第二批接线

- 插件工具调用沿用 #14632 和 #16308 的原参数预处理。JSON 对象、桥接后的 JSON 字符串和 JSON null 由真实 MCP SDK 验证，坏 JSON 与标量仍失败，公开参数 schema 保持可选对象。cindy-tools 类型和 95 项通过。 [上游 #16308](https://github.com/makecindy/cindy/commit/2c8786320b775956d3e9c874b48ef928dcf80e31)
- 设备互联回包引入 #16185 的队列重试降噪。不更改授权复核或实际重传节奏，28 项弱网回归通过。 [上游 #16185](https://github.com/makecindy/cindy/commit/a202e490ac9f8a1efc35ea52e2d50751f3d5bbd2)
- 云公开插件市场补齐 #16230 的用途分类。分类由已审核版本的上架操作设置，公开列表和详情读取获准版本。旧云能在同一份数据用原格式写入，再升级可继续读分类，合成冷备恢复通过。云整仓类型、市场与宿主 285 项、现有管理入口 21 项通过。尚未切换生产。 [云验证](https://github.com/horacejett/olume-next/blob/2015fbe503f4938cee986e08a072f60374643518/docs/upstream-parity/plugin-market-category-v166.md)
- ACP 插件引擎注册接本机可信插件窗口。检测结果固定到安装回执及当前账号，退装清除，换包重新发布。用固定 0.7.2 插件实际检测了 Google 签名的 agy 1.5.26。该批接线供下方设置与任务入口复用。
- TapDB 禁用和品牌占位符 37 项回归通过。

## 合并后复验

- 云分支 `2692b12fde` 的 Node 22 全仓类型、1,539 项测试及独立发行包回环验收通过，107 项按环境跳过。发行检查包含鉴权、备份、市场审核与旧合同。生产尚未切换。
- H5 已验证 #16224 的现场对应工况。上游补丁作用于 iOS 原生控件，当前 H5 使用网页文本框。在 0.1.31 精确构建以 WebKit 验证清空长草稿、取消确认后触摸重选、中文多行写入原会话、刷新回执及第二账号隔离。H5 43 项与 typecheck 通过，实体键盘仍待复验。 [移动分支验收](https://github.com/horacejett/olume-mobile/blob/5d8d3dc7dca8f6b592353eafd54abeb2be1d57f6/docs/MOBILE-PARITY.md#移动网页清空草稿后重新输入)
- OLUME 设置的模型供应商页已接 Antigravity 的插件检测、当前账号查询及 Google 登录发起/取消，授权插件可打开该页。桌面主进程校验工作区和账号代次，在授权插件的实际 worker 中运行。六组 73 项整合回归通过。真实 Google 登录、模型执行和发布入口仍需完整验收。

## Antigravity 桌面正常任务

官方 0.7.2 插件、v0.1.166 ACP 引擎和原协议测试已引入。普通本机任务由模型菜单选 Antigravity，进入已有的任务创建和发送入口。批准插件注册表启动进程，SQLite 保存原生会话 ID，重开时使用同一 ID，撤权后屏蔽迟到事件。设置页负责 Google 登录和验证，完成前保留草稿。任务列表使用插件标志与名称。原建立、并发恢复、取消清理和 Pi 安装代次均有回归。 [上游 ACP 源码](https://github.com/makecindy/cindy/tree/2a2451a9c597d63e103ba15025ddc2d1e80a471f/packages/maker-core/src/agents/acp) · [官方插件源码](https://github.com/makecindy/cindy-official-plugins/tree/e76f58226bba0788130650f0e7ce9ba4a6ab25e8/cindy-antigravity-acp)

桌面 Node 22 类型、Maker 与插件协议构建均通过。主线桌面 691 项、ACP 和 Maker 418 项通过。夹具经真实桌面 IPC 处理入口、实际 SQLite 和合成 ACP 对端，通过精确路由、首条消息、停止、重启接续、账号切换与撤权。Google 签名的 agy 1.5.26 已用官方插件检测并实际完成 ACP 握手。个人 Google 授权和模型输出仍待联验。

当前使用操作系统账户的 Google CLI 登录状态。同一操作系统账户内尚无按 OLUME 用户隔离的 Google 账户池。安装仍需可信交付及显式许可。企业 BYOK、远程桌面、协同、计划、额外工作目录和工作树入口各有上游前置，需独立接通。现行下载仍是桌面 0.0.62。

## v0.1.168 后续整合

19:31 和 20:37（北京时间）复查 GitHub Latest。v0.1.168 已正式发布，固定提交 `35c25725cd55cc97eb46844f8ae26a22215d5b8b`，与 v0.1.166 之间为 108 个提交，LICENSE 与 NOTICE blob 未变化。保留 v0.1.166 的已验收能力，并继续逐项核验最新增量。 [正式发布](https://github.com/makecindy/cindy/releases/tag/v0.1.168) · [完整源码增量](https://github.com/makecindy/cindy/compare/v0.1.166...v0.1.168)

- 自建中继直接引入 #16421 的四位核对码和公开地址补丁，已推 `749db8ee95`。云 typecheck、45 项中继测试及原客户端配对和自动重连通过。当前生产仍沿用独立部署指针。 [中继源码与复验](https://github.com/horacejett/olume-next/blob/749db8ee95c7098787652174fbf0a6e8cb62b98a/docs/upstream-parity/relay-v168.md)
- 桌面群聊忙时领取任务按 #16405 采用查询路径中的群 ID。原版本在队列条目省略群 ID 时可复现主群与话题双向阻塞。回植原行为和两项上游回归后，群服务两组 376 项和桌面类型均通过。独立 Node Host 的同批实现仍按该专项接入。 [上游修复](https://github.com/makecindy/cindy/pull/16405)
- 富回答复用 #16408 与发送、预览、折叠的必要前置。普通任务中显式点击才送入原队列，切换账号或目录选择取消后不发送，子任务结果与只读消息禁用发送。30 个实际 Chromium 页面场景以及桌面、共享单测均通过。远程插件工具调用及 H5 渲染仍按各自接线。 [上游长选项](https://github.com/makecindy/cindy/pull/16408)
- 本机 Antigravity 接入 #16350 的工具预算、真实 MCP HTTP 投影和按任务回执，走已有界面提问与同轮回答。只有主进程核验为当前任务实例、当前安装回执与可信官方插件后才授予对应工具权限。在压力目录可发现异步提问，回环调用返回问题回执，旧实例、撤权和其他插件被拦截。两组问答生命周期 35 项和桌面 70 项通过，另有 216 项运行、富回答及安装回归通过。跨轮问题管理依赖后续上游会话生命周期。 [上游补丁](https://github.com/makecindy/cindy/pull/16350)
- 官方包完成回环下载摘要、用户授权、临时目录落位、实际插件注册及账号更换后的撤权验证。正式市场需要官方发布者目录与包级兼容审查。也记录了可走签名桌面固定资源的引入条件。真实 Google CLI 已复验 ACP 握手和退出清理，实际登录与出字仍待可信安装交付。 [安装与市场证据](../../upstream-parity/antigravity-market-delivery-2026-12-08.md)
- 桌面提问记录复用 #16391 的答案识别。纯文本输入中的 JSON 数组保留原样，多选和旧记录保留分项显示，51 项对应桌面测试通过。 [上游答案修复](https://github.com/makecindy/cindy/pull/16391)
- H5 的提问草稿确认键、文件搜索与协同仍有桌面合同前置。物理 iPhone 键盘仍待复验。H5 0.1.31 的既有公网页保持运行。 [移动合同与接续](https://github.com/horacejett/olume-next/blob/749db8ee95c7098787652174fbf0a6e8cb62b98a/docs/upstream-parity/relay-v168.md#其他云与移动合同)

桌面整合源码的 `pnpm build:bundles` 已通过 29 个 Forge 目标，包含主进程、预加载和渲染端。此记录对应 `85069d9c44` 的源码内容。安装包签名、公证和线上切换在各自发布记录中验收。
