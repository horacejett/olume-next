// Freefall v0.2.0（MIT）离线适配用例。只使用合成像素、合成窗口和上游 RecordingPoster。
// 测试不构造 FreefallTarget，不申请权限，不读取桌面、剪贴板或麦克风。
import AppKit
import FreefallCore
import FreefallClient
import ImageIO

@main struct FreefallTests {
    static let mapping = Mapping(shotW: 640, shotH: 360, display: .init(id: 8, x: -200, y: 100,
                                                                        widthPt: 320, heightPt: 180, scale: 2))

    static func main() throws {
        let frame = try syntheticFrame()
        if CommandLine.arguments.contains("--wire") {
            FileHandle.standardOutput.write(frame)
            return
        }
        try commandParsing()
        try confirmation()
        try ticketsAndFrames()
        let field = CGRect(x: -190, y: 110, width: 100, height: 24)
        precondition(FreefallSequence.caret([24, 25, 3, 25], in: field, mapping: mapping))
        for rect in [[24, 25, 6, 25], [24, 200, 3, 25], [24, 25, 3, 90], [24, 25, 1, 1]] {
            precondition(!FreefallSequence.caret(rect, in: field, mapping: mapping))
        }
        let low = Mapping(shotW: 610, shotH: 662, display: .init(id: 42, x: 1538, y: 224,
                                                                 widthPt: 610, heightPt: 662, scale: 1))
        let search = CGRect(x: 1565, y: 322, width: 489, height: 30)
        let blink = [104, 103, 5, 16]
        precondition(FreefallSequence.caret(blink, in: search, mapping: low, insertionX: 1645.6))
        precondition(!FreefallSequence.caret(blink, in: search, mapping: low))
        precondition(!FreefallSequence.caret(blink, in: search, mapping: low, insertionX: 1650))
        precondition(!FreefallSequence.caret([104, 103, 7, 16], in: search, mapping: low, insertionX: 1645.6))
        precondition(!FreefallSequence.caret([104, 200, 5, 16], in: search, mapping: low, insertionX: 1645.6))
        // 复现真实窗口边缘比面板外框向外延伸 2 点的命中。沿用上游 cardsStayOnTheDisplay。
        let panel = CGRect(x: 843, y: 571, width: 669, height: 358)
        let visible = CGRect(x: 0, y: 0, width: 1512, height: 945)
        let (x, y) = DisplayGeometry.quartzToAppKit(1034, 413, mainHeight: 982)
        let point = CGPoint(x: x, y: y)
        let moved = try PilotWindow.placement(clearOf: point, panel: panel, visible: visible)
        precondition(visible.contains(moved) && !moved.insetBy(dx: -12, dy: -12).contains(point))
        let stable = try PilotWindow.placement(clearOf: point, panel: moved, visible: visible)
        precondition(stable == moved)
        precondition((try? PilotWindow.placement(clearOf: point, panel: panel, visible: panel)) == nil)
        try dispatchAndInterruption()
        windowBoundaries()
        focusedWindow()
        print("FreefallTests OK")
    }

    static func parse(_ line: String, guide: Bool = false) throws -> Command {
        try FreefallPolicy.parse(line, mapping: mapping, guide: guide)
    }

