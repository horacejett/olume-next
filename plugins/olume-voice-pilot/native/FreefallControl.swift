// Freefall v0.2.0 e92774592，MIT，见 vendor/freefall/LICENSE。
// 适配 Elements.swift 的遍历起点。只从当前绑定的 AXWindow 开始，不枚举其他窗口的文本。
import AppKit
import ApplicationServices
import FreefallClient
import FreefallCore

typealias FreefallEntry = ElementEntry<AXNode>

extension AXNode {
    func relatedNode(_ attribute: String) -> AXNode? {
        guard let value = attr(attribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return AXNode(value as! AXUIElement)
    }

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

    var selection: AxisEditing? {
        guard !isSecure, isText, let count = attr(kAXNumberOfCharactersAttribute) as? Int,
              let value = attr(kAXSelectedTextRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        if let multiple = attr(kAXSelectedTextRangesAttribute) as? [CFTypeRef], multiple.count != 1 { return nil }
        var range = CFRange()
        guard AXValueGetValue(value as! AXValue, .cfRange, &range) else { return nil }
        return AxisEditing(range: NSRange(location: range.location, length: range.length), count: count, ranges: nil)
    }
}

struct FreefallControl: Equatable {
    let node: AXUIElement
    let snapshot: ElementSnapshot
    let labels: [String]
    let selection: AxisEditing?

    init(_ source: AXNode, window: AXNode, pid: pid_t) throws {
        guard source.pid == pid, source.element == window.element ||
              source.relatedNode(kAXWindowAttribute)?.element == window.element else { throw FreefallFailure.stale }
        guard !source.isSecure else { throw FreefallFailure.refused }
        guard let snap = ElementReader.snapshot(source), snap.enabled else { throw FreefallFailure.unavailable }
        node = source.element
        snapshot = snap
        labels = snap.name.components(separatedBy: "\u{1F}") +
            [source.string(kAXHelpAttribute) ?? "", source.subrole, try source.enclosingName(in: window, pid: pid)]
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
        let active = application.relatedNode(kAXFocusedWindowAttribute)
        if let active, let box = active.frame, FreefallWindow.same(box, frame) {
            window = active
        } else {
            guard target.background else { throw FreefallFailure.stale }
            let matching = application.windows.filter { $0.frame.map { FreefallWindow.same($0, frame) } == true }
            guard matching.count == 1, let unique = matching.first else { throw FreefallFailure.unavailable }
            window = unique
        }
        guard window.pid == target.pid, window.role == "AXWindow", window.subrole == "AXStandardWindow",
              window.attr(kAXModalAttribute) as? Bool == false,
              window.attr(kAXMinimizedAttribute) as? Bool == false,
              !AxisRules.sensitive([window.title]),
              !window.children.contains(where: { ["AXWindow", "AXSheet", "AXDialog"].contains($0.role) })
        else { throw FreefallFailure.refused }
        if let focused = application.focused {
            guard !focused.isSecure else { throw FreefallFailure.refused }
            if focused.isText { _ = try control(focused) }
        }
    }

    func control(_ node: AXNode) throws -> FreefallControl {
        try FreefallControl(node, window: window, pid: pid)
    }

    func hit(_ point: CGPoint) throws -> AXNode {
        guard frame.contains(point), let node = application.elementOrDeepest(at: point),
              node.pid == pid, node.frame?.contains(point) == true else { throw FreefallFailure.unavailable }
        // 命中图标或文字时向上找到实际按钮。遇到安全字段立即拒绝。
        var current = node
        for _ in 0..<8 {
            guard !current.isSecure else { throw FreefallFailure.refused }
            if current.isText || current.isPressable { return current }
            guard current.element != window.element, let parent = current.parent,
                  parent.pid == pid, parent.frame?.contains(point) == true else { break }
            current = parent
        }
        return node
    }

    func table(_ mapping: Mapping) throws -> [FreefallEntry] {
        var stack = [window]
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
                if node.frame.map({ frame.intersects($0) }) ?? true { throw FreefallFailure.refused }
                continue
            }
            if role == "AXSheet" || role == "AXDialog" { throw FreefallFailure.refused }
            if !node.isText { stack.append(contentsOf: node.children.reversed()) }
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
            let w = max(1, Int((rect.width * CGFloat(mapping.shotW) / frame.width).rounded()))
            let h = max(1, Int((rect.height * CGFloat(mapping.shotH) / frame.height).rounded()))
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
