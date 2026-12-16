// 适配 Freefall v0.2.0 的 ElementTable.swift、AX.swift 和 Executor.swift。
// Copyright (c) 2026 Freefall contributors，MIT。针对单个前台窗口重新核验控件，拒绝事件回退。
import ApplicationServices
import Foundation

// 读树与写入分开。合成测试走相同的定位和复核流程，不需要开启辅助功能。
protocol AxisTree {
    associatedtype Node: Hashable
    var application: Node { get }
    var bundleID: String { get }
    func checkTarget() throws
    func text(_ node: Node, _ attribute: String) throws -> String?
    func flag(_ node: Node, _ attribute: String) throws -> Bool?
    func related(_ node: Node, _ attribute: String) throws -> Node?
    func children(_ node: Node) throws -> [Node]
    func frame(_ node: Node) throws -> CGRect?
    func editing(_ node: Node) throws -> AxisEditing?
    func supports(_ change: AxisChange, at node: Node) throws -> Bool
    func apply(_ change: AxisChange, to node: Node) throws
}

// 只比对数字。拒绝越界和多段选区，不查询 AXValue 或 AXSelectedText。
struct AxisEditing: Equatable {
    let range: NSRange
    let count: Int

    init?(range: NSRange, count: Int, ranges: [NSRange]?) {
        guard range.location >= 0, range.location != NSNotFound, range.location <= count,
              range.length >= 0, range.length <= count - range.location,
              ranges == nil || ranges == [range] else { return nil }
        self.range = range
        self.count = count
    }
}

private struct Interaction<Node: Hashable>: Equatable {
    let window: Node
    let bounds: CGRect
    let focus: Focus<Node>?
}

private struct Focus<Node: Hashable>: Equatable {
    let node: Node
    let role: String
    let subrole: String
    let labels: [String]
    let editing: AxisEditing?
}

enum AxisChange: Equatable {
    case press
    case focusSearch
    case insert(String)
}

struct AxisResult: Sendable {
    let marker: CGRect?
    let message: String
}

private struct Selection<Node: Hashable>: Equatable {
    let node: Node
    let marker: CGRect
    let role: String
    let labels: [String]
}

enum AxisRules {
    private static let blockedApps = [
        "terminal", "iterm", "ghostty", "alacritty", "wezterm", "kitty", "warp", "hyperterm",
        "tabby", "termius", "securecrt", "shell", "scripteditor", "automator", "shortcuts",
        "xcode", "vscode", "cursor", "jetbrains", "screensharing", "remotedesktop", "teamviewer",
        "anydesk", "rustdesk", "windowsapp", "parallels", "vmware", "docker", "password",
        "keychain", "bitwarden", "dashlane", "keepass", "authenticator", "securityagent",
        "systempreferences", "systemsettings", "loginwindow", "diskutility", "activitymonitor",
        "installer", "console", "wallet", "banking", "终端", "钥匙串", "密码", "系统设置", "远程桌面"
    ]

    static func validate(_ action: PilotAction) throws {
        if case .press(let label) = action, !buttons.contains(normalized(label)) {
            throw PilotError("这个控件不支持代操作。请用「指给我看」定位，或自行操作。")
        }
    }

    static func allowsApp(_ names: [String]) -> Bool {
        !matches(names, blocked: blockedApps)
    }

    static func conflicts(_ name: String, bundleID: String, otherName: String?, otherID: String?) -> Bool {
        if let otherID, bundleID.caseInsensitiveCompare(otherID) == .orderedSame { return true }
        guard let otherName else { return false }
        return normalized(name).compare(normalized(otherName), options: [.widthInsensitive, .diacriticInsensitive]) == .orderedSame
    }

    static let buttons: Set<String> = [
        "搜索", "搜索框", "查找", "筛选", "过滤", "帮助", "返回", "后退", "前进", "上一页", "下一页",
        "放大", "缩小", "展开", "折叠", "收起", "显示边栏", "隐藏边栏", "显示侧边栏", "隐藏侧边栏",
        "search", "find", "filter", "help", "back", "forward", "previous page", "next page",
        "zoom in", "zoom out", "expand", "collapse", "show sidebar", "hide sidebar"
    ]
    static let searchNames: Set<String> = ["搜索", "查找", "搜索框", "search", "find", "search field"]
    static let textRoles = ["AXTextArea", "AXTextField", "AXSearchField"]

