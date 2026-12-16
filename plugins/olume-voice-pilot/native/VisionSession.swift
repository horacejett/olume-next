import Foundation

@MainActor protocol VisionTarget: AnyObject {
    var current: Bool { get }
    func observe() async throws -> Data
    func execute(_ line: String, seq: Int, approved: Bool, forceConfirmation: Bool) async throws -> AxisOutcome
    func finish()
    func clear()
}
extension FreefallTarget: VisionTarget {}

struct ModelReply: Decodable, Sendable {
    let type: String
    let id: String
    let text: String?
    let error: String?
}

private struct BrainMessage: Decodable {
    let type: String
    let kind, jpeg, prompt, line, status, summary: String?
    let seq: Int?
    let confirm: Bool?
    let zoom: [Int]?
}

@MainActor final class VisionSession {
    enum Event {
        case working(String), confirm(String), idle(String, String), failed(String)
    }

    private struct Observation: Decodable {
        let seq: Int
        let changed: Bool
    }
    private let target: VisionTarget
    private let request: PilotRequest
    private let executable: URL
    private let visible: () -> Bool
    private let send: (Data) -> Void
    private let publish: (Event) -> Void
    private var read: Task<Data, Error>?
    private var monitor: Task<Void, Never>?
    private var run: Task<Void, Never>?
    private var process: VisionProcess?
    private var validate: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    private var pending: String?
    private var confirmation: BrainMessage?
    private var lastChange = 0
    private var sentSeq = 0
    private var queue: [String] = []
    private var stopped = false
    private var executing = false
    var confirming: Bool { confirmation != nil }
    var busy: Bool { run != nil }
    private var valid: Bool { !stopped && visible() && target.current }

    init(target: VisionTarget, request: PilotRequest, executable: URL = VisionProcess.executable,
         visible: @escaping () -> Bool, send: @escaping (Data) -> Void,
         publish: @escaping (Event) -> Void) {
        self.target = target
        self.request = request
        self.executable = executable
        self.visible = visible
        self.send = send
        self.publish = publish
    }

