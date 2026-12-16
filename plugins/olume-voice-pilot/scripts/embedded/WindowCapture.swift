// Copyright (c) 2026 Freefall contributors，MIT，见 vendor/freefall/LICENSE。
// Freefall v0.2.0 Capture.swift 单窗授权适配，随同签名插件编入 FreefallClient。
import Foundation
import FreefallCore
import ScreenCaptureKit

extension CaptureOptions {
    func validateWindowRequest() throws {
        if windowID == nil && windowPID == nil { return }
        guard guardsFrames, let windowID, windowID != kCGNullWindowID, let owner = windowOwner,
              owner.pid > 0, owner.pid == windowPID, (1...1280).contains(maxEdge),
              heartbeat.isFinite, heartbeat > 0,
              ProcessIdentity.stillBound(owner, current: .of(owner.pid)) else { throw ScreenCapturer.stoppedError }
    }
}

extension ScreenCapturer {
    // 使用系统的独立窗口过滤器，避免同进程其他窗口出现在画面内。
    func windowFilter(_ id: CGWindowID, owner: ProcessIdentity, in content: SCShareableContent) throws -> SCContentFilter {
        guard options.windowOwner == owner, let window = content.windows.first(where: { $0.windowID == id }),
              window.owningApplication?.processID == owner.pid, window.isOnScreen, window.windowLayer == 0,
              let frame = Self.windowFrame(id, pid: owner.pid),
              frame.insetBy(dx: -2, dy: -2).contains(window.frame),
              window.frame.insetBy(dx: -2, dy: -2).contains(frame) else { throw Self.stoppedError }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let scale = Double(filter.pointPixelScale)
        guard scale.isFinite, scale > 0 else { throw Self.stoppedError }
        display = DisplayGeometry(id: id, x: frame.minX, y: frame.minY,
                                  widthPt: frame.width, heightPt: frame.height, scale: scale)
        return filter
    }

    static func windowFrame(_ id: CGWindowID, pid: pid_t) -> CGRect? {
        let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [NSDictionary]
        guard let row = rows?.first else { return nil }
        return windowFrame(row, id: id, pid: pid)
    }

    static func windowFrame(_ row: NSDictionary, id: CGWindowID, pid: pid_t) -> CGRect? {
        guard row[kCGWindowNumber] as? CGWindowID == id, row[kCGWindowOwnerPID] as? pid_t == pid,
              row[kCGWindowIsOnscreen] as? Bool == true, row[kCGWindowLayer] as? Int == 0,
              (row[kCGWindowAlpha] as? Double ?? 1) > 0,
              let bounds = row[kCGWindowBounds] as? NSDictionary,
              let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary),
              frame.width >= 8, frame.height >= 8 else { return nil }
        return frame
    }

    // 重新选择窗口才能改变坐标系，不能拿旧帧映射到新位置。
    func windowIsCurrent() -> Bool {
        guard !stopped, let owner = bound, owner == options.windowOwner,
              ProcessIdentity.stillBound(owner, current: .of(owner.pid)),
              let id = options.windowID, id == display.id,
              let frame = Self.windowFrame(id, pid: owner.pid) else { return false }
        return frame == CGRect(x: display.x, y: display.y, width: display.widthPt, height: display.heightPt)
    }

    func stopWindowCapture() {
        guard !stopped else { return }
        stop()
        onError?("窗口或采集状态已变化，请重新选择目标。")
    }

    // 独立窗口空闲时可能没有可读的 sample buffer。只对同一个过滤器补采，
    // 经原版 FrameGate 比较新像素，丢弃采集期间被更新帧赶超的结果。
    func scheduleWindowHeartbeat(_ filter: SCContentFilter) {
        queue.asyncAfter(deadline: .now() + options.heartbeat) { [weak self] in
            guard let self, !self.stopped else { return }
            guard self.windowIsCurrent() else { return self.stopWindowCapture() }
            guard self.clock.now() - self.lastSent >= self.options.heartbeat else {
                return self.scheduleWindowHeartbeat(filter)
            }
            let seq = self.seq
            SCScreenshotManager.captureSampleBuffer(contentFilter: filter, configuration: self.configuration(for: self.display)) {
                [weak self] sample, error in
                self?.queue.async { [weak self] in
                    guard let self, !self.stopped else { return }
                    defer { self.scheduleWindowHeartbeat(filter) }
                    guard self.seq == seq else { return }
                    guard error == nil, let sample, sample.isValid, let pixels = sample.imageBuffer,
                          let area = self.geometry(of: pixels, displayTime: nil) else { return self.stopWindowCapture() }
                    self.processPixels(pixels, area: area)
                }
            }
        }
    }

    // 宿主的单行通知有大小限制。沿用上游 JPEG 编码器，超限时仅调整质量。
    func windowJPEG(_ pixels: CVPixelBuffer) -> Data? {
        for quality in [options.jpegQuality, 0.50, 0.30, 0.12] where quality <= options.jpegQuality {
            if let data = Self.jpeg(pixels, quality: quality, context: ci), data.count < 500 * 1024 { return data }
        }
        return nil
    }
}
