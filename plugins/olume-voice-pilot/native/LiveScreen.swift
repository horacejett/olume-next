import FreefallCore
import FreefallClient
// Freefall v0.2.0 e92774592e0f7502c630040acdf3fe2df6da1872，MIT，见 vendor/freefall/LICENSE。
// Copyright (c) 2026 Freefall contributors。适配 FreefallClient/Capture.swift 的私密模式。
// ScreenCaptureKit 仅捕获首次选定的独立窗口，禁止切换到另一个窗口或回退到整个显示器。
import AppKit
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

extension AXNode {
    func relatedNode(_ attribute: String) -> AXNode? {
        guard let value = attr(attribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return AXNode(value as! AXUIElement)
    }
}

// Freefall 按 PID 过滤可采集窗口。单窗授权下用焦点窗口消除歧义，
// 不要求应用向辅助功能公开标题栏按钮，也不按尺寸或排列顺序猜测。
enum PilotWindows {
    static func focusedFrame(_ pid: pid_t) -> CGRect? {
        let app = AXNode.application(pid: pid)
        guard AXUIElementSetMessagingTimeout(app.element, 0.25) == .success,
              let window = app.relatedNode(kAXFocusedWindowAttribute) ?? app.focused?.relatedNode(kAXWindowAttribute),
              window.pid == pid else { return nil }
        return window.frame
    }

    static func candidates(_ windows: [NSDictionary], pid: pid_t, background: Bool) -> [NSDictionary] {
        var result: [NSDictionary] = []
        for row in windows {
            guard let owner = row[kCGWindowOwnerPID] as? pid_t, let layer = row[kCGWindowLayer] as? Int,
                  (row[kCGWindowAlpha] as? Double ?? 1) > 0, frame(row) != nil else { continue }
            // 调用方只传入 optionOnScreenOnly 的窗口列表。
            let source = CaptureSource.Window(pid: owner, onScreen: row[kCGWindowIsOnscreen] as? Bool ?? true, layer: layer)
            if !background && result.isEmpty && source.onScreen && layer == 0 && owner != pid { return [] }
            if CaptureSource.capturable(pid: pid, windows: [source]) { result.append(row) }
        }
        return result
    }

    static func selected(_ windows: [NSDictionary], pid: pid_t, background: Bool,
                         focusedFrame: (pid_t) -> CGRect? = PilotWindows.focusedFrame) -> NSDictionary? {
        let rows = candidates(windows, pid: pid, background: background)
        guard rows.count > 1 else { return rows.first }
        guard let focused = focusedFrame(pid) else { return nil }
        let matches = rows.filter { row in frame(row).map { same($0, focused) } == true }
        return matches.count == 1 ? matches.first : nil
    }

    static func frame(_ row: NSDictionary) -> CGRect? {
        guard let box = row[kCGWindowBounds] as? [String: CGFloat],
              let x = box["X"], let y = box["Y"], let width = box["Width"], let height = box["Height"],
              width > 0, height > 0 else { return nil }
        return CGRect(x: x, y: y, width: width, height: height)
    }

    static func same(_ a: CGRect, _ b: CGRect) -> Bool {
        a.insetBy(dx: -2, dy: -2).contains(b) && b.insetBy(dx: -2, dy: -2).contains(a)
    }
}

@MainActor final class LiveScreen {
    struct Window: Equatable {
        let pid: pid_t
        let id: CGWindowID

        static func first(_ windows: [NSDictionary], pid: pid_t) -> Window? {
            guard let visible = PilotWindows.selected(windows, pid: pid, background: false),
                  let id = visible[kCGWindowNumber] as? CGWindowID, id != kCGNullWindowID else { return nil }
            return Window(pid: pid, id: id)
        }

        static func front(_ target: NSRunningApplication) -> Window? {
            guard !target.isTerminated, target.isActive, !target.isHidden,
                  NSRunningApplication(processIdentifier: target.processIdentifier) == target,
                  let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                           kCGNullWindowID) as? [NSDictionary] else { return nil }
            return first(windows, pid: target.processIdentifier)
        }

        func accepts(_ candidate: CGWindowID, owner: pid_t, layer: Int, onScreen: Bool) -> Bool {
            let source = CaptureSource.Window(pid: owner, onScreen: onScreen, layer: layer)
            let visible = CaptureSource.capturable(pid: pid, windows: [source])
            return candidate == id && CaptureSource.choose(mode: .app, targetApp: String(pid),
                                                          appCapturable: visible) == .targetApp
        }
    }

