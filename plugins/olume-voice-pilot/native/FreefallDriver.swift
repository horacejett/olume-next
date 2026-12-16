// Freefall v0.2.0 e92774592，MIT，见 vendor/freefall/LICENSE。
// ClientSession.swift::pump/runElement 的适配入口。一个 actor 串行持有 AX 引用、画面和确认票据。
import AppKit
import FreefallCore
import FreefallClient

// 只表示尚未派发的指令。已经提交的输入不能借此自动重放。
struct FreefallPointChanged: Error {}

struct FreefallSequence {
    private(set) var last = 0
    private var first = 1
    private var lastMotion = 0
    private let clock = SessionClock()
    private var history = FrameHistory(staleMs: 0, capacity: 128)

    // 原版 Brain._small_change 的默认阈值。结构变化由调用方无条件作废。
    static func small(_ rect: [Int], in mapping: Mapping) -> Bool {
        rect.count == 4 && rect[2] * rect[3] * 50 < mapping.shotW * mapping.shotH
    }

    // 每次观察均产生不同 seq。保留同一画面的整个连续区间，不缓存旧截图。
    mutating func record(changed: Bool, motion: [Int]? = nil) -> Int {
        last += 1
        if changed { first = last }
        if motion != nil { lastMotion = last }
        history.record(seq: UInt32(last), ts: clock.now(), changedRect: motion ?? [])
        return last
    }

    // 闪烁光标在 1 倍屏幕上可能跨两个采样列。第二列仅在系统给出插入点，
    // 且变化落在插入点附近时才接受。调用方还会核对焦点、选区、控件和窗口。
    static func caret(_ rect: [Int], in field: CGRect, mapping: Mapping, insertionX: CGFloat? = nil) -> Bool {
        guard rect.count == 4, (4...64).contains(rect[3]), rect[2] > 0, rect[3] >= 2 * rect[2] else { return false }
        let cell = Double(mapping.shotW) / Double(FrameGate.cols)
        guard rect[2] <= Int(ceil(2 * cell)) else { return false }
        let center = mapping.toGlobal(Double(rect[0]) + Double(rect[2]) / 2, Double(rect[1]) + Double(rect[3]) / 2)
        guard field.contains(CGPoint(x: center.x, y: center.y)) else { return false }
        if rect[2] <= Int(ceil(cell)) { return true }
        guard let insertionX, mapping.display.widthPt / Double(FrameGate.cols) <= 3 else { return false }
        return abs(center.x - insertionX) <= 2
    }

    func accepts(_ seq: Int) -> Bool { first <= seq && seq <= last }
    // ClientSession 的坐标检查。审核中的点击也要核验，不使用 1.5 秒宽限期。
    func affected(_ seq: Int, command: Command) -> Bool {
        guard seq < lastMotion else { return false }
        if case let .press(keys) = command, keys == ["escape"] { return false }
        if case .drag = command { return true }
        guard let point = command.point else { return command.isMutating }
        guard let oldest = history.entries.first, seq >= oldest.seq else { return true }
        return history.isStale(seq: UInt32(seq), now: clock.now(), point: point)
    }

    mutating func invalidate() { first = last + 1 }
}

struct FreefallDrawing: Sendable {
    let command: Command
    let mapping: Mapping
    let bounds: CGRect
    let element: CGRect?
}

enum FreefallResult: Sendable {
    case outcome(AxisOutcome)
    case drawing(FreefallDrawing)
    case delay(Int)
}

private struct FreefallIdentity: Equatable {
    let line: String
    let seq: Int
    let force: Bool
    let window: AXUIElement
    let focus: AXUIElement?
    let control: FreefallControl?
    let destination: FreefallControl?
}

// 上游 CGEventPoster 自带 Freefall.eventTag。每一次事件都复核目标，包含拖动路径的每个采样点。
final class FreefallPoster: EventPoster {
    private let target: PostTarget
    private let permits: (OSEvent) -> Bool
    private let poster: EventPoster
    private var pressed: OSEvent?