    static func commandParsing() throws {
        for line in ["press #1", "focus #1", "type #2 \"上海\"", "scroll 33 44 0 400", "drag 2 1 60 78",
                     "click 10 20 left x2", "double 10 20", "type \"会议纪要\"", "press cmd+f", "press ctrl+tab",
                     "press enter", "press shift+left", "press cmd++", "move 18 35", "wait 100"] {
            _ = try parse(line)
        }
        for line in ["box 1 1 60 30", "box #1", "highlight #1", "circle #1", "circle 9 10 5", "ellipse 1 2 80 90",
                     "stroke 1 2 6 7 4 8", "label 10 10 \"菜单\"", "answer \"已完成\"", "point #1", "point 45 89",
                     "step 2 #1 \"点击\"", "arrow 1 1 2 2", "erase @tip", "clear"] {
            let command = try parse(line, guide: true)
            precondition(command.isShow && command.isGuideSafe, line)
            if case let .draw(spec) = command, spec.shape != .erase && spec.shape != .answer {
                let frame = spec.element.map { _ in CGRect(x: 0, y: 110, width: 16, height: 32) }
                precondition(DrawGeometry.place(spec, mapping: mapping, element: frame) != nil, line)
            }
        }
        for line in ["press #1", "type #1 \"输入\"", "click 5 5", "press left", "drag 4 4 6 6", "open \"Safari\""] {
            precondition((try? parse(line, guide: true)) == nil)
        }
        for line in ["", "click 20 -1", "drag 1 3 640 2", "scroll 2 1 0 9999", "inspect -2 0 5 1",
                     "copy 1 2 3 4", "open \"Safari\"", "hold cmd", "hold mouse", "press cmd+v", "press cmd+tab",
                     "press command+space", "type \"sudo test\"", "type \"a\\n另起一行\"", "type \"a\" \"b\"",
                     "type a", "type a\nclick 2 3", "box 1 2", "ellipse 1 2 3", "highlight 1 1 0 0", "box 1 1 5 -3",
                     "erase 1 1 5", "erase 0 1 1 999", "box 1 2 3 4 =", "box 0 0 2 2 == ", "circle 10000000000 1 1",
                     "box 1 2 3 4 \"x\"=", "point 8 9 \"输入验证码\"", "card 2 3 \"请输入密码\"",
                     "answer \"提供验证码\"", "say \"Enter your password\"", "press #0"] {
            precondition((try? parse(line)) == nil, line)
        }
    }