    private static let unsafe = [
        "密码", "口令", "验证码", "校验码", "动态码", "安全码", "密钥", "令牌", "凭据", "登录", "授权",
        "账号", "帐号", "账户", "用户名", "身份证", "手机号", "邮箱", "卡号", "助记词", "恢复码",
        "支付", "付款", "转账", "银行卡", "信用卡", "删除", "发送", "提交", "清空", "终端", "执行",
        "secure", "password", "passcode", "passkey", "passwd", "secret", "token", "credential",
        "authentication", "verification", "otp", "pin", "cvv", "cvc", "creditcard", "cardnumber",
        "onetimecode", "securitycode", "recoverycode", "accountnumber", "username", "seedphrase",
        "login", "signin", "apikey", "privatekey", "terminal", "shell", "payment", "submit",
        "purchase", "delete", "erase", "send"
    ]

    static func sensitive(_ labels: [String]) -> Bool {
        matches(labels, blocked: unsafe)
    }

    private static func matches(_ labels: [String], blocked: [String]) -> Bool {
        labels.contains { label in
            let id = label.lowercased().filter { $0.isLetter || $0.isNumber }
            return blocked.contains(where: id.contains)
        }
    }

    static func normalized(_ name: String) -> String {
        name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    static func canInsert(role: String, subrole: String, labels: [String], bundleID: String) -> Bool {
        guard !sensitive(labels), ["", "AXUnknown", "AXSearchField"].contains(subrole) else { return false }
        if role == "AXTextArea" {
            return ["com.apple.TextEdit", "com.apple.Notes"].contains(bundleID)
        }
        guard role == "AXTextField" || role == "AXSearchField" else { return false }
        return role == "AXSearchField" || subrole == "AXSearchField"
            || labels.prefix(3).contains { searchNames.contains(normalized($0)) }
    }
}

private struct MenuCommand {
    let headings: Set<String>
    let titles: Set<String>

    static let commands: [String: MenuCommand] = [
        "find": .init(headings: ["编辑", "edit"], titles: ["查找", "find"]),
        "nextTab": .init(headings: ["窗口", "标签页", "window", "tab", "tabs"],
                         titles: ["显示下一个标签页", "选择下一个标签页", "下一个标签页", "show next tab", "select next tab", "next tab"]),
        "previousTab": .init(headings: ["窗口", "标签页", "window", "tab", "tabs"],
                             titles: ["显示上一个标签页", "选择上一个标签页", "上一个标签页", "show previous tab", "select previous tab", "previous tab"]),
        "zoomIn": .init(headings: ["显示", "视图", "view"], titles: ["放大", "zoom in"]),
        "zoomOut": .init(headings: ["显示", "视图", "view"], titles: ["缩小", "zoom out"])
    ]
}

extension AxisTree {
    func run(_ action: PilotAction, guide: Bool) throws -> AxisResult {
        if !guide { try AxisRules.validate(action) }
        try checkTarget()
        let writing: Bool
        if case .show = action { writing = false } else { writing = !guide }
        let initial = try interaction(writing: writing)
        let selection = try locate(action, in: initial.window)
        if case .type = action, writing, selection.node != initial.focus?.node { throw Self.stale }

        let change: AxisChange?
        let hint: String
        let done: String
        switch action {
        case .show:
            change = nil
            hint = "已圈出控件，没有点击。"
            done = hint
        case .press:
            change = AxisRules.textRoles.contains(selection.role) ? .focusSearch : .press
            hint = "已圈出控件，没有点击。"
            done = change == .focusSearch ? "已请求应用聚焦搜索框。" : "已请求应用点击控件。"
        case let .type(value):
            change = .insert(value)
            hint = "已圈出输入位置，没有写入文字。"
            done = "已请求应用插入文字，没有按回车。"
        case let .scroll(direction):
            change = .press
            hint = direction > 0 ? "请在圈出的位置向下滚动。" : "请在圈出的位置向上滚动。"
            done = direction > 0 ? "已请求应用向下翻页。" : "已请求应用向上翻页。"
        case let .key(key):
            guard let title = PilotParser.keyNames[key] else { throw Self.unavailable }
            change = .press
            hint = "请在圈出的菜单中选择“\(title)”。"
            done = "已请求应用执行“\(title)”。"
        }
        if writing, let change { try checkWritable(change, at: selection) }
        try checkTarget()
        let current = try locate(action, in: initial.window)
        guard selection == current else { throw Self.stale }
        try checkTarget()
        if writing, let change { try checkWritable(change, at: current) }
        try recheck(current, in: initial)
        guard try interaction(writing: writing) == initial else { throw Self.stale }
        try Task.checkCancellation()
        guard writing, let change else { return AxisResult(marker: current.marker, message: hint) }
        // 上面的窗口检查可能遍历多个子控件，临写前再核对焦点和模态状态。
        guard try related(application, kAXFocusedWindowAttribute) == initial.window,
              try flag(initial.window, kAXModalAttribute) == false,
              try related(application, kAXFocusedUIElementAttribute) == initial.focus?.node else { throw Self.stale }
        try Task.checkCancellation()
        try apply(change, to: current.node)
        return AxisResult(marker: nil, message: done)
    }

