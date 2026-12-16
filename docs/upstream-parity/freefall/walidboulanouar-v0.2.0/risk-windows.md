# 言出法随 0.1.6 的风险判定、窗口和输入

2026-12-17，基线为 [walidboulanouar/freefall v0.2.0](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872)，commit e92774592e0f7502c630040acdf3fe2df6da1872，MIT，Copyright (c) 2026 Freefall contributors。来源、校验与打包沿用 [会话接入](client-session.md)。上游 LICENSE 随包保留。插件基线为 0.1.5 的 1269bea3。

## 实施前复核

0.1.5 用 LocalDecider 评估风险，FreefallPolicy 在控件无名称或名称不属于白名单时再次要求确认。原版 tests/test_gate_floor.py 明确允许没有元素、视觉低分的点击，并强制确认删除。原版 6 项离线测试通过。插件原先在 Capture 及 FreefallTarget 锁死一个窗口编号及几何范围，遇到新窗即停止。原版应用模式跟踪进程内的可见窗口，保留进程身份与命中检查。插件还阻断了原版前台普通文字的 Unicode 事件，仅允许写 AXSelectedText。

| 上游入口和测试 | 插件入口和测试 | 状态 |
| --- | --- | --- |
| src/freefall/server/session.py 的共享判定器、decide/structured.py、safety/gate.py、tests/test_gate_floor.py | brain/pilot.py、model.js、VisionSession、FreefallPolicy、VisionTests，去除按名称缺失或不在名单就确认的兜底。保留高分与无有效评分时的原生确认，避免离线盲判 | adapted-port |
| app/Sources/FreefallClient/Capture.swift 的应用过滤、刷新与遮罩，FreefallCore/CapturePlan 和 CapturePlanTests | scripts/embedded、FreefallWindow、FreefallTarget、FreefallTests。直接使用上游按应用捕获和裁剪，校验启动时间，静止时在原过滤器内补采新图，丢弃换窗过渡帧 | adapted-port |
| ClientSession.refreshElements、AXNode.allWindows、Executor、EventPlan、EventPoster、ClientTests | FreefallControl、FreefallDriver、LocalSession、FreefallTests。单步绑定窗口、控件和映射，支持前台自绘窗口的 Unicode 输入，后台和编号控件只插入选区，避免 AXValue 全文覆盖 | adapted-port |
| FreefallClient/App 与连接、服务、状态和持久化 | 沿用插件的普通话收听、账户模型桥、一次性确认与双 Esc 取消，模型任务仍由宿主保存，不新增存储、凭证、常驻服务或客户端改动 | intentional-divergence |

不把进程切换、密码输入、遮挡误点或过期确认变成自动放行。若回退 0.1.5 会恢复单窗口限制、无名控件提示及仅 AX 的输入。仅支持 macOS，Windows 和 Linux 无原生执行器。


## 入口与验证

- direct-port。原版 StructuredDecider、SafetyGate、Brain.run、EventPlan、CGEventPoster、Executor、CaptureSource 与测试保留原始哈希。构建时对 ClientSession 和 Capture 的改动只通过 scripts/embedded 下的补丁应用于构建目录。
- adapted-port。插件普通话定稿交给 PilotSession、VisionSession，进入打包的 PilotBrain 进程。视觉评分和完成确认共用当前 OLUME 任务模型，调用串行并携带实际画面。评分缺失不会退回无图的关键词放行。预演不注入操作。只在没有派发的情况下将过期目标交回规划器。窗口、映射、焦点变化会使旧确认作废。上游默认的高风险阈值保留。
- intentional-divergence。保留本地凭据和敏感应用保护、单句文本和安全快捷键范围。仅同一进程内跟随焦点窗口，不能用此模式切换到另一个进程或整屏。独立 Gemini Live 路径仍为单窗口。未移植原版完整桌面程序或其他模型配置。
- node scripts/package.mjs --verify、sh scripts/check.sh、两轮 tsc --noEmit、swiftc -typecheck 和 node --test tests/ui.mjs tests/worker.cjs 通过。上游 Swift 与嵌入适配 114 + 54 项，JS 43 项。VisionTests 的可重复样例只验证离线逻辑，不用来证明实机效果。
- 从临时 Git 索引导出独立源码，核对 197 个文件并在隔离路径重跑。arm64、x86_64 分别用 nm 和 xcrun otool -tvV 检查，FreefallTarget.watch → ClientSession.startEmbedded、execute → submitEmbedded、ClientSession.startCapture → ScreenCapturer.start 均在签名产物可见。