    static func confirmation() throws {
        func decision(_ line: String, role: String, labels: [String], selected: Int = 0) throws -> String? {
            let editing = AxisEditing(range: NSRange(location: 0, length: selected), count: 8, ranges: nil)
            return try FreefallPolicy.confirmation(parse(line), role: role, labels: labels, editing: editing)
        }
        for (line, role, label) in [
            ("press #1", "AXButton", "上一页"), ("double 3 6", "AXButton", "Next"),
            ("click 3 4 left x2", "AXButton", "下一页"), ("press return", "AXTextField", "搜索框"),
            ("press enter", "AXSearchField", "Search"), ("press cmd+f", "AXWindow", ""),
            ("press cmd+n", "AXWindow", ""), ("press cmd+shift+s", "AXWindow", ""),
            ("click 4 5", "AXGroup", ""), ("press #1", "AXButton", "全部会议"),
            ("press return", "AXTextField", "留言"), ("press cmd+s", "AXWindow", "文稿"),
            ("click 4 5", "AXButton", "保存"), ("drag 1 2 3 4", "AXGroup", "列表"),
            ("type \"杭州\"", "AXTextArea", "Notes"), ("type #1 \"上海\"", "AXTextField", "标题"),
            ("type \"试试这句口令\"", "", ""), ("type #1 \"邮件发送流程\"", "AXTextField", "标题")
        ] {
            let reason = try decision(line, role: role, labels: [label])
            precondition(reason == nil, line)
        }
        for (line, role, label) in [
            ("double 3 4", "AXButton", "Send"), ("click 4 5", "AXButton", "覆盖"), ("press #1", "AXButton", "删除"),
            ("press return", "AXButton", "提交"), ("press cmd+delete", "AXWindow", "文稿"),
            ("drag 1 2 3 4", "AXGroup", "移除"), ("type \"备注\"", "AXTextField", "发送")
        ] {
            let reason = try decision(line, role: role, labels: [label])
            precondition(reason?.contains("？") == true, line)
        }
        // 无障碍名称缺失时由原版视觉门禁判断，不能伪造出可写的编号控件。
        let point = try decision("click 122 134", role: "", labels: [])
        precondition(point == nil)
        let text = try decision("type \"标题\"", role: "", labels: [])
        precondition(text == nil)
        precondition((try? decision("type #1 \"替换\"", role: "", labels: [])) == nil)
        let overwrite = try decision("type \"杭州\"", role: "AXTextField", labels: ["搜索"], selected: 2)
        let disguised = try decision("press #1", role: "AXButton", labels: ["Search", "", "", "Delete selected"])
        precondition(overwrite != nil && disguised != nil)
        let drag = try decision("drag 5 4 30 40", role: "AXGroup", labels: ["正文", "", "", "删除项目"])
        precondition(drag != nil)
        let all = AxisEditing(range: NSRange(location: 0, length: 2), count: 2, ranges: nil)!
        let end = AxisEditing(range: NSRange(location: 2, length: 0), count: 2, ranges: nil)!
        precondition(all.hint(3).contains("#3") && all.hint(3).contains("已全选") && end.hint(3).contains("追加"))
        let query = try parse("type \"杭州\"")
        let change = try FreefallPolicy.confirmation(query, role: "AXTextField", labels: ["搜索"], editing: all,
                                                      subrole: "AXSearchField")
        let fake = try FreefallPolicy.confirmation(query, role: "AXTextField", labels: ["搜索", "AXSearchField"], editing: all)
        let partial = try decision("type \"杭州\"", role: "AXSearchField", labels: ["搜索"], selected: 2)
        let send = try FreefallPolicy.confirmation(query, role: "AXSearchField", labels: ["发送"], editing: all)
        let falseReturn = try decision("press return", role: "AXTextField", labels: ["条目", "", "AXSearchField"])
        precondition(change == nil && fake != nil && partial != nil && send != nil && falseReturn == nil)
        precondition(FreefallPolicy.forcedPrompt(.pressElement(n: 1), labels: ["上一页"]).contains("点击「上一页」"))
        precondition(FreefallPolicy.forcedPrompt(.pressElement(n: 2), labels: []).contains("控件 #2"))
        for sensitive in ["密码", "口令", "API Key", "支付", "Password", "安装", "登录"] {
            do {
                _ = try decision("type \"普通文字\"", role: "AXTextField", labels: [sensitive])
                preconditionFailure("不能写入敏感字段")
            } catch {}
            do {
                _ = try decision("click 5 6", role: "AXButton", labels: [sensitive])
                preconditionFailure("敏感操作不能仅靠确认放行")
            } catch {}
        }
    }

    static func ticketsAndFrames() throws {
        var ticket = FreefallApproval<String>()
        let now = ContinuousClock.now
        func request() throws {
            let reason = try ticket.validate("original", approved: false, prompt: "确认", now: now)
            precondition(reason == "确认")
        }
        func deny(_ object: String = "original", at time: ContinuousClock.Instant) {
            do {
                _ = try ticket.validate(object, approved: true, prompt: "确认", now: time)
                preconditionFailure("票据不应有效")
            } catch {}
        }
        deny(at: now)
        try request()
        deny("different", at: now)
        deny(at: now)
        try request()
        deny(at: now + .seconds(31))
        try request()
        ticket.invalidate()
        deny(at: now)
        try request()
        let reason = try ticket.validate("original", approved: true, prompt: "确认", now: now + .seconds(1))
        precondition(reason == nil)
        deny(at: now)
        var timeline = FreefallSequence()
        precondition(!timeline.accepts(0))
        let first = timeline.record(changed: true)
        for _ in 0..<250 { _ = timeline.record(changed: false) }
        precondition(first == 1 && timeline.accepts(first) && !timeline.accepts(252))
        let replacement = timeline.record(changed: true)
        precondition(!timeline.accepts(first) && timeline.accepts(replacement))
        let animation = [228, 315, 160, 18]
        precondition(FreefallSequence.small(animation, in: mapping))
        precondition(!FreefallSequence.small([0, 0, 320, 15], in: mapping))
        _ = timeline.record(changed: false, motion: animation)
        _ = timeline.record(changed: false)
        let away = try parse("click 161 210")
        let near = try parse("click 228 308")
        let write = try parse("press return")
        let dismiss = try parse("press escape")
        precondition(!timeline.affected(replacement, command: dismiss))
        precondition(!timeline.affected(replacement, command: away))
        precondition(timeline.affected(replacement, command: near))
        precondition(timeline.affected(replacement, command: write))
        for _ in 0..<130 { _ = timeline.record(changed: false) }
        precondition(timeline.affected(replacement, command: away))
        let prior = timeline.record(changed: false)
        _ = timeline.record(changed: false, seq: prior + 2)
        precondition(!timeline.accepts(prior), "AX 合并帧时不能混用旧元素表")
        timeline.invalidate()
        precondition(!timeline.accepts(replacement))
    }

