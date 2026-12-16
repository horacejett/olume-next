# 言出法随 0.1.5 的 Freefall 会话入口

2026-12-17，北京时间。基线为 [walidboulanouar/freefall v0.2.0](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872)，MIT，Copyright (c) 2026 Freefall contributors。插件根目录为 `plugins/olume-voice-pilot`。许可与原始文件清单见 `vendor/freefall/LICENSE`、`SOURCE.json`、`swift/SOURCE.json` 与 `swift/SHA256SUMS`。结合 [前次运行记录](meeting.md) 和 [视觉规划映射](vision.md) 对照 0.1.4 提交 cebcdaf1d2。

## 变更前基线

0.1.4 的正式入口 PilotSession.prepareVision → VisionSession → FreefallTarget → FreefallDriver。前面已链接两个原版 Swift 库，调用了部分 Executor 和 Brain API。ClientSession 与 ScreenCapturer 没有运行，FreefallWindow.capture 拉取截图，FreefallDriver.perform 每个命令建立执行器，FreefallTarget.show 单独处理标注。这使会话、变化检测和取消分散在插件中。腾讯会议误选标题窗属于此适配。独立菜单闪退原因尚未证实。插件独立性只要求客户端不依赖插件，不能作为重写上述逻辑的理由。

## 上游与验收路径

| 状态 | 上游文件与入口 | 插件与验收 |
| --- | --- | --- |
| direct-port | FreefallCore、Executor、FrameGate、FrameHistory、命令协议、Python Brain.run 与 StructuredDecider | 原始文件逐项核验。保留原版测试集。 |
| adapted-port | app/Sources/FreefallClient/ClientSession.swift、BrainConnection.swift，start → opened → startCapture → sendFrame、refreshElements，handle → pump → runElement、finish，close → halt | 通过本地传输连接随插件运行的规划器，复用原会话的队列、元素表及取消。验证不联网、不写入其他窗口、拒绝旧编号和晚到回复。 |
| adapted-port | app/Sources/FreefallClient/Capture.swift，ScreenCapturer 的 SCStream、FrameGate、emit、stop | 以绑定的进程和窗口限制上游采集范围，验证缺窗、跨进程和窗口失效，禁止退回整屏。 |
| intentional-divergence | 原版支持应用多窗和外部 WebSocket 服务 | 延续当前安装授权的单窗。保留本机普通话、模型任务桥、风险确认、敏感控件阻断与按原选区单次写入。上游 AXValue 及键盘回退可能在写入后重复追加，应用范围的 AX 读取也会超出当前授权。回退需重新选择上一市场版本，不允许失败时自动换另一套执行器。 |
| not-started | 原版完整桌面应用、全屏截图、多窗口漫游、所有云语音配置 | 独立插件只接入 OLUME 视觉主路径，仍需在新窗显式重新选定目标。 |

原版回归基线和测试命令见 0.1.4 记录。下列实测结果以本次发行的实际回执为准。

## 可复核的调用与离线验证

- 构建时 `scripts/freefall-swift.sh` 对固定版本的原始文件清单和哈希做校验，仅在临时构建目录中应用 `scripts/embedded/{Session,Capture}.patch`，按相同方式运行测试。未修改 vendor 或 OLUME 桌面客户端。启动调用为 `native/FreefallTarget.watch → ClientSession.startEmbedded → start → opened → startCapture → ScreenCapturer.start`。动作调用为 `FreefallTarget.execute → ClientSession.submitEmbedded → handle → pump → finish → events.commandDone`，元素操作走 `runElement`。结束走 `FreefallTarget.clear → ClientSession.close`。
- `node scripts/package.mjs --verify`、`sh scripts/check.sh` 通过，含原版 Swift 114 + 45 项和本地传输、单窗适配 9 项及插件本机测试。两轮 `tsc --noEmit`（checkJs、install.test.ts）与 `node --test tests/ui.mjs tests/worker.cjs` 43 项通过，后者含检查脚本中的 15 项。上游编译仍有废弃接口和并发捕获警告。
- 对签名二进制的 arm64 和 x86_64 分别使用 `nm`、`xcrun otool -tvV` 和 `xcrun swift-demangle --compact` 核对。两端均有 watch 调用 startEmbedded、execute 调用 submitEmbedded 和 startCapture 调用 ScreenCapturer.start 的指令。仅用于确认编译后的调用关系。实机结果另列。
- 首轮证据目录为 `.codex-audit/voice-pilot/real-0.1.5`，第二轮构建另放在该目录下的 `placement`，最终构建位于 `settled`，其中 `tests/{arm64,x86_64}.calls` 为调用记录，`settled/release/standalone` 为最终源码包隔离测试。未提交用户任务、音视频、屏幕截图及发行凭据。

