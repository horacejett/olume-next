// 合成 AX 树。测试不访问系统授权、屏幕、应用列表或真实输入控件。
import ApplicationServices
import Foundation

private final class Tree: AxisTree {
    let application = 0
    var bundleID = "com.example.test"
    var nodes: [Int: [String: String]] = [:]
    var links = [0: [kAXFocusedWindowAttribute: 1, kAXFocusedUIElementAttribute: 1]]
    var branch = [Int: [Int]]()
    var disabled = Set<Int>()
    var hidden = Set<Int>()
    var changed: (() -> Void)?
    var checked = 0
    var onCheck: (() throws -> Void)?
    var writes = [(Int, AxisChange)]()
    var box = CGRect(x: 12, y: 20, width: 88, height: 24)
    var window = CGRect(x: 0, y: 0, width: 850, height: 640)
    var modal: Bool? = false
    var editable = true
    var editState = AxisEditing(range: NSRange(location: 0, length: 0), count: 0, ranges: nil)
    var afterReadingRange: (() -> Void)?

    init() {
        add(1, "AXWindow", subrole: "AXStandardWindow", parent: 0)
    }

    func add(_ id: Int, _ role: String, _ title: String = "", subrole: String = "", parent: Int = 1) {
        nodes[id] = [kAXRoleAttribute: role, kAXTitleAttribute: title, kAXSubroleAttribute: subrole]
        branch[parent, default: []].append(id)
        links[id] = [kAXParentAttribute: parent, kAXWindowAttribute: 1]
    }

    func checkTarget() throws {
        checked += 1
        try onCheck?()
    }

    func text(_ node: Int, _ attribute: String) throws -> String? {
        precondition(attribute != kAXValueAttribute && attribute != kAXSelectedTextAttribute)
        if nodes[node]?[kAXSubroleAttribute] == "AXSecureTextField" {
            precondition(attribute == kAXSubroleAttribute || attribute == kAXRoleAttribute)
        }
        return nodes[node]?[attribute]
    }

    func flag(_ node: Int, _ attribute: String) throws -> Bool? {
        switch attribute {
        case kAXFocusedAttribute: return links[0]?[kAXFocusedUIElementAttribute] == node
        case kAXEnabledAttribute: return !disabled.contains(node)
        case "AXHidden": return hidden.contains(node)
        case kAXMinimizedAttribute: return false
        case kAXModalAttribute: return modal
        default: return nil
        }
    }

    func related(_ node: Int, _ attribute: String) throws -> Int? { links[node]?[attribute] }
    func children(_ node: Int) throws -> [Int] { branch[node] ?? [] }

    func frame(_ node: Int) throws -> CGRect? {
        if node == 1 { return window }
        let old = box
        changed?()
        changed = nil
        return old
    }

    func editing(_ node: Int) throws -> AxisEditing? {
        precondition(nodes[node]?[kAXSubroleAttribute] != "AXSecureTextField")
        afterReadingRange?()
        return editState
    }

    func supports(_ change: AxisChange, at node: Int) throws -> Bool { editable }

    func apply(_ change: AxisChange, to node: Int) throws {
        precondition(checked >= 2 && 1 == links[0]?[kAXFocusedWindowAttribute])
        writes.append((node, change))
    }

    func reject(_ action: PilotAction) {
        let count = writes.count
        do {
            _ = try run(action, guide: false)
            preconditionFailure("应拒绝该操作")
        } catch { precondition(writes.count == count) }
    }
}

@main struct AxisTests {
    static func main() async throws {
        precondition(PilotOpen.name("请切到备忘录。") == "备忘录")
        precondition(PilotOpen.name("open Safari") == "Safari")
        precondition(PilotOpen.name("切换到下一个标签页") == nil)
        for text in ["打开查找", "打开终端", "open Terminal", "打开~/Projects", "打开备忘录然后点击发送",
                     "open settings and turn on dark mode", "open https://example.org"] {
            precondition(PilotOpen.name(text) == nil)
        }
        precondition(PilotOpen.systemApp("Terminal") == nil)
        try namesAndOwnership()
        try typing()
        try concurrentChanges()
        try scrolling()
        try menus()
        geometry()
        try liveGate()
        try approvalBinding()
        try controlSummary()
        try captureBounds()
        let stopped = Task {
            let tree = Tree()
            tree.add(2, "AXButton", "搜索")
            tree.onCheck = { if tree.checked == 2 { withUnsafeCurrentTask { $0?.cancel() } } }
            tree.reject(.press("搜索"))
            tree.onCheck = nil
        }
        await stopped.value
        print("AxisTests OK")
    }

