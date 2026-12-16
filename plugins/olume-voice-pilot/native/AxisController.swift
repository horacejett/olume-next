// 基于 Freefall v0.2.0 的 FreefallClient/AX.swift 与 Executor.swift 精简。
// Copyright (c) 2026 Freefall contributors，MIT。全程使用目标进程的 AX 对象，不创建系统级输入。
import AppKit
import ApplicationServices
import Darwin

// 进程对象是唯一的执行目标。另一个进程即使名称或包名相同也不能代替用户选择。
private func unambiguous(_ target: NSRunningApplication, bundleID: String) -> Bool {
    guard let name = target.localizedName, !AxisRules.normalized(name).isEmpty else { return false }
    let apps = NSWorkspace.shared.runningApplications
    guard apps.contains(target) else { return false }
    return !apps.contains { other in
        other != target && other.activationPolicy == .regular && !other.isTerminated
            && AxisRules.conflicts(name, bundleID: bundleID, otherName: other.localizedName, otherID: other.bundleIdentifier)
    }
}

@MainActor
final class AxisController {
    private var pending: Task<AxisResult, Error>?
    private var dismissal: Task<Void, Never>?
    private var marker: AxisPanel?
    private var generation = 0

    static func allows(_ target: NSRunningApplication) -> Bool {
        guard target.activationPolicy == .regular, !target.isTerminated, target.isFinishedLaunching,
              target.processIdentifier > 0, target != .current,
              let id = target.bundleIdentifier, !id.isEmpty else { return false }
        return AxisRules.allowsApp([id, target.localizedName ?? "", target.executableURL?.lastPathComponent ?? ""])
            && unambiguous(target, bundleID: id)
    }

    func clear() {
        generation += 1
        pending?.cancel()
        pending = nil
        dismissal?.cancel()
        dismissal = nil
        marker?.orderOut(nil)
        marker = nil
    }

    func perform(_ action: PilotAction, in target: NSRunningApplication, guide: Bool) async throws -> String {
        clear()
        try Task.checkCancellation()
        guard Self.allows(target), target.isActive, !target.isHidden,
              let bundleID = target.bundleIdentifier else {
            throw PilotError("请先切到所选应用的普通窗口。")
        }
        guard AXIsProcessTrusted() else { throw PilotError("请在系统设置中为助手开启辅助功能权限。") }
        let screens = NSScreen.screens.map(\.frame)
        guard let top = screens.first?.maxY else { throw PilotError("无法确定当前显示器，请重试。") }
        let displays = screens.map { AxisGeometry.flip($0, top: top) }
        let ticket = generation
        let pid = target.processIdentifier
        // AX 查询可能被第三方应用拖慢。主线程始终可接收停止和退出。
        let work = Task.detached(priority: .userInitiated) {
            let tree = MacAxisTree(application: AXUIElementCreateApplication(pid), target: target,
                                   pid: pid, bundleID: bundleID, displays: displays)
            return try tree.run(action, guide: guide)
        }
        pending = work
        defer { if generation == ticket { pending = nil } }
        let result = try await withTaskCancellationHandler(operation: {
            try await work.value
        }, onCancel: { work.cancel() })
        try Task.checkCancellation()
        guard generation == ticket else { throw CancellationError() }
        if let box = result.marker {
            guard target.isActive, !target.isTerminated, !target.isHidden, target.processIdentifier == pid,
                  screens == NSScreen.screens.map(\.frame) else { throw PilotError("目标已变化，请重新定位。") }
            marker = AxisPanel(target: AxisGeometry.flip(box, top: top))
            marker?.orderFrontRegardless()
            dismissal = Task { [weak self] in
                let end = ContinuousClock.now + .seconds(3)
                while ContinuousClock.now < end, target.isActive, !target.isTerminated, !target.isHidden {
                    do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
                }
                if self?.generation == ticket { self?.clear() }
            }
        }
        return result.message
    }
}

private struct MacAxisTree: AxisTree {
    let application: AXUIElement
    let target: NSRunningApplication
    let pid: pid_t
    let bundleID: String
    let displays: [CGRect]
    private let deadline = ContinuousClock.now + .seconds(3)

    private var changed: PilotError { PilotError("目标不可用或已切换，请重新选择应用。") }