    private static var stale: PilotError { PilotError("窗口或控件已变化，请重新确认。") }
    private static var unavailable: PilotError { PilotError("当前窗口没有可用的对应控件，请检查后重试。") }
    private static var unsafe: PilotError { PilotError("为保护隐私，无法在这里操作。请使用普通文稿或搜索框。") }

    private func checkWritable(_ change: AxisChange, at selection: Selection<Node>) throws {
        let node = selection.node
        var enabled = try flag(node, kAXEnabledAttribute)
        // AppKit 的分页子按钮只声明 AXPress。仅在按钮没有 AXEnabled 时向已验证的纵向滚动条取值。
        if enabled == nil, selection.role == "AXScrollArea", change == .press,
           let bar = try related(node, kAXParentAttribute), try text(bar, kAXRoleAttribute) == "AXScrollBar",
           let area = try related(bar, kAXParentAttribute), try text(area, kAXRoleAttribute) == "AXScrollArea",
           try related(area, kAXVerticalScrollBarAttribute) == bar {
            enabled = try flag(bar, kAXEnabledAttribute)
        }
        guard enabled == true, try supports(change, at: node) else { throw Self.unavailable }
    }

    // 查重和能力探测可能耗时。直接重读命中的对象，防止相同 AX 引用已换成别的控件。
    private func recheck(_ selection: Selection<Node>, in initial: Interaction<Node>) throws {
        let node = selection.node
        let role = try text(node, kAXRoleAttribute)
        let subrole = try text(node, kAXSubroleAttribute) ?? ""
        guard role != "AXSecureTextField", subrole != "AXSecureTextField" else { throw Self.unsafe }
        if selection.role == "AXMenuItem" {
            guard role == selection.role, try text(node, kAXTitleAttribute) == selection.labels.first else { throw Self.stale }
            return
        }
        guard try related(node, kAXWindowAttribute) == initial.window else { throw Self.stale }
        if selection.role == "AXScrollArea" {
            guard role == "AXButton", selection.labels == [subrole] else { throw Self.stale }
            return
        }
        guard role == selection.role, try labels(node) + [subrole] == selection.labels,
              try frame(node)?.intersection(initial.bounds) == selection.marker else { throw Self.stale }
    }