    static func dispatchAndInterruption() throws {
        let sink = RecordingPoster()
        var allow = true
        let poster = FreefallPoster(target: .system, poster: sink) { event in
            if event.kind == .mouseDrag && event.x != nil && !allow { return false }
            return true
        }
        let executor = Executor(mode: .drive, poster: poster)
        for line in ["click 30 40", "drag 1 2 80 90", "scroll 100 10 0 350", "press cmd+f"] {
            let result = executor.execute(try parse(line), mapping: mapping)
            precondition(result.ok && executor.held.isEmpty)
        }
        precondition(sink.log.allSatisfy { $0.1 == .system })
        precondition(sink.log.filter { $0.0.kind == .mouseDrag }.count == 8)
        sink.clear()
        allow = false
        let interrupted = executor.execute(try parse("drag 10 20 100 100"), mapping: mapping)
        precondition(!interrupted.ok && executor.held.isEmpty)
        precondition(sink.log.last?.0.kind == .mouseUp)
        let interruptedRelease = FreefallPoster(target: .system, poster: sink) { $0.kind != .mouseUp }
        try interruptedRelease.post(OSEvent(.mouseDown, x: 12, y: 34), to: .system)
        precondition((try? interruptedRelease.post(OSEvent(.mouseUp, x: 99, y: 99), to: .system)) == nil)
        precondition(sink.log.last?.0.x == 12 && sink.log.last?.0.y == 34)
        let background = FreefallPoster(target: .process(41), poster: sink) { _ in true }
        try background.post(OSEvent(.keyDown, key: "f"), to: .process(41))
        precondition(sink.log.last?.1 == .process(41))
        precondition((try? background.post(OSEvent(.keyDown, key: "f"), to: .system)) == nil)
        precondition((try? background.post(OSEvent(.keyDown, key: "f"), to: .process(42))) == nil)
        var arbiter = InputArbiter()
        let tagged = ObservedInput(kind: .mouseDown, userData: Freefall.eventTag, time: 1)
        precondition(arbiter.observe(tagged, agentBusy: true) == .ignore)
        precondition(arbiter.observe(ObservedInput(kind: .mouseDown, time: 2), agentBusy: true) == .interrupt)
    }