## 第一轮实机与故障定位（未发布）

2026-12-17 北京时间。通过当前 OLUME Next 安装临时插件，和候选包仅清单内名称、ID 有别。系统 Tingting 通过扬声器和真实麦克风输入普通话，OLUME 任务模型为 Pi · openai · chatgpt/gpt-6.1-terra。没有给目标代填或代点，未使用 Gemini Live 和模拟模型回复。

- 00:40:42 初次请求已带图，返回前取消，提示窗口、焦点或画面变化。不能凭这条通用提示把原因归结到模型、上游或后面的浮窗问题。重启收听后，00:41:20 至 00:42:24 一直开麦。先说“帮我搜索外滩”，模型规划 `type #2 "外滩"`，界面从 12 座城市变为 1 座，上海外滩。再说“改搜长江轮渡，搜不到就换个关键词找到对应的城市”。实际界面从“长江轮渡”0 条，变为“轮渡”1 条，武汉汉口江滩。两次新图核验 step_done 均为 1。识别尾词“城市”被单独排队，额外产生一次模型请求，答复“城市是武汉”。未把这次分段计为一次完整识别。
- 00:42:52 和 00:43:19 腾讯会议首页“打开全部会议列表”，真实模型两次均给出 `click 1133 309`，进入确认前被拦截。单独观察空闲采集正常。读回窗口层次和 AX 命中，确认腾讯会议绑定正确且画面坐标正确。1512×982 屏幕，腾讯会议主窗 [396,239,720,480]，浮窗 [843,53,669,358]，映射到的 (1034,413) 距面板下沿仅 2 点，系统实际命中插件 AXWindow。关闭浮窗后同点命中腾讯会议 AXGroup，连续 6 帧都进入确认，未产生点击。见首轮 `tests/position-check.log`、`tests/position-no-panel.log`。这个冲突来自插件的可交互面板，不能归为 Freefall 原版缺陷。首轮包已卸载。
- adapted-port。沿用 FreefallCore/DrawGeometry.swift 中 OverlayGeometry.placeCard 和 Mapping.swift 中 DisplayGeometry.quartzToAppKit。原版卡片是提示层，这里是有编辑器和停止按钮的浮窗，不能整窗穿透。在 `FreefallTarget.execute` 进入前台坐标操作时，先为点击点及附近 12 点让位。随后仍以原窗口、控件、遮挡关系和单次票据核准。空间不足时提示移开浮窗。测试沿用上游 DrawTests.cardsStayOnTheDisplay 并增加 2 点边界、无须移动、空间不足。另保留上游 64 帧缓存，已淘汰且从未入队的未确认动作走换图重判，授权过的动作不重放，新增 LocalSessionTests.slowReplyCannotUseAnEvictedMapping。缓存淘汰是代码检查发现的独立问题。

## 修正版构建