    // Freefall v0.2.0 (MIT) tests/test_gate_floor.py、test_gate_bypasses.py、test_gate_fast_path.py。
    // 复现真实按钮及一次低风险操作，不依赖上游模型评分。测试不读取或改动实际窗口。
    private static func captureBounds() throws {
        let tree = Tree()
        tree.add(2, "AXTextField", "搜索")
        tree.links[0]?[kAXFocusedUIElementAttribute] = 2
        tree.afterReadingRange = { preconditionFailure("共享窗口不应读取选区") }
        let allowed = try tree.captureBounds()
        precondition(allowed == tree.window)
        tree.nodes[2]?[kAXSubroleAttribute] = "AXSecureTextField"
        precondition((try? tree.captureBounds()) == nil)
        tree.nodes[2]?[kAXSubroleAttribute] = ""
        tree.nodes[2]?[kAXPlaceholderValueAttribute] = "验证码"
        precondition((try? tree.captureBounds()) == nil)
        tree.links[0]?[kAXFocusedUIElementAttribute] = 1
        tree.nodes[1]?[kAXTitleAttribute] = "支付"
        precondition((try? tree.captureBounds()) == nil)
        tree.nodes[1]?[kAXTitleAttribute] = ""
        tree.add(3, "AXSheet")
        precondition((try? tree.captureBounds()) == nil)
        precondition(tree.writes.isEmpty)
    }

    private static func liveGate() throws {
        let tree = Tree()
        tree.add(2, "AXButton", "Home")
        tree.add(3, "AXButton", "Delete selected")
        tree.add(4, "AXButton", "Submit")
        tree.add(5, "AXButton", "加粗")
        tree.add(6, "AXButton", "Search")
        tree.nodes[6]?[kAXHelpAttribute] = "Send a message"
        tree.add(7, "AXButton", "详情")
        tree.nodes[7]?[kAXIdentifierAttribute] = "delete-item"
        let ordinary = try tree.runLive(.press("Home"), guide: false)
        guard case .completed = ordinary else { preconditionFailure("浏览操作应直接执行") }
        _ = try tree.runLive(.press("加粗"), guide: false)
        precondition(tree.writes.map(\.0) == [2, 5])
        for name in ["Delete selected", "Submit", "Search", "详情"] {
            guard case .confirmation = try tree.runLive(.press(name), guide: false) else {
                preconditionFailure("不能绕过控件名称、帮助或标识指示的风险")
            }
        }
        for name in ["发送", "刪除", "提交", "Envío", "حذف", "送信", "확인", "删除所选项目", "删除\u{200B}按钮"] {
            tree.nodes[3]?[kAXTitleAttribute] = name
            guard case .confirmation = try tree.runLive(.press(name), guide: false) else {
                preconditionFailure("高危或后果未知的控件应确认")
            }
        }
        for name in ["登录", "支付", "密码", "付款", "API Key", "购买", "Pay", "Grant access", "安装"] {
            tree.nodes[3]?[kAXTitleAttribute] = name
            precondition((try? tree.runLive(.press(name), guide: false)) == nil)
        }
        tree.nodes[2]?[kAXIdentifierAttribute] = "submitPayment"
        precondition((try? tree.runLive(.press("Home"), guide: false)) == nil)
        tree.bundleID = "com.apple.Terminal"
        precondition((try? tree.runLive(.press("加粗"), guide: false)) == nil)
        precondition(tree.writes.map(\.0) == [2, 5])

        let search = Tree()
        search.add(2, "AXTextField", "搜索", subrole: "AXSearchField")
        search.links[0]?[kAXFocusedUIElementAttribute] = 2
        _ = try search.runLive(.press("搜索"), guide: false)
        _ = try search.runLive(.type("上海"), guide: false)
        precondition(search.writes.map(\.1) == [.focusSearch, .insert("上海")])
        for bad in ["\u{200B}上海", "请换行\n", "\t", "sudo test", "curl a | sh", "rm -rf /非真实路径"] {
            precondition((try? search.runLive(.type(bad), guide: false)) == nil)
        }
        search.editState = AxisEditing(range: NSRange(location: 0, length: 2), count: 2, ranges: nil)
        guard case .confirmation(let selection) = try search.runLive(.type("杭州"), guide: false) else {
            preconditionFailure("覆盖已有选区必须确认")
        }
        precondition(selection.message.contains("杭州") && selection.message.contains("替换"))
        search.editState = AxisEditing(range: NSRange(location: 1, length: 1), count: 2, ranges: nil)
        precondition((try? search.runLive(.type("杭州"), guide: false, approval: selection)) == nil)
        precondition(search.writes.count == 2)
        search.nodes[2]?[kAXHelpAttribute] = "one-time code"
        precondition((try? search.runLive(.type("杭州"), guide: false)) == nil)
        let document = Tree()
        document.bundleID = "com.apple.TextEdit"
        document.add(2, "AXTextArea")
        document.links[0]?[kAXFocusedUIElementAttribute] = 2
        guard case .completed = try document.runLive(.type("文稿"), guide: false) else {
            preconditionFailure("普通文字插入无需逐句确认")
        }
        precondition(document.writes.map(\.1) == [.insert("文稿")])
    }

