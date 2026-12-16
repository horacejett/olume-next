import Foundation
import FreefallCore
import ScreenCaptureKit
import Testing
@testable import FreefallClient

// 只使用合成窗口描述和像素。测试不会启动 SCStream 或请求隐私权限。
@Suite struct WindowCaptureTests {
    static func options() -> CaptureOptions {
        var o = CaptureOptions()
        o.mode = .app
        o.targetApp = String(getpid())
        o.windowPID = getpid()
        o.windowID = 186
        return o
    }

    @Test func partialRequestCannotBecomeScreenOrAppCapture() throws {
        var o = Self.options()
        try o.validateWindowRequest()
        #expect(o.windowOwner == ProcessIdentity.of(getpid()))
        o.mode = .screen
        #expect(throws: Error.self) { try o.validateWindowRequest() }
        o.mode = .app
        o.targetApp = nil
        #expect(throws: Error.self) { try o.validateWindowRequest() }
        o = Self.options()
        o.windowID = kCGNullWindowID
        #expect(throws: Error.self) { try o.validateWindowRequest() }
        o.windowID = nil
        #expect(throws: Error.self) { try o.validateWindowRequest() }
        o = Self.options()
        o.windowPID = nil
        #expect(o.windowOwner == nil)
        #expect(throws: Error.self) { try o.validateWindowRequest() }
    }

    @Test func ignoresOtherWindowsAndHiddenTargets() {
        let frame = CGRect(x: 396, y: 239, width: 720, height: 480)
        let row: NSDictionary = [kCGWindowNumber: 186, kCGWindowOwnerPID: 42, kCGWindowIsOnscreen: true,
                                 kCGWindowLayer: 0, kCGWindowBounds: frame.dictionaryRepresentation]
        #expect(ScreenCapturer.windowFrame(row, id: 186, pid: 42) == frame)
        #expect(ScreenCapturer.windowFrame(row, id: 187, pid: 42) == nil)
        #expect(ScreenCapturer.windowFrame(row, id: 186, pid: 41) == nil)
        let hidden = NSMutableDictionary(dictionary: row)
        hidden[kCGWindowIsOnscreen] = false
        #expect(ScreenCapturer.windowFrame(hidden, id: 186, pid: 42) == nil)
        hidden[kCGWindowIsOnscreen] = true
        hidden[kCGWindowLayer] = 3
        #expect(ScreenCapturer.windowFrame(hidden, id: 186, pid: 42) == nil)
    }

    @Test func retinaSingleWindowHasGlobalMappingWithoutDisplayCrop() throws {
        let source = ScreenCapturer(options: Self.options(), clock: SessionClock()) { _ in }
        let d = DisplayGeometry(id: 186, x: 396, y: 239, widthPt: 720, heightPt: 480, scale: 2)
        let cfg = source.configuration(for: d)
        #expect(cfg.width == 1280 && cfg.height == 853)
        #expect(cfg.sourceRect.isEmpty && cfg.scalesToFit && cfg.ignoreShadowsSingleWindow)
        #expect(!cfg.showsCursor && !cfg.capturesAudio)
        if #available(macOS 14.2, *) { #expect(!cfg.includeChildWindows) }
        let mapping = Mapping(shotW: cfg.width, shotH: cfg.height, display: d)
        let point = mapping.toGlobal(322, 494)
        #expect(abs(point.x - 577) < 1 && abs(point.y - 517) < 1)
        let left = DisplayGeometry(id: 186, x: -980, y: 0, widthPt: 720, heightPt: 480, scale: 1)
        let single = source.configuration(for: left)
        #expect(single.width == 720 && single.height == 480)
        #expect(single.sourceRect.isEmpty)
    }

    @Test func unresolvedOwnerRejectsFrameAndStopsOnce() throws {
        var callbacks = 0, failures = 0
        let source = ScreenCapturer(options: Self.options(), clock: SessionClock()) { _ in callbacks += 1 }
        source.onError = { _ in failures += 1 }
        var buffer: CVPixelBuffer?
        #expect(CVPixelBufferCreate(nil, 64, 48, kCVPixelFormatType_32BGRA, nil, &buffer) == kCVReturnSuccess)
        let pixels = try #require(buffer)
        let area = DisplayGeometry(id: 186, x: 20, y: 10, widthPt: 64, heightPt: 48, scale: 1)
        source.display = area
        #expect(source.geometry(of: pixels, displayTime: nil) == area)
        #expect(source.windowJPEG(pixels) != nil)
        source.processPixels(pixels, area: area)
        #expect(source.stopped)
        source.stopWindowCapture()
        #expect(callbacks == 0 && failures == 1)
        source.display.widthPt += 1
        #expect(source.geometry(of: pixels, displayTime: nil) == nil)
    }
}
