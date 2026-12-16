// Copyright (c) 2026 Freefall contributors，MIT，见 vendor/freefall/LICENSE。
// Freefall v0.2.0 Capture.swift 嵌入适配。保持应用过滤、裁剪、遮罩、FrameGate 和进程校验。
import Foundation
import FreefallCore
import ScreenCaptureKit

extension ScreenCapturer {
    // 静止时 SCStream 可能不再给出像素。用同一应用过滤器补采，不能重发旧图。
    func scheduleAppHeartbeat(_ filter: SCContentFilter) {
        queue.asyncAfter(deadline: .now() + options.heartbeat) { [weak self] in
            guard let self, !self.stopped, let owner = self.bound, self.boundAlive(owner) else { return }
            self.refreshRegionIfDue()
            guard !self.regionPending, self.clock.now() - self.lastSent >= self.options.heartbeat else {
                return self.scheduleAppHeartbeat(filter)
            }
            let seq = self.seq
            let since = self.regionSince
            let cfg = self.configuration(for: self.display)
            SCScreenshotManager.captureSampleBuffer(contentFilter: filter, configuration: cfg) {
                [weak self] sample, error in
                self?.queue.async { [weak self] in
                    guard let self, !self.stopped else { return }
                    defer { self.scheduleAppHeartbeat(filter) }
                    // 切换区域或收到更新帧后，旧截图即使等宽等高也要丢弃。
                    guard self.seq == seq, self.regionSince == since, error == nil,
                          let sample, sample.isValid, let pixels = sample.imageBuffer,
                          let area = self.geometry(of: pixels, displayTime: nil) else { return }
                    self.processPixels(pixels, area: area)
                }
            }
        }
    }
}
