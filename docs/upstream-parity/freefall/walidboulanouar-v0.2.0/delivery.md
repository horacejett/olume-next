# 言出法随 0.1.0 独立插件交付记录

2026-12-16，分支 `codex/voice-pilot`，起点 `d30a435b391779a89a8dc5918407bca9f1ec3b4d`。**国内市场已上架，线上下载并隔离回装通过。用户亲自授权的全流程验收仍为部分完成。** [使用与维护](../../../../plugins/olume-voice-pilot/USAGE.md) · [立项依据](baseline.md) · [原始行为映射](mapping.md) · [调研验证](verification.md)

## 独立性决定

维护者明确要求功能、版本、界面、权限说明和原生助手都归插件。没有新客户端接口、专属导航、配置项、常驻服务、安装钩子或修改桌面安装载荷。原宿主输入仲裁实验已停用和归档，未并入任何一端。插件只消费已有主视图、`/wake`、同源消息和 `cindy.node.request`，不注册任务工具。未安装时不加载页面、助手或语音模块。卸载移除插件文件，不干预用户的系统权限和系统语言模型。

运行时代码及打包器均在 `plugins/olume-voice-pilot/`。打包只需 Mac 上的 Node、系统工具与 Xcode 的 Swift 编译器。兼容性测试使用的工作区源码、Vitest、JSZip、Playwright 均未打入 20 项文件的插件包。开发者可以单独取走插件目录构建、更新或下架，无需客户端重新编译。使用方无需另装 Node、Freefall 或 Python，也不需要 API Key。

## 上游与实现

[Freefall v0.2.0](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872) 固定于 `e92774592e0f7502c630040acdf3fe2df6da1872`，MIT。原始文件、片段和许可摘要见 [SOURCE.json](../../../../plugins/olume-voice-pilot/vendor/freefall/SOURCE.json)，发行包带 MIT 许可和 NOTICE。立项时跑过 116 项 FreefallCore 原测试，[详细边界](verification.md)另列。下表中的 Swift 路径相对上游 `app/Sources/`，本地路径相对插件目录。

| 行为 | 上游文件 | 本地文件和证据 | 状态 |
| --- | --- | --- | --- |
| 连按 Esc 及时间窗口 | FreefallCore/Safety.swift | vendor/freefall/Safety.swift 原文片段，native/PilotSession.swift，tests/Commands.swift | direct-port |
| 本地快捷指令、多步和预览 | src/freefall/instant.py、commands.py、FreefallApp/AppState.swift | native/PilotCommand.swift、PilotSessionPlan.swift，tests/Commands.swift、SessionTests.swift。中文优先，每次至多五步 | adapted-port |
| 前台目标、控件定位、滚动和菜单 | FreefallClient/AX.swift、Executor.swift、FreefallCore/ElementTable.swift | native/AxisController.swift、AxisPlan.swift，tests/AxisTests.swift。定位、重名、模态、焦点、选区、取消与拒绝路径用合成树。tests/AxisLive.swift 额外验证自建应用和示例文稿 | adapted-port |
| 短时圈示与多屏坐标 | FreefallClient/UI/DrawOverlay.swift、FreefallCore/DrawGeometry.swift | native/AxisPanel.swift，tests/AxisTests.swift 验证多屏变换 | adapted-port |
| 语音、授权和会话 | FreefallCore/BrainLaunch.swift、src/freefall/server/session.py、safety/gate.py | native/PilotSpeech.swift、PilotWindow.swift、PilotAccess.swift、PilotSession.swift，tests/Access.swift、SessionTests.swift、WindowPreview.swift | intentional-divergence |
| 进程与安装 | FreefallClient/BrainProcess.swift、app/Package.swift、scripts/build_dmg.sh | ghost.json、main.js、client.js、node/worker.cjs、node/service.cjs、native/main.swift、scripts/package.mjs，tests/worker.cjs、ui.mjs、install.test.ts、released.mjs | intentional-divergence |
| 持续屏幕理解、任意自然语言规划、全局事件、远程 MCP、多平台控制 | src/freefall/mcp、server、FreefallClient/Capture.swift | 这些路径均不提供。保留原有客户端功能，插件不读取或切换其配置 | intentional-divergence |
| 发行与公证 | scripts/build_dmg.sh | scripts/package.mjs 将助手及 example/Example.swift 练习文稿一同签名公证，随插件独立分发。tests/install.test.ts 保留并验证票据 | intentional-divergence |
| 首次授权、真实麦克风、设备身份与正式客户端完整联验 | FreefallApp/AppState.swift | 麦克风和系统身份验证需要用户亲自允许，系统提示列出的进程名以实际设备为准 | blocked |

