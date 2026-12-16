// Freefall v0.2.0 e92774592，MIT，见 vendor/freefall/LICENSE。
// 适配 Capture.swift / CapturePlan.swift 的私密模式。身份固定到进程实例及一个窗口。
import AppKit
import ApplicationServices
import FreefallCore
import FreefallClient
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

enum FreefallFailure {
    static let stale = PilotError("窗口、焦点或画面已变化，请观察当前窗口后重新操作。")
    static let denied = PilotError("此操作不在当前窗口的授权范围内。")
    static let unavailable = PilotError("无法核验这个控件，请重新选择目标。")
    static let refused = PilotError("助手不会读取或操作凭据、支付页面和系统权限窗口。")
}

struct FreefallWindow: Sendable {
    let app: NSRunningApplication
    let process: ProcessIdentity
    let bundle: String
    let name: String
    let id: CGWindowID
    let mode: InputMode
    let background: Bool
    var pid: pid_t { app.processIdentifier }

    @MainActor init(app: NSRunningApplication, background: Bool, guide: Bool) throws {
        guard AxisController.allows(app), AXPermission.trusted,
              let bundle = app.bundleIdentifier, let process = ProcessIdentity.of(app.processIdentifier) else {
            throw FreefallFailure.denied
        }
        guard let row = PilotWindows.selected(Self.windows(), pid: app.processIdentifier, background: background),
              let id = row[kCGWindowNumber] as? CGWindowID, id != kCGNullWindowID else {
            throw PilotError("没有找到唯一的目标窗口。请打开要操作的窗口并切到前台，再开始收听。")
        }
        self.app = app
        self.bundle = bundle
        self.name = app.localizedName ?? bundle
        self.id = id
        self.process = process
        self.mode = guide ? .guide : (background ? .background : .drive)
        self.background = background
        // 只从用户选择的视觉模式进入此初始化，不在加载插件时请求授权。
        guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
            throw PilotError("请在系统设置中允许言出法随录制屏幕，然后重新开始。")
        }
        _ = try bounds()
    }

    static func windows() -> [NSDictionary] {
        CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [NSDictionary] ?? []
    }

    // 后台允许被别的进程遮住，仍不允许进程内切换窗口、最小化或 PID 重用。
    func bounds() throws -> CGRect {
        try Task.checkCancellation()
        var info = proc_bsdinfo()
        let bytes = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard !app.isTerminated, !app.isHidden, background || app.isActive,
              proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, bytes) == bytes,
              info.pbi_uid != 0, info.pbi_uid == geteuid(), info.pbi_ruid == getuid(),
              app.bundleIdentifier == bundle, Apps.find(bundle) == app,
              ProcessIdentity.stillBound(process, current: .of(pid)),
              AXPermission.trusted, CGPreflightScreenCaptureAccess(),
              let row = PilotWindows.selected(Self.windows(), pid: pid, background: background),
              row[kCGWindowNumber] as? CGWindowID == id, let frame = PilotWindows.frame(row),
              frame.width >= 8, frame.height >= 8 else { throw FreefallFailure.stale }
        return frame
    }

    // 移植原版 Executor.clickStack，授权范围收紧到同一个窗口编号。
    // 系统 Dock 可能报告整屏大小的层。只有系统命中测试确认该点属于目标进程，
    // 才忽略该层。真实 Dock 按钮、通知、其他应用和本插件的交互区依旧拦截。
    static func clickStack(_ windows: [NSDictionary], id: CGWindowID, pid: pid_t, background: Bool,
                           point: CGPoint?, dockPID: () -> pid_t? = systemDock,
                           hitPID: (CGPoint) -> pid_t? = { AXNode.systemWide.element(at: $0)?.pid }) -> [StackedWindow] {
        let own = OwnWindows.snapshot()
        func entry(_ frame: CGRect, target: Bool) -> StackedWindow {
            StackedWindow(x: frame.minX, y: frame.minY, w: frame.width, h: frame.height, isTarget: target)
        }
        var stack = background ? [] : own.takingClicks.map { entry($0, target: false) }
        for row in windows {
            guard let frame = PilotWindows.frame(row), (row[kCGWindowAlpha] as? Double ?? 1) > 0 else { continue }
            let owner = row[kCGWindowOwnerPID] as? pid_t
            let number = row[kCGWindowNumber] as? CGWindowID
            if background && owner != pid { continue }
            if owner == getpid(), let number, own.clickThrough.contains(Int(number)) { continue }
            if !background, let point, frame.contains(point),
               row[kCGWindowLayer] as? Int32 == CGWindowLevelForKey(.dockWindow),
               row[kCGWindowName] as? String == "Dock", frame == CGDisplayBounds(CGMainDisplayID()),
               let owner, owner == dockPID(), hitPID(point) == pid { continue }
            stack.append(entry(frame, target: owner == pid && number == id))
        }
        return stack
    }

    private static func systemDock() -> pid_t? {
        NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock")
            .first { $0.bundleURL?.path == "/System/Library/CoreServices/Dock.app" }?.processIdentifier
    }

    static func hitsWindow(_ point: CGPoint, id: CGWindowID, pid: pid_t, background: Bool,
                           windows: [NSDictionary]) -> Bool {
        let stack = clickStack(windows, id: id, pid: pid, background: background, point: point)
        return stack.first { $0.contains(point.x, point.y) }?.isTarget == true
    }

    func capture(_ frame: CGRect) async throws -> CGImage {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let window = content.windows.first(where: { $0.windowID == id }),
              let owner = window.owningApplication, owner.processID == pid, owner.bundleIdentifier == bundle,
              window.windowLayer == 0, window.isOnScreen, PilotWindows.same(frame, window.frame),
              try bounds() == frame else { throw FreefallFailure.stale }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        let size = Mapping.frameSize(widthPt: frame.width, heightPt: frame.height, scale: Double(filter.pointPixelScale))
        config.width = size.0
        config.height = size.1
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.capturesAudio = false
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        if #available(macOS 14.2, *) { config.includeChildWindows = false }
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        guard try bounds() == frame else { throw FreefallFailure.stale }
        return image
    }
}

