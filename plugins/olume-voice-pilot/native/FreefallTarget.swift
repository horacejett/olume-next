// Freefall v0.2.0 e92774592，MIT，见 vendor/freefall/LICENSE。
// OLUME 只绑定获准的应用并转交模型请求。帧、控件表、动作队列、标注和释放由原版会话管理。
import AppKit
import FreefallCore
import FreefallClient

@MainActor final class FreefallTarget {
    private weak var panel: PilotWindow?
    private var target: FreefallWindow
    private var bounds = CGRect.zero
    private let poster: FreefallPoster
    private let client: ClientSession
    private let overlay = OverlayController()
    private var overlayVisible = false
    private var expiry: Task<Void, Never>?
    private var stopped = false
    private var failure: ((Error) -> Void)?
    private var frames: [UInt32: (frame: CapturedFrame, target: FreefallWindow, bounds: CGRect)] = [:]
    private var sequence = FreefallSequence()
    private var mapping: Mapping?
    private var table: String?
    private var rows: [FreefallEntry] = []
    private var focus: AXUIElement?
    private var window: AXUIElement?
    private var selection: AxisEditing?
    private var approval = FreefallApproval<FreefallIdentity>()
    private var lastDelivered = 0
    private var waitingSince: Double = 0
    private var reader: CheckedContinuation<FreefallFrame, Error>?
    private var timeout: Task<Void, Never>?
    private var frameIssue: PilotError?
    private var action: (id: String, result: CheckedContinuation<AxisOutcome, Error>)?

    init(app: NSRunningApplication, background: Bool, guide: Bool, panel: PilotWindow) throws {
        self.panel = panel
        let bound = try FreefallWindow(app: app, background: background, guide: guide)
        target = bound
        var config = SessionConfig()
        config.targetApp = bound.bundle
        config.mode = bound.mode
        config.driveConsent = bound.mode == .drive
        config.captureMode = .app
        config.capture.expectedProcess = bound.process
        config.capture.heartbeat = 0.5
        config.flyToTargets = false
        config.inputTap = false // PilotSession 已监听本机接管与双 Esc。
        config.staleMs = 0
        poster = FreefallPoster(target: background ? .process(bound.pid) : .system, poster: CGEventPoster()) { _ in false }
        overlay.setVisibleToCapture(false)
        overlay.drawing.setVisibleToModel(false)
        overlay.model.followPointer = false
        client = ClientSession(config: config, overlay: overlay, poster: poster)
        client.executor.preferAX = false
        client.embeddedReadElements = { [weak self] mapping in
            do {
                let snapshot = try bound.focused()
                let tree = try FreefallTree(target: snapshot.target, frame: snapshot.bounds)
                let entries = try tree.table(mapping)
                guard try snapshot.target.bounds() == snapshot.bounds else { throw FreefallFailure.stale }
                return entries
            } catch let error as PilotError {
                // 换窗仍会自动重试。只在最终超时时显示本地原因，避免把安全拒绝误报为无画面。
                Task { @MainActor [weak self] in self?.frameIssue = error }
                throw error
            }
        }
        client.events.frame = { [weak self] frame in self?.received(frame) }
        client.embeddedElements = { [weak self] seq, id, rows in self?.paired(seq, id, rows) }
        client.events.commandDone = { [weak self] cmd, out in self?.completed(cmd.cmd_id, out) }
    }

    var current: Bool {
        !stopped && AxisController.allows(target.app) && (try? target.validateApp()) != nil
    }

    func watch(_ failed: @escaping (Error) -> Void) {
        guard !stopped, failure == nil else { return }
        failure = failed
        client.startEmbedded { [weak self] message in self?.fail(PilotError(message)) }
        overlay.model.onStop = { [weak self] in self?.fail(PilotError("已停止操作。")) }
    }

    private func received(_ frame: CapturedFrame) {
        guard !stopped else { return }
        guard current else { return fail(FreefallFailure.stale) }
        guard frame.jpeg.count < 500 * 1024 else { return fail(PilotError("应用画面过大，请缩小窗口后重试。")) }
        // 上游会合并未读的 AX 请求。短暂失焦或换窗只丢弃过渡帧，不能沿用旧坐标。
        guard (frame.windows ?? 0) > 0, let snapshot = try? target.focused(),
              frame.mapping.covers(snapshot.bounds) else { return invalidateFrame() }
        frames[frame.seq] = (frame, snapshot.target, snapshot.bounds)
        if frames.count > 12, let oldest = frames.keys.min() { frames[oldest] = nil }
    }

