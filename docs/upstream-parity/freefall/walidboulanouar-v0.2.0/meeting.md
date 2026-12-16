# 言出法随 · 腾讯会议窗口识别

2026-12-16 核对 [Freefall v0.2.0](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872)，提交 `e92774592e0f7502c630040acdf3fe2df6da1872`，MIT，Copyright (c) 2026 Freefall contributors。许可随插件保留在 `plugins/olume-voice-pilot/vendor/freefall/LICENSE`。沿用 [0.1.3 实机记录](real-model.md) 和 [视觉规划映射](vision.md)。下文插件路径均相对于 `plugins/olume-voice-pilot/`。

## 复现与归因

在 Mac 上先观察到腾讯会议进程没有可见窗口。打开主窗后，Core Graphics 在同一进程的第 0 层先列出小窗 `(403,242,66,20)`，后列出主窗 `(396,239,720,480)`。辅助功能（AX）报告的焦点窗口与主窗吻合。坐标依次为左、上、宽、高，单位为点。

0.1.3 的 `native/LiveScreen.swift` 中，`PilotWindows.selected` 只有在相邻两层与 AX 标准窗口、关闭、最小化、缩放三个按钮的联合边界都匹配时才跳过首层。腾讯会议现场复现了误选小窗。这个额外条件来自插件对《城市手册》的适配。上游按应用进程采集，不要求读取三个标题栏按钮。

错误文字来自 `native/FreefallWindow.swift` 的 `FreefallFailure.unavailable`。无窗时，初始化无法取得窗口编号。误选后，`native/FreefallControl.swift` 用小窗边界核对 AX 焦点窗口，前台会判定目标已变化，后台若找不到唯一对应窗口就会报“无法核验这个控件”。这两种失败都可发生在首次提交图片前。截图中的同一条提示不能单独证明当时走了哪条分支，也不能据此认定模型、麦克风或 Freefall 原版发生故障。

## 源码映射与修复范围

| 状态 | 上游行为与源码 | 插件入口、差异及验证依据 |
| --- | --- | --- |
| direct-port | `app/Sources/FreefallCore/CapturePlan.swift` 的 `CaptureSource.capturable` 检查指定进程有可见的第 0 层窗口。 | `vendor/freefall/swift/Sources/FreefallCore/CapturePlan.swift` 和 `Tests/FreefallCoreTests/CapturePlanTests.swift` 保留上游判定与测试。该函数只判断可采集性，不能替用户选定唯一窗口。 |
| adapted-port | `app/Sources/FreefallClient/Capture.swift` 的 `ScreenCapturer.capturableApp` 检查同进程全部候选。`AX.swift` 提供应用和焦点信息。 | 在 `native/LiveScreen.swift` 共用的 `PilotWindows.selected` 复用上游可采集性判定，按同进程 AX 焦点窗口唯一匹配，去掉三按钮依赖。覆盖 OLUME 视觉入口 `FreefallWindow` 和 Live 入口 `LiveScreen.Window`。用 `tests/FreefallTests.swift` 对照腾讯会议与《城市手册》两组几何、无窗、歧义、跨进程和遮挡。 |
| intentional-divergence | 原版私密模式可同时包含所选应用的多扇窗口，`CaptureSource.cropRegion` 按多个窗口求包围框。 | 用户授权范围仍为单窗。`FreefallWindow.bounds/capture/hitsWindow` 继续校验进程实例、窗口编号、位置和遮挡。目标失效时停止，不跟随其他窗口，不退回整屏。保持原有风险确认与权限。若回退 0.1.3，腾讯会议误选问题会再次出现。 |
| adapted-port | `FreefallClient/Capture.swift` 的 `CaptureOptions.targetWait` 和启动等待循环，`Executor.swift` 的 NSWorkspace 打开应用 | `PilotSession.selectWindow` 只在从菜单主动选中且激活后无窗时尝试在原路径重开应用，等候至多 5 秒并核对原进程，失败时提示打开目标窗口。未通过模型启动任意应用。 |
| adapted-port | `FreefallClient/ClientSession.swift` 分开处理编号操作和坐标操作，`AX.swift` 命中测试，`Executor.execute` 与 `executeElement` | 实测腾讯会议首页的 AX 可操作控件表为空，命中为没有窗口属性的 AXGroup。`FreefallControl.swift` 不再把应用容器当作按钮。`FreefallDriver.resolve` 在点击前核对 CG 窗口编号和遮挡，无法识别用途的点击只提交坐标并要求确认。元素编号、键入、拖动仍需验证控件。保持原生确认单次消费、最新帧复核、拒绝敏感输入和不跨窗口的限制。`tests/FreefallTests.swift` 检查未知坐标、遮挡和输入风险。 |
| adapted-port | `brain/loop.py:Brain._small_change`、`FreefallClient/ClientSession.swift`、`FreefallCore/Safety.swift:FrameHistory` | `FreefallSequence` 按同一窗口、控件、焦点和尺寸稳定且变化范围小于 2% 区分局部变化，直接调用原版 FrameHistory，以 48 像素半径检查点击。时间宽限缩到零，128 帧外丢失依据时拒绝。键入、拖动保持保守。仅局部变化时允许 Esc 关闭面板。受影响且尚未派发的动作由 `VisionSession` 将 stale_target 回传给 Brain 重新规划。确认中的动作过期时终止。测试见 `tests/FreefallTests.swift` 和上游 `SafetyTests.swift`。 |
| adapted-port | `FreefallClient/Executor.swift:clickStack`、`AXNode.systemWide.element(at:)`、`FreefallCore/CapturePlan.swift:offTarget` | 原版将所有非零透明度的 Dock 窗口视为遮挡，主线 4367cb87f6538fa871664f6d35cdc65d4464c33f 同样如此。本机系统报告了一层与主屏完全同尺寸的 Dock 窗口。插件用 Executor.windowStack 注入单窗判定，保留原版 offTarget 检查。只有窗口名、系统层级、主屏边界和系统 Dock 路径身份均符合并且 AX 全局命中所选进程时才略过这一层。每次实际派发再次检查。系统命中不明、真实 Dock 和其他遮挡都拒绝。`FreefallTests.windowBoundaries` 有正反例。 |
| adapted-port | `FreefallClient/UI/Overlay.swift:OverlayPanel` 第 22、32 行使用非激活浮窗，只在控件需要时取得键盘焦点，不能成为主窗口。 | `native/PilotWindow.swift` 复用这两项策略。继续允许用户编辑命令。保留单次原生确认、拒绝重复按键与窗口失焦中止。`tests/WindowPreview.swift` 覆盖五个状态。 |
| direct-port | `Brain._turn/_dispatch/_verify_done`、`FrameGate`、`Mapping`、`Executor.execute` | 保持上游分发源码不变，用户从插件的语音入口进入 `PilotSession → VisionSession → brain/pilot.py`，由 OLUME 模型返回计划，经上述路径执行动作。未新增腾讯会议专用指令或应用白名单。 |