    private func interaction(writing: Bool) throws -> Interaction<Node> {
        guard let window = try related(application, kAXFocusedWindowAttribute),
              try text(window, kAXRoleAttribute) == "AXWindow",
              try text(window, kAXSubroleAttribute) == "AXStandardWindow",
              try flag(window, kAXMinimizedAttribute) == false,
              try flag(window, kAXModalAttribute) == false,
              let bounds = try frame(window) else { throw Self.stale }
        for child in try children(window) {
            guard let role = try text(child, kAXRoleAttribute), !["AXSheet", "AXWindow", "AXDialog"].contains(role)
            else { throw Self.unsafe }
        }
        // 指引不需要查看当前输入框或选区，仅对照窗口。写操作还要证明焦点没有变。
        if !writing {
            return Interaction(window: window, bounds: bounds, focus: nil)
        }
        guard let focus = try related(application, kAXFocusedUIElementAttribute),
              try focus == window || related(focus, kAXWindowAttribute) == window,
              let role = try text(focus, kAXRoleAttribute) else { throw Self.stale }
        let subrole = try text(focus, kAXSubroleAttribute) ?? ""
        guard role != "AXSecureTextField", subrole != "AXSecureTextField" else { throw Self.unsafe }
        var state: AxisEditing?
        var names: [String] = []
        if AxisRules.textRoles.contains(role) {
            names = try labels(focus)
            guard try flag(focus, kAXFocusedAttribute) == true, !AxisRules.sensitive(names),
                  let selection = try editing(focus) else { throw Self.unsafe }
            state = selection
        }
        let snapshot = Focus(node: focus, role: role, subrole: subrole, labels: names, editing: state)
        return Interaction(window: window, bounds: bounds, focus: snapshot)
    }

    // 只读取标签元数据。控件正文、选区内容、剪贴板都不会进入结果。
    private func labels(_ node: Node) throws -> [String] {
        try [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXIdentifierAttribute]
            .map { try text(node, $0) ?? "" }
    }

    private func locate(_ action: PilotAction, in window: Node) throws -> Selection<Node> {
        guard let bounds = try frame(window) else { throw Self.stale }
        switch action {
        case let .show(query): return try named(query, in: window, bounds: bounds, press: false)
        case let .press(query): return try named(query, in: window, bounds: bounds, press: true)
        case let .type(value):
            guard !value.isEmpty, value.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil,
                  let node = try related(application, kAXFocusedUIElementAttribute),
                  try related(node, kAXWindowAttribute) == window,
                  try flag(node, kAXFocusedAttribute) == true,
                  let role = try text(node, kAXRoleAttribute), AxisRules.textRoles.contains(role) else { throw Self.unsafe }
            let subrole = try text(node, kAXSubroleAttribute) ?? ""
            guard subrole != "AXSecureTextField" else { throw Self.unsafe }
            let names = try labels(node)
            guard AxisRules.canInsert(role: role, subrole: subrole, labels: names, bundleID: bundleID),
                  let rect = try frame(node), bounds.intersects(rect) else { throw Self.unsafe }
            return Selection(node: node, marker: rect.intersection(bounds), role: role, labels: names + [subrole])
        case let .scroll(direction):
            guard [-1, 1].contains(direction) else { throw Self.unavailable }
            let page = direction > 0 ? "AXIncrementPage" : "AXDecrementPage"
            return try unique(in: window) { node, role, _ in
                guard role == "AXScrollArea", let rect = try frame(node), bounds.intersects(rect),
                      let bar = try related(node, kAXVerticalScrollBarAttribute),
                      try text(bar, kAXRoleAttribute) == "AXScrollBar" else { return nil }
                let pages = try children(bar).filter { try text($0, kAXSubroleAttribute) == page }
                guard pages.count == 1, let button = pages.first,
                      try text(button, kAXRoleAttribute) == "AXButton",
                      try related(button, kAXWindowAttribute) == window else { return nil }
                return Selection(node: button, marker: rect.intersection(bounds), role: role, labels: [page])
            }
        case let .key(key):
            guard let command = MenuCommand.commands[key],
                  let bar = try related(application, kAXMenuBarAttribute) else { throw Self.unavailable }
            return try unique(in: bar, menu: command) { node, role, _ in
                guard role == "AXMenuItem", let title = try text(node, kAXTitleAttribute),
                      command.titles.contains(Self.menuTitle(title)), try children(node).isEmpty else { return nil }
                var parent = node
                var seen = Set<Node>()
                while seen.insert(parent).inserted, let next = try related(parent, kAXParentAttribute) {
                    if try text(next, kAXRoleAttribute) == "AXMenuBarItem",
                       let heading = try text(next, kAXTitleAttribute), command.headings.contains(Self.menuTitle(heading)),
                       let rect = try frame(next) {
                        return Selection(node: node, marker: rect, role: role, labels: [title, heading])
                    }
                    parent = next
                }
                throw Self.stale
            }
        }
    }