    static func windowBoundaries() {
        // 旧的应用裁剪框还未更新时，只有左上角落入画面的副窗也要扫描安全字段。
        precondition(mapping.mayShow(CGRect(x: 119, y: 279, width: 300, height: 200)))
        precondition(!mapping.mayShow(CGRect(x: 120, y: 279, width: 300, height: 200)))
        precondition(mapping.mayShow(nil))
        func item(_ pid: Int, _ id: Int, _ layer: Int = 0, alpha: Double = 1, onScreen: Bool = true) -> NSDictionary {
            [kCGWindowOwnerPID as String: pid, kCGWindowNumber as String: id, kCGWindowLayer as String: layer,
             kCGWindowAlpha as String: alpha, kCGWindowIsOnscreen as String: onScreen,
             kCGWindowBounds as String: ["X": CGFloat(0), "Y": CGFloat(0), "Width": CGFloat(60), "Height": CGFloat(80)]]
        }
        let other = item(88, 9), own = item(42, 2), next = item(42, 3)
        let windows = [other, own]
        let point = CGPoint(x: 20, y: 20)
        precondition(PilotWindows.selected(windows, pid: 42, background: false) == nil)
        precondition(PilotWindows.selected(windows, pid: 42, background: true) == own)
        let dock: NSDictionary = [kCGWindowOwnerPID as String: 88, kCGWindowNumber as String: 23,
                                  kCGWindowLayer as String: CGWindowLevelForKey(.dockWindow),
                                  kCGWindowName as String: "Dock",
                                  kCGWindowBounds as String: CGDisplayBounds(CGMainDisplayID()).dictionaryRepresentation]
        func accepts(_ rows: [NSDictionary], system: pid_t?, hit: pid_t?) -> Bool {
            let stack = FreefallWindow.clickStack(rows, pid: 42, background: false, point: point,
                                                  dockPID: { system }, hitPID: { _ in hit })
            return CaptureSource.offTarget([OSEvent(.mouseDown, x: 20, y: 20)], stack: stack, pointer: (0, 0)) == nil
        }
        precondition(accepts([dock, own], system: 88, hit: 42))
        precondition(!accepts([dock, own], system: 88, hit: 88))
        precondition(!accepts([dock, own], system: 88, hit: nil))
        precondition(!accepts([dock, own], system: 51, hit: 42))
        precondition(!accepts([dock, other, own], system: 88, hit: 42))
        precondition(accepts([dock, next, own], system: 88, hit: 42))
        let visible = [item(88, 9, alpha: 0), item(42, 3, onScreen: false), item(42, 4, 1), own]
        precondition(PilotWindows.selected(visible, pid: 42, background: false, focusedFrame: { _ in nil }) == own)
        precondition(!FreefallWindow.hitsWindow(point, pid: 42, background: false, windows: windows))
        precondition(FreefallWindow.hitsWindow(point, pid: 42, background: true, windows: windows))
        precondition(FreefallWindow.hitsWindow(point, pid: 42, background: true, windows: [next, own]))
        // 同一应用的浮层可响应点击，其他应用的通知仍然拦截。
        func hit(_ rows: [NSDictionary]) -> CGWindowID? {
            FreefallWindow.hitWindowID(point, pid: 42, background: false, windows: rows)
        }
        let menu = item(42, 12, 101)
        let original = hit([own]), opened = hit([menu, own])
        precondition(original == 2 && opened == 12 && original != opened)
        precondition(hit([menu, own]) == opened)
        precondition(hit([item(42, 13, 101), menu, own]) != opened)
        precondition(hit([item(42, 13, 101, alpha: 0), menu, own]) == opened)
        precondition(hit([other, menu, own]) == nil)
        precondition(accepts([item(42, 12, 101), own], system: nil, hit: nil))
        precondition(!accepts([item(88, 12, 101), own], system: nil, hit: nil))
        precondition(!FreefallWindow.hitsWindow(CGPoint(x: 62, y: 20), pid: 42, background: true, windows: [own]))
    }

