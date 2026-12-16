import FreefallCore
import FreefallClient
import AppKit
@preconcurrency import ApplicationServices

/// 一次明确启动对应一个可见的会话。语音、模型和文字入口共用同一执行器。
@MainActor final class PilotSession {
    private let request: PilotRequest
    private let emit: (String, String) -> Void
    private let window: PilotWindow
    private let dispatcher = LiveDispatcher()
    private var input = InputArbiter()
    private var monitors: [Any] = []
    private var observer: NSObjectProtocol?
    private var transition: Task<Void, Never>?
    private var speech: PilotSpeech?
    private var epoch = 0
    private var ended = false
    private var active = false
    private var installing = false
    private var partial = false
    private var consent = false
    private var vision: VisionSession?
    private var visualApp: NSRunningApplication?
    private var confirming: Bool { dispatcher.confirming || vision?.confirming == true }
    private var background: Bool { request.engine == "background" }
    private var bound: NSRunningApplication?
    private var foreground: NSRunningApplication?
    private var online: GeminiLive?
    private var screen: LiveScreen?
    private var frames: Task<Void, Never>?
    private var guide: Bool { request.mode == "guide" }

    init(request: PilotRequest, emit: @escaping (String, String) -> Void) {
        self.request = request
        self.emit = emit
        window = PilotWindow(guide: request.mode == "guide", engine: request.engine)
        window.visualTitle = request.visualTitle
    }

    private var target: NSRunningApplication? {
        guard let app = NSWorkspace.shared.frontmostApplication,
              bound == nil || app == bound, AxisController.allows(app) else { return nil }
        return app
    }

    func start() {
        guard !ended, window.onAction == nil else { return }
        setup()
        window.tell("正在准备…")
        transition = Task { [weak self] in
            guard let self else { return }
            if let pid = request.examplePID {
                let executable = Bundle.main.bundleURL.deletingLastPathComponent()
                    .appendingPathComponent("CityGuide.app/Contents/MacOS/CityGuide").resolvingSymlinksInPath()
                guard await waitUntil({
                    guard let app = NSRunningApplication(processIdentifier: pid), AxisController.allows(app),
                          app.bundleIdentifier == "app.olume.voicepilot.example",
                          app.executableURL?.resolvingSymlinksInPath() == executable else { return false }
                    self.bound = app
                    return true
                }), let bound else { return startupFailure() }
                window.select(bound)
                guard await activate(bound) else { return startupFailure() }
            }
            guard await waitUntil({ self.window.isExposed }) else { return startupFailure() }
            transition = nil
            foreground = NSWorkspace.shared.frontmostApplication
            if request.source == "voice" {
                listen()
            } else {
                window.text = request.text
                window.edit()
                submit(request.text)
            }
        }
    }

    private func waitUntil(_ ready: () -> Bool) async -> Bool {
        for _ in 0..<50 {
            guard !ended, !Task.isCancelled else { return false }
            if ready() { return true }
            do { try await Task.sleep(for: .milliseconds(60)) } catch { return false }
        }
        return false
    }

    private func activate(_ app: NSRunningApplication) async -> Bool {
        guard AxisController.allows(app), app.isActive || app.activate(options: [.activateAllWindows]) else { return false }
        return await waitUntil { app.isActive && self.target == app }
    }

    // 只在用户从菜单明确选择时请求系统激活同一应用，不创建新实例。
    private func selectWindow(_ app: NSRunningApplication) async -> Bool {
        guard request.visual else { return await activate(app) }
        guard AxisController.allows(app), !Task.isCancelled else { return false }
        let pid = app.processIdentifier
        // 与 Freefall 私密模式共用可采集条件。这里选应用，不再套用 Gemini 的单窗口前台条件。
        func visible() -> Bool {
            !app.isHidden && !PilotWindows.candidates(FreefallWindow.windows(), pid: pid, background: true).isEmpty
        }
        if background && visible() { return true }
        let activated = background ? false : await activate(app)
        guard !Task.isCancelled, bound == app else { return false }
        if !activated || !visible() {
            guard let url = app.bundleURL, Bundle(url: url)?.bundleIdentifier == app.bundleIdentifier,
                  !app.isTerminated, bound == app else { return false }
            let config = NSWorkspace.OpenConfiguration()
            config.createsNewApplicationInstance = false
            config.activates = !background
            config.promptsUserIfNeeded = false
            guard (try? await NSWorkspace.shared.openApplication(at: url, configuration: config)) == app else {
                return false
            }
        }
        let deadline = Date().addingTimeInterval(CaptureOptions().targetWait)
        while !ended && !Task.isCancelled && !app.isTerminated && bound == app {
            if (background || target == app) && visible() { return true }
            guard Date() < deadline else { break }
            do { try await Task.sleep(for: .milliseconds(250)) } catch { return false }
        }
        return false
    }