## WPS 验收记录

用户改用 WPS 新建演示文稿，允许向已经配置的任务模型发送 WPS 可见画面，不更改或关闭原有文档。原腾讯会议“全部会议”面板不在本轮实测范围。由 OLUME 安装本地验收身份，选择 Pi 的多模态模型并启动插件，以 macOS 普通话朗读经真实麦克风作为测试音源。操作者只管理插件和给出任务，不向 WPS 注入输入。只查阅本插件后台任务的回执及其图像，仓库不保存任何桌面截图、用户文件、身份信息或凭据。

- 首次已安装验收版。01:47:15，语音“帮我新建一份空白的演示文稿，不要修改原文件”。后台先输出 press #2，风险分为 0。模型随后改用 press cmd+n，新图出现“新建”面板。模型给出 click 952 170，目标为演示图标，风险 0，插件暂停。未确认或代点，也未产生演示文稿。单凭通用报错无法认定走过哪一行保护。检查发现旧版命中逻辑仍按窗口编号拦截同进程弹层，且自绘命中可能没有文稿所属 AXWindow。
- 原版 Executor.clickStack 的 Swift 访问级别在临时构建补丁改为 public，函数体不变。FreefallWindow 仅处理后台和已验证的系统 Dock 整屏透明层，随后直接调用原版堆栈分类。前台命中同进程浮层和跨进程遮挡由 FreefallTests.windowBoundaries 覆盖。对应无障碍元素缺失时复查进程、敏感标签和真实命中。每次重试都从应用新画面开始。
- 从固定上游检出运行 python -m pytest -o addopts='' -q tests/test_gate*.py tests/test_safety_decider_fallback.py tests/test_decide_malformed.py tests/test_local_decider*.py，554 项通过。

- 01:57，安装版听写后依次打开新建栏、选择演示和空白演示。三次风险分均为 0，完成复核为 0.98，新文稿和原文件同时可见。本机听写错认插件名时模型要求澄清。改用短句后，封面“语音操控”和副标题的回传画面均正确，完成复核各为 0.999。语音新增第二页时，普通正文“试试这句口令”被本地规则误判为密码字段。改为“试试这句话”后成功。正文左上角两次遮挡，在插件内以文字要求改用右侧，模型自行换位置并写入指定句子。该轮不能算作自主纠偏。
- 02:03，插件发出保存快捷键，WPS 进入“另存为”，模型没有收到下一张图。只读查看窗口结构后发现在视觉模式选择应用时还要经过 Gemini 的单窗入口，控件读取失败也被当作过渡帧忽略。保留之前生成的文稿，用新包接续验收。
- adapted-port。按 SafetyGate.floor 对控件判定，去掉 FreefallPolicy 对待写正文的控件名误判，保留敏感字段、危险命令和视觉评分。通过 CaptureSource.maskRects 扫描部分露出的副窗，在执行前复查点击位置顶层窗口编号。启动时只检查选定应用是否有可采窗口，支持同进程、遮罩内的焦点对话框。超时显示最近本地拒绝原因。FreefallTests 覆盖普通正文、敏感控件、遮罩和焦点弹窗。
- intentional-divergence。通过 FreefallClient.Executor.offTarget、VisionSession、WindowSink 将遮挡交回 Brain._dispatch。按 server/dispatch.py 的恢复机制扩展到未派发、未要求且未消耗确认的点击或双击。只给两次重新观察机会，不发送遮挡者信息，持续遮挡则停止。VisionTests 覆盖重新规划与重复遮挡。

