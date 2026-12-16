import AVFoundation
import Speech

/// 安装模型与采集声音是独立操作。安装结束不会自行开麦。
@MainActor
final class PilotSpeech {
    enum Intent { case listen, live, install }
    enum ModelStep { case listen, offerInstallation, download, ready }

    enum Event {
        case listening
        case transcript(String)
        case utterance(String)
        case halt
        case finishing
        case ended(String?, offerInstallation: Bool)
    }

    // 仅供用户明确授权的实时提供方，默认不导出声音。回调须在启动前设置。
    var freeform = false
    var pcm16: (@Sendable (Data) -> Void)?
    private let event: (Event) -> Void
    private let visible: () -> Bool
    private var ended = false
    private var isLive = false
    private var engine: AVAudioEngine?
    private var audioChange: NSObjectProtocol?
    private var task: Task<Void, Never>?
    private var deadline: Task<Void, Never>?
    private var endInput: (() -> Void)?
    private var cancelAnalyzer: (() -> Void)?
    private var download: Progress?

    init(visible: @escaping () -> Bool, event: @escaping (Event) -> Void) {
        self.visible = visible
        self.event = event
    }

    func start(_ intent: Intent = .listen) {
        guard !ended, task == nil, visible() else { return finish() }
        isLive = intent == .live
        guard #available(macOS 26, *) else {
            return finish("离线听写需要 macOS 26 或更高版本，请键入指令。")
        }
        task = Task { [weak self] in
            do {
                try await self?.prepare(intent)
                self?.finish()
            } catch let error as PilotError {
                self?.finish(error.errorDescription)
            } catch {
                self?.finish(intent == .install ? "系统未能安装普通话模型，请键入指令或稍后再试。"
                                                 : "听写中断，请核对已有文字或直接键入指令。")
            }
        }
    }

    private func checkActive() throws {
        try Task.checkCancellation()
        guard !ended, visible() else { throw CancellationError() }
    }

    @available(macOS 26, *)
    private func prepare(_ intent: Intent) async throws {
        try checkActive()
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "zh-CN")) else {
            throw PilotError("这台 Mac 暂不支持离线普通话听写，请键入指令。")
        }
        let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        let status = await AssetInventory.status(forModules: [transcriber])
        // 新进程有时只返回 supported，但系统已共享同一地区的离线资源。
        // 只认精确匹配的模型，不能把其他中文地区误作普通话，或在听写时发起下载。
        let installed = status == .supported ? await SpeechTranscriber.installedLocales.contains(locale) : false
        let step = try Self.modelStep(for: status, intent: intent, localeInstalled: installed)
        try checkActive()
        switch step {
        case .offerInstallation:
            finish("系统需要联网下载普通话模型，文件可能较大。安装不会开启麦克风，也可以直接键入。", offerInstallation: true)
        case .download, .ready:
            if step == .download { try await installModel(for: transcriber) }
            finish("普通话模型已就绪。请点「开始收听」说出指令。")
        case .listen:
            try await transcribe(with: transcriber, live: intent == .live)
        }
    }

    @available(macOS 26, *)
    static func modelStep(for status: AssetInventory.Status, intent: Intent, localeInstalled: Bool = false) throws -> ModelStep {
        switch status {
        case .installed: return intent == .install ? .ready : .listen
        case .supported where localeInstalled: return intent == .install ? .ready : .listen
        case .supported: return intent == .install ? .download : .offerInstallation
        case .downloading: throw PilotError("普通话模型正在下载，请先键入指令，稍后再试。")
        default: throw PilotError("这台 Mac 暂不支持普通话离线转写，请键入指令。")
        }
    }

    @available(macOS 26, *)
    private func installModel(for transcriber: SpeechTranscriber) async throws {
        // 如果其他应用刚刚装好，系统可能不再返回安装请求。以安装状态为准。
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try checkActive()
            download = request.progress
            defer { download = nil }
            try await request.downloadAndInstall()
        }
        try checkActive()
        guard await AssetInventory.status(forModules: [transcriber]) == .installed else {
            throw PilotError("系统尚未完成安装，请先键入指令，稍后再试。")
        }
        try checkActive()
    }

    @available(macOS 26, *)
    private func transcribe(with transcriber: SpeechTranscriber, live: Bool) async throws {
        #if PILOT_TEST
        // 即使测试期间抢占焦点或误点监听，回放也不能申请权限或接入真实设备。
        throw PilotError("隔离验收进程不允许打开麦克风。")
        #else
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
            throw PilotError("没有可用的音频格式，请键入指令。")
        }

        // 模型检查或授权过程中用户可能已经关闭面板。每次请求权限和开麦前重新核对。
        try checkActive()
        guard await AVCaptureDevice.requestAccess(for: .audio) else {
            throw PilotError("请在系统设置的「隐私与安全性」中允许麦克风，或键入指令。")
        }
        try checkActive()
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let (stream, input) = AsyncThrowingStream<AnalyzerInput, Error>.makeStream(bufferingPolicy: .bufferingOldest(32))
        cancelAnalyzer = {
            input.finish()
            Task { await analyzer.cancelAndFinishNow() }
        }
        try await analyzer.prepareToAnalyze(in: format)
        try checkActive()
        try await analyzer.start(inputSequence: stream)
        try checkActive()
        endInput = { [weak self] in
            input.finish()
            Task {
                do { try await analyzer.finalizeAndFinishThroughEndOfInput() }
                catch { self?.finish("听写已停止，请核对最后几个字。") }
            }
        }
        let audio = live ? try LiveAudio(format: format, analyzer: analyzer, pcm16: pcm16) : nil
        try record(into: input, format: format, live: audio)
        if live {
            try await Self.observeLive(transcriber, freeform: freeform) { [weak self] next in
                guard let self, !self.ended else { return }
                guard self.visible() else { return self.finish("助手已隐藏，实时语音已停止。") }
                self.event(next)
            }
            return
        }
        var transcript = PilotTranscript()
        for try await result in transcriber.results {
            try checkActive()
            let text = transcript.update(String(result.text.characters), final: result.isFinal)
            event(.transcript(text))
        }
        #endif
    }

    @available(macOS 26, *)
    static func observeLive(_ transcriber: SpeechTranscriber, freeform: Bool = false, event: @escaping (Event) -> Void) async throws {
        var live = LiveUtterance()
        for try await result in transcriber.results {
            try Task.checkCancellation()
            let events = live.update(String(result.text.characters), start: result.range.start.seconds,
                                     end: result.range.end.seconds, final: result.isFinal, freeform: freeform)
            for next in events {
                try Task.checkCancellation()
                event(next)
                if case .halt = next { return }
            }
        }
    }

    @available(macOS 26, *)
    private func record(into stream: AsyncThrowingStream<AnalyzerInput, Error>.Continuation,
                        format: AVAudioFormat, live: LiveAudio?) throws {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let source = input.outputFormat(forBus: 0)
        guard source.sampleRate > 0, source.channelCount > 0,
              let converter = AVAudioConverter(from: source, to: format) else {
            throw PilotError("找不到可用的麦克风，请检查声音输入设置。")
        }
        self.engine = engine
        audioChange = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.finish("声音输入已变化，请重新开始听写。") }
        }
        Self.connect(input, converter: converter, stream: stream, live: live)
        try engine.start()
        event(.listening)
    }

    // 音频线程仅转换并排队。不能把主线程隔离带进系统回调，或将丢帧的指令视为完整。
    @available(macOS 26, *)
    nonisolated private static func connect(
        _ input: AVAudioInputNode, converter: AVAudioConverter,
        stream: AsyncThrowingStream<AnalyzerInput, Error>.Continuation, live: LiveAudio?
    ) {
        converter.primeMethod = .none
        input.installTap(onBus: 0, bufferSize: 1024, format: converter.inputFormat) { buffer, _ in
            do {
                let converted = try convert(buffer, using: converter)
                guard converted.frameLength > 0 else { return }
                switch stream.yield(AnalyzerInput(buffer: converted)) {
                case .enqueued: try live?.accept(converted)
                case .terminated: return
                case .dropped: throw PilotError("音频处理过慢，听写已停止。请核对已有文字。")
                @unknown default: throw PilotError("声音处理意外停止。")
                }
            } catch { stream.finish(throwing: error) }
        }
    }

    nonisolated static func convert(_ buffer: AVAudioPCMBuffer, using converter: AVAudioConverter) throws -> AVAudioPCMBuffer {
        let format = converter.outputFormat
        let length = ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate)
        let failure = PilotError("声音格式已变化，请重新开始听写。")
        guard buffer.format == converter.inputFormat,
              let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(length)) else {
            throw failure
        }
        var consumed = false
        let result = converter.convert(to: output, error: nil) { _, status in
            if consumed {
                status.pointee = .noDataNow
                return nil
            }
            consumed = true
            status.pointee = .haveData
            return buffer
        }
        guard result != .error else { throw failure }
        return output
    }

    func stopListening() {
        guard !ended else { return }
        // 停止实时操控时丢弃未定稿的语音，不在退出时补发动作。
        if isLive { return finish() }
        guard let endInput else { return finish("已取消听写。") }
        stopInput()
        event(.finishing)
        endInput()
        deadline = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(4)) }
            catch { return }
            self?.finish("已保留听写文字，请核对最后几个字。")
        }
    }

    private func stopInput() {
        if let audioChange { NotificationCenter.default.removeObserver(audioChange) }
        audioChange = nil
        engine?.stop()
        engine?.inputNode.removeTap(onBus: 0)
        engine = nil
    }

    func finish(_ message: String? = nil, offerInstallation: Bool = false) {
        guard !ended else { return }
        ended = true
        task?.cancel()
        pcm16 = nil
        if let download, download.isCancellable { download.cancel() }
        download = nil
        deadline?.cancel()
        stopInput()
        cancelAnalyzer?()
        cancelAnalyzer = nil
        endInput = nil
        event(.ended(message, offerInstallation: offerInstallation))
    }
}