    private func startupFailure() {
        if !Task.isCancelled { end("error") }
    }

    private func setup() {
        window.onAction = { [weak self] in self?.handle($0) }
        dispatcher.permits = { [weak self] app in
            guard let self, !ended, window.isExposed, foreground == app, target == app else { return false }
            return screen?.current ?? true
        }
        dispatcher.event = { [weak self] in self?.progress($0) }
        window.busy()
        window.orderFrontRegardless()
        emit("waiting", "")
        monitor()
    }

    #if PILOT_TEST
    var fixtureReply: ((Data) -> Void)?
    var fixtureBrain: URL?
    func startFixture(target: NSRunningApplication) {
        precondition(request.examplePID == target.processIdentifier && target.isActive)
        bound = target
        foreground = target
        window.select(target)
        setup()
        active = true
    }
    func acceptFixture(_ event: PilotSpeech.Event) { consume(event) }
    #endif

    private func handle(_ action: PilotWindow.Action) {
        guard !ended else { return }
        switch action {
        case .hidden:
            if !consent && (active || installing || dispatcher.busy || online != nil || vision != nil) { cancel() }
        case .stop: cancel()
        case .listen:
            if active { pause("已暂停。点「开始收听」继续。") } else { listen() }
        case .install: listen(install: true)
        case .run: submit(window.text)
        case .select: select(window.target)
        case .cloud: if !request.visual { connect() }
        case .confirm:
            if let vision, vision.confirming, window.isExposed {
                window.busy()
                window.text = ""
                vision.approve()
                return
            }
            guard dispatcher.confirming, window.isExposed else { return }
            window.busy()
            window.text = ""
            dispatcher.approve()
        case .back: interrupt("已取消此次操作。")
        }
    }

    private func select(_ app: NSRunningApplication?) {
        let resume = active
        reset()
        bound = app
        window.busy()
        transition = Task { [weak self] in
            guard let self else { return }
            if let app, !(await selectWindow(app)) {
                if !Task.isCancelled { pause("没找到可用窗口。请将目标窗口打开并切到前台，再重新选择。") }
                return
            }
            guard !Task.isCancelled else { return }
            transition = nil
            foreground = NSWorkspace.shared.frontmostApplication
            if resume { listen() }
            else { pause("目标已切换。请核对文字再执行，或开始收听。") }
        }
    }

    private func listen(install: Bool = false) {
        guard !ended, !active, speech == nil, window.isExposed else { return }
        if !install && !AXIsProcessTrusted() {
            let option = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([option: true] as CFDictionary)
            return pause("请在系统设置的「辅助功能」中允许言出法随，再点「开始收听」。")
        }
        foreground = NSWorkspace.shared.frontmostApplication
        installing = install
        window.busy()
        window.text = ""
        window.tell(install ? "正在准备普通话模型…" : "正在连接麦克风…")
        let token = epoch
        let stream = PilotSpeech(visible: { [weak window] in window?.isExposed == true }) { [weak self] event in
            guard let self, self.epoch == token else { return }
            self.consume(event)
        }
        if online != nil {
            stream.pcm16 = { [weak self] pcm in
                Task { @MainActor [weak self] in
                    guard let self, self.epoch == token, self.active, !self.dispatcher.confirming else { return }
                    if self.screen?.current == true { self.online?.sendAudio(pcm) }
                    else { self.pause("共享窗口已变化，实时连接已断开。") }
                }
            }
        }
        stream.freeform = request.visual
        speech = stream
        stream.start(install ? .install : .live)
    }

    private func consume(_ event: PilotSpeech.Event) {
        guard !ended else { return }
        switch event {
        case .listening:
            active = true
            window.live(cloud: online != nil)
            window.tell(target.map { "正在收听。当前应用为「\($0.localizedName ?? "")」，说“停止”结束。" }
                ?? "请切到目标应用，或从上方菜单选择。说“停止”结束。")
            emit("listening", "")
            if request.visual {
                if let app = eligibleVisualApp { prepareVision(app) }
                else { window.tell("请先切到目标应用或从上方选择。说“停止”结束。") }
            }
        case .transcript(let text):
            if active && !confirming {
                partial = true
                window.text = text
            }
        case .utterance(let text):
            partial = false
            if active && online == nil && transition == nil && !confirming { submit(text) }
        case .halt: cancel()
        case .finishing: break
        case let .ended(message, offer):
            pause(message ?? "收听已结束。", offer: offer)
        }
    }

