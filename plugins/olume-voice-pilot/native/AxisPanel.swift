// 适配 Freefall v0.2.0 的 UI/DrawOverlay.swift 与 DrawGeometry.swift。
// Copyright (c) 2026 Freefall contributors，MIT。仅绘制一个短时、不可交互的静态标记。
import AppKit

enum AxisGeometry {
    // AX 和 AppKit 都用点，纵轴方向相反。纵坐标始终以主显示器为基准。
    static func flip(_ rect: CGRect, top: CGFloat) -> CGRect {
        CGRect(x: rect.minX, y: top - rect.maxY, width: rect.width, height: rect.height)
    }

    static func visible(_ rect: CGRect, on displays: [CGRect]) -> CGRect? {
        guard rect.size.width > 0, rect.size.height > 0, rect.minX.isFinite, rect.minY.isFinite,
              rect.maxX.isFinite, rect.maxY.isFinite else { return nil }
        let clips = displays.map { rect.intersection($0) }.filter { !$0.isEmpty }
        return clips.max { $0.width * $0.height < $1.width * $1.height }
    }
}

final class AxisPanel: NSPanel {
    init(target: CGRect) {
        let frame = target.insetBy(dx: -7, dy: -7)
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        level = .statusBar
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        ignoresMouseEvents = true
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        isMovable = false
        collectionBehavior = [.stationary, .fullScreenAuxiliary, .ignoresCycle]
        animationBehavior = .none
        contentView = Outline(frame: CGRect(origin: .zero, size: frame.size))
        setFrame(frame, display: false)
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    private final class Outline: NSView {
        override func draw(_ dirtyRect: NSRect) {
            // 黑白衬线让浅色和深色背景上均能看清，中心留空，不遮挡目标。
            let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 4, dy: 4), xRadius: 8, yRadius: 8)
            for (width, color) in [(7.0, NSColor.black), (5.0, .white), (3.0, .controlAccentColor)] {
                color.setStroke()
                path.lineWidth = width
                path.stroke()
            }
        }
    }
}
