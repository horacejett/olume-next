// Freefall v0.2.0 e92774592，MIT，见 vendor/freefall/LICENSE。
// 只保留单窗授权与输入保护。会话、动作队列和执行回执由 FreefallClient.ClientSession 持有。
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
    mutating func record(changed: Bool, motion: [Int]? = nil, seq: Int? = nil) -> Int {
        let next = seq ?? last + 1
        // 上游 AX 队列繁忙时会跳过中间表，不能假设跳过的画面没有变化。
        if changed || next != last + 1 { first = next }
        last = next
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

struct FreefallIdentity: Equatable {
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

// 在原版执行队列再次比对控件与选区。单窗授权不会延伸到 AXValue 覆盖或全局键盘回退。
struct FreefallPermission {
    let target: FreefallWindow
    let identity: FreefallIdentity
    let frame: CGRect
    let node: AXNode?

    func check(_ command: Command, mapping: Mapping, element: AXNode?) -> ExecOutcome? {
        do {
            guard try target.bounds() == frame, mapping.display.id == target.id,
                  try FreefallPolicy.parse(identity.line, mapping: mapping, guide: target.mode == .guide) == command
            else { throw FreefallFailure.stale }
            let tree = try FreefallTree(target: target, frame: frame)
            guard tree.window.element == identity.window, tree.application.focused?.element == identity.focus,
                  try node.map(tree.control) == identity.control,
                  command.element == nil || element?.element == node?.element else { throw FreefallFailure.stale }
            if case let .drag(_, _, x, y) = command {
                let end = mapping.toGlobal(Double(x), Double(y))
                guard let hit = try tree.hit(CGPoint(x: end.0, y: end.1)),
                      try tree.control(hit) == identity.destination else { throw FreefallFailure.stale }
            }
            switch command {
            case let .type(text), let .typeElement(_, text):
                guard let node, let control = identity.control, target.mode != .guide,
                      node.isText, node.isSettable(kAXSelectedTextAttribute) else { throw FreefallFailure.denied }
                if tree.application.focused?.element != node.element {
                    guard node.set(kAXFocusedAttribute, kCFBooleanTrue) else { throw FreefallFailure.unavailable }
                }
                guard try target.bounds() == frame, tree.application.focused?.element == node.element,
                      try tree.control(node) == control else { throw FreefallFailure.stale }
                return ExecOutcome(ok: node.set(kAXSelectedTextAttribute, text as CFString), via: "ax-insert")
            default: return nil
            }
        } catch {
            return ExecOutcome(ok: false, error: "window_changed", via: "none")
        }
    }
}