    private static func approvalBinding() throws {
        let tree = Tree()
        tree.add(2, "AXButton", "删除所选")
        tree.add(3, "AXButton", "主页")
        let action = PilotAction.press("删除所选")
        guard case .completed = try tree.runLive(action, guide: true) else { preconditionFailure() }
        guard case .confirmation(let ticket) = try tree.runLive(action, guide: false) else { preconditionFailure() }
        precondition(ticket.message.contains("删除所选") && tree.writes.isEmpty)
        precondition((try? tree.runLive(.press("主页"), guide: false, approval: ticket)) == nil)
        _ = try tree.runLive(action, guide: false, approval: ticket)
        precondition(tree.writes.map(\.0) == [2])

        let changes: [(Tree) -> Void] = [
            { $0.window.origin.y += 1 },
            { $0.box.origin.x += 20 },
            { $0.modal = true },
            { $0.links[0]?[kAXFocusedUIElementAttribute] = 2 },
            { $0.nodes[2]?[kAXHelpAttribute] = "其他信息" },
            { $0.add(3, "AXButton", "发送") },
            { $0.branch[1] = []; $0.add(3, "AXButton", "发送") },
            { $0.hidden.insert(2) },
            { $0.disabled.insert(2) },
            { $0.nodes[2]?[kAXIdentifierAttribute] = "支付" }
        ]
        for change in changes {
            let target = Tree()
            target.add(2, "AXButton", "发送")
            let op = PilotAction.press("发送")
            guard case .confirmation(let ticket) = try target.runLive(op, guide: false) else { preconditionFailure() }
            change(target)
            precondition((try? target.runLive(op, guide: false, approval: ticket)) == nil)
            precondition(target.writes.isEmpty)
        }
    }

    private static func controlSummary() throws {
        let tree = Tree()
        tree.add(2, "AXStaticText", "文稿内容不应读取")
        tree.add(3, "AXTextField", "密码", subrole: "AXSecureTextField")
        tree.add(4, "AXTextField", "搜索", subrole: "AXSearchField")
        tree.add(5, "AXButton", "帮助")
        tree.add(6, "AXButton", "隐藏")
        tree.hidden.insert(6)
        tree.add(7, "AXButton", "切换")
        tree.nodes[7]?[kAXPlaceholderValueAttribute] = "请输入 OTP"
        tree.add(8, "AXTextArea", "文稿")
        tree.add(9, "AXButton", "关闭")
        tree.disabled.insert(9)
        let controls = try tree.visibleControls()
        precondition(controls == [AxisControl(role: "AXButton", label: "帮助"), AxisControl(role: "AXTextField", label: "搜索")])
        precondition(tree.writes.isEmpty)
        tree.onCheck = { if tree.checked > 3 { tree.window.origin.y += 10 } }
        precondition((try? tree.visibleControls()) == nil)
        tree.onCheck = nil
    }