    private func named(_ query: String, in window: Node, bounds: CGRect, press: Bool) throws -> Selection<Node> {
        let name = AxisRules.normalized(query)
        guard !name.isEmpty, !AxisRules.sensitive([name]) else { throw Self.unsafe }
        let buttons = ["AXButton", "AXRadioButton", "AXMenuButton", "AXDisclosureTriangle", "AXTab"]
        return try unique(in: window) { node, role, subrole in
            let textField = AxisRules.textRoles.contains(role)
            guard buttons.contains(role) || textField || (!press && ["AXCheckBox", "AXLink"].contains(role)) else { return nil }
            let names = try labels(node)
            let primary = names.prefix(3).map(AxisRules.normalized).first { !$0.isEmpty }
            let search = role == "AXSearchField" || subrole == "AXSearchField"
            // “搜索框”只匹配可聚焦的搜索输入区，不能误按同名按钮。
            let matches: Bool
            if name == "搜索框" {
                matches = textField && role != "AXTextArea"
                    && (search || primary == "搜索框")
                    && [nil, "搜索", "搜索框", "search", "search field"].contains(primary)
            } else {
                matches = primary == name || (primary == nil && search && ["搜索", "search"].contains(name))
            }
            guard matches, let rect = try frame(node), bounds.intersects(rect) else { return nil }
            guard !AxisRules.sensitive(names + [subrole]) else { throw Self.unsafe }
            if press && textField {
                guard role != "AXTextArea", AxisRules.searchNames.contains(name),
                      AxisRules.canInsert(role: role, subrole: subrole, labels: names, bundleID: bundleID) else { throw Self.unsafe }
            }
            guard try related(node, kAXWindowAttribute) == window else { throw Self.stale }
            return Selection(node: node, marker: rect.intersection(bounds), role: role, labels: names + [subrole])
        }
    }

    private static func menuTitle(_ title: String) -> String {
        AxisRules.normalized(title).trimmingCharacters(in: CharacterSet(charactersIn: ".…"))
    }

    // 与上游首个命中不同，必须遍历完允许范围并证明结果唯一。超时或局部失败时不执行。
    private func unique(in root: Node, menu: MenuCommand? = nil,
                        match: (Node, String, String) throws -> Selection<Node>?) throws -> Selection<Node> {
        var stack = try children(root)
        var seen = Set<Node>()
        var result: Selection<Node>?
        while let node = stack.popLast() {
            try Task.checkCancellation()
            guard seen.insert(node).inserted else { continue }
            guard let role = try text(node, kAXRoleAttribute) else { throw Self.stale }
            let subrole = try text(node, kAXSubroleAttribute) ?? ""
            if role == "AXSecureTextField" || subrole == "AXSecureTextField" { continue }
            if let menu {
                if role == "AXMenuBarItem", !menu.headings.contains(Self.menuTitle(try text(node, kAXTitleAttribute) ?? "")) { continue }
                if role == "AXMenuItem", !menu.titles.contains(Self.menuTitle(try text(node, kAXTitleAttribute) ?? "")) { continue }
            }
            if let selection = try match(node, role, subrole) {
                guard result == nil else { throw PilotError("有多个匹配的控件，请缩小范围或手动操作。") }
                result = selection
            }
            if !AxisRules.textRoles.contains(role) && role != "AXStaticText" {
                stack.append(contentsOf: try children(node))
            }
        }
        guard let result else { throw Self.unavailable }
        return result
    }
}