    private func submit(_ text: String) {
        guard !ended, window.isExposed, !confirming, transition == nil,
              foreground == NSWorkspace.shared.frontmostApplication else { return }
        if !active, LiveUtterance.isStop(text) { return cancel() }
        if !guide, bound == nil, online == nil, request.examplePID == nil,
           !dispatcher.busy, transition == nil, let name = PilotOpen.name(text),
           !request.visual || (vision == nil && request.engine != "preview" &&
            (PilotOpen.systemApp(name) != nil || text.hasPrefix("切到") || text.hasPrefix("切换到"))) {
            switchTo(name)
            return
        }
        if request.visual {
            if vision == nil, let app = eligibleVisualApp { prepareVision(app) }
            guard let vision else {
                if eligibleVisualApp == nil {
                    window.tell("请先切到目标窗口或在上方选择应用，再发出指令。")
                    emit(active ? "listening" : "waiting", "")
                }
                return
            }
            vision.submit(text)
            return
        }
        guard let target else {
            window.tell("请切到可操作的普通应用窗口，或在上方选择应用。")
            emit(active ? "listening" : "waiting", "")
            return
        }
        if ["有哪些按钮", "我能点什么", "能点什么", "有哪些控件"].contains(PilotParser.clean(text)) {
            showControls(in: target)
            return
        }
        do {
            let plan = try LiveDispatcher.Plan(text: text, guide: guide, target: target)
            try dispatcher.enqueue(plan)
        } catch {
            window.tell(error.localizedDescription)
        }
    }

    // 与 Freefall 的 AX 目标提示相同，只按需列出控件名，不将名称当作指令。
    private func showControls(in app: NSRunningApplication) {
        guard !dispatcher.busy, let original = LiveScreen.Window.front(app) else { return }
        transition = Task { [weak self] in
            guard let self else { return }
            defer { if !Task.isCancelled { transition = nil } }
            do {
                let names = try await AxisController().visibleControls(in: app).map(\.label)
                guard !Task.isCancelled, foreground == app, original == LiveScreen.Window.front(app) else { return }
                let ordinary = names.filter { !AxisRisk.externalEffect([$0]) && $0.count <= 24 }
                let labels = ordinary.prefix(10).joined(separator: "、")
                window.text = labels
                window.tell(labels.isEmpty ? "当前窗口没有可识别的常用控件。" : "可以说“点击”或“指出”，再加上控件名称。")
            } catch {
                if !Task.isCancelled { window.tell("无法读取当前窗口的控件。") }
            }
        }
    }

    private func switchTo(_ name: String) {
        let resume = active
        window.tell("正在切换到「" + name + "」…")
        transition = Task { [weak self] in
            guard let self else { return }
            defer { if !Task.isCancelled { transition = nil } }
            do {
                let app = try await PilotOpen.open(name)
                try Task.checkCancellation()
                guard await activate(app) else { throw PilotError("目标应用无法切到前台。") }
                guard !Task.isCancelled else { return }
                foreground = app
                if resume {
                    transition = nil
                    reset()
                    listen()
                } else {
                    window.text = ""
                    progress(.idle("已切换到「" + name + "」。"))
                }
            } catch {
                if !Task.isCancelled { window.tell("未能切换应用。请先打开目标应用或从上方菜单选择。") }
            }
        }
    }

    private func progress(_ event: LiveDispatcher.Event) {
        guard !ended else { return }
        switch event {
        case .working(let summary):
            if !active { window.busy() }
            else { window.live(cloud: online != nil) }
            window.tell(summary)
            emit("working", "")
        case let .confirm(reason, app):
            window.review(reason, app: app.localizedName ?? "目标应用")
            window.tell("请核对目标与操作。只能在此处手动确认，说“停止”可结束。")
            emit("confirming", "")
        case let .reply(id, ok):
            online?.reply(id: id, success: ok, message: "")
        case .idle(let message):
            if active {
                window.live(cloud: online != nil)
                emit("listening", "")
            } else {
                window.text = ""
                window.edit()
                emit("ready", "")
            }
            window.tell(message)
        }
    }