/// 临时结果会反复修订。只有已定稿的片段能拼接到下一段。
struct PilotTranscript {
    private var confirmed = ""

    mutating func update(_ text: String, final: Bool) -> String {
        let result = confirmed + text
        if final { confirmed = result }
        return result
    }
}

// Freefall live/agent.py 的音频输入和活动检测适配。每个实例仅在一条音频回调队列使用。
// 不阻塞采集线程：停顿时异步要求分析器就地定稿，继续使用同一个音频流。
@available(macOS 26, *)
final class LiveAudio {
    private let analyzer: SpeechAnalyzer
    private let converter: AVAudioConverter?
    private let pcm16: (@Sendable (Data) -> Void)?
    private var activity = LiveVoiceActivity()

    init(format: AVAudioFormat, analyzer: SpeechAnalyzer, pcm16: (@Sendable (Data) -> Void)? = nil) throws {
        guard let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1,
                                         interleaved: false) else { throw PilotError("无法创建语音格式。") }
        self.analyzer = analyzer
        self.pcm16 = pcm16
        if format == target {
            converter = nil
        } else {
            guard let bridge = AVAudioConverter(from: format, to: target) else {
                throw PilotError("无法转换语音输入。")
            }
            bridge.primeMethod = .none
            converter = bridge
        }
    }

    func accept(_ buffer: AVAudioPCMBuffer) throws {
        let pcm = try converter.map { try PilotSpeech.convert(buffer, using: $0) } ?? buffer
        let length = Int(pcm.frameLength)
        guard length > 0, let samples = pcm.int16ChannelData?[0] else { return }
        pcm16?(Data(bytes: samples, count: length * MemoryLayout<Int16>.size))
        if activity.ended(UnsafeBufferPointer(start: samples, count: length)) {
            Task { [analyzer] in
                // 结束和取消时分析器可能已关闭。未能提前定稿时等待其正常最终结果。
                try? await analyzer.finalize(through: nil)
            }
        }
    }
}