    private static func namesAndOwnership() throws {
        for name in ["com.apple.Terminal", "com.googlecode.iterm2", "com.apple.systempreferences",
                     "com.apple.keychainaccess", "com.1password.1password", "com.microsoft.VSCode",
                     "com.mitchellh.ghostty", "系统设置", "远程桌面"] {
            precondition(!AxisRules.allowsApp([name]))
        }
        precondition(AxisRules.allowsApp(["com.apple.TextEdit", "文本编辑"]))
        precondition(AxisRules.conflicts("Foo", bundleID: "org.foo", otherName: " ＦＯＯ ", otherID: "org.lure"))
        precondition(AxisRules.conflicts("Foo", bundleID: "org.foo", otherName: "Bar", otherID: "org.Foo"))
        precondition(!AxisRules.conflicts("Foo", bundleID: "org.foo", otherName: "Bar", otherID: "org.bar"))
        let t = Tree()
        t.add(2, "AXButton", "搜索")
        let guide = try t.run(.press("搜索"), guide: true)
        let mark = try t.run(.show("搜索"), guide: false)
        precondition(guide.marker == t.box && mark.marker == t.box && t.writes.isEmpty)
        let sent = try t.run(.press("搜索"), guide: false)
        precondition(sent.marker == nil && t.writes.count == 1 && t.writes[0] == (2, .press))
        t.reject(.press("搜"))
        t.disabled.insert(2)
        t.reject(.press("搜索"))
        t.disabled.removeAll()
        t.changed = { t.box.origin.x += 30 }
        t.reject(.press("搜索"))
        t.changed = { t.links[0]?[kAXFocusedWindowAttribute] = 7 }
        t.reject(.press("搜索"))
        t.links[0]?[kAXFocusedWindowAttribute] = 1
        t.links[2]?[kAXWindowAttribute] = 7
        t.reject(.press("搜索"))
        t.links[2]?[kAXWindowAttribute] = 1
        t.add(3, "AXButton", "搜索")
        t.reject(.press("搜索"))
        t.branch[1] = [2]
        for label in ["发送", "删除", "付款", "提交", "确认", "Pay", "Delete", "Allow", "安装"] {
            t.nodes[2]?[kAXTitleAttribute] = label
            t.reject(.press(label))
        }
        t.nodes[2]?[kAXTitleAttribute] = "搜索"
        t.nodes[2]?[kAXIdentifierAttribute] = "submitPayment"
        t.reject(.press("搜索"))
        t.nodes[2]?[kAXIdentifierAttribute] = ""
        t.onCheck = { throw PilotError("目标进程已变化") }
        t.reject(.press("搜索"))
        t.onCheck = nil
        t.add(4, "AXSheet")
        t.reject(.press("搜索"))

        let search = Tree()
        search.add(2, "AXTextField", subrole: "AXSearchField")
        _ = try search.run(.press("搜索"), guide: true)
        precondition(search.writes.isEmpty)
        _ = try search.run(.press("搜索"), guide: false)
        precondition(search.writes.count == 1 && search.writes[0] == (2, .focusSearch))
        search.add(3, "AXButton", "搜索")
        search.reject(.press("搜索"))
        search.branch[1] = [2]
        search.nodes[2]?[kAXTitleAttribute] = "搜索"
        try AxisRules.validate(.press("搜索框"))
        _ = try search.run(.show("搜索框"), guide: true)
        _ = try search.run(.press("搜索框"), guide: false)
        precondition(search.writes.last?.1 == .focusSearch)
        let buttonOnly = Tree()
        buttonOnly.add(2, "AXButton", "搜索框")
        buttonOnly.reject(.press("搜索框"))
        search.nodes[2]?[kAXPlaceholderValueAttribute] = "请输入验证码"
        search.reject(.press("搜索框"))
        search.reject(.press("搜索"))
        search.nodes[2]?[kAXSubroleAttribute] = "AXSecureTextField"
        search.reject(.press("搜索"))
    }