## 原版发行包与插件入口

上游 `AppState.swift` 和 `app/Sources/freefall-client/Connect.swift` 通过 `ClientSession` 连接 Python 规划服务。原版应用自带服务，CLI 需连接已启动的服务。直接启动原版不会继承 OLUME 当前账户的视觉模型。原版 [macOS 发行包](https://github.com/walidboulanouar/freefall/releases/tag/v0.2.0) 为 151,004,886 字节，超过现有 Node 插件 128 MiB 压缩包上限，且发行说明标注未用 Apple Developer ID 签名。详见[发行条件](decisions.md)。因此继续复用已随插件分发的上游 Swift 库与 Python 规划代码，保留 OLUME 模型桥和原有中文收听入口。

## 0.1.4 验证

- 原仓库固定提交编译 arm64 FreefallApp 和 freefall-client，未启动原版 GUI。运行原版 pytest 的 commands、frame_wait_budget、safety_decider_fallback、safety_tasks_capture 共 130 项，另运行 draw、brain、elements 指定 5 项，均通过。原版 `pytest -q -p no:cacheprovider tests/test_gate*.py tests/test_planner_repeats.py tests/test_stale_voice.py` 443 项通过。这些是离线回归，不用作模型验收。原版 Swift 独立编译的 6 个测试组通过 31 项。
- 插件目录执行 `node scripts/package.mjs --verify` 和 `sh scripts/check.sh`，上游源码和许可核验、双架构运行库隔离、Swift 本机回归、上游 Swift 114 + 45 项、工作进程 15 项通过。上游存在编译警告。两次 `tsc --noEmit` 通过，`node --test tests/ui.mjs tests/worker.cjs` 43 项通过（包含前述 15 项）。核对 0.1.4 源码归档的全部 191 个文件，脱离工作区重跑检查并打包通过。
- 腾讯会议本机只读复验。修正后选择 720×480 主窗口，单窗截图 1280×853。对预定会议旁的下拉箭头，程序返回单次确认，测试销毁票据未执行。该检查只证明路径能到达确认，并非模型操作证明。

第一轮公证后继续检查空闲窗口，发现腾讯会议首页底部的轮播文案约每 4 秒变化一次，实际变化区域为 [455,746,320,37] 等。第一轮候选包未发布。接入上游 FrameHistory 后连续观察 26 帧，仅首次要求全局重看。另取一帧后等待约 9 秒，底部动画区域内的过期点击在派发前被拒绝，远离动画的下拉箭头仍能进入确认。该测试没有发出鼠标事件。窗口或布局变化仍会取消之前的计划。缺少坐标的修改性指令（例如输入和回车）在持续变化的界面可能反复要求新图。保留该限制，避免把控件变化当作无关动画。

## 实机过程与限制

- 助手初次打开会在本机观察非 OLUME 的前台应用。先在浮窗选对应用再说话。实测两次短暂显示了与测试无关的前台应用，未下发语音指令，未发现对应模型请求。第一轮选择腾讯会议后因电脑低电量休眠，助手停止，未生成模型请求。在前台模式下，其他窗口抢焦点也会停止共享。
- 北京时间 23:37，第二轮候选包在已安装的国内版 OLUME Next 0.0.63 里通过“用示例开始语音”进入后台模式，然后在助手中选择腾讯会议。普通话口令经系统外放和麦克风交给插件识别。用户已确认允许将未遮挡的无敏感内容首页交给已配置的模型。Pi · chatgpt/gpt-6.1-terra 的第一次带图请求给出 click 321 494。核对箭头位置后只在助手中确认。第二次带图请求报告未看到展开，实窗也没有见到菜单，后台模式不计通过。没有打开或加入会议。
- 在同一位置排查前台路径。旧的遮挡判断把全屏大小的 Dock 当成目标前的窗口，系统全局命中却返回腾讯会议。新代码对照测试从拒绝变为进入确认。第二轮候选包也未发布，临时验收版从客户端卸载。

### 第三轮实机对照（北京时间 12 月 16 日至 17 日）

- 候选包通过安装、重载和宿主快照验证，临时安装包与正式候选包 68 项仅清单有差异。经客户端选择前台、Pi · chatgpt/gpt-6.1-terra。系统普通话外放经真实麦克风和本机识别，未向目标应用手工派发鼠标或键盘事件。真实收听也曾把环境声当成了额外指令，模型返回了澄清问题。
- 23:54 识别箭头位置 322,494，模型随后未在单窗图中看到菜单。00:03 测试输入框左侧加号时，落点接近轮播文案，重复重看，主动暂停，未点击。00:04 语音请求退出键，模型给出 press escape，原弹层仍在。00:06:12 确认插件点空白处后，201×86 的浮窗消失。00:06:43 和 00:09:37 两次口令分别定位到 322,493 和 322,494，原生按钮确认后，在箭头下方都出现了一个 201×86 窗口，均只观察到约 0.13 秒。因而点击有响应，不能认定菜单稳定展开。未点菜单项。00:07 口令悬停产生 move 322 493。期间前台切换可触发暂停。
- 城市手册长句分段后先输入“长江轮渡”，实际为 0 条，第一次核验中止。保持零匹配状态，再用语音要求换词找到轮渡及地标。00:02:59 至 00:03:17，3 次规划与 1 次结果核验各附一张图，模型给出 press cmd+a、type "轮渡"，随后按新图对 #2 输入“轮渡”。现场确认 1 条结果，助手回答武汉、汉口江滩，step_done 为 0.999。不能把分段后补充指令算成一次长句完整执行。

### 第四轮候选包

对照上游后，复用 `OverlayPanel.becomesKeyOnlyIfNeeded` 和 `canBecomeMain`，保持原有可编辑面板与系统默认的鼠标事件路径。此项调整没有延迟、补点或针对腾讯会议的特定坐标。单凭第三轮日志无法认定菜单收起是由焦点引起。回退这两项将恢复此前的 AppKit 焦点行为。

从插件目录运行 `node scripts/package.mjs --verify`、`sh scripts/check.sh`、`node --test tests/ui.mjs tests/worker.cjs`。原版 Swift 114 + 45 项和插件 JS 43 项均通过，工作进程 15 项已计入 43 项。五种浮窗预览都检查了键盘和主窗口属性。安装用例传递依赖使用 Array.findLast，初次指定 ES2022 的类型库不含该接口，按项目 ESNext 目标重新执行 `tsc --noEmit --checkJs --allowJs` 和 `tsc --noEmit --strict` 均通过。重新导出插件源码归档，对照工作目录逐项比对 191 个文件，均一致。

- 源码归档解压到独立目录后重新跑 `sh scripts/check.sh` 和 `node scripts/package.mjs`，通过。正式候选包用 `node scripts/package.mjs --release` 构建，签名并通过公证。安装与重载测试 `vitest run -c vitest.config.ts` 1 项通过，`node tests/released.mjs` 验证 0.0.63、0.0.64 两个宿主快照。临时验收包仅替换插件清单的名称和 ID，安装后的 68 项逐字节一致，三项 Gatekeeper、签名与公证票据、规划器两种架构 ping 均通过。
- 12 月 17 日 00:14:51 真实模型收到语音转写和一张腾讯会议主窗图片，给出 click 322 494。00:15:11 原生确认后，浮窗出现约 0.14 秒又消失。第二次规划声称已点击，校验 step_done 0.15，原版规划循环重新检查，模型答复无法确认生效，没有盲目连点。不能将瞬时弹窗归因于浮窗焦点策略，保留原版策略以避免无须编辑的操作取得键盘焦点。独立悬浮菜单不在单窗截图内，持续展开与内部选项操作未通过。
- 同次收听，口令“帮我打开全部会议列表”。00:15:51 模型带图回执指定 click 1133 310。只点击助手确认按钮。00:16:03.998 腾讯会议打开新的 600×667 独立窗口，系统窗口标题为“全部会议”。单窗守卫暂停共享，不追随历史记录，当前任务没有第二次带图请求。00:16:23 人工关闭该测试窗口，已回到“暂无会议”的首页。没有点选记录、入会、开会、邀请、预定、共享屏幕或修改设置。打开算作插件执行，关闭属于清理，不能算成语音跨窗口操作。
- 00:16:43 起在《城市手册》初始 12 座城市的画面，外放一次“先搜长江轮渡搜不到就换词查出城市和地标”。系统定稿拆段。第一段 4 次规划、1 次核验，输入长江轮渡、全选、换词、按新帧再次定位 #2，最终仅剩 1 条，搜索框为“轮渡”，界面显示武汉和汉口江滩，step_done 为 1。自动排队的后半段没有修改画面，2 次规划、2 次检查，step_done 从 0.3 到 1，最终回答与原文一致。整个查询未点击确认或代为操作。语音“停止”后客户端显示已停止，助手退出。关闭测试文稿并卸载验收包。
- 使用限制。测试使用系统 Tingting 外放经麦克风输入，未验证使用者本人发音、嘈杂环境、独立 Intel Mac 或其他平台实机。仅限 macOS 版本，Windows、Linux 没有原生助手。不可据此宣称整个 Freefall 已等价移植，尤其是跨窗口、第三方自绘界面、无确认坐标及后台输入。面板不能同时确认系统隐私授权。未实测任何真实高风险提交。

## 正式发布与安装

北京时间 2026-12-17 00:18，国内市场已上架 `olume-voice-pilot` 0.1.4，release ID `780dbbde-6b39-46d1-9402-7b0948d2469c`，20,842,647 字节，SHA-256 `a526181fa8f543dae101f411de97b9b7483b26faf695c17c3a54e2f6efc1bc73`。按“言出法随”“哔哔代驾”和插件 ID 均可查到。回下载与签名候选包完全一致。0.1.3 仍可按历史 ID 下载且摘要未变。

通过当前国内版 OLUME Next 0.0.63 的市场更新按钮安装。管理页显示 v0.1.4 已启用。安装目录 68 个发行文件与市场包逐字节一致，额外项仅为本机信任记录。三个应用的 codesign、stapler、spctl 均通过。Apple 芯片和 Intel 两种架构的 PilotBrain 分别返回 Freefall 0.2.0。本地验收版安装目录已移除。未修改或发布客户端。

### 市场版连续语音复测

12 月 17 日 00:19:55 至 00:21（北京时间），从正式插件入口选 Pi · openai · chatgpt/gpt-6.1-terra，前台操作，点击一次“用示例开始语音”。Tingting 外放，真实麦克风，本机中文识别。仅查看文稿与助手状态，没有在文稿中代填、代点、替换或清空内容。

1. 初始为 12 座城市。“帮我搜索外滩”发起两次图文规划和一次核验。模型给出 `type #2 "外滩"`。实际界面及助手均显示上海外滩，1 条，step_done 为 1。
2. 保持收听，直接说“换成搜索轮渡”。模型先给出 `press cmd+a` 和输入轮渡。实窗一度出现“外滩轮渡”，显示 0 条。后续模型给出 `click 970 219`、按新图定位 `type #2 "轮渡"` 等指令。规划输出不等同于全部派发。现场确认搜索框变为“轮渡”，1 条，武汉、汉口江滩。助手显示“已搜索轮渡，找到武汉汉口江滩。”本句 4 次规划、1 次核验均带图，step_done 为 1。两次查询均未要求手动确认。
3. 说“停止”后客户端显示已停止。随后关闭示例，留在正式插件面板，前台操作与模型选择仍在。离开面板后模型选择可能重置。没有启动 Gemini Live。
