# 言出法随 0.1.1 实时语音对标

2026-12-16 重新核对 [Freefall v0.2.0](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872)（MIT，`e92774592e0f7502c630040acdf3fe2df6da1872`）及 [0.1.0 交付记录](delivery.md)。GitHub API 在 10:24 UTC 仍列该版本为最新正式版。Cindy 正式基线仍为 v0.1.184。0.1.0 上线后在 Mac 0.0.63 实机走过一次听写与输入，通过了用户本人身份验证；当时由 Codex 操作听写和确认按钮，不作为免手动操作的证据。新需求是进入实时语音后持续听、连续执行，遇到风险才暂停。只更新插件。

## 实施前的源码映射

| 行为 | 上游文件和判据 | 对应插件文件和验收 |
| --- | --- | --- |
| 进入会话、并行音频与动作 | app/Sources/FreefallApp/AppState.swift 820–855，src/freefall/live/agent.py 271–319、367–467、538–555 | PilotSession、PilotSpeech、LiveUtterance、LiveDispatcher；检验同一音频流中第一步早于末句，分段修订不重复 |
| 本机解析、口头停止 | server/session.py 421–438，audio/utterance.py、instant.py、tests/test_instant.py | PilotCommand、LiveUtterance；中文口令、停顿、取消、否定、重复 |
| 风险分级与输入接管 | safety/gate.py 676–738、decide/local.py、tests/test_gate_floor.py、test_gate_fast_path.py、test_gate_bypasses.py；FreefallClient/InputTap.swift | AxisRisk、AxisController、AxisPlan、PilotSession；低危自动，高危一次性确认，目标变化失效，强敏感拒绝 |
| 多模态实时服务与撤销 | live/gemini.py、live/base.py、live/agent.py、tests/test_live.py；AppState.setLive 先披露和同意 | 原生 Live 服务可选；默认本地通道不发送录音、截图或指令。只允许当前用户在原生面板选择服务与目标 |
| 生命周期 | ClientSession.swift、server/session.py 906–968、FreefallCore/Safety.swift | node/service.cjs、main.js、PilotWindow、main.swift；失焦清队列、双 Esc、会话结束和断管清理 |

实现前已阅读以上入口、任务、分发、确认和取消路径。上游纯核心测试结果及受限环境见 [verification.md](verification.md)。用户的 Mac 本机普通话识别可用，FoundationModels 返回 deviceNotEligible。保留无需 API Key 的本地命令路径。插件运行时不依赖客户端补丁、单独 Python 安装或其他代理。

追加基线。instant.py 142–156 的 open 和 FreefallClient/AX.swift Apps.find、Executor.swift resolveOpen/performOpen 对应本地应用切换。复用 FreefallCore/OpenTarget.swift 与 OpenCommandTests 的解析用例。仅允许未锁定目标时切换已运行的普通应用、打开具名系统工具，禁用路径、文件夹和任意程序启动。

## 交付状态与取舍

仅修改 `plugins/olume-voice-pilot` 和专项验收记录。没有客户端入口改动、常驻进程、服务端部署、数据迁移或新的插件权限。麦克风、辅助功能和可选的录屏仍由 macOS 管理。包内没有凭据。没有恢复上次麦克风或模型连接的持久化逻辑。

