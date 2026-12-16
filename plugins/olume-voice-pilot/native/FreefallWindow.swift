// Freefall v0.2.0 e92774592，MIT，见 vendor/freefall/LICENSE。
// 适配 Capture.swift / CapturePlan.swift 的私密模式。锁定进程实例，每次动作绑定最近一次观察的焦点窗口。
import AppKit
import ApplicationServices
import FreefallCore
import FreefallClient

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
    private(set) var id: CGWindowID = kCGNullWindowID
    let mode: InputMode
    let background: Bool
    var pid: pid_t { app.processIdentifier }

    @MainActor init(app: NSRunningApplication, background: Bool, guide: Bool) throws {
        guard AxisController.allows(app), AXPermission.trusted,
              let bundle = app.bundleIdentifier, let process = ProcessIdentity.of(app.processIdentifier) else {
            throw FreefallFailure.denied
        }
        self.app = app
        self.bundle = bundle
        self.name = app.localizedName ?? bundle
        self.process = process
        self.mode = guide ? .guide : (background ? .background : .drive)
        self.background = background
        // 只从用户选择的视觉模式进入此初始化，不在加载插件时请求授权。
        guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
            throw PilotError("请在系统设置中允许言出法随录制屏幕，然后重新开始。")
        }
        try validateApp()
    }

    static func windows() -> [NSDictionary] {
        CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [NSDictionary] ?? []
    }

    func validateApp() throws {
        try Task.checkCancellation()
        var info = proc_bsdinfo()
        let bytes = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard !app.isTerminated, !app.isHidden, background || app.isActive,
              proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, bytes) == bytes,
              info.pbi_uid != 0, info.pbi_uid == geteuid(), info.pbi_ruid == getuid(),
              app.bundleIdentifier == bundle, Apps.find(bundle) == app,
              ProcessIdentity.stillBound(process, current: .of(pid)),
              AXPermission.trusted, CGPreflightScreenCaptureAccess() else { throw FreefallFailure.stale }
    }

    // 上游应用模式按第 0 层裁剪。焦点对话框可能浮在该区域之内，
    // 或者 AX 只给出标题栏以下的内容。仍须能唯一对应同进程的可见窗口。
    static func surface(_ rows: [NSDictionary], pid: pid_t, focus: CGRect?) -> (id: CGWindowID, box: CGRect)? {
        let base = PilotWindows.candidates(rows, pid: pid, background: true)
        guard !base.isEmpty else { return nil }
        if let focus {
            let matches = rows.filter { row in
                guard row[kCGWindowOwnerPID] as? pid_t == pid, (row[kCGWindowIsOnscreen] as? Bool) != false,
                      (row[kCGWindowAlpha] as? Double ?? 1) > 0, let box = PilotWindows.frame(row) else { return false }
                return PilotWindows.same(focus, box) ||
                    (focus.minX == box.minX && focus.maxX == box.maxX && focus.maxY == box.maxY &&
                     focus.minY > box.minY && focus.minY - box.minY <= 64)
            }
            guard matches.count == 1, let row = matches.first, let id = row[kCGWindowNumber] as? CGWindowID,
                  base.contains(where: { PilotWindows.frame($0)?.insetBy(dx: -2, dy: -2).contains(focus) == true })
            else { return nil }
            return (id, focus)
        }
        guard base.count == 1, let row = base.first, let id = row[kCGWindowNumber] as? CGWindowID,
              let box = PilotWindows.frame(row) else { return nil }
        return (id, box)
    }

    func focused() throws -> (target: FreefallWindow, bounds: CGRect) {
        try validateApp()
        guard let (number, frame) = Self.surface(Self.windows(), pid: pid, focus: PilotWindows.focusedFrame(pid)),
              number != kCGNullWindowID, frame.width >= 8, frame.height >= 8
        else { throw FreefallFailure.stale }
        var target = self
        target.id = number
        return (target, frame)
    }

    func bounds() throws -> CGRect {
        let snapshot = try focused()
        guard snapshot.target.id == id else { throw FreefallFailure.stale }
        return snapshot.bounds
    }

    // 直接交由原版 Executor.clickStack 判断窗口归属，支持同一进程的菜单和浮层。
    // 系统 Dock 可能报告整屏大小的层。只有系统命中测试确认该点属于目标进程，
    // 才忽略该层。真实 Dock 按钮、通知、其他应用和本插件的交互区依旧拦截。
    static func clickStack(_ windows: [NSDictionary], pid: pid_t, background: Bool,
                           point: CGPoint?, dockPID: () -> pid_t? = systemDock,
                           hitPID: (CGPoint) -> pid_t? = { AXNode.systemWide.element(at: $0)?.pid }) -> [StackedWindow] {
        let own = OwnWindows.snapshot()
        let rows = windows.filter { row in
            let owner = row[kCGWindowOwnerPID] as? pid_t
            if background { return owner == pid }
            guard let point, row[kCGWindowLayer] as? Int32 == CGWindowLevelForKey(.dockWindow),
                  row[kCGWindowName] as? String == "Dock",
                  let frame = PilotWindows.frame(row), frame == CGDisplayBounds(CGMainDisplayID()),
                  frame.contains(point), let owner, owner == dockPID(), hitPID(point) == pid else { return true }
            return false
        }
        guard let info = rows as? [[String: Any]] else { return [] }
        return Executor.clickStack(info, target: pid, own: getpid(), ownClickThrough: own.clickThrough,
                                   ownTakingClicks: background ? [] : own.takingClicks)
    }

    private static func systemDock() -> pid_t? {
        NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock")
            .first { $0.bundleURL?.path == "/System/Library/CoreServices/Dock.app" }?.processIdentifier
    }

    static func hitsWindow(_ point: CGPoint, pid: pid_t, background: Bool,
                           windows: [NSDictionary]) -> Bool {
        let stack = clickStack(windows, pid: pid, background: background, point: point)
        return stack.first { $0.contains(point.x, point.y) }?.isTarget == true
    }

    // 先用原版窗口栈检查遮挡，再从同一份前后顺序中取编号。可点击已有菜单，但不跟随新浮层。
    static func hitWindowID(_ point: CGPoint, pid: pid_t, background: Bool,
                            windows: [NSDictionary]) -> CGWindowID? {
        guard hitsWindow(point, pid: pid, background: background, windows: windows) else { return nil }
        let row = windows.first {
            $0[kCGWindowOwnerPID] as? pid_t == pid && ($0[kCGWindowAlpha] as? Double ?? 1) > 0
                && PilotWindows.frame($0)?.contains(point) == true
        }
        guard let id = row?[kCGWindowNumber] as? CGWindowID, id != kCGNullWindowID else { return nil }
        return id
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
    var axFocus: [String: String]?
}