    private func interrupt(_ message: String) {
        let resume = active && online == nil
        if online != nil { return pause(message + " 已断开 Gemini Live。") }
        reset()
        window.text = ""
        if resume { listen() }
        else { progress(.idle(message)) }
    }

    private func pause(_ message: String, offer: Bool = false) {
        guard !ended else { return }
        reset()
        window.edit(offerInstallation: offer)
        window.tell(message)
        emit("paused", "")
    }

    private func reset() {
        epoch += 1
        transition?.cancel()
        transition = nil
        if active { window.text = "" }
        active = false
        partial = false
        installing = false
        speech?.finish()
        speech = nil
        frames?.cancel()
        frames = nil
        online?.close()
        online = nil
        screen = nil
        vision?.stop()
        vision = nil
        visualApp = nil
        dispatcher.clear()
    }

    func cancel() { end("cancelled") }

    private func end(_ phase: String) {
        guard !ended else { return }
        ended = true
        reset()
        monitors.forEach { NSEvent.removeMonitor($0) }
        monitors.removeAll()
        if let observer { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
        if consent { NSApp.abortModal() }
        window.onAction = nil
        window.orderOut(nil)
        emit(phase, "")
    }
}

extension PilotSession {
    private func monitor() {
        observer = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] note in
            let next = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            MainActor.assumeIsolated { self?.changedApp(next) }
        }
        let mask: NSEvent.EventTypeMask = [.keyDown, .leftMouseDown, .rightMouseDown, .scrollWheel, .leftMouseDragged]
        if let local = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { [weak self] event in
            if event.keyCode == Keys.escapeKeyCode { self?.observe(event) }
            return event
        }) { monitors.append(local) }
        if let other = NSEvent.addGlobalMonitorForEvents(matching: mask, handler: { [weak self] in self?.observe($0) }) {
            monitors.append(other)
        }
    }

    private func changedApp(_ front: NSRunningApplication?) {
        guard !ended, !consent, transition == nil, front != foreground else { return }
        foreground = front
        guard !installing else { return }
        if vision != nil {
            if background { return }
            return pause("已停止共享原窗口。选择新目标后可继续。")
        }
        if online != nil { return pause("共享窗口已变化，已断开 Gemini Live。") }
        if active || speech != nil {
            // 清空分析器，包括尚未定稿的上一句，禁止跨应用重放。
            reset()
            if bound != nil && target == nil { return pause("目标已离开前台。切回目标后可继续收听。") }
            listen()
        } else if dispatcher.busy {
            interrupt("目标应用已变化，已取消操作。")
        }
    }

    private func observe(_ event: NSEvent) {
        guard !ended, !consent else { return }
        let kind: ObservedInput.Kind
        switch event.type {
        case .keyDown:
            if event.isARepeat { return }
            kind = .keyDown
        case .scrollWheel: kind = .scroll
        case .leftMouseDragged: kind = .mouseDrag
        default: kind = .mouseDown
        }
        let key = kind == .keyDown && event.keyCode == Keys.escapeKeyCode ? Keys.escapeKeyCode : nil
        let sample = ObservedInput(kind: kind, keyCode: key,
                                   userData: event.cgEvent?.getIntegerValueField(.eventSourceUserData) ?? 0,
                                   time: event.timestamp)
        let otherApp = background && visualApp != nil && foreground != visualApp
        let busy = dispatcher.busy || (!otherApp && (partial || vision?.busy == true)) ||
            online != nil || (active && transition != nil)
        switch input.observe(sample, agentBusy: busy) {
        case .ignore: break
        case .interrupt: interrupt("已由你接管，后续操作已取消。")
        case .killAll: cancel()
        }
    }

    // 对应 Freefall AppState.setLive。每次入云都重新授权，不保存密钥，不捕获整个桌面。
    private func connect() {
        guard online == nil, active, !dispatcher.busy, let app = target else {
            return window.tell("请先切到目标窗口，等当前操作结束后再连接。")
        }
        reset()
        window.busy()
        consent = true
        let key = window.requestCloudKey(for: app.localizedName ?? "当前应用")
        consent = false
        guard !ended else { return }
        guard let key else { return pause("已取消连接。点「开始收听」可在本机继续。") }
        bound = app
        window.select(app)
        let token = epoch
        transition = Task { [weak self] in
            guard let self else { return }
            guard await activate(app), window.isExposed, epoch == token else {
                if epoch == token { pause("目标不可用，已取消连接。") }
                return
            }
            foreground = app
            transition = nil
            do {
                screen = try LiveScreen(target: app)
                let provider = GeminiLive { [weak self] event in
                    guard let self, self.epoch == token else { return }
                    self.receive(event)
                }
                online = provider
                window.tell("正在连接 Gemini Live…")
                provider.connect(key: key)
            } catch { pause(error.localizedDescription) }
        }
    }

    private func receive(_ event: GeminiLive.Event) {
        guard !ended, let online, let screen else { return }
        switch event {
        case .connected:
            frames = Task { [weak self] in
                do {
                    while !Task.isCancelled, let self, self.online === online {
                        guard screen.current, window.isExposed else {
                            return pause("共享窗口已变化，已断开 Gemini Live。")
                        }
                        if !dispatcher.confirming, let jpeg = try await screen.frame() {
                            guard !Task.isCancelled, self.online === online else { return }
                            if screen.current && !dispatcher.confirming {
                                online.sendFrame(jpeg)
                                if speech == nil && self.online === online { listen() }
                            }
                        }
                        try await Task.sleep(for: .seconds(1))
                    }
                } catch {
                    guard !Task.isCancelled, self?.online === online else { return }
                    self?.pause("无法安全获取当前窗口，已断开 Gemini Live。")
                }
            }
        case let .call(id, actions):
            guard screen.current, active, let target, !dispatcher.confirming else {
                return online.reply(id: id, success: false, message: "")
            }
            do {
                let plan = try LiveDispatcher.Plan(actions: actions, guide: guide, target: target)
                try dispatcher.enqueue(plan, call: id)
            } catch {
                online.reply(id: id, success: false, message: "")
                window.tell(error.localizedDescription)
            }
        case .interrupted:
            if dispatcher.busy { interrupt("已中断，等待新指令。") }
        case .message(let text):
            if !dispatcher.confirming { window.tell(text) }
        case .failed(let message): pause(message)
        }
    }
}

