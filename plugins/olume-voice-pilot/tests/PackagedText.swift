// 只使用本次启动的示例与同包正式助手。向真实启动管道发文字，不打开麦克风。
#if PILOT_TEST
import AppKit
import ApplicationServices

@main struct PackagedText {
    @MainActor static func main() {
        guard AXIsProcessTrusted() else { return print("SKIP 未获辅助功能权限。") }
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                try await AxisLive.run { child, target in
                    try await verify(child, target: target)
                }
                exit(0)
            } catch {
                print("FAIL", error.localizedDescription)
                exit(1)
            }
        }
        app.run()
    }

    @MainActor static func verify(_ child: Process, target: NSRunningApplication) async throws {
        guard let folder = target.bundleURL?.deletingLastPathComponent(),
              let bundle = Bundle(url: folder.appendingPathComponent("VoicePilot.app")),
              bundle.bundleIdentifier == "app.olume.voicepilot", let binary = bundle.executableURL,
              binary.resolvingSymlinksInPath().path == folder.appendingPathComponent("VoicePilot.app/Contents/MacOS/VoicePilot").path
        else { throw PilotError("未找到同包正式助手。") }
        let before = try ExampleState(pid: child.processIdentifier)
        let helper = Process()
        helper.executableURL = binary
        helper.currentDirectoryURL = URL(fileURLWithPath: "/")
        helper.environment = ["PATH": "/usr/bin:/bin", "LANG": "zh_CN.UTF-8"]
        let input = Pipe()
        let output = Pipe()
        helper.standardInput = input
        helper.standardOutput = output
        try helper.run()
        defer {
            input.fileHandleForWriting.closeFile()
            helper.waitUntilExit()
        }
        let request = PilotRequest(mode: "assist", source: "text", text: "先点击搜索，然后输入上海",
                                   examplePID: child.processIdentifier)
        try input.fileHandleForWriting.write(contentsOf: JSONEncoder().encode(request) + Data([10]))
        for _ in 0..<50 {
            try await Task.sleep(for: .milliseconds(100))
            guard child.isRunning, target.isActive, !target.isTerminated, helper.isRunning else {
                throw PilotError("测试进程已退出或前台目标发生变化。")
            }
            guard let state = try? ExampleState(pid: child.processIdentifier),
                  (try? state.verify(.type("上海"), after: before)) != nil else { continue }
            try await Task.sleep(for: .milliseconds(250))
            let events = String(decoding: output.fileHandleForReading.availableData, as: UTF8.self)
            guard events.components(separatedBy: "working").count == 3, events.contains("ready"),
                  !events.contains("confirming"), !events.contains("上海") else {
                throw PilotError("发行助手状态与两步连续执行不符。")
            }
            print("PackagedText OK 正式助手自动完成两步，示例只剩上海，管道仅含状态。")
            return
        }
        throw PilotError("未观察到发行助手自动完成两步。")
    }
}
#endif