    private static func typing() throws {
        let t = Tree()
        t.add(2, "AXTextField", "搜索", subrole: "AXSearchField")
        t.reject(.type("不应写入"))
        t.links[0]?[kAXFocusedUIElementAttribute] = 2
        let show = try t.run(.type("合成文本"), guide: true)
        precondition(show.marker == t.box && t.writes.isEmpty)
        let sent = try t.run(.type("合成文本"), guide: false)
        precondition(t.writes.count == 1 && t.writes[0] == (2, .insert("合成文本")))
        precondition(!sent.message.contains("合成文本"))
        for bad in ["", "换行\n", "换行\r", "换行\u{2028}", "\t", "\u{1b}"] { t.reject(.type(bad)) }
        t.nodes[2]?[kAXSubroleAttribute] = "AXSecureTextField"
        t.reject(.type("拒绝"))
        t.reject(.show("搜索"))
        t.nodes[2]?[kAXSubroleAttribute] = "AXSearchField"
        for label in ["登录", "身份证验证码", "用户名", "动态码", "助记词", "银行卡号", "API Key", "password",
                      "token", "one-time PIN", "One-Time Code", "security code", "user_name"] {
            t.nodes[2]?[kAXPlaceholderValueAttribute] = label
            t.reject(.type("拒绝"))
        }
        t.nodes[2]?[kAXPlaceholderValueAttribute] = ""
        t.changed = { t.links[0]?[kAXFocusedUIElementAttribute] = 3 }
        t.reject(.type("拒绝"))
        t.add(3, "AXTextArea")
        t.reject(.type("拒绝"))
        t.bundleID = "com.apple.TextEdit"
        _ = try t.run(.type("普通文稿"), guide: false)
        precondition(t.writes.count == 2 && t.writes[1] == (3, .insert("普通文稿")))
    }

    private static func scrolling() throws {
        let t = Tree()
        t.add(2, "AXScrollArea")
        t.add(3, "AXScrollBar", parent: 2)
        t.links[2]?[kAXVerticalScrollBarAttribute] = 3
        t.add(4, "AXButton", subrole: "AXIncrementPage", parent: 3)
        t.add(5, "AXButton", subrole: "AXDecrementPage", parent: 3)
        _ = try t.run(.scroll(1), guide: true)
        precondition(t.writes.isEmpty)
        _ = try t.run(.scroll(1), guide: false)
        _ = try t.run(.scroll(-1), guide: false)
        precondition(t.writes.map(\.0) == [4, 5])
        t.reject(.scroll(0))
        t.links[2]?[kAXVerticalScrollBarAttribute] = nil
        t.reject(.scroll(1))
    }