    // 腾讯会议的第 0 层小窗排在主窗口前，AX 有焦点窗口边界，却没有三个系统按钮。
    static func focusedWindow() {
        func item(_ pid: Int, _ id: Int, _ frame: CGRect) -> NSDictionary {
            [kCGWindowOwnerPID as String: pid, kCGWindowNumber as String: id, kCGWindowLayer as String: 0,
             kCGWindowBounds as String: frame.dictionaryRepresentation]
        }
        func select(_ rows: [NSDictionary], focus: CGRect?, background: Bool = false) -> NSDictionary? {
            PilotWindows.selected(rows, pid: 42, background: background) { pid in
                precondition(pid == 42)
                return focus
            }
        }
        let window = CGRect(x: 396, y: 239, width: 720, height: 480)
        let small = CGRect(x: 403, y: 242, width: 66, height: 20)
        let chrome = item(42, 11, small), main = item(42, 12, window), other = item(88, 31, window)
        let rows = [chrome, main]
        // 应用内的另存为对话框。AX 可能省略标题栏，且对话框层级可高于文稿。
        let content = CGRect(x: 420, y: 300, width: 500, height: 300)
        let dialog = item(42, 17, CGRect(x: 420, y: 272, width: 500, height: 328)).mutableCopy() as! NSMutableDictionary
        dialog[kCGWindowLayer] = 8
        let surface = FreefallWindow.surface([dialog, main], pid: 42, focus: content)
        precondition(surface?.id == 17 && surface?.box == content)
        precondition(FreefallWindow.surface([dialog, other], pid: 42, focus: content) == nil)
        precondition(FreefallWindow.surface([dialog, chrome], pid: 42, focus: content) == nil)
        precondition(FreefallWindow.surface([main, item(42, 13, window)], pid: 42, focus: window) == nil)
        precondition(FreefallWindow.surface(rows, pid: 42, focus: nil) == nil)
        precondition(select([main], focus: nil) == main)
        precondition(select(rows, focus: window) == main)
        precondition(select(rows, focus: small) == chrome)
        precondition(select(rows, focus: window.offsetBy(dx: 2, dy: -2)) == main)
        precondition(select(rows, focus: window.offsetBy(dx: 3, dy: 0)) == nil)
        precondition(select([main, item(42, 13, window)], focus: window) == nil)
        precondition(select([chrome, other, main], focus: window) == main)
        precondition(select([other, chrome, main], focus: window) == nil)
        precondition(select([other, chrome, main], focus: window, background: true) == main)
        for background in [false, true] {
            precondition(select(rows, focus: nil, background: background) == nil)
            precondition(FreefallWindow.hitsWindow(CGPoint(x: 420, y: 250), pid: 42,
                                                    background: background, windows: rows))
            precondition(FreefallWindow.hitsWindow(CGPoint(x: 500, y: 400), pid: 42,
                                                   background: background, windows: rows))
        }

        // 《城市手册》原有的独立标题栏按钮窗口仍不影响选择主窗口。
        let guide = CGRect(x: 26, y: 148, width: 610, height: 662)
        let buttons = item(42, 14, CGRect(x: 32, y: 154, width: 66, height: 20))
        let guideMain = item(42, 15, guide)
        precondition(select([buttons, guideMain], focus: guide) == guideMain)
    }

    static func syntheticFrame() throws -> Data {
        let context = CGContext(data: nil, width: 640, height: 360, bitsPerComponent: 8, bytesPerRow: 640 * 4,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(gray: 0.8, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 640, height: 360))
        let bitmap = NSBitmapImageRep(cgImage: context.makeImage()!)
        let jpeg = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.7])!
        precondition(jpeg.starts(with: [255, 216, 255]))
        let grid = FrameGate.grid(bytes: context.data!, width: 640, height: 360, bytesPerRow: context.bytesPerRow)
        var gate = FrameGate()
        let first = gate.feed(grid, width: 640, height: 360)
        let second = gate.feed(grid, width: 640, height: 360)
        precondition(first != nil && second == nil)
        let row = AXElementInfo(role: "AXButton", title: "搜索", x: 12, y: 13, w: 45, h: 23, n: 1, enabled: true)
        let packet = FreefallFrame(seq: 1, jpeg: jpeg, width: 640, height: 360, elements: [row], changed: true, app: "示例")
        let data = try JSONEncoder().encode(packet)
        let message = try JSONDecoder().decode(JSONValue.self, from: data)
        precondition(message["seq"]?.int == 1 && message["changed"]?.bool == true)
        precondition(message["elements"]?.array?.first?["n"]?.int == 1)
        return data
    }
}
