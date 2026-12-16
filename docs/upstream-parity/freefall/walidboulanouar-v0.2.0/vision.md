# 言出法随 0.1.2 · 视觉规划和动作反馈

2026-12-16 20:15（北京时间）核验 [Freefall v0.2.0](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872)，MIT，提交 e92774592e0f7502c630040acdf3fe2df6da1872。GitHub API 的发布基线保持 v0.2.0，main 4367cb87f6538fa871664f6d35cdc65d4464c33f 不混用。Cindy 正式版 v0.1.188 d6a8a4fec7afce00da3d056dfaa16a92351df7e3，Apache-2.0，main 262d7076ad32ba62d2691da64ac8c4a62f805174 另计。当前安装目标为 OLUME Next CN 0.0.63。上一版交付见 [0.1.1](live.md)。

## 开发前的实现映射

| 用户路径 | 锁定版本的源码与验证 | 插件边界 |
| --- | --- | --- |
| 开始语音、展示目标、持续听和打断 | FreefallApp/AppState、ClientSession、InputTap、instant.py、audio/vad.py | 已有 PilotSpeech 与 LiveUtterance 负责本机普通话。PilotSession 将视觉目标送入 Freefall，独立插件入口控制生命周期 |
| 观察和定位 | Capture、FrameGate、AX、Elements、ElementTable、Mapping、elements.py、capture/ring.py | FreefallTarget 按用户选择绑定单窗，OBS 帧及同帧控件表交给原版任务规划器 |
| 规划与复核 | server/session.py 的 start/plan，brain/loop.py 的 _turn、_dispatch、_verify_done、_after_repeat，decide/structured.py、safety/gate.py，tests/test_brain.py、test_planner_repeats.py | 独立 PilotBrain 与原版 Brain，stdio 适配 OLUME 任务模型、执行反馈与新帧；取消时结束专属进程 |
| 模型入口 | providers/base.py、brain/prompt.py 对照 OLUME 0.0.63 的 taskSlot、pluginTaskService、pluginAttachments、nodeRuntimeBroker | 只调用插件自己的任务模型和隔离任务，任务保留截图与文本。oneshot_text 不接受图像。模型目录不含凭据和可靠的视觉标志 |
| 执行、后台、指引、风险 | FreefallCore/Commands、EventPlan、Draw、Safety，FreefallClient/Executor、EventPoster、AX，tests/test_gate_* | 原生面板保留风险确认，本机复核目标。模型和页面无确认接口 |
| 打包、停用和恢复 | scripts/dmg_brain.py，app/scripts/bundle.sh，BrainLaunch、BrainProcess、tasks、上游许可 | 随插件打包双架构 Python 及 Swift。禁用外部控制 socket 与独立更新器，任务运行态使用进程内存，卸载不留常驻服务。不自动恢复录音、截图、模型操作 |


## 交付范围与行为差异

基线来自已核验的 Git tag、GitHub 发行 API 和源码，Cindy v0.1.184 到 v0.1.188 的比较返回 255 项提交，文件列表达到 GitHub 的 300 项上限。这一轮只接现有插件协议，未升级 Cindy 或 OLUME。插件根目录为 `plugins/olume-voice-pilot`。原件和摘要可查 `vendor/freefall/SOURCE.json`、`vendor/freefall/swift/{SOURCE.json,SHA256SUMS}`。Freefall MIT、Python 和第三方许可随源码及安装包分发，见 `NOTICE`。

