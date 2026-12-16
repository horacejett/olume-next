import AppKit
@preconcurrency import ApplicationServices

@MainActor
final class PilotSession {
    private let request: PilotRequest
    private let emit: (String, String) -> Void
    private let window: PilotWindow
    private let axis = AxisController()
    private let access = PilotAccess<NSRunningApplication>()
    private var plan: PilotSessionPlan<NSRunningApplication>?
    private var speech: PilotSpeech?
    private var work: Task<Void, Never>?
    private var idle: Task<Void, Never>?
    private var localEscape: Any?
    private var globalEscape: Any?
    private var killSwitch = KillSwitch()
    private var voice: Bool
    private var completedRound = false
    private var ended = false

    init(request: PilotRequest, emit: @escaping (String, String) -> Void) {
        self.request = request
        self.emit = emit
        voice = request.source == "voice"
        window = PilotWindow(guide: request.mode == "guide")
    }

    func start() {
        guard !ended, window.onAction == nil else { return }
        guard ["guide", "assist"].contains(request.mode), ["text", "voice"].contains(request.source) else {
            return end("error", "无法识别这次请求。")
        }
        window.onAction = { [weak self] action in self?.handle(action) }
        window.text = request.text
        window.edit()
        window.orderFrontRegardless()
        localEscape = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.keyCode != 53 { return event }
            self?.escape(event)
            if let editor = event.window?.firstResponder as? NSTextView, editor.hasMarkedText() { return event }
            return nil
        }
        resetIdleTimer()
        if voice, #available(macOS 26, *) {
            window.tell("点「开始听写」说出指令，或直接键入文字。")
        } else if voice {
            voice = false
            window.tell("听写需要 macOS 26 或更高版本，请键入指令。")
        } else {
            window.tell("选择目标应用，再预览要执行的指令。")
        }
        emit("waiting", "请在「言出法随」窗口选择应用并预览指令。")
    }

    func cancel() { end("cancelled", "已停止。") }

    private func handle(_ action: PilotWindow.Action) {
        guard !ended else { return }
        if action == .stop { return cancel() }
        if action == .hidden {
            speech?.finish("面板已隐藏，语音任务已停止。请重新开始或键入指令。")
            return
        }
        guard work == nil else { return }
        resetIdleTimer()
        switch action {
        case .activity, .stop, .hidden: break
        case .listen where plan == nil:
            if let speech { speech.stopListening() }
            else { startSpeech(.listen) }
        case .install where plan == nil && speech == nil:
            startSpeech(.install)
        case .preview where plan == nil && speech == nil:
            preview()
        case .showTarget:
            guard let plan, !plan.executing, window.isExposed, window.target == plan.target,
                  AxisController.allows(plan.target), !plan.target.isTerminated else { return }
            if plan.target.activate(options: []) {
                window.tell("请核对前台窗口和这一步的内容，再点「确认这一步」。")
            } else {
                window.tell("请手动切换到所选应用，再点「确认这一步」。")
            }
        case .confirm:
            if let plan { confirm(plan) }
        case .back:
            if let plan { edit(plan.index == 0 ? "请修改指令，再重新预览。" : "已放弃后续步骤。之前完成的操作仍然保留。") }
        case .done where completedRound:
            end("completed", "已完成。")
        default: break
        }
    }

    private func startSpeech(_ intent: PilotSpeech.Intent) {
        guard window.isExposed else { return }
        let prefix = window.text
        switch intent {
        case .listen:
            window.dictating(requesting: true)
            window.tell("正在检查本机普通话模型。可用时会请求麦克风权限。")
        case .install:
            window.busy()
            window.tell("系统正在安装普通话模型，请保持联网。麦克风未开启。")
        }
        let speech = PilotSpeech(visible: { [weak window] in window?.isExposed == true }) { [weak self] event in
            guard let self, !self.ended else { return }
            self.resetIdleTimer()
            switch event {
            case .listening:
                self.voice = true
                self.window.dictating(requesting: false)
                self.window.tell("正在听写。说完请点「结束听写」，再核对文字。")
                self.emit("listening", "正在本机听写普通话。")
            case .transcript(let text):
                self.window.text = prefix + text
            case .finishing:
                self.window.busy()
                self.window.tell("麦克风已关闭，正在整理文字…")
            case .ended(let message, let offerInstallation):
                self.speech = nil
                self.window.edit(completed: self.completedRound, offerInstallation: offerInstallation)
                let hint = self.window.text == prefix ? "没有听到指令，请重试或键入文字。" : "请核对文字，再点「预览」。"
                self.window.tell(message ?? hint)
                self.emit("waiting", "请在「言出法随」窗口核对指令。")
            }
        }
        self.speech = speech
        speech.start(intent)
    }

    private func preview() {
        guard let target = window.target, !target.isTerminated, AxisController.allows(target) else {
            return window.tell("请选择一个可用的目标应用。")
        }
        do {
            plan = try PilotSessionPlan(text: window.text, guide: request.mode == "guide", target: target,
                                        validate: AxisRules.validate)
            if request.mode == "guide" || access.permits(target) { return showStep() }
            window.busy()
            window.tell("请通过 Mac 身份验证。验证后仍需逐步确认，切换应用要重新验证。")
            work = Task { [weak self] in
                guard let self, !self.ended else { return }
                let allowed = await self.access.authorize(target, using: MacPresence())
                guard !self.ended else { return }
                self.work = nil
                guard allowed, !target.isTerminated, self.window.target == target else {
                    return self.edit("未通过验证或目标已改变。本次未执行操作，可重新预览。")
                }
                self.showStep()
            }
        } catch {
            window.tell(error.localizedDescription)
        }
    }

    private func showStep() {
        guard let plan, let summary = plan.summary else { return }
        window.review(summary, step: plan.index + 1, total: plan.total)
        window.tell("点「显示应用」切到目标窗口。确认后使用辅助功能，执行时连按两次 Esc 可停止。")
        emit("waiting", "请在 Mac 上核对并确认当前步骤。")
    }

    private func confirm(_ plan: PilotSessionPlan<NSRunningApplication>) {
        guard !plan.executing, window.isExposed else { return }
        guard !plan.target.isTerminated, window.target == plan.target, AxisController.allows(plan.target) else {
            return edit("目标应用已变化，请重新选择。")
        }
        guard plan.guide || access.permits(plan.target) else { return cancel() }
        guard AXIsProcessTrusted() else {
            let option = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([option: true] as CFDictionary)
            window.tell("请在「隐私与安全性」的「辅助功能」中允许访问，回到目标应用后再确认。")
            return
        }
        do {
            let action = try plan.confirm(frontmost: NSWorkspace.shared.frontmostApplication)
            window.busy()
            window.tell("正在执行已确认的步骤…")
            emit("working", "正在执行已确认的步骤。")
            monitorEscapeOutsidePanel()
            work = Task { [weak self] in await self?.execute(action, plan: plan) }
        } catch {
            window.tell(error.localizedDescription)
        }
    }

    private func execute(_ action: PilotAction, plan: PilotSessionPlan<NSRunningApplication>) async {
        guard !ended else { return }
        do {
            try Task.checkCancellation()
            guard window.isExposed, plan.guide || access.permits(plan.target) else { return cancel() }
            let message = try await axis.perform(action, in: plan.target, guide: plan.guide)
            try Task.checkCancellation()
            if case .show = action {
                window.tell(message)
                try await Task.sleep(for: .seconds(3))
            }
            try Task.checkCancellation()
        } catch {
            guard !ended else { return }
            // 失败后只显示本机详情。涉及写入的步骤清空草稿，防止误重放。
            if !plan.guide { self.plan = nil }
            return edit(error.localizedDescription)
        }
        plan.succeeded()
        resetIdleTimer()
        guard plan.done else {
            clearStep()
            return showStep()
        }
        guard voice else { return end("completed", "已完成所有确认的步骤。") }
        completedRound = true
        edit("已完成。可以继续输入下一条指令，或点「结束」。")
    }

    private func edit(_ message: String) {
        clearStep()
        window.text = plan?.draft ?? ""
        plan = nil
        window.edit(completed: completedRound)
        window.tell(message)
        emit("waiting", "请在「言出法随」窗口查看结果。")
    }

    private func resetIdleTimer() {
        idle?.cancel()
        idle = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(120)) }
            catch { return }
            guard let self else { return }
            if self.completedRound, self.plan == nil, self.speech == nil, self.window.text.isEmpty {
                self.end("completed", "已完成。")
            } else {
                self.end("cancelled", "超过两分钟没有操作，已停止。")
            }
        }
    }

    // 全局 Esc 只在用户确认且系统已准许辅助功能后监听，不记录其他按键。
    private func monitorEscapeOutsidePanel() {
        globalEscape = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.keyCode == 53 { self?.escape(event) }
        }
    }

    private func clearStep() {
        if let globalEscape { NSEvent.removeMonitor(globalEscape) }
        globalEscape = nil
        axis.clear()
        work = nil
    }

    private func escape(_ event: NSEvent) {
        guard !event.isARepeat else { return }
        if killSwitch.onEscape(at: event.timestamp) { cancel() }
    }

    private func end(_ phase: String, _ message: String) {
        guard !ended else { return }
        ended = true
        idle?.cancel()
        work?.cancel()
        speech?.finish()
        speech = nil
        clearStep()
        access.stop()
        plan = nil
        if let localEscape { NSEvent.removeMonitor(localEscape) }
        localEscape = nil
        window.onAction = nil
        window.text = ""
        window.orderOut(nil)
        emit(phase, message)
    }
}
