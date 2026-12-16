// 只重放由系统合成的普通话，不录音、不申请权限、不下载模型。单独运行时只断言转写与分句。
import AVFoundation
import Speech

#if !PILOT_TEST
@main struct SpeechLive {
    @MainActor static func main() async {
        guard #available(macOS 26, *), SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "zh-CN"))
        else { return print("SKIP 这台 Mac 不支持普通话离线识别。") }

        let commands: [(String, [PilotAction])] = [
            ("指出搜索按钮", [.show("搜索")]),
            ("向下滚动", [.scroll(1)]),
            ("先点击搜索，然后输入上海", [.press("搜索"), .type("上海")]),
            ("指出搜索按钮。[[slnc 1600]]然后指出返回按钮。", [.show("搜索"), .show("返回")])
        ]
        do {
            for (phrase, expected) in commands {
                let module = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
                let status = await AssetInventory.status(forModules: [module])
                let installed = await SpeechTranscriber.installedLocales.contains(locale)
                let next = try PilotSpeech.modelStep(for: status, intent: .listen, localeInstalled: installed)
                guard next == .listen else { return print("SKIP 普通话模型未安装。") }
                let text = try await SpeechReplay.recognize(module, phrase: phrase)
                let guide = expected.allSatisfy { if case .show = $0 { return true }; return false }
                let actions = try PilotParser.parse(text, guide: guide)
                guard actions == expected else { throw PilotError("识别结果与预期动作不同，\(text)") }
                print("OK", text, actions.map(\.summary))
            }
            let stream = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
            _ = try await SpeechReplay.recognize(stream, phrase: SpeechReplay.voice, receive: { _ in })
        } catch {
            print("FAIL", error.localizedDescription)
            exit(1)
        }
    }
}
#endif

@available(macOS 26, *)
@MainActor
enum SpeechReplay {
    static let expected: [PilotAction] = [.scroll(1), .scroll(-1), .press("搜索"), .type("上海"), .key("zoomIn"), .key("zoomOut")]
    static let voice = "向下滚动。[[slnc 1000]]向上滚动。[[slnc 1000]]先点击搜索，然后输入上海。"
        + "[[slnc 1200]]放大一点，然后缩小一点。[[slnc 1800]]停止。"

    private static func synthesize(_ phrase: String, to file: URL) throws {
        let say = Process()
        say.executableURL = URL(fileURLWithPath: "/usr/bin/say")
        say.arguments = ["-v", "Tingting", "-o", file.path, "--data-format=LEF32@48000", "--", phrase]
        try say.run()
        say.waitUntilExit()
        guard say.terminationStatus == 0 else { throw PilotError("缺少可用的 Tingting 语音。") }
    }

    static func recognize(_ module: SpeechTranscriber, phrase: String, freeform: Bool = false,
                          receive: ((PilotSpeech.Event) -> Void)? = nil) async throws -> String {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".caf")
        defer { try? FileManager.default.removeItem(at: file) }
        try synthesize(phrase, to: file)
        let audio = try AVAudioFile(forReading: file)
        let source = audio.processingFormat
        guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]),
              let converter = AVAudioConverter(from: source, to: target) else { throw PilotError("无法转换音频格式。") }
        converter.primeMethod = .none
        let analyzer = SpeechAnalyzer(modules: [module])
        let (stream, input) = AsyncThrowingStream<AnalyzerInput, Error>.makeStream(bufferingPolicy: .bufferingOldest(32))
        try await analyzer.prepareToAnalyze(in: target)
        try await analyzer.start(inputSequence: stream)
        let activity = receive != nil ? try LiveAudio(format: target, analyzer: analyzer) : nil
        let beginning = ContinuousClock.now
        var heard: [String] = []
        var stopped = false
        let results = Task {
            if let receive {
                try await PilotSpeech.observeLive(module, freeform: freeform) { event in
                    receive(event)
                    switch event {
                    case .utterance(let text):
                        print("收到分句", ContinuousClock.now - beginning, text)
                        heard.append(text)
                    case .halt:
                        print("停止", ContinuousClock.now - beginning)
                        stopped = true
                    default: break
                    }
                }
                return ""
            }
            var transcript = PilotTranscript()
            var value = ""
            for try await result in module.results {
                value = transcript.update(String(result.text.characters), final: result.isFinal)
            }
            return value
        }
        defer {
            input.finish()
            results.cancel()
        }
        receive?(.listening)
        while audio.framePosition < audio.length {
            guard let buffer = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: 1024) else {
                throw PilotError("无法创建音频缓冲区。")
            }
            try audio.read(into: buffer)
            let converted = try PilotSpeech.convert(buffer, using: converter)
            guard case .enqueued = input.yield(AnalyzerInput(buffer: converted)) else {
                throw PilotError("音频帧丢失。")
            }
            try activity?.accept(converted)
            try await Task.sleep(for: .seconds(Double(buffer.frameLength) / source.sampleRate))
        }
        let early = heard.count
        input.finish()
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        let value = try await results.value
        if receive != nil && freeform {
            guard early >= 1, stopped else { throw PilotError("未收到自由语音或停止信号。") }
            return heard.joined()
        }
        if receive != nil {
            let actions = try heard.flatMap { try PilotParser.parse($0, guide: false) }
            guard early >= 4, actions == expected, stopped else { throw PilotError("连续回放未产生预期动作。") }
            print("OK 同一条音频流结束前派发", early, "个分句，六项动作顺序正确，口头停止生效")
        }
        return value
    }
}