    private func invalidateFrame() {
        frames.removeAll()
        approval.invalidate()
        sequence.invalidate()
    }

    private func paired(_ seq: UInt32, _ id: String, _ entries: [FreefallEntry]) {
        guard !stopped, let (frame, observed, box) = frames[seq] else { return }
        frames = frames.filter { $0.key > seq }
        guard current else { return fail(FreefallFailure.stale) }
        guard (try? observed.bounds()) == box, let tree = try? FreefallTree(target: observed, frame: box)
        else { return invalidateFrame() }
        do {
            try Task.checkCancellation()
            let moved = observed.id != target.id || box != bounds || mapping != frame.mapping
            target = observed
            bounds = box
            let focused = tree.application.focused
            let editing = focused?.selection
            let structural = moved || table != id || window != tree.window.element || focused?.element != focus || editing != selection
            var motion = frame.changedRect.flatMap { $0.isEmpty ? nil : $0 }
            // 自绘画布可能只向 AX 暴露窗口级焦点。结构稳定且只有单列光标闪烁时允许输入。
            if let rect = motion, !structural, editing?.range.length ?? 0 == 0,
               FreefallSequence.caret(rect, in: focused?.frame ?? box, mapping: frame.mapping,
                                      insertionX: focused?.insertionX) {
                motion = nil
            }
            let changed = structural || motion.map { !FreefallSequence.small($0, in: frame.mapping) } == true
            let n = sequence.record(changed: changed, motion: motion, seq: Int(seq))
            if changed { approval.invalidate() }
            table = id
            rows = entries
            window = tree.window.element
            focus = focused?.element
            selection = editing
            guard reader != nil, frame.ts >= waitingSince else { return }
            let elements = entries.map { row in
                var info = row.info
                info.enabled = row.snapshot.enabled
                return info
            }
            var packet = FreefallFrame(seq: n, jpeg: frame.jpeg, width: frame.width, height: frame.height,
                                       elements: elements, changed: !sequence.accepts(lastDelivered), app: target.name)
            if let focused, let field = entries.first(where: { $0.ref.element == focused.element }),
               let number = field.info.n {
                packet.editing = editing?.hint(number)
            }
            lastDelivered = n
            mapping = frame.mapping
            frameIssue = nil
            timeout?.cancel()
            reader?.resume(returning: packet)
            reader = nil
        } catch { fail(error) }
    }