struct FreefallFrame: Encodable, Sendable {
    let seq: Int
    let jpeg: Data
    let width: Int
    let height: Int
    let elements: [AXElementInfo]
    let changed: Bool
    let app: String
    var editing: String?
    var focusedSearch: Int?
}

struct FreefallPixels {
    let jpeg: Data
    let grid: [UInt8]
    let mapping: Mapping
    static let limit = 500 * 1024

    // 重新绘制去掉无关元数据。只编码当前单窗图像，超限时降低 JPEG 质量。
    init(image: CGImage, bounds: CGRect, id: CGWindowID) throws {
        let w = image.width, h = image.height
        guard (1...1280).contains(w), (1...1280).contains(h),
              let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
              let bytes = context.data else { throw FreefallFailure.unavailable }
        context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        guard let pixels = context.makeImage() else { throw FreefallFailure.unavailable }
        grid = FrameGate.grid(bytes: bytes, width: w, height: h, bytesPerRow: context.bytesPerRow)
        mapping = Mapping(shotW: w, shotH: h, display: .init(id: id, x: bounds.minX, y: bounds.minY,
                          widthPt: bounds.width, heightPt: bounds.height, scale: CGFloat(w) / bounds.width))
        for quality in [0.70, 0.50, 0.30, 0.12] {
            let output = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil)
            else { break }
            CGImageDestinationAddImage(destination, pixels, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            if CGImageDestinationFinalize(destination), output.length < Self.limit {
                jpeg = output as Data
                return
            }
        }
        throw PilotError("窗口图像过大，请缩小窗口。")
    }
}