    private let target: NSRunningApplication
    private let bound: Window
    private var stopped = false
    private var capturing = false
    private var encoder = LiveFrameEncoder()
    private static let changed = PilotError("共享窗口或权限已变化，已停止共享。请选择普通窗口后重新开始。")

    init(target: NSRunningApplication) throws {
        guard AxisController.allows(target), let bound = Window.front(target) else { throw Self.changed }
        guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
            throw PilotError("请在系统设置的「隐私与安全性」中允许助手录制屏幕，然后重新开始。")
        }
        self.target = target
        self.bound = bound
        guard current else { throw Self.changed }
    }

    var current: Bool {
        guard !stopped, CGPreflightScreenCaptureAccess(), Window.front(target) == bound else {
            stopped = true
            return false
        }
        return true
    }

    func frame() async throws -> Data? {
        guard current else { throw Self.changed }
        guard !capturing else { return nil }
        capturing = true
        defer { capturing = false }
        do {
            try Task.checkCancellation()
            let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
            guard current, let window = content.windows.first(where: { $0.windowID == bound.id }),
                  let owner = window.owningApplication, owner.bundleIdentifier == target.bundleIdentifier,
                  bound.accepts(window.windowID, owner: owner.processID, layer: window.windowLayer, onScreen: window.isOnScreen),
                  window.frame.width >= 8, window.frame.height >= 8 else { throw Self.changed }
            let filter = SCContentFilter(desktopIndependentWindow: window)
            let config = SCStreamConfiguration()
            let size = LiveFrameEncoder.size(window.frame.size, scale: CGFloat(filter.pointPixelScale))
            config.width = size.width
            config.height = size.height
            config.pixelFormat = kCVPixelFormatType_32BGRA
            config.showsCursor = false
            config.capturesAudio = false
            config.ignoreShadowsSingleWindow = true
            if #available(macOS 14.2, *) { config.includeChildWindows = false }
            try await checkBounds(window.frame)
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            try await checkBounds(window.frame)
            let data = try encoder.encode(image)
            try Task.checkCancellation()
            guard current else { throw Self.changed }
            return data
        } catch {
            stopped = true
            if error is CancellationError { throw error }
            throw Self.changed
        }
    }

    private func checkBounds(_ expected: CGRect) async throws {
        let bounds = try await AxisController.captureBounds(in: target)
        guard current, bounds.insetBy(dx: -2, dy: -2).contains(expected),
              expected.insetBy(dx: -2, dy: -2).contains(bounds) else { throw Self.changed }
    }
}

struct LiveFrameEncoder {
    private var gate = FrameGate()
    private var sent: ContinuousClock.Instant?
    private var size: CGSize?

    // FreefallCore/Mapping.swift::frameSize
    static func size(_ points: CGSize, scale: CGFloat) -> (width: Int, height: Int) {
        let pw = points.width * scale, ph = points.height * scale
        let longest = max(pw, ph)
        let k = longest > 1280 ? 1280 / longest : 1
        return (max(1, Int((pw * k).rounded())), max(1, Int((ph * k).rounded())))
    }

    mutating func encode(_ image: CGImage, at now: ContinuousClock.Instant = .now) throws -> Data? {
        let width = image.width, height = image.height
        let error = PilotError("无法编码所选窗口的画面。")
        guard (1...1280).contains(width), (1...1280).contains(height),
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
              let bytes = context.data else { throw error }
        let bounds = CGRect(x: 0, y: 0, width: width, height: height)
        context.draw(image, in: bounds)
        if size != bounds.size { gate.reset(); size = bounds.size }
        let grid = FrameGate.grid(bytes: bytes, width: width, height: height, bytesPerRow: context.bytesPerRow)
        let changed = gate.feed(grid, width: width, height: height)
        if changed == nil, let sent, sent.duration(to: now) < .seconds(1) { return nil }

        let output = NSMutableData()
        guard let frame = context.makeImage(),
              let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw error
        }
        CGImageDestinationAddImage(destination, frame, [kCGImageDestinationLossyCompressionQuality: 0.7] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw error }
        sent = now
        return output as Data
    }
}
