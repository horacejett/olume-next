import Foundation

// 只启动同一插件目录中的固定入口。图片和文本经一对匿名管道传输，不落临时文件。
@MainActor final class VisionProcess {
    private let process = Process()
    private let input = Pipe()
    private let writer = DispatchQueue(label: "app.olume.voicepilot.brain")
    private let channel = AsyncStream<Data>.makeStream(bufferingPolicy: .bufferingOldest(2))
    var messages: AsyncStream<Data> { channel.stream }

    static var executable: URL {
        Bundle.main.bundleURL.deletingLastPathComponent()
            .appendingPathComponent("PilotBrain.app/Contents/MacOS/PilotBrain")
    }

    func start(_ executable: URL) throws {
        let output = Pipe()
        process.executableURL = executable
        process.environment = [:]
        process.currentDirectoryURL = URL(fileURLWithPath: "/")
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        let source = output.fileHandleForReading
        let stream = channel.continuation
        DispatchQueue.global(qos: .userInitiated).async {
            defer { stream.finish() }
            var buffer = Data()
            while true {
                let block = source.availableData
                guard !block.isEmpty else { return }
                buffer.append(block)
                guard buffer.count < 2_097_152 else { return }
                while let end = buffer.firstIndex(of: 10) {
                    guard case .enqueued = stream.yield(Data(buffer[..<end])) else { return }
                    buffer.removeSubrange(...end)
                }
            }
        }
    }

    func write(_ line: Data) {
        let handle = input.fileHandleForWriting
        let stream = channel.continuation
        writer.async {
            do { try handle.write(contentsOf: line + Data([10])) }
            catch { stream.finish() }
        }
    }

    func stop() {
        channel.continuation.finish()
        if process.isRunning { process.terminate() }
        let handle = input.fileHandleForWriting
        writer.async { try? handle.close() }
    }
}
