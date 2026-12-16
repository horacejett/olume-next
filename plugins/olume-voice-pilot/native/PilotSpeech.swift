import AVFoundation
import Speech

/// 一次点击仅对应听写或安装其中一项。安装完成也要重新点听写才能开麦。
@MainActor
final class PilotSpeech {
    enum Intent { case listen, install }
    enum ModelStep { case listen, offerInstallation, download, ready }

    enum Event {
        case listening
        case transcript(String)
        case finishing
        case ended(String?, offerInstallation: Bool)
    }

    private let event: (Event) -> Void
    private let visible: () -> Bool
    private var ended = false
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
        guard !ended, visible() else { return finish() }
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
            finish("普通话模型已就绪。请点「开始听写」说出指令。")
        case .listen:
            try await transcribe(with: transcriber)
        }
    }

    @available(macOS 26, *)
    static func modelStep(for status: AssetInventory.Status, intent: Intent, localeInstalled: Bool = false) throws -> ModelStep {
        switch status {
        case .installed: return intent == .listen ? .listen : .ready
        case .supported where localeInstalled: return intent == .listen ? .listen : .ready
        case .supported: return intent == .listen ? .offerInstallation : .download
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
    private func transcribe(with transcriber: SpeechTranscriber) async throws {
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
        try record(into: input, format: format)
        var transcript = PilotTranscript()
        for try await result in transcriber.results {
            try checkActive()
            let text = transcript.update(String(result.text.characters), final: result.isFinal)
            event(.transcript(text))
        }
    }

    @available(macOS 26, *)
    private func record(into stream: AsyncThrowingStream<AnalyzerInput, Error>.Continuation, format: AVAudioFormat) throws {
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
        Self.connect(input, converter: converter, stream: stream)
        try engine.start()
        event(.listening)
    }

    // 音频线程仅转换并排队。不能把主线程隔离带进系统回调，或将丢帧的指令视为完整。
    @available(macOS 26, *)
    nonisolated private static func connect(
        _ input: AVAudioInputNode, converter: AVAudioConverter,
        stream: AsyncThrowingStream<AnalyzerInput, Error>.Continuation
    ) {
        converter.primeMethod = .none
        input.installTap(onBus: 0, bufferSize: 1024, format: converter.inputFormat) { buffer, _ in
            do {
                let converted = try convert(buffer, using: converter)
                guard converted.frameLength > 0 else { return }
                if case .dropped = stream.yield(AnalyzerInput(buffer: converted)) {
                    throw PilotError("音频处理过慢，听写已停止。请核对已有文字。")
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