    init(target: PostTarget, poster: EventPoster, permits: @escaping (OSEvent) -> Bool) {
        self.target = target
        self.poster = poster
        self.permits = permits
    }

    func post(_ event: OSEvent, to destination: PostTarget) throws {
        guard destination == target else { throw FreefallFailure.denied }
        if event.kind == .mouseDrag && pressed == nil { throw FreefallFailure.denied }
        // 中断时允许上游 releaseAll 释放已按下的按键和鼠标，禁止继续派发其他事件。
        if event.kind == .mouseUp {
            guard let down = pressed, down.button == event.button else { throw FreefallFailure.denied }
            if Task.isCancelled || !permits(event) {
                // 只能在原来的按下点松开，不能把拖放操作落到新窗口或别的控件上。
                try poster.post(OSEvent(.mouseUp, x: down.x, y: down.y, button: down.button), to: target)
                pressed = nil
                throw FreefallFailure.stale
            }
        } else if event.kind != .keyUp {
            guard !Task.isCancelled, permits(event) else { throw FreefallFailure.stale }
        }
        try poster.post(event, to: destination)
        if event.kind == .mouseDown { pressed = event }
        if event.kind == .mouseUp { pressed = nil }
    }
}

actor FreefallDriver {
    private let target: FreefallWindow
    private var epoch = 0
    private var round = 0
    private var sequence = FreefallSequence()
    private var gate = FrameGate()
    private var rows: [FreefallEntry] = []
    private var mapping: Mapping?
    private var scannedWindow: AXUIElement?
    private var focus: AXUIElement?
    private var selection: AxisEditing?
    private var approval = FreefallApproval<FreefallIdentity>()

    init(_ target: FreefallWindow) { self.target = target }

    func finish(_ next: Int) {
        guard next > round else { return }
        round = next
        approval.invalidate()
    }

    func recheck(epoch token: Int, round request: Int) async throws {
        do {
            _ = try await observe(epoch: token)
        } catch {
            if token == epoch && request == round { approval.invalidate() }
            throw error
        }
    }

    func reset(_ next: Int) {
        guard next > epoch else { return }
        epoch = next
        sequence.invalidate()
        gate.reset()
        rows.removeAll()
        mapping = nil
        scannedWindow = nil
        focus = nil
        selection = nil
        approval.invalidate()
    }

    func observe(epoch token: Int) async throws -> Data {
        reset(token)
        guard token == epoch else { throw CancellationError() }
        let frame = try target.bounds()
        let before = try FreefallTree(target: target, frame: frame)
        let image = try await target.capture(frame)
        try Task.checkCancellation()
        guard token == epoch else { throw CancellationError() }
        let pixels = try FreefallPixels(image: image, bounds: frame, id: target.id)
        let tree = try FreefallTree(target: target, frame: frame)
        guard before.window.element == tree.window.element else { throw FreefallFailure.stale }
        let next = try tree.table(pixels.mapping)
        guard try target.bounds() == frame else { throw FreefallFailure.stale }
        let changedRect = gate.feed(pixels.grid, width: pixels.mapping.shotW, height: pixels.mapping.shotH)
        let sameWindow = scannedWindow == tree.window.element
        let sameRows = ElementOrdering.sameTable(rows, next)
        let sameRefs = zip(rows, next).allSatisfy { before, after in
            before.ref.element == after.ref.element && ElementCheck.changed(before.snapshot, after.snapshot) == nil
        }
        let focused = tree.application.focused
        let editing = focused?.selection
        let sameFocus = focused?.element == focus && editing == selection
        var pixelsChanged = changedRect != nil
        if let changedRect, sameFocus, editing?.range.length == 0, let box = focused?.frame,
           FreefallSequence.caret(changedRect, in: box, mapping: pixels.mapping, insertionX: focused?.insertionX) {
            pixelsChanged = false
        }
        focus = focused?.element
        selection = editing
        let structureChanged = pixels.mapping != mapping || !sameWindow || !sameRows || !sameRefs || !sameFocus
        let motion = pixelsChanged ? changedRect : nil
        let changed = structureChanged || motion.map { !FreefallSequence.small($0, in: pixels.mapping) } == true
        if changed { approval.invalidate() }
        let seq = sequence.record(changed: changed, motion: motion)
        rows = next
        mapping = pixels.mapping
        scannedWindow = tree.window.element
        let elements = next.map { row -> AXElementInfo in
            var info = row.info
            info.enabled = row.snapshot.enabled
            return info
        }
        var result = FreefallFrame(seq: seq, jpeg: pixels.jpeg, width: pixels.mapping.shotW,
                                   height: pixels.mapping.shotH, elements: elements, changed: changed, app: target.name)
        if let focus, let field = next.first(where: { $0.ref.element == focus }), let number = field.info.n {
            result.editing = editing?.hint(number)
            if field.info.role == "AXSearchField" || (field.info.role == "AXTextField" && field.ref.subrole == "AXSearchField") {
                result.focusedSearch = number
            }
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return try encoder.encode(result)
    }

    func execute(_ line: String, seq: Int, approved: Bool, force: Bool, epoch token: Int, round request: Int) throws -> FreefallResult {
        reset(token)
        finish(request)
        guard token == epoch && request == round else { throw CancellationError() }
        // 先撤销旧票。解析失败、失焦、对象不匹配均不能留下可重放的授权。
        var ticket = approval
        approval.invalidate()
        guard sequence.accepts(seq), let mapping else { throw FreefallFailure.stale }
        let command = try FreefallPolicy.parse(line, mapping: mapping, guide: target.mode == .guide)
        if sequence.affected(seq, command: command) {
            if approved { throw FreefallFailure.stale }
            throw FreefallPointChanged()
        }
        let frame = try target.bounds()
        let display = mapping.display
        guard frame == CGRect(x: display.x, y: display.y, width: display.widthPt, height: display.heightPt) else {
            throw FreefallFailure.stale
        }
        let tree = try FreefallTree(target: target, frame: frame)
        guard tree.window.element == scannedWindow else { throw FreefallFailure.stale }
        let node = try resolve(command, tree: tree, mapping: mapping)
        let control = try node.map(tree.control)
        var destination: FreefallControl?
        if case let .drag(_, _, x, y) = command {
            let end = mapping.toGlobal(Double(x), Double(y))
            guard let hit = try tree.hit(CGPoint(x: end.0, y: end.1)) else { throw FreefallFailure.unavailable }
            destination = try tree.control(hit)
        }
        let identity = FreefallIdentity(line: line, seq: seq, force: force, window: tree.window.element,
                                        focus: tree.application.focused?.element, control: control, destination: destination)
        var prompt = try FreefallPolicy.confirmation(command, role: control?.snapshot.role ?? "",
                                                    labels: control?.labels ?? [], editing: control?.selection,
                                                    subrole: control?.subrole ?? "")
        if force && prompt == nil { prompt = FreefallPolicy.forcedPrompt(command, labels: control?.labels ?? []) }
        if let message = try ticket.validate(identity, approved: approved, prompt: prompt) {
            approval = ticket
            return .outcome(.confirmation(message))
        }
        guard try target.bounds() == frame, tree.application.focused?.element == identity.focus,
              try node.map(tree.control) == control else { throw FreefallFailure.stale }
        try Task.checkCancellation()
        if command.isShow || command.verb == "say" {
            return .drawing(FreefallDrawing(command: command, mapping: mapping, bounds: frame, element: node?.frame))
        }
        switch command {
        case let .wait(ms): return .delay(ms)
        case .inspect, .done: return .outcome(.completed("已完成。"))
        case let .type(text), let .typeElement(_, text):
            guard let node, let control else { throw FreefallFailure.unavailable }
            try insert(text, into: node, expected: control, tree: tree)
        default:
            try perform(command, node: node, control: control, frame: frame, mapping: mapping)
        }
        return .outcome(.completed("已在所选窗口执行。"))
    }

    private func resolve(_ command: Command, tree: FreefallTree, mapping: Mapping) throws -> AXNode? {
        if let n = command.element {
            guard let row = rows.first(where: { $0.info.n == n }), !row.ref.isSecure,
                  ElementCheck.changed(row.snapshot, ElementReader.snapshot(row.ref)) == nil,
                  row.ref.enabled else { throw FreefallFailure.stale }
            return row.ref
        }
        switch command {
        case .type, .press:
            guard let focus = tree.application.focused else { throw FreefallFailure.unavailable }
            return focus
        case .click, .double, .drag:
            guard let shot = command.point else { throw FreefallFailure.unavailable }
            let pos = mapping.toGlobal(Double(shot.x), Double(shot.y))
            let point = CGPoint(x: pos.0, y: pos.1)
            guard FreefallWindow.hitsWindow(point, id: target.id, pid: target.pid,
                                            background: target.background, windows: FreefallWindow.windows())
            else { throw FreefallFailure.stale }
            return try tree.hit(point, coordinateClick: command.verb != "drag")
        default: return nil
        }
    }

    // 原版 axType 会在不确定的写入后尝试键盘回退。绑定到选定控件时只写一次 AXSelectedText。
    private func insert(_ text: String, into node: AXNode, expected: FreefallControl, tree: FreefallTree) throws {
        guard node.isText, node.isSettable(kAXSelectedTextAttribute) else { throw FreefallFailure.denied }
        if tree.application.focused?.element != node.element {
            guard node.set(kAXFocusedAttribute, kCFBooleanTrue) else { throw FreefallFailure.unavailable }
        }
        guard try target.bounds() == tree.frame, tree.application.focused?.element == node.element,
              try tree.control(node) == expected else { throw FreefallFailure.stale }
        try Task.checkCancellation()
        guard node.set(kAXSelectedTextAttribute, text as CFString) else { throw FreefallFailure.unavailable }
    }

    private func perform(_ command: Command, node: AXNode?, control: FreefallControl?,
                         frame: CGRect, mapping: Mapping) throws {
        let bound = target
        let poster = FreefallPoster(target: bound.background ? .process(bound.pid) : .system, poster: CGEventPoster()) { event in
            guard (try? bound.bounds()) == frame else { return false }
            guard let x = event.x, let y = event.y else { return true }
            let point = CGPoint(x: x, y: y)
            return frame.contains(point) && FreefallWindow.hitsWindow(point, id: bound.id, pid: bound.pid,
                                                                     background: bound.background, windows: FreefallWindow.windows())
        }
        let executor = Executor(mode: bound.mode, targetApp: bound.bundle, poster: poster)
        executor.restrictClicksToTarget = true
        if bound.mode == .drive, let shot = command.point {
            let pos = mapping.toGlobal(Double(shot.x), Double(shot.y))
            executor.windowStack = {
                guard (try? bound.bounds()) == frame else { return nil }
                return FreefallWindow.clickStack(FreefallWindow.windows(), id: bound.id, pid: bound.pid,
                                                  background: false, point: CGPoint(x: pos.0, y: pos.1))
            }
        }
        executor.preferAX = false
        defer { executor.releaseAll() }
        let result: ExecOutcome
        if command.element != nil {
            guard let node, let control else { throw FreefallFailure.stale }
            result = executor.executeElement(command, node: node, expected: control.snapshot, mapping: mapping, axOnly: true)
        } else {
            guard CGEventPoster.canPost else { throw FreefallFailure.denied }
            result = executor.execute(command, mapping: mapping)
        }
        guard result.ok else { throw FreefallFailure.unavailable }
    }
}