| 状态 | 上游 → 插件与证据 | 差异、影响及退出方式 |
| --- | --- | --- |
| direct-port | FreefallCore 的 Safety、Keys、OpenTarget、JSONValue，Protocol 与 CapturePlan 的原文片段，FreefallClient 的 FrameGate → vendor/freefall。原始和引入的 SHA-256 见 SOURCE.json。保留 MIT 许可和 NOTICE。原 SafetyTests、FrameGateDriftTests 和 OpenCommandTests 的两项解析测试在独立临时包运行 | 原生内置，未分发整个 Python 服务。Swift 模块导入名只在临时测试目录调整 |
| adapted-port | audio/vad.py 的 EnergyVAD、audio/utterance.py、instant.py、server/session.py → PilotSpeech、LiveUtterance、PilotCommand。Commands、SpeechLive、SessionTests、LiveUtteranceTests、LiveDemo 覆盖本机静音分句、稳定前缀、纠正、否定、重复、停止、模型安装判定和撤销 | 使用现有 Apple SpeechAnalyzer 普通话转写，无需安装 Python 或配置密钥。持续流不强行每 20 秒截断，文本写入等待定稿，前缀限可验证动作。没有语音能力时保留文字入口 |
| adapted-port | live/agent.py、FreefallClient 的 InputTap、Executor、AX → PilotSession、LiveDispatcher、PilotSessionPlan、PilotOpen、AxisController。语音、文字和云端工具共用队列。每步核对进程、窗口和真实控件。接管、换应用、关闭、断管或停止均丢弃旧动作 | 不跨重启重放，不持久保存事件。只观察接管类别和 Esc，不记录按键内容。应用切换限本地跟随前台模式。无法匹配时可手动打开或用菜单选定 |
| adapted-port | safety/gate.py、decide/local.py → AxisRisk、AxisPlan。AxisTests 和 AxisLive 检查低风险放行，模拟提交、选区替换、过期确认、重复确认和敏感控件 | 操作后果不明时按高风险处理，只接受原生面板单次确认。密码、支付、授权、终端和脚本等拒绝代操作，需手动完成。已去掉旧版每轮身份验证和每步预览 |
| adapted-port | live/gemini.py、providers/gemini_live.py、live/agent.py、FreefallClient/Capture.swift → GeminiLive、LiveScreen。GeminiTests 用模拟通道验证 setup、16 kHz PCM、单窗筛选、画面变化、声活动门槛、输入转写匹配、撤销、重放、断线和过载 | 仅用户主动同意后，使用当前会话的 Google 密钥发送语音及指定窗口画面。先核验首帧，切窗即停，不回退到桌面捕获。默认本机模式，断开后可手动重开本机模式 |
| intentional-divergence | AppState、ClientSession → main.js、view.js、node/service.cjs、PilotWindow。一次点击进入实时语音，停用时管道关闭；本机分区通过 Web Locks 发现随机频道。worker.cjs、ui.mjs、install.test.ts、released.mjs 覆盖可见手势、重载、长会话和失败恢复 | 使用既有插件宿主与按需 worker。打开页面不自动开麦，避免页面重载或后台事件开始录音。用示例开始时绑定插件自启的《城市手册》，普通语音不会被已打开的示例抢占 |
| intentional-divergence | 上游 live 工具全集 → 仅开放具名 act、find、draw 子集，保留原生辅助功能验证 | 不允许任意坐标、全局按键注入、任意文件或程序启动、后台代理、全屏共享和跨应用代确认。只处理具名控件与可验证的编辑位置。无法操作时保留「指给我看」和用户接管 |
| not-started | 其他上游模型供应商、语音播报、自由画笔和多窗口任务 | 不声明完整 Freefall 等价。默认中文指令路径不是通用视觉模型 |
| blocked | Gemini Live 真实云端往返、真实窗口共享、本版真人麦克风全链路 | 未提供测试用 Google 密钥或同意上传画面。按维护者要求将安装后第一次真人试说留给本人。未验证 Intel 实机、Windows、Linux 和移动设备。非 Mac 仅验证禁用路径 |

## 2026-12-16 验收