- 临时编译首次报错，修正上游坐标对到 CGPoint 的显式转换。运行 `xcrun swiftc -typecheck -strict-concurrency=complete -warnings-as-errors`，`sh scripts/check.sh`（含原版 Swift 159 项和新增 9 项），`node --test tests/ui.mjs tests/worker.cjs` 43 项，两个 TypeScript 检查，均通过。Swift 两个模块分别为 114 和 54 项。原始源代码未改，移植边界与测试均在插件下。
- Apple 时间戳服务在签名 Python 运行库时连续未返回时间戳。对照首轮签名包的源码归档，变化只在 `native/FreefallTarget.swift`、`native/PilotSession.swift`、`scripts/embedded/LocalSession{,Tests}.swift`、`tests/FreefallTests.swift`。核对首轮公证输入的 SHA-256 和两个未改程序的签名。临时构建脚本 `placement/release/build-reuse.mjs` 复用 `scripts/package.mjs` 的构建、签名与公证逻辑，仅复用首轮签名的 CityGuide 和 PilotBrain，重新编译两个架构的 VoicePilot。没有关闭时间戳、签名检查或公证。
- 直连签名时间戳服务多次超时后，对同一对 arm64 和 x86_64 可执行文件重新用 lipo 合并，保留原助手的 Info.plist、权限和 Developer ID。仅签名期间，`placement/release/apple-ts.mjs` 在 127.0.0.1 临时转发 codesign 时间戳请求至 Apple 的 ts01，原样回传，未修改系统代理或信任策略。两个架构均读取到 Apple 时间戳并通过签名校验。核实 197 项源文件与独立归档逐个相符，再由临时的 `placement/release/notarize.mjs` 调用原脚本的 notarize 和归档实现。临时工具不打进插件。

## 第二轮确认与修正（未发布）

- 第二轮（placement）通过 Apple 公证，安装与 0.0.63、0.0.64 兼容性通过。00:58:03 腾讯会议首次命令收到 `click 1135 309`，浮窗自动移动，但随即执行的命中检查仍然被拒绝。随后系统同一位置报告腾讯会议 AXGroup，六帧确认可达。00:58:34 的同一坐标进入确认，超时没有执行。00:59:23 模型给出 `click 1134 309`，确认后出现“无法核验这个控件”，未见新窗口，现有提示不足以断定具体原因。用上游 RecordingPoster 对实际主窗验证调度与权限，按下、释放成对，仅证明事件路径，不算实际点击。
- 01:00:33 语音再试，模型给出同一坐标，仅通过助手的“确认执行”按钮确认。实际观察到腾讯会议弹出“全部会议”独立窗口，助手暂停，只有一条带图请求。手动关闭新窗口以清理，恢复“暂无会议”首页。没有操作任何会议、设置、邀请、共享或发送会议历史。
- 最终构建（settled）只改 `native/FreefallTarget.swift`。面板移动或用户确认后，等待同一原版流的新帧和配对的控件表，再复核窗口、映射、局部变化、目标身份和确认票据。没有强行点击或重放已确认操作。未执行、遮挡和未核实结果按实际原因分开提示。继续使用完全一致的 Freefall 双架构静态库、示例及规划器，重新编译两份 VoicePilot、签名、公证。与独立源码包核对总计 197 个文件，源码包 SHA-256 为 `f617e385943b722b2d4ee36d88eea3eeb420ad36b15999bac0dcd388c4095772`。

## 最终验收与市场发行