同步核对 2026-12-16 08:20 UTC 的 [Cindy 正式版 v0.1.184](https://github.com/makecindy/cindy/releases/tag/v0.1.184) 为 `5703027da876b87484cb7f8fc37086b9fae8e332`，与[现有增量台账](../../2026-12-15-v184/README.md)一致。Apache-2.0 LICENSE、NOTICE 对象为 `d645695673349e3947e8e5ae42332d0ac3164cd7`、`8a0a725caa23a95d89f25fdd6475d847c12501f3`。main 为 `ca59729f6d4b4c3f4d115e1eb7bc20f334cfc430`，预发行 v0.1.182-beta 未纳入。未改动整体追平基线。

## 行为和限制

- 不提供后台无人操作。指引和代操作都由用户打开本机面板、选择目标、检查步骤。代操作在首次预览及目标改变后使用 [Mac 系统身份验证](https://developer.apple.com/documentation/localauthentication/lapolicy/deviceownerauthentication)，单步确认后核对前台进程、窗口和控件。助手不接收密码。禁用全局键鼠注入、任意命令、整框改写和剪贴板回退。AX 可写性、分页按钮及中英文菜单随应用而异。
- 只允许一个原生助手进程。工作进程退出时管道断开，助手取消。睡眠、切换用户、面板停止、双 Esc、120 秒空闲或 150 秒总时限也会终止。跨应用 Esc 仅在确认后的执行阶段尝试监听。没有持久化、自动恢复和自动重放。关闭或卸载即可回退。
- 只约束本插件，不能锁住其他软件。AX 最后一次状态读取与写入间存在竞争窗口，无法分辨相同长度、选区不变的内容改写。避免与其他工具同时操作。无法安全识别时停止，不放宽到坐标点击。
- macOS 14 起支持文字，26 起尝试 [SpeechAnalyzer 本机识别](https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition) 和普通话模型。已发宿主缺少旧 Speech 权限说明，没有使用 SFSpeechRecognizer。缺模型时需用户点安装，由 [AssetInventory](https://developer.apple.com/documentation/speech/assetinventory) 请求系统下载，安装后不自动开麦。系统下载或授权耗时过长时可回到文字入口。没有上传录音或截图的代码。

## 正式发行

2026-12-16 17:21（北京时间）已通过国内市场审核、上架、登录公开目录搜索和下载复核。插件条目 `c699532bc4c91cacf04cc882a`，发行 `d263c6d2-d160-46ba-b9c1-4f0fb9898e54`，包 `olume-voice-pilot-0.1.0.olume`，400,236 字节，SHA-256 为 `1c0b6c17e0e3e752947ab55c587df668d1ff13e691e7270bedc32245f6d7b8a6`。使用登录后的 `scope=public` 搜索「言出法随」「哔哔代驾」和 `olume-voice-pilot` 均命中同一发行。未登录的列表请求返回 401。详情、下载票据、下载文件及本地构建 SHA-256 一致，逐字节比对通过。本地独立构建，无 GitHub Actions 或客户端发版。

## 实测记录

本机 Apple 芯片，Swift 6.4.2、macOS SDK 27.2、Node 22.23.4 和 24.23。以下命令从插件目录运行，旧客户端兼容性验证使用已发布版本的源码。

| 检查 | 结果 |
| --- | --- |
| `sh scripts/check.sh` | Cities、Commands、Access、Session、AxisTests 和 WindowPreview 六个程序均通过。第二进程锁冲突与释放、转写修订、模型提示与取消、标点搜索和原生面板渲染通过。系统身份使用替身。Node 管道 8/8 |
| `node scripts/package.mjs --release` | 两个应用均含 arm64 和 x86_64，严格并发编译，Developer ID Application 签名，Apple 公证通过并装订。线上包解压后 `codesign --verify --strict --all-architectures`、`xcrun stapler validate` 和 `spctl --assess --type execute` 均通过。另用独立源码归档在没有工作区依赖的临时目录跑检查和默认临时签名打包 |
| `PILOT_UI_SHOTS=1 node --test tests/ui.mjs` | Chromium 12/12，插件页面、逻辑页与 BroadcastChannel，模拟唤醒和节点调用。中文输入法、键盘、深浅色、窄屏、停止、示例、错误和无语音降级通过 |
| `../../node_modules/.bin/vitest run -c vitest.config.ts` 和 `node tests/released.mjs <线上下载包绝对路径>` | 开发树及 0.0.63 `d38953e5835ce4f8b96d9786122093bed210be28`、0.0.64 `9d35f070a25ea7f3f408b469e82a5ef79d48bd59` 均通过。安装、重载、拒绝重复安装、两种模式起停、模拟升级中断并回滚、重试成功、卸载清理。两应用可执行位、签名、公证票据在安装、回滚、升级后均复查。该组模拟 Electron 端口和助手进程，升级只改临时清单 |
| 线上下载包，隔离 Electron 42.11.12 前台窗口，分别运行 `front-async/verify.mjs readback.olume text` 和 `voice` | 两项通过。真实加载插件和预加载资源、唤醒、broker、工作进程、示例、助手等待和停止，助手退出码 0。启动初版会抢前台，改为启动时禁止激活，150 ms 后再采用辅助应用策略。正式包各观察 2 秒，前台保持在 Electron。隔离测试宿主未使用日常配置 |
| `tests/SpeechLive.swift` 编译运行 | 本机已安装 zh_CN，解决新进程只报 supported 的误判。Tingting 合成 48 kHz 音频进入本机识别引擎，指引、翻页、两步搜索和中途停顿四项均通过。无麦克风录音 |
| `tests/AxisLive.swift` 编译运行，及 `AxisLive --example <线上包内 CityGuide.app 绝对路径>` | 仅限自建目标。12 项及 8 项通过，圈示、双向翻页、缩放、查找、聚焦、输入「上海」后得到单条结果。失去前台时停止。另实测原生助手选择文稿、预览、显示应用和停止，不代按确认 |
| JS `tsc --allowJs --checkJs --noEmit` 和安装测试 `tsc --strict --types node,vite/client --noEmit` | 均通过，仅检查相关入口和传递引用 |

临时日志和离屏截图位于本地工作树 `.codex-audit/voice-pilot/`。发行证据见 `release/verify-public.log`、`release/installed-readback.log`、`release/downloaded-{text,voice,city,panel}.log` 和 `release/speech.log`。不将身份凭据、操作回执文件、临时测试工具或生产数据打包进源码。

## 未验证项与回退

未代用户点系统授权或使用其麦克风、触控 ID 与密码。已授权的测试进程对自建文稿的行为验证和真实助手的面板验证分开进行。尚未在日常安装的正式客户端亲自走完首次授权到听写和执行的全过程。多屏和全局急停未做全场景实机验证。Intel 仅编译和验签，未逐一运行 macOS 14 至 26。Windows 和 Linux 只测不可用分支，未运行对应系统。首版没有旧市场发行可回滚，用户可停用或卸载，必要时单独下架修复。