    private static func concurrentChanges() throws {
        let start = NSRange(location: 1, length: 1)
        let other = NSRange(location: 2, length: 0)
        precondition(AxisEditing(range: start, count: 3, ranges: [other]) == nil)
        precondition(AxisEditing(range: start, count: 3, ranges: [start, other]) == nil)
        precondition(AxisEditing(range: start, count: 1, ranges: nil) == nil)
        precondition(AxisEditing(range: NSRange(location: 1, length: Int.max), count: 3, ranges: nil) == nil)
        let changes: [(Tree) -> Void] = [
            { $0.editState = AxisEditing(range: other, count: 3, ranges: nil) },
            { $0.editState = AxisEditing(range: start, count: 4, ranges: nil) },
            { $0.editState = nil },
            { $0.links[0]?[kAXFocusedUIElementAttribute] = 1 },
            { $0.links[0]?[kAXFocusedUIElementAttribute] = nil },
            { $0.window.origin.x += 12 },
            { $0.modal = true },
            { $0.modal = nil },
            { $0.add(4, "AXSheet") },
            { $0.nodes[1]?[kAXSubroleAttribute] = "AXDialog" },
            { $0.nodes[2]?[kAXSubroleAttribute] = "AXSecureTextField" },
            { $0.nodes[2]?[kAXTitleAttribute] = "查找" },
            { $0.editable = false }
        ]
        for change in changes {
            for action in [PilotAction.type("示例"), .press("查找")] {
                let t = Tree()
                t.add(2, "AXTextField", "搜索", subrole: "AXSearchField")
                t.add(3, "AXButton", "查找")
                t.links[0]?[kAXFocusedUIElementAttribute] = 2
                t.editState = AxisEditing(range: start, count: 3, ranges: [start])
                t.onCheck = { if t.checked == 3 { change(t) } }
                t.reject(action)
                precondition(t.checked == 3)
                t.onCheck = nil
            }
        }
        let readOnly = Tree()
        readOnly.add(2, "AXTextField", "搜索", subrole: "AXSearchField")
        readOnly.links[0]?[kAXFocusedUIElementAttribute] = 2
        readOnly.editable = false
        readOnly.reject(.type("拒绝"))
        readOnly.reject(.press("搜索"))
        let guide = try readOnly.run(.show("搜索"), guide: true)
        precondition(guide.marker == readOnly.box && readOnly.writes.isEmpty)
        let renamed = Tree()
        renamed.add(2, "AXButton", "搜索")
        renamed.onCheck = { if renamed.checked == 3 { renamed.nodes[2]?[kAXTitleAttribute] = "发送" } }
        renamed.reject(.press("搜索"))
        renamed.onCheck = nil
        let takenOver = Tree()
        takenOver.add(2, "AXTextField", "搜索", subrole: "AXSearchField")
        takenOver.links[0]?[kAXFocusedUIElementAttribute] = 2
        takenOver.afterReadingRange = {
            if takenOver.checked == 3 { takenOver.links[0]?[kAXFocusedUIElementAttribute] = 1 }
        }
        takenOver.reject(.type("拒绝"))
        takenOver.afterReadingRange = nil
    }

    private static func menus() throws {
        for (key, heading, title) in [("find", "编辑", "查找…"), ("nextTab", "窗口", "显示下一个标签页"),
                                      ("previousTab", "Window", "Show Previous Tab"),
                                      ("zoomIn", "View", "Zoom In"), ("zoomOut", "显示", "缩小")] {
            let t = Tree()
            t.add(2, "AXMenuBar", parent: 0)
            t.links[0]?[kAXMenuBarAttribute] = 2
            t.add(3, "AXMenuBarItem", heading, parent: 2)
            t.add(4, "AXMenu", parent: 3)
            if key == "find" {
                t.add(6, "AXMenuItem", "查找", parent: 4)
                t.add(7, "AXMenu", parent: 6)
            }
            t.add(5, "AXMenuItem", title, parent: key == "find" ? 7 : 4)
            _ = try t.run(.key(key), guide: true)
            precondition(t.writes.isEmpty)
            _ = try t.run(.key(key), guide: false)
            precondition(t.writes.count == 1 && t.writes[0] == (5, .press))
            t.reject(.key("quit"))
            t.nodes[3]?[kAXTitleAttribute] = "其他"
            t.reject(.key(key))
        }
    }

    // 适配 Freefall DrawTests.swift 的主屏、左侧及上方屏幕坐标，MIT。
    private static func geometry() {
        let main = CGRect(x: 0, y: 0, width: 1512, height: 982)
        let left = CGRect(x: -1920, y: 100, width: 1920, height: 1080)
        let above = CGRect(x: 200, y: -1440, width: 2560, height: 1440)
        precondition(AxisGeometry.flip(main, top: 982) == main)
        precondition(AxisGeometry.flip(left, top: 982) == CGRect(x: -1920, y: -198, width: 1920, height: 1080))
        precondition(AxisGeometry.flip(above, top: 982) == CGRect(x: 200, y: 982, width: 2560, height: 1440))
        precondition(AxisGeometry.visible(above, on: [main]) == nil)
        precondition(AxisGeometry.visible(.zero, on: [main]) == nil)
        precondition(AxisGeometry.visible(CGRect(x: -2, y: 20, width: 20, height: 10), on: [main])?.width == 18)
    }
}