- 2026-12-17（北京时间）重新运行本机及独立目录 `sh scripts/check.sh`、独立目录 `node scripts/package.mjs`、JavaScript 43 项、Swift 严格并发检查与两个 TypeScript 检查，全部通过。实际签名助手两种架构的反汇编均确认启动、采集和执行路径。Apple 公证请求 `458f8c76-17ff-4baa-9249-1da712fd368a` Accepted，0 项问题，Apple 日志与本地公证输入 sha256 一致。三个应用的签名、公证票据、Gatekeeper、规划器两种架构 ping 通过。`vitest run -c vitest.config.ts` 安装重载 1 项，`node tests/released.mjs` 0.0.63、0.0.64 宿主快照均通过。按独立 ID 安装，68 个文件只有 ghost.json 中的 ID 和名称与正式版不同。实机仍使用 Tingting 外放、麦克风、本机普通话和 OLUME 账户真实模型，限授权的两个窗口。
- 01:05:11 重新启动助手，选择腾讯会议，没有移动面板。第一次说“帮我打开全部会议列表”。仅一次图文规划，结果 `click 1131 309`。确认框位置与首页“全部会议”一致，在插件内确认一次，腾讯会议出现标题为“全部会议”的新窗口。助手停止跟随并显示“窗口、焦点或画面已变化”，没有把新窗口发给模型。测试人员手动关闭新窗，回到原首页。未对任何会议、安排、邀请、共享或设置执行操作。此结果证明该按钮可以使用，不能据此认定所有自绘控件或多窗口均可操作。
- 01:05:50 至 01:06:13，《城市手册》初始 12 座，系统本机完整识别口令“先搜长江轮渡搜不到就换词查出城市和地标”。4 次带图规划、1 次带图核验。实际界面出现“长江轮渡”0 条，随后“轮渡”1 条，显示武汉、汉口江滩。模型返回 step_done 0.99。没有手动填写搜索框、点击目标或替代模型回复。结束时面板显示已暂停，不能单凭此认定停止口令成功。随后移除临时包，助手已退出。
- 01:07:16 公开市场按名称、小名、ID 查询均显示 0.1.5。发行 ID `e48b2417-5300-4943-a597-d47e2bbf1efb`，20,874,068 字节，SHA-256 `ddcc072c4fcdc8347435132d555715350619d3b568e19cd76eb0fe66bdedc29d`。下载回读与候选包一致，0.1.4 历史版本仍可校验。客户端从插件列表的更新入口安装，管理页显示 v0.1.5、启用开关打开。68 个包文件逐一比对一致，安装目录仅额外存在宿主信任记录。两个架构的规划器均响应 0.2.0，三项签名、公证票据和 Gatekeeper 均通过。

### 市场版实测与限制

- 01:08:21 从已安装的正式插件入口启动，使用与验收版相同的 OLUME 模型。说“帮我搜索外滩”。实际窗口显示“外滩”、1 座、上海，模型给出完成说明，但本次没有发出新图核验，助手出现窗口、焦点或画面已变化的暂停。日志不能进一步区分这次暂停原因，未绕过或放松检查。点击助手“开始收听”恢复，继续测试。按单窗授权，切换或打开独立窗口时也会暂停，不等同于失败后可以重试已派发操作。
- 01:08:49 说“把搜索词换成轮渡”。本机语音拆成两段，后段实际转写成“换乘轮渡”。前段模型询问目标，后段根据图像理解意图，搜索框实际变为“轮渡”，1 条，武汉汉口江滩，step_done 为 1。
- 01:09:23 同一段收听直接说“改搜西湖”。实际搜索框为“西湖”，只剩“杭州 西湖”，助手显示“已完成”。3 次带图规划和 1 次带图核验，step_done 为 1，未点击确认、转写或操作搜索框。01:10:03 说“停止”，客户端显示“已停止本次操作”。手动关闭测试示例。
- 01:10:30 从市场版“开始实时语音”进入。启动时可能自动跟随前台，实测先显示 ChatGPT。在下拉菜单明确选为腾讯会议后才说话，选定前没有产生模型请求。一次语音“帮我打开全部会议列表”，仅 1 次带图规划，模型给出 `click 1132 310`。人工仅在「言出法随」点一次“确认执行”，由插件打开腾讯会议“全部会议”窗口。系统读取到该标题后停止核查。未向模型发送新窗口，助手显示窗口变化且停止收听。手动关闭测试窗口，回到“暂无会议”，停止助手。临时插件目录不存在，三个辅助进程均已退出，正式面板保留前台模式和所选模型。更换页面后可能恢复为“跟随 OLUME 任务模型”。
- 限制。仅验证上面列出的 Mac 操作。语音来自系统朗读经过真实麦克风，未验证本人发音、噪声和长时间无人干预。普通话定稿有分段和同音词误差。输入一次后可继续说，模型仍按定稿分轮规划。单窗变化保护、未知坐标确认、偶发暂停、独立菜单和跨窗操作限制仍在。未执行真实高风险动作，未实测独立 Intel Mac、其他平台、Gemini Live、其他用户的模型或全套上游桌面应用。