extension PilotSession {
    // 助手从 OLUME 打开。未主动选择时绝不把启动页当成共享目标。
    private var eligibleVisualApp: NSRunningApplication? {
        if background, let bound, AxisController.allows(bound) { return bound }
        guard let app = target else { return nil }
        if bound == nil && app.bundleIdentifier?.lowercased().hasPrefix("com.olume.next") == true { return nil }
        return app
    }

    func receive(_ result: ModelReply) { vision?.receive(result) }

    private func prepareVision(_ app: NSRunningApplication) {
        guard vision == nil, !ended, window.isExposed else { return }
        guard AXIsProcessTrusted() else {
            let option = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([option: true] as CFDictionary)
            return pause("请在系统设置的「辅助功能」中允许言出法随，再试一次。")
        }
        do {
            let screen = try FreefallTarget(app: app, background: background, guide: guide, panel: window)
            var brain = VisionProcess.executable
            var write: (Data) -> Void = { FileHandle.standardOutput.write($0 + Data([10])) }
            #if PILOT_TEST
            if let fixtureBrain, let fixtureReply, app.bundleIdentifier == "app.olume.voicepilot.example" {
                brain = fixtureBrain
                write = fixtureReply
            }
            #endif
            let session = VisionSession(target: screen, request: request, executable: brain,
                                        visible: { [weak window] in window?.isExposed == true },
                                        send: write,
                                        publish: { [weak self] in self?.visionProgress($0) })
            visualApp = app
            vision = session
            window.select(app)
            if active {
                session.watch()
                window.tell("正在看「" + (app.localizedName ?? "所选窗口") + "」。直接说出目标，说“停止”结束。")
            }
        } catch {
            pause((error as? PilotError)?.errorDescription ?? "无法共享这个窗口，请重新选择。")
        }
    }

    private func visionProgress(_ event: VisionSession.Event) {
        guard !ended, let app = visualApp else { return }
        switch event {
        case let .working(status):
            progress(.working(status))
        case let .confirm(reason):
            progress(.confirm(reason, app))
        case let .idle(label, summary):
            progress(.idle(label))
            if !partial { window.text = summary }
        case let .failed(message):
            #if PILOT_TEST
            if fixtureReply != nil { print("视觉流程已暂停", message) }
            #endif
            pause(message)
        }
    }
}
