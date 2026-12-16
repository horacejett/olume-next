// Freefall v0.2.0 e92774592，MIT，见 vendor/freefall/LICENSE。
// 适配 Elements.swift 的遍历起点。只从当前绑定的 AXWindow 开始，不枚举其他窗口的文本。
import AppKit
import Carbon.HIToolbox
import ApplicationServices
import FreefallClient
import FreefallCore

typealias FreefallEntry = ElementEntry<AXNode>

extension AXNode {
    // 上游的元素上下文规则。只使用同一窗口中命名容器的标签，不读取正文或其他窗口。
    func enclosingName(in window: AXNode, pid: pid_t) throws -> String {
        var current = self
        for _ in 0..<5 {
            guard current.element != window.element, let next = current.parent, next.pid == pid,
                  next.element != window.element, next.role != "AXApplication", next.role != "AXWindow" else { break }
            guard !next.isSecure else { throw FreefallFailure.refused }
            if next.isText { break }
            let name = ElementContext.name(title: next.title, label: next.label, placeholder: "", help: "")
            if !name.isEmpty { return ElementContext.ancestor(role: next.role, ownName: name, inherited: "") }
            current = next
        }
        return ""
    }

    // 仅在已核验的空选区上读取插入点横坐标，不读取文字。
    var insertionX: CGFloat? {
        guard !isSecure, isText, let selection = attr(kAXSelectedTextRangeAttribute) else { return nil }
        var value: CFTypeRef?
        let key = kAXBoundsForRangeParameterizedAttribute as CFString
        guard AXUIElementCopyParameterizedAttributeValue(element, key, selection, &value) == .success,
              let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var box = CGRect.zero
        guard AXValueGetValue(value as! AXValue, .cgRect, &box), box.width == 0, box.height > 0 else { return nil }
        return box.minX
    }

    var selection: AxisEditing? {
        guard !isSecure, isText, let count = attr(kAXNumberOfCharactersAttribute) as? Int,
              let value = attr(kAXSelectedTextRangeAttribute) else { return nil }
        func selectedRange(_ item: CFTypeRef) -> NSRange? {
            var range = CFRange()
            guard CFGetTypeID(item) == AXValueGetTypeID(),
                  AXValueGetValue(item as! AXValue, .cfRange, &range) else { return nil }
            return NSRange(location: range.location, length: range.length)
        }
        guard let range = selectedRange(value) else { return nil }
        var ranges: [NSRange]?
        if let multiple = attr(kAXSelectedTextRangesAttribute) {
            guard let list = multiple as? [CFTypeRef], list.count == 1, let only = selectedRange(list[0]) else { return nil }
            ranges = [only]
        }
        return AxisEditing(range: range, count: count, ranges: ranges)
    }
}

extension AxisEditing {
    // 只描述当前可见控件的编辑状态，不读取或上传文字、字符数与选区内容。
    func hint(_ number: Int) -> String {
        let state: String
        if count == 0 { state = "为空" }
        else if range.length == count { state = "已全选，键入会替换全部文字" }
        else if range.length > 0 { state = "有部分选区，键入会覆盖选区" }
        else if range.location == count { state = "光标在末尾，键入会追加" }
        else { state = "光标不在末尾" }
        return "输入框 #\(number) 已聚焦，" + state + "。"
    }
}

struct FreefallControl: Equatable {
    let node: AXUIElement
    let snapshot: ElementSnapshot
    let labels: [String]
    let selection: AxisEditing?
    let subrole: String

    init(_ source: AXNode, window: AXNode, pid: pid_t) throws {
        guard source.pid == pid, source.element == window.element ||
              source.relatedNode(kAXWindowAttribute)?.element == window.element else { throw FreefallFailure.stale }
        guard !source.isSecure else { throw FreefallFailure.refused }
        guard let snap = ElementReader.snapshot(source), snap.enabled else { throw FreefallFailure.unavailable }
        node = source.element
        snapshot = snap
        subrole = source.subrole
        labels = snap.name.components(separatedBy: "\u{1F}") +
            [source.string(kAXHelpAttribute) ?? "", subrole, try source.enclosingName(in: window, pid: pid)]
        guard !AxisRules.sensitive(labels) else { throw FreefallFailure.refused }
        selection = source.selection
    }

}

struct FreefallTree {
    let application: AXNode
    let window: AXNode
    let frame: CGRect
    let pid: pid_t

    init(target: FreefallWindow, frame: CGRect) throws {
        self.frame = frame
        pid = target.pid
        application = AXNode.application(pid: target.pid)
        guard AXUIElementSetMessagingTimeout(application.element, 0.25) == .success else {
            throw FreefallFailure.unavailable
        }
        let active = application.relatedNode(kAXFocusedWindowAttribute) ?? application.focused?.relatedNode(kAXWindowAttribute)
        if let active, let box = active.frame, PilotWindows.same(box, frame) {
            window = active
        } else {
            guard target.background || active == nil else { throw FreefallFailure.stale }
            let matching = application.allWindows.filter { $0.frame.map { PilotWindows.same($0, frame) } == true }
            guard matching.count == 1, let unique = matching.first else { throw FreefallFailure.unavailable }
            window = unique
        }
        guard window.pid == target.pid, ["AXWindow", "AXDialog", "AXSheet"].contains(window.role),
              !window.isSecure,
              window.attr(kAXMinimizedAttribute) as? Bool != true,
              !AxisRules.sensitive([window.title, window.label, window.subrole])
        else { throw FreefallFailure.refused }
        if let focused = application.focused {
            guard !focused.isSecure else { throw FreefallFailure.refused }
            if focused.isText { _ = try control(focused) }
        }
    }

    func control(_ node: AXNode) throws -> FreefallControl {
        try FreefallControl(node, window: window, pid: pid)
    }