- 上游固定版本在隔离虚拟环境执行 `PYTHONPATH=src python -m pytest -o addopts='' -q tests/test_{live,live_agent_refs,instant,gate_floor,gate_fast_path,gate_bypasses}.py`，405 通过。前期 FreefallCore 116 项记录见 [verification.md](verification.md)。
- 插件目录执行 `sh scripts/check.sh`。城市数据、中文解析、单实例、会话、实时分句、Gemini 离线、AX 和原生预览 8 组通过，worker 12 项通过，移入上游用例 15 项通过。Swift 严格并发和警告检查。当前 Command Line Tools 需要显式指定 TestingMacros 的插件目录，已在脚本中按环境适配。
- 两组 `tsc --noEmit` 通过。`node --test tests/ui.mjs tests/worker.cjs` 27 项通过（含上述 12 项）。隔离 Electron 42.11.12 渲染浅深主题，0.0.63 真实 GhostRuntime、预加载和 webview 加模拟 IPC 通过。退出时有 Chromium 组件释放日志，未影响断言。键盘与辅助操作未做全量真人验收。
- `AxisLive` 只驱动自建子进程。12 个普通动作和模拟提交取消、确认、不可重放检查通过，签名《城市手册》8 个操作通过。另用 `PackagedText` 通过标准输入启动签名包中的正式助手，发送文字“先点击搜索，然后输入上海”，两步自动执行，窗口只剩上海，输出只有状态。
- `LiveDemo` 使用 `-D PILOT_TEST` 封闭麦克风，合成普通话经真实 SpeechAnalyzer、PilotSession、LiveDispatcher 和 AX 驱动签名示例。最后一次在 1.68 秒下滚、4.09 秒上滚、8.27 秒聚焦搜索、8.68 秒写入上海、12.90 秒放大、13.10 秒缩小，15.26 秒停止。逐步回读滚动条、搜索框、单一结果和标题高度。没有手工确认，没有 Codex 代点。示例初始焦点就在搜索框，测试校验执行后仍聚焦，不能用它证明从其他控件移焦。一次与 UI 测试并发时因失焦按设计暂停，串行复跑通过。否定和停止后指令未执行。
- 可复现的实机命令在下方。限定本次创建的示例，先确认目标路径是校验后的包，测试时保持前台。演示回放入口不编入发行包。

```sh
set -eu
out=$(mktemp -d)
unzip -q dist/olume-voice-pilot-0.1.1.olume -d "$out/pkg"
demo="$out/pkg/node/CityGuide.app"
compile() {
  xcrun swiftc -swift-version 5 -warnings-as-errors -strict-concurrency=complete \
    -target "$(uname -m)-apple-macosx14.0" "$@"
}
compile native/PilotCommand.swift native/Axis*.swift tests/AxisLive.swift -o "$out/AxisLive"
"$out/AxisLive"
"$out/AxisLive" --example "$demo"
compile -D PILOT_TEST native/PilotCommand.swift native/Axis*.swift tests/AxisLive.swift tests/PackagedText.swift -o "$out/PackagedText"
"$out/PackagedText" --example "$demo"
compile -D PILOT_TEST native/[A-Z]*.swift vendor/freefall/*.swift tests/AxisLive.swift tests/SpeechLive.swift tests/LiveDemo.swift -o "$out/LiveDemo"
"$out/LiveDemo" --example "$demo"
```

## 正式发行与安装

- 执行 `node scripts/package.mjs --release`。arm64 和 x86_64 双架构，正式助手与示例均通过 Developer ID、Apple 公证、stapler 和 Gatekeeper。插件外层沿用市场分发格式，0.0.63 详情仍显示「未验证 / 无签名」。宿主外层标记和包内可执行程序的 Apple 签名分开记录。
- `vitest run -c vitest.config.ts` 安装及重载通过。正式包和市场回下载都经过 `node tests/released.mjs` 对 0.0.63、0.0.64 两版宿主的隔离验证，原生启动由测试拦截。
- 国内公开市场已于北京时间 18:46 上架 0.1.1。发行 ID 为 `dd184858-0e22-4bba-9696-6b34cd9c2331`。包长 716799 字节，SHA-256 为 `2f8a1b73e79f88ba1138659b1cb1d36fc59759f2869eab7455fd63aa532a9073`。正式名、小名及插件 ID 均能命中。旧版 0.1.0 历史下载仍可按原发行 ID 取回并校验，回退旧体验将恢复逐步确认。
- 真实 OLUME Next 国内版 0.0.63 自动更新，管理页显示 v0.1.1 已启用。从「更多」重新进入显示两个可用的语音入口。安装目录与市场回下载 20 个文件逐字节相同，额外一项为宿主信任元数据。两款已安装的原生程序再次通过 codesign、stapler、spctl。留在已打开的「帮我操作」待机页，没有启动麦克风。
- 从独立源码归档解包到全新的临时目录，不存在 node_modules 或主程序源码。仅用 Node 22、系统 Swift 工具链和 zip 再跑 `sh scripts/check.sh`、`node scripts/package.mjs`、`shasum -a 256 -c` 全通过。独立测试包使用临时签名，没有发布。正式包和独立源码归档分开保存。