    func checkTarget() throws {
        // 仅查询所选进程的归属，不允许跨用户或控制提权后的应用。
        var info = proc_bsdinfo()
        let bytes = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, bytes) == bytes,
              info.pbi_uid != 0, info.pbi_uid == geteuid(), info.pbi_ruid == getuid(),
              NSRunningApplication(processIdentifier: pid) == target, target.isActive,
              !target.isHidden, !target.isTerminated, target.bundleIdentifier == bundleID,
              target.activationPolicy == .regular, unambiguous(target, bundleID: bundleID),
              try flag(application, kAXFrontmostAttribute) == true else {
            throw changed
        }
    }

    private func check(_ node: AXUIElement) throws {
        try Task.checkCancellation()
        guard ContinuousClock.now < deadline else { throw PilotError("查找控件超时，请稍后重试。") }
        var owner: pid_t = 0
        guard target.isActive, !target.isTerminated, target.processIdentifier == pid,
              AXUIElementGetPid(node, &owner) == .success, owner == pid,
              AXUIElementSetMessagingTimeout(node, 0.25) == .success else { throw changed }
    }

    private func read(_ node: AXUIElement, _ attribute: String) throws -> CFTypeRef? {
        try check(node)
        var value: CFTypeRef?
        switch AXUIElementCopyAttributeValue(node, attribute as CFString, &value) {
        case .success: return value
        case .attributeUnsupported, .noValue: return nil
        case .cannotComplete: throw PilotError("应用没有及时响应，请稍后重试。")
        default: throw changed
        }
    }

    func text(_ node: AXUIElement, _ attribute: String) throws -> String? {
        try read(node, attribute) as? String
    }

    func flag(_ node: AXUIElement, _ attribute: String) throws -> Bool? {
        try read(node, attribute) as? Bool
    }

    private func element(_ value: CFTypeRef) throws -> AXUIElement {
        guard CFGetTypeID(value) == AXUIElementGetTypeID() else { throw changed }
        return value as! AXUIElement
    }

    func related(_ node: AXUIElement, _ attribute: String) throws -> AXUIElement? {
        try read(node, attribute).map(element)
    }

    func children(_ node: AXUIElement) throws -> [AXUIElement] {
        guard let raw = try read(node, kAXChildrenAttribute) else { return [] }
        guard let list = raw as? [CFTypeRef] else { throw changed }
        return try list.map(element)
    }

    func frame(_ node: AXUIElement) throws -> CGRect? {
        guard let position = try read(node, kAXPositionAttribute), let size = try read(node, kAXSizeAttribute),
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var origin = CGPoint.zero
        var dimensions = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &origin),
              AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else { return nil }
        return AxisGeometry.visible(CGRect(origin: origin, size: dimensions), on: displays)
    }

    private func range(_ value: CFTypeRef) throws -> NSRange {
        var range = CFRange()
        guard CFGetTypeID(value) == AXValueGetTypeID(),
              AXValueGetValue(value as! AXValue, .cfRange, &range) else { throw changed }
        return NSRange(location: range.location, length: range.length)
    }

    func editing(_ node: AXUIElement) throws -> AxisEditing? {
        guard let count = try read(node, kAXNumberOfCharactersAttribute) as? Int else { return nil }
        var ranges: [NSRange]?
        if let multiple = try read(node, kAXSelectedTextRangesAttribute) {
            guard let list = multiple as? [CFTypeRef], list.count == 1 else { return nil }
            ranges = try list.map(range)
        }
        guard let selected = try read(node, kAXSelectedTextRangeAttribute) else { return nil }
        return try AxisEditing(range: range(selected), count: count, ranges: ranges)
    }

    func supports(_ change: AxisChange, at node: AXUIElement) throws -> Bool {
        try check(node)
        switch change {
        case .press:
            var names: CFArray?
            return AXUIElementCopyActionNames(node, &names) == .success
                && (names as? [String])?.contains(kAXPressAction) == true
        case .focusSearch, .insert:
            let attributes = change == .focusSearch ? [kAXSelectedTextAttribute, kAXFocusedAttribute] : [kAXSelectedTextAttribute]
            for attribute in attributes {
                var writable = DarwinBoolean(false)
                guard AXUIElementIsAttributeSettable(node, attribute as CFString, &writable) == .success,
                      writable.boolValue else { return false }
            }
            return true
        }
    }

    func apply(_ change: AxisChange, to node: AXUIElement) throws {
        try check(node)
        let status: AXError
        switch change {
        case .press:
            status = AXUIElementPerformAction(node, kAXPressAction as CFString)
        case .focusSearch:
            status = AXUIElementSetAttributeValue(node, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        case let .insert(value):
            status = AXUIElementSetAttributeValue(node, kAXSelectedTextAttribute as CFString, value as CFString)
        }
        guard status == .success else {
            throw PilotError("无法确认操作结果，请先检查目标应用。助手不会自动重试。")
        }
    }
}