    // 对应上游 ClientSession.runElement 与 Executor.execute 的分流。
    // 自绘界面可能只暴露一层 AXGroup。它不代表具体按钮，不用容器名授权点击。
    func hit(_ point: CGPoint, coordinateClick: Bool = false) throws -> AXNode? {
        guard frame.contains(point) else { throw FreefallFailure.denied }
        guard let node = application.elementOrDeepest(at: point) else {
            if coordinateClick { return nil }
            throw FreefallFailure.unavailable
        }
        guard node.pid == pid, !node.isSecure else { throw FreefallFailure.refused }
        if coordinateClick {
            // 应用菜单的 AXWindow 可以与文稿不同。自绘控件没有可用编号时沿用原版像素点击。
            let owner = node.relatedNode(kAXWindowAttribute)
            if node.frame?.contains(point) != true || (owner?.element != window.element && node.element != window.element) {
                let labels = [node.title, node.label, node.subrole, node.string(kAXHelpAttribute) ?? ""]
                guard !AxisRules.sensitive(labels), !AxisRisk.visualEffect(labels) else { throw FreefallFailure.refused }
                return nil
            }
        }
        guard node.frame?.contains(point) == true else { throw FreefallFailure.stale }
        // 命中图标或文字时向上找到实际按钮。遇到安全字段立即拒绝。
        var current = node
        for _ in 0..<8 {
            guard !current.isSecure else { throw FreefallFailure.refused }
            if current.isText || current.isPressable { return current }
            guard current.element != window.element, let parent = current.parent,
                  parent.pid == pid, parent.frame?.contains(point) == true else { break }
            current = parent
        }
        if coordinateClick && ["AXGroup", "AXWindow", "AXApplication"].contains(node.role) {
            guard !AxisRules.sensitive([node.title, node.label, node.subrole, node.string(kAXHelpAttribute) ?? ""])
            else { throw FreefallFailure.refused }
            return nil
        }
        return node
    }

    func table(_ mapping: Mapping) throws -> [FreefallEntry] {
        guard !IsSecureEventInputEnabled() else { throw FreefallFailure.refused }
        // 原版应用模式的画面可能包含多扇窗口。逐窗检查可见的敏感字段，只给焦点窗编控件号。
        let siblings = application.allWindows.filter { item in
            item.element != window.element && item.pid == pid && mapping.mayShow(item.frame)
                && item.attr(kAXMinimizedAttribute) as? Bool != true
        }
        guard !siblings.contains(where: { AxisRules.sensitive([$0.title]) }) else { throw FreefallFailure.refused }
        var stack = [window] + siblings
        var seen = Set<AXUIElement>()
        var rows = [FreefallEntry]()
        let deadline = ContinuousClock.now + .seconds(2)
        while let node = stack.popLast() {
            try Task.checkCancellation()
            if !seen.insert(node.element).inserted { continue }
            guard seen.count <= 4000, ContinuousClock.now < deadline else {
                throw PilotError("窗口控件过多或没有及时响应。请先切换到较简单的窗口。")
            }
            guard node.pid == pid, node.attr("AXHidden") as? Bool != true else { continue }
            let role = node.role
            if node.isSecure {
                throw FreefallFailure.refused
            }
            if ["AXSheet", "AXDialog"].contains(role), AxisRules.sensitive([node.title, node.label]) {
                throw FreefallFailure.refused
            }
            if !node.isText { stack.append(contentsOf: node.children.reversed()) }
            else if AxisRules.sensitive([node.title, node.label, node.subrole, node.string("AXPlaceholderValue") ?? ""]) {
                throw FreefallFailure.refused
            }
            let actionable = AXNode.textRoles.contains(role) || AXNode.pressRoles.contains(role)
                || ["AXCell", "AXRow", "AXSlider", "AXIncrementor", "AXColorWell"].contains(role)
            guard actionable, let rect = node.frame, frame.contains(rect), rect.width > 0, rect.height > 0,
                  node.relatedNode(kAXWindowAttribute)?.element == window.element,
                  let p = mapping.toShot(rect.minX, rect.minY),
                  let snapshot = ElementReader.snapshot(node), snapshot.pid == pid else { continue }
            let labels = snapshot.name.components(separatedBy: "\u{1F}")
            guard labels.count == 4 else { continue }
            let help = node.string(kAXHelpAttribute) ?? ""
            let unnamed = ElementContext.name(title: labels[0], label: labels[1], placeholder: labels[2], help: help).isEmpty
            let ancestor = unnamed ? try node.enclosingName(in: window, pid: pid) : ""
            if AxisRules.sensitive(labels + [help, node.subrole, ancestor]) {
                if node.isText { throw FreefallFailure.refused }
                continue
            }
            guard rows.count < ElementOrdering.defaultLimit * 3 else { continue }
            let w = max(1, Int((rect.width * CGFloat(mapping.shotW) / mapping.display.widthPt).rounded()))
            let h = max(1, Int((rect.height * CGFloat(mapping.shotH) / mapping.display.heightPt).rounded()))
            let visible = labels.map { String($0.prefix(160)) }
            // 不把 AXValue、选区、控件的内部标识或窗口标题发送给模型。
            let info = AXElementInfo(role: role, title: visible.first ?? "", label: visible[1], placeholder: visible[2],
                                     x: p.x, y: p.y, w: min(w, mapping.shotW - p.x), h: min(h, mapping.shotH - p.y),
                                     help: String(help.prefix(160)), ancestor: ancestor.isEmpty ? nil : ancestor)
            rows.append(FreefallEntry(info: info, actionable: true, snapshot: snapshot, ref: node))
        }
        return ElementOrdering.numbered(rows).0
    }
}