| 状态 | 行为、实现和证据 | 差异及退路 |
| --- | --- | --- |
| direct-port | FreefallCore 与 FreefallClient 的 57 个 Swift 文件、19 个测试原样引入。Commands、EventPlan、Executor、EventPoster、Mapping、DrawGeometry、DrawingStore、OverlayController、FrameGate、InputArbiter 等由插件实际调用。独立模块编译，未用服务不会因此启动 | 原版测试通过不代表其独立应用界面、后台服务或所有快捷键都已启用 |
| direct-port | `vendor/freefall/py/freefall` 的 Brain.run、_turn、_dispatch、_verify_done、_after_repeat、ElementStore、LineParser、SafetyGate、LocalDecider、StructuredDecider、FrameRing 等，连同 test_brain、test_commands、test_local_decider 直接复用 | 捕获包入口只导出 FrameRing，差异单独记录。任务表为原版 TaskStore 的进程内存态，不新建持久数据库 |
| adapted-port | `brain/pilot.py` 的 HostModel、WindowBrain 和 WindowSink 以管道对接 `VisionProcess` 和 `VisionSession`，`VisionZoom` 用 ImageIO 拼接 inspect 放大区。失败反馈、重复动作抑制和完成验收来自原版循环。见 VisionTests、VisionDemo | OLUME 每个插件任务串行运行，使用终态回复。仅在规划和结果判断时发图，不将每帧上传。复核不通过继续规划，缺少判定时停下防止重复。单目标 16 轮、600 秒预算，避免反复计费 |
| adapted-port | `main.js`、`model.js`、`node/model.cjs` 通过 0.0.63 的独立任务、附件、node-notification 和模型路由取得本次回复。测试含默认与指定模型、过期结果、误路由、拒绝授权、取消和工具消息 | 模型目录无可靠视觉标志。默认插件任务模型，其次账号新任务模型，可手选。隐藏任务会保留截图和文本，卸载后可能回到任务列表。宿主无法彻底禁用任务工具，仅允许询问或计划模式，不批准工具请求，发现工具消息则拒用回复。无适用模型可选本机快捷指令 |
| adapted-port | `PilotSession`、`PilotSpeech`、`LiveUtterance` 实时收听，视觉模式保留整句条件、否定和疑问，仅识别定稿进入规划。说停止、双 Esc、暂停、窗口变化和管道中断撤销相关任务。见 VisionTests、SpeechLive、LiveDemo | 前台模式固定单窗，后台操作保持绑定并按进程投递。切换共享目标时重新开始，绝不自动恢复录音。自选 Gemini Live 仍使用 0.1.1 有限的实时工具 |
| adapted-port | `FreefallWindow`、`FreefallControl`、`FreefallDriver`、`FreefallTarget`、`FreefallPolicy` 在本机核验进程、窗口、控件、画面和风险。FrameGate 在《城市手册》曾因输入光标闪烁报出 5×32 像素变化。修复只忽略同焦点、同空选区内一列窄变化。见 FreefallTests、VisionDemo | 不上传 AXValue。键入仅允许可检查的输入控件，使用一次 AX 写入。未知效果按风险处理。单次批准 30 秒失效，普通操作直接执行，密码、权限、终端等拒绝。预演模式两端均不允许执行 |
| adapted-port | 依据上游 scripts/dmg_brain.py 的版本锁，`scripts/brain-runtime.py` 和受限原生入口使用 CPython 3.13.18 双架构离线运行库。见 BrainRuntime.py、install.test.ts、released.mjs | 没有外部 Python 和依赖安装要求。插件包格式不接受符号链接和不受控脚本入口，仅构建固定入口，验证签名资源，不运行用户脚本 |
| intentional-divergence | 单窗共享、无全桌面/远程 socket、无跨轮持键、无任意快捷键、无模型改剪贴板或任意切应用。原生层拒绝跨边界指令，退出会清理会话 | 防止语音、网页或模型将操作扩展到未选择的窗口。需要其他应用时可在选择器切换。语音、示例、模型、签名运行库均由插件管理，无宿主代码改动 |
| not-started | 上游独立客户端、多窗自主接力、完整的语音提供方集合、端到端流式语音模型、全局语音快捷键以及 Windows 执行器 | 本次交付限 Mac 版 OLUME 单窗工作流。普通视觉模型依赖本机断句与逐轮图片推理，不能保证与原生 Live 相同的时延 |

## 验收与复现

- 原仓 v0.2.0 在隔离 Python 3.12.13 下运行 `python -m pytest -o addopts='' -q tests/test_{brain,planner_repeats,commands,elements,decide_malformed,gate_*,local_decider*,safety_decider_fallback}.py`，623 项通过。插件目录 `PYTHONPATH=vendor/freefall/py python -m pytest -p no:cacheprovider -q tests/upstream`，67 项通过，属于 623 项的重叠子集。
- `sh scripts/check.sh` 通过，含 159 项 Freefall Swift 测试、FreefallTests、VisionTests、运行库隔离测试、语音和本机回归。上游有 Draw.swift 条件匹配、BuddyModel 并发捕获和旧版 onChange 警告。适配层启用严格并发和警告即错误。针对异常矩形参数额外前置校验。
- `node --test tests/ui.mjs tests/worker.cjs` 41 项通过，含上述脚本已运行的 15 个 worker 用例。网页及宿主 TypeScript 检查通过。检查了深浅面板、窄宽度、预演与正在收听的中文显示。0.0.63/64 隔离 Electron 使用真实任务服务和模拟模型回执。0.0.63 另测拒权、工具调用、取消和插件设置为自动时阻止发图。
- VisionTests 用真实打包规划器、合成像素、模拟窗口和模型，首轮错点，复核 0.05，下一轮读取反馈后改点正确位置，复核 0.94，结果由红变蓝。另覆盖预演不执行、指引拒绝点击、旧帧不执行、晚到答复失效、一次确认、没有验收判定不重做及局部放大。
- 真实 Mac 上 VisionDemo 以 Tingting 合成“请帮我找到有外滩的那座城市”，通过 SpeechAnalyzer、当前插件会话、ScreenCaptureKit 单窗、规划器、原生 AX 和结果截图。模型回执是替身。第一轮只执行 cmd+f 就自报成功，真实窗口仍为多项，模拟验收给出 0.01。第二次规划收到失败反馈才给出输入上海的动作。真实窗口只剩上海，模拟验收给出 0.99，回到收听，随后听到停止。此测试证明了上下游传递和动作效果，不能证明用户账号选定的模型会自行推断正确。没有打开用户麦克风，没有使用用户其他窗口。
- 运行日志保存在工作树的 `.codex-audit/voice-pilot/vision-0.1.2/`，未提交生产数据。ARM Mac 原生实跑，x86_64 运行库用 Rosetta 测试。未实测 Intel 实机、Windows/Linux、外接多屏、真实后台跨应用操作和付费 Gemini Live。