- 复测按应用选择。切换前台后的一次操作撤销，未派发旧计划。重新选择后任务已带“另存为”画面。随后改用后台模式，语音要求保存到桌面。WPS 未响应后台点击，模型据新图判定尚未保存，未宣称完成。随后用语音明确指定当前本机下载文件夹并按回车，风险分为 0，原生端仍要求确认一次。在插件面板确认后，02:28 的结果图与文件校验表明已保存。只读检查压缩包及 XML，16∶9、两页，标题、副标题、正文均存在。后台点击翻页也没生效，改用语音要求键盘翻页，模型发出 pageup，标题核验正确，完成概率 0.99。未将这些人工调整算成自主纠偏。
- 追溯回车确认。上游 safety/gate.py::assess 对未知焦点仍要求确认；之前插件 bridge 只把搜索框传给 client_focus，文件名弹出按钮未传。改用原版 LiveSupport.swift::AXSearch.focus，按 server/dispatch.py::SessionBrain.client_focus 在本机管道中向门禁传入已核验的角色、名称和对话框上下文。按帧确认进程、窗口、焦点和有效期，替代独立 WebSocket 的 after_cmd 标记，保留原版 Brain 对同轮焦点移动的判断。已知且低分的文件名回车、危险对话框和未知焦点回车分别回归。

- 最终候选。sh scripts/check.sh、node scripts/package.mjs --verify、xcrun swiftc -typecheck、两组 tsc --noEmit、node --test tests/ui.mjs tests/worker.cjs、vitest run -c vitest.config.ts、node tests/released.mjs 均通过。Swift 114+54、JS 43、宿主安装重载 1，核对 0.0.63 和 0.0.64 旧宿主合同。Apple 公证 9f9a4f7d-247f-4005-9168-488df7469452，Accepted，0 issues。验收包 65 份实装文件与本地验收归档一致，正式清单用市场身份，另外包含三张装订票据。签名程序按 arm64、x86_64 检查并实跑规划器 ping，均为 Freefall 0.2.0。
- 02:34 至 02:35。最终候选在已保存文稿上以同一轮后台语音收听运行 pagedown，画面出现正确的第二页。前两次回答只有概括，step_done 为 0.2、0.3，补入正文后为 0.99。接着语音要求打开和取消另存为，模型执行 cmd+shift+s 和 escape，完成核验各为 0.99、0.9，保存框已消失，文件内容没有变化。未点击 WPS，也没有在系统中代打键。没有用原名重复写入来复测回车。真实创建、编辑和落盘来自分阶段验收，不能声称最终包单次无人干预跑完了所有步骤。
- 仍有局限。后台坐标操作的有效性取决于应用，WPS 实测键盘可用而点击可能无效。本机普通话听写存在同音误差。真实的腾讯会议、Windows、Linux、Intel Mac 原生环境、投影设备、真人口音和无交互长任务均未覆盖。

## 公开市场及本机安装核对

- 2026-12-17 02:36，市场版本 0.1.6，发行 ID `90d95baa-720b-4fb4-a9d0-b6ca107161e2`，20,899,218 字节。公开市场按中文名、别名和插件 ID 均可查。回下载 SHA-256 为 `a018cfa55e478f2e09d6bf60cc93e4713dac662015d13acf7291827e6ca87847`，与本机构建一致。0.1.5 仍可按历史发行 ID 获取，未重新发布客户端。
- 02:38，通过当前 OLUME Next 国内版的插件管理页卸载独立验收身份，并使用正式市场更新入口安装。正式版显示 v0.1.6，启用开关为开。验收目录已移除。市场归档 68 文件与安装目录逐字节相符，额外文件仅宿主信任记录。两个架构的 PilotBrain 均响应 ready 0.2.0。三个应用的 codesign、stapler validate 和 Gatekeeper 均通过。
- 02:39，实装市场版复测。插件面板选后台操作、现有 Pi 视觉模型和 WPS Office。普通话朗读经麦克风输入“请用键盘切回第一页，检查封面标题”。市场身份的三条带图任务依次返回 press pageup、done “已切回第一页，封面标题为‘语音操控’。”、step_done 1。插件画面显示选中页次由 2/2 变为 1/2，实际封面与回复相同，未弹确认。语音“停止”后面板显示已停止本次操作。再次只读验证演示仍是两页、16:9，文件摘要无变化。未直接向 WPS 发送任何操作。