    // 持续观察只在本机更新 FrameGate 与控件表，收到指令后才按规划轮次发送图片。
    func watch() {
        guard monitor == nil, !stopped else { return }
        monitor = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    guard let self, !self.stopped else { break }
                    if !executing && !confirming { _ = try await observe() }
                } catch {
                    self?.fail(error)
                    break
                }
                try? await Task.sleep(for: .milliseconds(1200))
            }
        }
    }

    private func observe() async throws -> Data {
        guard valid else { throw FreefallFailure.stale }
        if let read { return try await read.value }
        let task = Task { [target] in
            let data = try await target.observe()
            try Task.checkCancellation()
            guard self.valid else { throw FreefallFailure.stale }
            let frame = try JSONDecoder().decode(Observation.self, from: data)
            if frame.changed { self.lastChange = frame.seq }
            return data
        }
        read = task
        defer { read = nil }
        return try await task.value
    }

    private func snapshot() async throws -> Data {
        let data = try await observe()
        sentSeq = try JSONDecoder().decode(Observation.self, from: data).seq
        return data
    }

    func submit(_ text: String) {
        guard !stopped, !confirming, !text.isEmpty else { return }
        if busy {
            guard queue.count < 6 else { return fail(PilotError("等待的指令过多，已暂停。")) }
            queue.append(text)
            publish(.working("正在操作，已排入下一句。说“停止”可立即结束。"))
            return
        }
        publish(.working("正在查看所选窗口…"))
        run = Task { [weak self] in
            do { try await self?.plan(text) }
            catch { self?.fail(error) }
        }
    }

    private func plan(_ text: String) async throws {
        let initial = try await snapshot()
        try Task.checkCancellation()
        let child = VisionProcess()
        process = child
        try child.start(executable)
        var line = try JSONEncoder().encode(["mode": request.mode, "engine": request.engine ?? "vision", "task": text])
        line.removeLast()
        child.write(line + Data(",\"frame\":".utf8) + initial + Data([125]))
        for await data in child.messages {
            try Task.checkCancellation()
            guard valid, pending == nil, !confirming else { throw FreefallFailure.stale }
            let message = try JSONDecoder().decode(BrainMessage.self, from: data)
            switch message.type {
            case "model": try ask(message)
            case "observe":
                let frame = try await snapshot()
                child.write(Data("{\"frame\":".utf8) + frame + Data([125]))
            case "execute": try await execute(message, approved: false)
            case "result":
                finish(message)
                return
            default: throw FreefallFailure.denied
            }
        }
        throw PilotError("本机规划器已断开，当前操作已停止。")
    }

    private func ask(_ message: BrainMessage) throws {
        guard let kind = message.kind, let prompt = message.prompt, let image = message.jpeg,
              ["plan", "check"].contains(kind), !image.isEmpty else { throw FreefallFailure.unavailable }
        let id = UUID().uuidString
        let jpeg = try VisionZoom.compose(image, region: message.zoom)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let data = try encoder.encode(["type": "model", "id": id, "kind": kind, "jpeg": jpeg, "prompt": prompt])
        pending = id
        armTimeout(seconds: 105, message: "视觉模型未及时回复。已停止当前操作。")
        publish(.working(kind == "check" ? "正在用新画面核对操作结果…" : "正在根据画面规划，随时可以说“停止”。"))
        if !stopped { send(data) }
    }

    func receive(_ reply: ModelReply) {
        guard !stopped, reply.type == "modelResult", reply.id == pending else { return }
        pending = nil
        watchdog?.cancel()
        if let error = reply.error { return fail(PilotError(String(error.prefix(150)))) }
        guard valid, let text = reply.text, !text.isEmpty, text.utf8.count < 65536 else {
            return fail(PilotError("没有收到有效答复，或共享窗口已变化。"))
        }
        // 画面在推理期间变化时丢弃旧计划，要求原规划器取新图重新判断。
        validate = Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await observe()
                try Task.checkCancellation()
                let result = lastChange > sentSeq ? ["stale": "true"] : ["text": text]
                process?.write(try JSONEncoder().encode(result))
            } catch { fail(error) }
        }
    }

    private func execute(_ message: BrainMessage, approved: Bool) async throws {
        guard let line = message.line, let seq = message.seq, seq == sentSeq, let force = message.confirm,
              request.engine != "preview", valid else { throw FreefallFailure.denied }
        executing = true
        defer { executing = false }
        // 同轮命令逐条确认目标。只有尚未派发、且没有消费用户确认的操作允许换图再规划。
        if !approved { _ = try await observe() }
        try Task.checkCancellation()
        guard valid else { throw FreefallFailure.stale }
        if seq < lastChange {
            guard !approved else { throw FreefallFailure.stale }
            process?.write(Data(#"{"stale_target":true}"#.utf8))
            return
        }
        let outcome: AxisOutcome
        do {
            outcome = try await target.execute(line, seq: seq, approved: approved, forceConfirmation: force)
        } catch is FreefallPointChanged {
            guard !approved, valid, !Task.isCancelled else { throw FreefallFailure.stale }
            process?.write(Data(#"{"stale_target":true}"#.utf8))
            return
        }
        try Task.checkCancellation()
        guard valid else { throw FreefallFailure.stale }
        switch outcome {
        case .confirmation(let reason):
            guard !approved else { throw FreefallFailure.stale }
            confirmation = message
            queue.removeAll()
            armTimeout(seconds: 30, message: "确认已过期，未继续操作。")
            publish(.confirm(reason))
        case .completed(let summary):
            publish(.working(summary))
            process?.write(Data("{\"ok\":true}".utf8))
        }
    }

    func approve() {
        guard !stopped, let message = confirmation else { return }
        confirmation = nil
        watchdog?.cancel()
        Task { [weak self] in
            do { try await self?.execute(message, approved: true) }
            catch { self?.fail(error) }
        }
    }

    private func armTimeout(seconds: Int, message: String) {
        watchdog?.cancel()
        watchdog = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            self?.fail(PilotError(message))
        }
    }

    private func finish(_ message: BrainMessage) {
        let summary = message.summary ?? ""
        let label: String
        switch message.status {
        case "preview": label = "仅预演，没有操作电脑。"
        case "asked": label = "请查看答复，可继续说。"
        case "done": label = request.mode == "guide" ? "已完成指引。" : "已完成。"
        case "unverified": return fail(PilotError("无法核实结果，已停止。请检查画面，避免重复执行。"))
        case "stuck", "timeout", "max_turns": return fail(PilotError("没有取得进一步进展，已停止。请检查画面。"))
        default: return fail(PilotError("没有可安全执行的下一步，已停止。请调整目标或模型。"))
        }
        process?.stop()
        process = nil
        run = nil
        target.finish()
        if !queue.isEmpty { submit(queue.removeFirst()) }
        else { publish(.idle(label, summary)) }
    }

    private func fail(_ error: Error) {
        guard !stopped else { return }
        stop()
        publish(.failed((error as? PilotError)?.errorDescription ?? "无法继续观察或操作，已停止。请检查窗口及权限。"))
    }

    func stop() {
        guard !stopped else { return }
        stopped = true
        if let pending, let data = try? JSONEncoder().encode(["type": "cancelModel", "id": pending]) { send(data) }
        pending = nil
        confirmation = nil
        queue.removeAll()
        watchdog?.cancel()
        monitor?.cancel()
        validate?.cancel()
        read?.cancel()
        run?.cancel()
        run = nil
        process?.stop()
        process = nil
        target.clear()
    }
}