### 复跑真实窗口用例

仅在测试机已由本人授权屏幕录制及辅助功能、本机普通话模型可用且未运行《城市手册》时执行。只截取本次创建的示例窗口，Tingting 音频在临时路径生成后清理。不要求在开发机上启动 OLUME。

```sh
set -eu
out=$(mktemp -d)
unzip -q dist/olume-voice-pilot-0.1.2.olume -d "$out/pkg"
sh scripts/freefall-swift.sh "$(uname -m)" "$out/lib"
xcrun swiftc -parse-as-library -D PILOT_TEST -swift-version 5 -warnings-as-errors -strict-concurrency=complete \
  -target "$(uname -m)-apple-macosx14.0" -I "$out/lib" -L "$out/lib" -lFreefallClient -lFreefallCore \
  native/[A-Z]*.swift tests/AxisLive.swift tests/SpeechLive.swift tests/VisionDemo.swift -o "$out/VisionDemo"
"$out/VisionDemo" --example "$out/pkg/node/CityGuide.app"
```

## 独立发行

源码压缩包在独立临时目录重跑 `sh scripts/check.sh` 和 `node scripts/package.mjs` 成功，没有桌面程序源码或 node_modules，运行库使用已校验缓存。独立构建后把真机测试替换为上述带纠错的用例，确认归档差异仅此一个测试文件。正式发行使用同一组构建输入并通过 Developer ID 签名。

- `node scripts/package.mjs --release` 提交 Apple 公证并成功装订。正式压缩包大小 20,817,005 字节，SHA-256 为 `2d85fc7843713d8a379b14a6056fb9d6a6f5810e4d43b758b6a2c671b2d821d1`。解压后 VoicePilot、PilotBrain、CityGuide 三个应用的 `codesign --verify --strict --deep --all-architectures`、`stapler validate` 和 `spctl --assess --type execute` 全通过。独立源码包摘要为 `5740e7764cb384938eefea7ff654875ba36f6bdd11470122a5a26294e91cb265`。
- 正式包在当前工作树 `vitest run -c vitest.config.ts`、`node tests/released.mjs` 通过。实际导出 0.0.63 的 d38953e5835ce4f8b96d9786122093bed210be28 与 0.0.64 的 9d35f070a25ea7f3f408b469e82a5ef79d48bd59，隔离验证安装、重载、升级、回滚、权限及卸载。
- 正式包 VisionDemo 用真实签名的 PilotBrain 和 CityGuide 加同源测试助手。3.85 秒收到外滩指令，回读两次 1179×1280 的规划和两次验收截图，10.23 秒口头停止。LiveDemo 另验证同一段合成普通话六个本机动作和口头停止。PackagedText 使用未经测试入口改造的正式 VoicePilot，练习程序搜索结果只剩上海。三项串行通过。
- 2026-12-16 20:43（北京时间）完成国内正式市场上架与下载回读，发行 ID `2a70756f-50d1-4b0c-b3d8-2e5ccdd96b58`。官方名称、昵称和插件 ID 都命中 0.1.2。市场回读与签名候选包逐字节一致。0.1.1 历史发行可下载，旧版不含 OLUME 视觉模式。对回读包首轮额外隔离验证时两版宿主的 stapler 返回 68，未经改动重跑 `node tests/released.mjs /绝对路径/readback.olume` 两版均通过，首轮失败原因未单独确定。
- 当前 Mac 的 OLUME Next CN 0.0.63 通过官方市场 UI 从 0.1.1 升至 0.1.2 并保持启用。新增插件自己的任务、后台任务和点击卡片触发本任务权限，不授予访问其它任务。安装目录 68 个发行文件均与市场下载一致，额外文件仅宿主信任记录。三个已安装应用的深签名、公证票据与 Gatekeeper 均通过，安装目录内规划器在 arm64 和 Rosetta 下返回 ready 0.2.0。
- 在用户客户端验证「更多 → 言出法随」的模型目录返回可选来源与模型，保留「前台操作」和「跟随 OLUME 任务模型」。没有开麦、替用户批准系统隐私授权或调用付费任务。实际账户的图像理解、延迟及自主纠错效果未验。
