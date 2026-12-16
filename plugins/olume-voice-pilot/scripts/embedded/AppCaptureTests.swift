// 仅使用合成窗口与像素，不启动 SCStream，不读取实际桌面。
import CoreImage
import Foundation
import FreefallCore
import ScreenCaptureKit
import Testing
@testable import FreefallClient

@Suite struct AppCaptureTests {
    func make() -> ScreenCapturer {
        var options = CaptureOptions()
        options.mode = .app
        options.targetApp = String(getpid())
        options.expectedProcess = ProcessIdentity.of(getpid())
        return ScreenCapturer(options: options, clock: SessionClock()) { _ in Issue.record("不应返回画面") }
    }

    @Test func newWindowExpandsAppCropAndPreservesGlobalCoordinates() throws {
        let source = make()
        source.fullDisplay = DisplayGeometry(id: 81, x: -1280, y: 0, widthPt: 1280, heightPt: 900, scale: 2)
        let windows = [(x: -1080.0, y: 120.0, w: 400.0, h: 300.0), (x: -630.0, y: 180.0, w: 210.0, h: 140.0)]
        let area = try #require(CaptureSource.cropRegion(windows: windows, display: source.fullDisplay))
        let cfg = source.configuration(for: area)
        #expect(area.id == source.fullDisplay.id)
        #expect(cfg.sourceRect == CGRect(x: 192, y: 112, width: 676, height: 316))
        #expect(!cfg.showsCursor && !cfg.capturesAudio)
        let map = Mapping(shotW: cfg.width, shotH: cfg.height, display: area)
        #expect(abs(map.toGlobal(0, 0).x + 1088) < 0.5)
        let image = CIImage(color: .white).cropped(to: CGRect(x: 0, y: 0, width: cfg.width, height: cfg.height))
        let result = ScreenCapturer.maskedJPEG(image, windows: windows, width: cfg.width, height: cfg.height,
                                               area: area, quality: 0.7, context: source.ci, maxBytes: 500 * 1024)
        #expect(result?.windows == 2)
        #expect(ScreenCapturer.maskedJPEG(image, windows: [], width: cfg.width, height: cfg.height,
                                          area: area, quality: 0.7, context: source.ci, maxBytes: 500 * 1024) == nil)
        #expect(ScreenCapturer.maskedJPEG(image, windows: windows, width: cfg.width, height: cfg.height,
                                          area: area, quality: 0.7, context: source.ci, maxBytes: 1) == nil)
    }

    @Test func regionChangeDropsMismatchedHeartbeatAndReusedPIDStopsCapture() throws {
        let source = make()
        var buffer: CVPixelBuffer?
        #expect(CVPixelBufferCreate(nil, 64, 48, kCVPixelFormatType_32BGRA, nil, &buffer) == kCVReturnSuccess)
        let pixels = try #require(buffer)
        let area = DisplayGeometry(id: 81, x: 20, y: 10, widthPt: 64, heightPt: 48, scale: 1)
        source.display = area
        #expect(source.geometry(of: pixels, displayTime: nil) == area)
        source.regionPending = true
        #expect(source.geometry(of: pixels, displayTime: nil) == nil)
        source.regionPending = false
        source.display.x += 20
        source.regionSince = 99
        #expect(source.geometry(of: pixels, displayTime: 98) == nil)
        #expect(source.geometry(of: pixels, displayTime: 99) == source.display)
        var stale = try #require(source.options.expectedProcess)
        stale.startSec -= 1
        source.bound = stale
        source.processPixels(pixels, area: source.display)
        #expect(source.stopped && source.framesSent == 0)
    }
}