    func observe() async throws -> Data {
        try Task.checkCancellation()
        guard current, reader == nil, failure != nil else { throw FreefallFailure.stale }
        waitingSince = client.clock.now()
        var packet: FreefallFrame = try await withCheckedThrowingContinuation { continuation in
            reader = continuation
            timeout = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(8)) } catch { return }
                guard let self else { return }
                fail(frameIssue ?? PilotError("没有收到所选窗口的新画面，请重新选择目标。"))
            }
        }
        // 复用 ClientSession.publishState 的焦点读取。只在请求的帧上读取，
        // 不启动额外轮询。切窗、换焦点或过期时不给原版 SafetyGate 提供焦点证据。
        if let focus, let window {
            let app = target.app
            let report = await Task.detached(priority: .userInitiated) { AXSearch.focus(of: app) }.value
            try Task.checkCancellation()
            guard current else { throw FreefallFailure.stale }
            if let report, !report.title.isEmpty, !report.role.isEmpty,
               sequence.accepts(packet.seq), self.window == window, self.focus == focus,
               let node = AXNode.application(pid: target.pid).focused, node.element == focus,
               node.pid == target.pid, node.role == report.role, !node.isSecure,
               node.relatedNode(kAXWindowAttribute)?.element == window,
               !AxisRules.sensitive([report.title, report.context]) {
                packet.axFocus = ["role": report.role, "title": report.title, "dialog": report.context]
            }
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return try encoder.encode(packet)
    }

    func execute(_ line: String, seq: Int, approved: Bool, forceConfirmation: Bool = false) async throws -> AxisOutcome {
        try Task.checkCancellation()
        guard current, action == nil, let mapping else { throw FreefallFailure.stale }
        guard sequence.accepts(seq) else {
            if approved { throw FreefallFailure.stale }
            throw FreefallPointChanged()
        }
        let command = try FreefallPolicy.parse(line, mapping: mapping, guide: target.mode == .guide)
        var moved = false
        if target.mode == .drive, command.isMutating, let point = command.point {
            let position = mapping.toGlobal(Double(point.x), Double(point.y))
            moved = try panel?.makeRoom(x: position.x, y: position.y) == true
        }
        // AppKit 移动浮窗后，系统命中测试可能仍指向原位置。等原版流的新帧与控件表配对后再核验。
        if approved || moved { _ = try await observe() }
        try Task.checkCancellation()
        var ticket = approval
        approval.invalidate()
        guard current, let table else { throw FreefallFailure.stale }
        if self.mapping != mapping || (try? target.bounds()) != bounds || !sequence.accepts(seq) || sequence.affected(seq, command: command) {
            if approved { throw FreefallFailure.stale }
            throw FreefallPointChanged()
        }
        let tree = try FreefallTree(target: target, frame: bounds)
        guard tree.window.element == window else {
            if approved { throw FreefallFailure.stale }
            throw FreefallPointChanged()
        }
        let (node, hitWindow) = try resolve(command, tree: tree, mapping: mapping)
        let control = try node.map(tree.control)
        var destination: FreefallControl?
        if case let .drag(_, _, x, y) = command {
            let end = mapping.toGlobal(Double(x), Double(y))
            guard let hit = try tree.hit(CGPoint(x: end.0, y: end.1)) else { throw FreefallFailure.unavailable }
            destination = try tree.control(hit)
        }
        let identity = FreefallIdentity(line: line, seq: seq, force: forceConfirmation, window: tree.window.element,
                                        hitWindow: hitWindow, focus: tree.application.focused?.element,
                                        control: control, destination: destination)
        var prompt = try FreefallPolicy.confirmation(command, role: control?.snapshot.role ?? "",
                                                    labels: (control?.labels ?? []) + (destination?.labels ?? []), editing: control?.selection,
                                                    subrole: control?.subrole ?? "")
        if forceConfirmation && prompt == nil { prompt = FreefallPolicy.forcedPrompt(command, labels: control?.labels ?? []) }
        if let message = try ticket.validate(identity, approved: approved, prompt: prompt) {
            approval = ticket
            return .confirmation(message)
        }
        guard current, tree.application.focused?.element == identity.focus, try node.map(tree.control) == control
        else { throw FreefallFailure.stale }
        try Task.checkCancellation()
        let permission = FreefallPermission(target: target, identity: identity, frame: bounds, node: node)
        poster.permits = permission.permits
        client.embeddedBeforeExecute = permission.check
        if target.mode == .drive, let shot = command.point {
            let pos = mapping.toGlobal(Double(shot.x), Double(shot.y))
            client.executor.windowStack = { [target, bounds] in
                guard (try? target.bounds()) == bounds else { return nil }
                return FreefallWindow.clickStack(FreefallWindow.windows(), pid: target.pid,
                                                 background: false, point: CGPoint(x: pos.0, y: pos.1))
            }
        }
        if command.isShow && !overlayVisible {
            overlay.show()
            overlayVisible = true
        }
        let id = UUID().uuidString
        return try await withCheckedThrowingContinuation { pending in
            action = (id, pending)
            if !client.submitEmbedded(line, id: id, seq: UInt32(seq), table: table) {
                action = nil
                client.embeddedBeforeExecute = nil
                // 原版帧或控件表已变更，指令尚未入队，允许未确认的计划取新图重试。
                if !approved && current {
                    pending.resume(throwing: FreefallPointChanged())
                } else {
                    pending.resume(throwing: FreefallFailure.stale)
                }
            }
        }
    }

    private func completed(_ id: String, _ result: ExecOutcome) {
        guard let pending = action, id == pending.id else { return }
        action = nil
        client.embeddedBeforeExecute = nil
        if !current { pending.result.resume(throwing: FreefallFailure.stale) }
        else if result.ok { pending.result.resume(returning: .completed("已在所选窗口执行。")) }
        else if result.error == "stale_target" { pending.result.resume(throwing: FreefallPointChanged()) }
        else if result.error == "window_changed" || result.error == "no_target_app" {
            pending.result.resume(throwing: FreefallFailure.stale)
        } else if result.via == "none", result.error?.hasPrefix("off_target_window") == true {
            pending.result.resume(throwing: FreefallPointObscured())
        } else {
            pending.result.resume(throwing: PilotError("未能核实操作结果，已暂停。请先查看目标窗口。"))
        }
    }

    func finish() {
        approval.invalidate()
        guard overlayVisible else { return }
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(12)) } catch { return }
            self?.hideOverlay()
        }
    }

    private func hideOverlay() {
        expiry?.cancel()
        guard overlayVisible else { return }
        overlay.drawing.store.clear(byUser: false)
        overlay.hide()
        overlayVisible = false
    }

    private func fail(_ error: Error) {
        guard !stopped else { return }
        let notify = failure
        clear()
        notify?(error)
    }

    func clear() {
        guard !stopped else { return }
        stopped = true
        failure = nil
        timeout?.cancel()
        client.close()
        approval.invalidate()
        reader?.resume(throwing: CancellationError())
        reader = nil
        action?.result.resume(throwing: CancellationError())
        action = nil
        frames.removeAll()
        rows.removeAll()
        hideOverlay()
    }

    private func resolve(_ command: Command, tree: FreefallTree, mapping: Mapping) throws -> (AXNode?, CGWindowID?) {
        if let n = command.element {
            guard let row = rows.first(where: { $0.info.n == n }), !row.ref.isSecure,
                  ElementCheck.changed(row.snapshot, ElementReader.snapshot(row.ref)) == nil,
                  row.ref.enabled else { throw FreefallFailure.stale }
            return (row.ref, nil)
        }
        switch command {
        case .type, .press:
            guard let focus = tree.application.focused else {
                guard target.mode == .drive,
                      tree.application.relatedNode(kAXFocusedWindowAttribute)?.element == tree.window.element
                else { throw FreefallFailure.unavailable }
                return (nil, nil)
            }
            if target.mode == .drive, !focus.isSecure, !focus.isText, !focus.isPressable,
               focus.role == "AXApplication" || focus.role == "AXGroup" {
                guard focus.pid == target.pid,
                      !AxisRules.sensitive([focus.title, focus.label, focus.subrole]) else { throw FreefallFailure.refused }
                if let owner = focus.relatedNode(kAXWindowAttribute), owner.element != tree.window.element {
                    throw FreefallFailure.stale
                }
                return (nil, nil)
            }
            return (focus, nil)
        case .click, .double, .drag:
            guard let shot = command.point else { throw FreefallFailure.unavailable }
            let pos = mapping.toGlobal(Double(shot.x), Double(shot.y))
            let point = CGPoint(x: pos.0, y: pos.1)
            guard let id = FreefallWindow.hitWindowID(point, pid: target.pid,
                                                      background: target.background, windows: FreefallWindow.windows())
            else { throw FreefallPointObscured() }
            return (try tree.hit(point, coordinateClick: command.verb != "drag"), id)
        default: return (nil, nil)
        }
    }
}

// 上游的卡片布局应用于插件自己的浮窗。保留窗口边缘的系统缩放热区，移动后仍需核验命中。
extension PilotWindow {
    nonisolated static func placement(clearOf point: CGPoint, panel: CGRect, visible: CGRect) throws -> CGRect {
        let area = CGRect(origin: point, size: .zero).insetBy(dx: -12, dy: -12)
        guard panel.intersects(area) else { return panel }
        let next = OverlayGeometry.placeCard(size: panel.size, near: area, pointer: point, in: visible, topInset: 16)
        guard visible.contains(next), !next.intersects(area) else {
            throw PilotError("助手挡住了操作位置，请移开浮窗后重试。")
        }
        return next
    }

    fileprivate func makeRoom(x: Double, y: Double) throws -> Bool {
        guard let height = NSScreen.screens.first?.frame.height, let screen else { throw FreefallFailure.stale }
        let (px, py) = DisplayGeometry.quartzToAppKit(x, y, mainHeight: height)
        let next = try Self.placement(clearOf: CGPoint(x: px, y: py), panel: frame, visible: screen.visibleFrame)
        guard next != frame else { return false }
        setFrameOrigin(next.origin)
        return true
    }
}
