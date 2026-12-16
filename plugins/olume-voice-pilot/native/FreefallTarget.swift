// Freefall v0.2.0 e92774592，MIT，见 vendor/freefall/LICENSE。
// 视觉会话的唯一原生入口。模型没有前台/后台切换、屏幕选择或批准操作的接口。
import AppKit
import FreefallCore
import FreefallClient

@MainActor final class FreefallTarget {
    private let target: FreefallWindow
    private let driver: FreefallDriver
    private var overlay: OverlayController?
    private var painting: Task<Data, Error>?
    private var action: Task<FreefallResult, Error>?
    private var generation = 0
    private var round = 0
    private var expiry: Task<Void, Never>?
    private var stopped = false

    init(app: NSRunningApplication, background: Bool, guide: Bool) throws {
        target = try FreefallWindow(app: app, background: background, guide: guide)
        driver = FreefallDriver(target)
    }

    var current: Bool {
        guard !stopped else { return false }
        guard AxisController.allows(target.app), (try? target.bounds()) != nil else {
            clear()
            return false
        }
        return true
    }

    func observe() async throws -> Data {
        try Task.checkCancellation()
        guard current, painting == nil else { throw FreefallFailure.stale }
        let token = generation
        let capture = Task { [driver] in try await driver.observe(epoch: token) }
        painting = capture
        defer { if generation == token { painting = nil } }
        let result = try await withTaskCancellationHandler(operation: { try await capture.value }, onCancel: { capture.cancel() })
        try Task.checkCancellation()
        guard token == generation, current else { throw FreefallFailure.stale }
        return result
    }

    func execute(_ line: String, seq: Int, approved: Bool, forceConfirmation: Bool = false) async throws -> AxisOutcome {
        try Task.checkCancellation()
        guard current, action == nil else { throw FreefallFailure.stale }
        let token = generation, request = round
        let step = Task { [driver] in
            // 面板等待批准时外部取帧会暂停。先在本地重读画面，再检查原票据和控件。
            if approved { try await driver.recheck(epoch: token, round: request) }
            return try await driver.execute(line, seq: seq, approved: approved, force: forceConfirmation,
                                            epoch: token, round: request)
        }
        action = step
        defer { if generation == token && request == round { action = nil } }
        let result = try await withTaskCancellationHandler(operation: { try await step.value }, onCancel: { step.cancel() })
        try Task.checkCancellation()
        guard token == generation, request == round, current else { throw FreefallFailure.stale }
        switch result {
        case let .outcome(outcome): return outcome
        case let .drawing(mark):
            try show(mark)
            return .completed("已显示指引。")
        case let .delay(ms):
            try await Task.sleep(for: .milliseconds(ms))
            guard token == generation, request == round, current else { throw FreefallFailure.stale }
            return .completed("等待结束。")
        }
    }

    // 结束一轮指令但继续观察同一窗口，不沿用旧确认，不清除成功的显示指引。
    func finish() {
        round += 1
        action?.cancel()
        action = nil
        Task { [driver, round] in await driver.finish(round) }
        guard overlay != nil && expiry == nil else { return }
        expiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(12))
            guard !Task.isCancelled else { return }
            self?.hideOverlay()
        }
    }

    private func hideOverlay() {
        expiry?.cancel()
        expiry = nil
        overlay?.drawing.store.clear(byUser: false)
        overlay?.hide()
        overlay = nil
    }

    func interrupt() {
        generation += 1
        painting?.cancel()
        painting = nil
        action?.cancel()
        action = nil
        hideOverlay()
        Task { [driver, generation] in await driver.reset(generation) }
    }

    func clear() {
        guard !stopped else { return }
        stopped = true
        interrupt()
    }

    // 直接复用 DrawGeometry、DrawingStore 及 OverlayController，不向模型发送标注层。
    private func show(_ mark: FreefallDrawing) throws {
        guard try target.bounds() == mark.bounds else { throw FreefallFailure.stale }
        if case .clearInk = mark.command {
            overlay?.drawing.store.clear(byUser: false)
            overlay?.model.clearInk()
            return
        }
        expiry?.cancel()
        expiry = nil
        let controller = overlay ?? OverlayController()
        if overlay == nil {
            controller.setVisibleToCapture(false)
            controller.drawing.setVisibleToModel(false)
            controller.model.followPointer = false
            controller.show()
            overlay = controller
        }
        let store = controller.drawing.store
        switch mark.command {
        case let .pointAt(x, y, label):
            let p = mark.mapping.toGlobal(Double(x), Double(y))
            controller.model.point(to: CGPoint(x: p.0, y: p.1), hold: 12)
            if !label.isEmpty { controller.model.say(label) }
        case let .pointElement(_, label):
            guard let frame = mark.element else { throw FreefallFailure.stale }
            controller.model.point(to: CGPoint(x: frame.midX, y: frame.midY), hold: 12)
            if !label.isEmpty { controller.model.say(label) }
        case let .say(text): controller.model.say(text)
        case let .draw(spec):
            if spec.shape == .erase, let id = spec.id { store.erase(name: id); return }
            let center = CGPoint(x: mark.bounds.midX, y: mark.bounds.midY)
            let placement = DrawGeometry.place(spec, mapping: mark.mapping, element: mark.element, bounds: mark.bounds)
                ?? (spec.shape == .answer ? DrawPlacement(rect: CGRect(origin: center, size: .zero)) : nil)
            guard let place = placement else { throw FreefallFailure.stale }
            if spec.shape == .erase { store.erase(touching: place.rect); return }
            var start = BuddyModel.now
            var duration = 0.45
            if spec.shape.isInk || spec.shape == .stroke {
                duration = Polyline.duration(place.points, speed: Double(spec.speed ?? 900))
                if spec.shape.isInk { start += controller.model.trace(place.points, duration: duration) }
            }
            try store.add(DrawItem(spec: spec, place: place, start: start, life: 12, drawTime: duration, window: target.id))
        default: throw FreefallFailure.denied
        }
    }
}
