import Foundation

/// The capture setting. `screen` (the default) streams the whole display the
/// user works on, every window, like other screen agents. `app` is Private
/// mode: only the target app's windows, fail-closed, masked, first frame
/// checked; without a target app nothing is captured.
public enum CaptureMode: String, Codable, CaseIterable, Sendable {
    case screen
    case app

    public static let defaultMode: CaptureMode = .screen

    /// `freefall-client connect --capture`: an explicit value wins. Without one, naming a
    /// target app keeps its old meaning (capture only that app), so older
    /// scripts never start streaming the whole screen; otherwise `screen`.
    public static func resolve(_ raw: String?, targetApp: String?) -> CaptureMode? {
        if let raw { return CaptureMode(rawValue: raw) }
        return targetApp == nil ? defaultMode : .app
    }

    /// Frames are masked to the target's windows, cropped, and bound to its
    /// process instance (Private mode only).
    public func guardsFrames(targetApp: String?) -> Bool { self == .app && targetApp != nil }

    /// Drive mode refuses clicks that would land on another app's window
    /// (Private mode only; on the whole screen the agent may act anywhere).
    public func restrictsClicks(targetApp: String?) -> Bool { self == .app && targetApp != nil }
}

/// What the screen capturer may show the brain. Pure, so the privacy rule is
/// testable: in Private mode the rest of the display is never captured.
public enum CaptureSource: String, Equatable, Sendable {
    /// Whole display (minus Freefall's own windows).
    case display
    /// Only the target app's windows, at their screen positions.
    case targetApp = "target-app"
    /// Capture nothing.
    case refuse

    public static func choose(mode: CaptureMode, targetApp: String?, appCapturable: Bool) -> CaptureSource {
        switch mode {
        case .screen:
            return .display
        case .app:
            // Fail closed: no app named, or none on screen, means no frames.
            guard targetApp != nil, appCapturable else { return .refuse }
            return .targetApp
        }
    }

    /// One window as ScreenCaptureKit lists it.
    public struct Window: Equatable, Sendable {
        public var pid: Int32
        public var onScreen: Bool
        public var layer: Int
        public init(pid: Int32, onScreen: Bool, layer: Int) {
            self.pid = pid
            self.onScreen = onScreen
            self.layer = layer
        }
    }

    /// The target is capturable only when the exact process (by pid, so a
    /// second instance of the same app does not count) has a normal window on
    /// screen. Off-screen windows would capture as black at best.
    public static func capturable(pid: Int32, windows: [Window]) -> Bool {
        windows.contains { $0.pid == pid && $0.onScreen && $0.layer == 0 }
    }
}
