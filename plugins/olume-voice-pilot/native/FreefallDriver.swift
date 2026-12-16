// Freefall v0.2.0 e92774592，MIT，见 vendor/freefall/LICENSE。
// 只保留应用授权与输入保护。会话、动作队列和执行回执由 FreefallClient.ClientSession 持有。
import AppKit
import Carbon.HIToolbox
import FreefallCore
import FreefallClient

// 只表示尚未派发的指令。已经提交的输入不能借此自动重放。
struct FreefallPointChanged: Error {}
struct FreefallPointObscured: Error {}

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
    let hitWindow: CGWindowID?
    let focus: AXUIElement?
    let control: FreefallControl?
    let destination: FreefallControl?
}

// 上游 CGEventPoster 自带 Freefall.eventTag。每一次事件都复核目标，包含拖动路径的每个采样点。
final class FreefallPoster: EventPoster {
    private let target: PostTarget
    var permits: (OSEvent) -> Bool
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

extension Mapping {
    // 与上游截图遮罩共用裁剪规则。副窗只露出一角也必须检查，AX 缺少位置时保守检查。
    func mayShow(_ frame: CGRect?) -> Bool {
        guard let frame, !frame.isEmpty else { return true }
        return !CaptureSource.maskRects(windows: [(frame.minX, frame.minY, frame.width, frame.height)], mapping: self).isEmpty
    }

    // Freefall 的应用区域会带边距，并在显示器边缘裁切。只接受覆盖当前可见窗口的新映射。
    func covers(_ frame: CGRect) -> Bool {
        let screen = CGDisplayBounds(display.id)
        let visible = screen.intersection(frame)
        let area = CGRect(x: display.x, y: display.y, width: display.widthPt, height: display.heightPt)
        return !visible.isEmpty && area.insetBy(dx: -2, dy: -2).contains(visible)
    }
}

// 在原版执行队列再次比对控件与选区。前台沿用上游 Unicode 事件，后台不回退到系统键盘。
struct FreefallPermission {
    let target: FreefallWindow
    let identity: FreefallIdentity
    let frame: CGRect
    let node: AXNode?

    func permits(_ event: OSEvent) -> Bool {
        guard (try? target.bounds()) == frame else { return false }
        if event.kind == .unicode || event.kind == .keyDown {
            let app = AXNode.application(pid: target.pid)
            let focused = app.focused
            guard !IsSecureEventInputEnabled(), focused?.element == identity.focus,
                  focused?.isSecure != true else { return false }
            if let focused {
                guard focused.pid == target.pid,
                      !AxisRules.sensitive([focused.title, focused.label, focused.subrole]) else { return false }
                if let owner = focused.relatedNode(kAXWindowAttribute) {
                    guard owner.element == identity.window else { return false }
                } else if app.relatedNode(kAXFocusedWindowAttribute)?.element != identity.window {
                    return false
                }
            } else {
                // 自绘应用可能只提供窗口级焦点。不得把两次空的控件引用当作焦点证据。
                guard app.relatedNode(kAXFocusedWindowAttribute)?.element == identity.window else { return false }
            }
        }
        guard let x = event.x, let y = event.y else { return true }
        let point = CGPoint(x: x, y: y)
        if event.kind == .mouseDown, let expected = identity.hitWindow {
            return frame.contains(point) && FreefallWindow.hitWindowID(point, pid: target.pid,
                background: target.background, windows: FreefallWindow.windows()) == expected
        }
        return frame.contains(point) && FreefallWindow.hitsWindow(point, pid: target.pid,
                                                                  background: target.background, windows: FreefallWindow.windows())
    }

    func check(_ command: Command, mapping: Mapping, element: AXNode?) -> ExecOutcome? {
        do {
            guard try target.bounds() == frame, mapping.covers(frame),
                  try FreefallPolicy.parse(identity.line, mapping: mapping, guide: target.mode == .guide) == command
            else { throw FreefallFailure.stale }
            let tree = try FreefallTree(target: target, frame: frame)
            guard tree.window.element == identity.window, tree.application.focused?.element == identity.focus,
                  try node.map(tree.control) == identity.control,
                  command.element == nil || element?.element == node?.element else { throw FreefallFailure.stale }
            switch command {
            case .click, .double, .drag:
                guard let point = command.point else { throw FreefallFailure.denied }
                let position = mapping.toGlobal(Double(point.x), Double(point.y))
                let location = CGPoint(x: position.0, y: position.1)
                guard let expected = identity.hitWindow,
                      FreefallWindow.hitWindowID(location, pid: target.pid, background: target.background,
                                                 windows: FreefallWindow.windows()) == expected else { throw FreefallFailure.stale }
                let hit = try tree.hit(location, coordinateClick: command.verb != "drag")
                guard hit?.element == node?.element else {
                    return ExecOutcome(ok: false, error: "stale_target", via: "none")
                }
            default: break
            }
            if case let .drag(_, _, x, y) = command {
                let end = mapping.toGlobal(Double(x), Double(y))
                guard let hit = try tree.hit(CGPoint(x: end.0, y: end.1)),
                      try tree.control(hit) == identity.destination else { throw FreefallFailure.stale }
            }
            switch command {
            case .type where target.mode == .drive:
                return nil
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
            // 尚未进入 Executor，只有未确认、未派发的过期动作能退回上游取新图。
            if error as? PilotError == FreefallFailure.stale {
                return ExecOutcome(ok: false, error: "stale_target", via: "none")
            }
            return ExecOutcome(ok: false, error: "window_changed", via: "none")
        }
    }
}