/// 适配 Freefall v0.2.0 src/freefall/audio/vad.py 的 EnergyVAD，MIT 见 vendor/freefall/LICENSE。
/// 识别器已连续接收所有帧，只复用静音边界，不额外缓存音频，也不在 20 秒时强行截断输入。
struct LiveVoiceActivity {
    private var noiseDB = -60.0
    private var voicedSamples = 0
    private var silentSamples = 0
    private var active = false

    mutating func ended(_ pcm: UnsafeBufferPointer<Int16>) -> Bool {
        guard !pcm.isEmpty else { return false }
        let energy = pcm.reduce(0.0) { $0 + Double($1) * Double($1) } / Double(pcm.count)
        let db = energy > 0 ? 10 * log10(energy / (32768 * 32768)) : -120.0
        let voiced = db > max(-45, noiseDB + 12)
        // 以 16 kHz 样本数累计，不按不等长的回调次数估算时长。
        if !active {
            if !voiced { noiseDB = 0.95 * noiseDB + 0.05 * db }
            voicedSamples = voiced ? voicedSamples + pcm.count : 0
            if voicedSamples >= 90 * 16 {
                active = true
                silentSamples = 0
            }
            return false
        }
        silentSamples = voiced ? 0 : silentSamples + pcm.count
        guard silentSamples >= 500 * 16 else { return false }
        active = false
        voicedSamples = 0
        return true
    }
}
