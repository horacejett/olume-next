import AVFoundation
import Speech

@main struct SessionTests {
    @MainActor static func main() throws {
        try bindEachStep()
        try disallowActionsInGuide()
        let blocked = try? PilotSessionPlan(text: "点击搜索，然后点击发送", guide: false, target: 1) { action in
            if action == .press("发送") { throw PilotError("阻止") }
        }
        precondition(blocked == nil)
        cancelBeforeListening()
        try testOfflineTranscription()
        try testSyntheticInput()
        print("Session OK")
    }

    // 使用同名不同实例模拟退出重启。旧预览不能转移给新进程。
    private struct Target: Equatable {
        let name: String
        let launch: Int
    }

    private static func bindEachStep() throws {
        let app = Target(name: "示例", launch: 1)
        let restarted = Target(name: "示例", launch: 2)
        let text = "先点击搜索，然后输入「上海」"
        let plan = try PilotSessionPlan(text: text, guide: false, target: app)
        precondition(plan.total == 2)
        precondition(plan.summary == PilotAction.press("搜索").summary)
        precondition((try? plan.next(frontmost: nil)) == nil)
        precondition((try? plan.next(frontmost: restarted)) == nil)
        plan.succeeded()
        precondition(plan.index == 0 && !plan.executing)

        let first = try plan.next(frontmost: app)
        precondition(first == .press("搜索") && plan.executing)
        precondition((try? plan.next(frontmost: app)) == nil)
        plan.succeeded()
        plan.succeeded()
        precondition(plan.index == 1 && !plan.executing)
        precondition(plan.summary == PilotAction.type("上海").summary)
        precondition((try? plan.next(frontmost: restarted)) == nil)

        let second = try plan.next(frontmost: app)
        precondition(second == .type("上海"))
        plan.succeeded()
        precondition(plan.done && plan.summary == nil)
        precondition((try? plan.next(frontmost: app)) == nil)
    }

    private static func disallowActionsInGuide() throws {
        let plan = try PilotSessionPlan(text: "点击搜索", guide: true, target: 1)
        let guide = try plan.next(frontmost: 1)
        precondition(guide == .show("搜索"))
        for text in ["输入「文字」", "指出帮助，然后向下滚动", "放大"] {
            precondition((try? PilotSessionPlan(text: text, guide: true, target: 1)) == nil)
        }
    }

    @MainActor private static func cancelBeforeListening() {
        // 面板不可见，必须在触碰系统权限和音频设备前返回。
        var finishes = 0
        let hidden = PilotSpeech(visible: { false }) { event in
            guard case .ended = event else { preconditionFailure("隐藏面板开启了麦克风") }
            finishes += 1
        }
        hidden.start()
        hidden.finish()
        precondition(finishes == 1)

        let cancelled = PilotSpeech(visible: { preconditionFailure("已取消的请求再次启动") }) { event in
            guard case .ended = event else { preconditionFailure("收到已取消的转写") }
            finishes += 1
        }
        cancelled.stopListening()
        cancelled.start()
        cancelled.finish()
        precondition(finishes == 2)

        // 开始后同一轮主线程即停止，不等待异步授权也不冲刷未定稿文本。
        let live = PilotSpeech(visible: { true }) { event in
            guard case .ended = event else { preconditionFailure("停止实时操控后收到识别内容") }
            finishes += 1
        }
        live.start(.live)
        live.stopListening()
        live.finish()
        precondition(finishes == 3)
    }

    @MainActor private static func testOfflineTranscription() throws {
        if #available(macOS 26, *) {
            let ask = try PilotSpeech.modelStep(for: .supported, intent: .listen)
            let install = try PilotSpeech.modelStep(for: .supported, intent: .install)
            let installedByAnotherApp = try PilotSpeech.modelStep(for: .installed, intent: .install)
            let start = try PilotSpeech.modelStep(for: .installed, intent: .listen)
            precondition(ask == .offerInstallation && install == .download)
            precondition(installedByAnotherApp == .ready && start == .listen)
            // 即便新进程的 AssetInventory 未同步状态，本机已装的同地区模型也能直接用于听写。
            let shared = try PilotSpeech.modelStep(for: .supported, intent: .listen, localeInstalled: true)
            let acquired = try PilotSpeech.modelStep(for: .supported, intent: .install, localeInstalled: true)
            precondition(shared == .listen && acquired == .ready)
            let liveInstalled = try PilotSpeech.modelStep(for: .installed, intent: .live)
            let liveMissing = try PilotSpeech.modelStep(for: .supported, intent: .live)
            let liveShared = try PilotSpeech.modelStep(for: .supported, intent: .live, localeInstalled: true)
            precondition(liveInstalled == .listen && liveMissing == .offerInstallation && liveShared == .listen)
            for intent in [PilotSpeech.Intent.listen, .live, .install] {
                for status in [AssetInventory.Status.downloading, .unsupported] {
                    do {
                        _ = try PilotSpeech.modelStep(for: status, intent: intent)
                        preconditionFailure("不能重复下载，也不能打开麦克风")
                    } catch let error as PilotError {
                        precondition(error.localizedDescription.contains("键入"))
                    }
                }
            }
        }
        var transcript = PilotTranscript()
        precondition(transcript.update("点", final: false) == "点")
        precondition(transcript.update("点击", final: true) == "点击")
        precondition(transcript.update("收", final: false) == "点击收")
        precondition(transcript.update("搜索", final: true) == "点击搜索")
    }

    // 只转换内存中的静音样本，不创建麦克风、音频引擎或系统识别会话。
    private static func testSyntheticInput() throws {
        let source = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!
        let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false)!
        let converter = AVAudioConverter(from: source, to: target)!
        converter.primeMethod = .none
        let buffer = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: 4800)!
        buffer.frameLength = buffer.frameCapacity
        for channel in 0..<2 {
            buffer.floatChannelData![channel].initialize(repeating: 0, count: 4800)
        }
        let converted = try PilotSpeech.convert(buffer, using: converter)
        precondition(converted.format == target && converted.frameLength > 0 && converted.frameLength <= 1600)
        precondition((try? PilotSpeech.convert(converted, using: converter)) == nil)
    }
}
