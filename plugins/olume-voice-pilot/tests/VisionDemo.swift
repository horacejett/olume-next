// 仅对本次创建、进程和路径已核验的练习程序做一次普通话验收。只有模型返回值是测试替身。
#if PILOT_TEST
import AppKit
import ApplicationServices
import Speech

@main struct VisionDemo {
    struct Query: Decodable {
        let id, type: String
        let kind, prompt, jpeg: String?
    }

    @MainActor static func main() {
        signal(SIGPIPE, SIG_IGN)
        guard #available(macOS 26, *), SpeechTranscriber.isAvailable, AXIsProcessTrusted(),
              CGPreflightScreenCaptureAccess() else { return print("SKIP 未获授权或没有离线语音") }
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "zh-CN")),
                      await SpeechTranscriber.installedLocales.contains(locale) else { exit(2) }
                app.setActivationPolicy(.accessory)
                try await AxisLive.run { child, target in
                    try await replay(child, target: target, locale: locale)
                }
                exit(0)
            } catch {
                print("FAIL", error.localizedDescription)
                exit(1)
            }
        }
        app.run()
    }

    @available(macOS 26, *)
    @MainActor private static func replay(_ child: Process, target: NSRunningApplication, locale: Locale) async throws {
        let pid = child.processIdentifier
        let request = PilotRequest(mode: "assist", source: "voice", text: "", examplePID: pid, engine: "vision")
        var phases = [String]()
        let session = PilotSession(request: request) { phase, _ in
            phases.append(phase)
            print("阶段", phase)
        }
        let brain = URL(fileURLWithPath: CommandLine.arguments[2]).deletingLastPathComponent()
            .appendingPathComponent("PilotBrain.app/Contents/MacOS/PilotBrain")
        session.fixtureBrain = brain
        var original: String?
        var sent = 0
        var verified = false
        session.fixtureReply = { [weak session] data in
            guard child.isRunning && target.isActive, target.processIdentifier == pid,
                  let query = try? JSONDecoder().decode(Query.self, from: data),
                  query.type == "model", let jpeg = query.jpeg, let prompt = query.prompt,
                  let pixels = Data(base64Encoded: jpeg), let bitmap = NSBitmapImageRep(data: pixels),
                  bitmap.pixelsWide > 200, bitmap.pixelsHigh > 200 else { return }
            print("收到示例图", bitmap.pixelsWide, bitmap.pixelsHigh, query.kind ?? "")
            let text: String
            if query.kind == "plan" && sent == 0 && prompt.contains("外滩") && prompt.contains("搜索") {
                text = "press cmd+f\ndone \"已筛到上海\""
            } else if query.kind == "check" && sent == 1 {
                guard let state = try? ExampleState(pid: pid), (try? state.verify(.show("搜索"), after: nil)) != nil
                else { return }
                text = #"{"answers":[{"type":"predicate","name":"step_done","probability":0.01}]}"#
            } else if query.kind == "plan" && sent == 2 && prompt.contains("not done yet") {
                text = "type \"上海\"\ndone \"已筛到上海\""
                original = jpeg
            } else if query.kind == "check" && sent == 3 && jpeg == original &&
                      prompt.contains("Proposed action: type") && prompt.contains(#""name": "risk""#) {
                text = #"{"answers":[{"type":"score","name":"risk","score":0}]}"#
            } else if query.kind == "check" && sent == 4 && jpeg != original {
                guard let state = try? ExampleState(pid: pid), (try? state.verify(.type("上海"), after: nil)) != nil
                else { return }
                text = #"{"answers":[{"type":"predicate","name":"step_done","probability":0.99}]}"#
                verified = true
            } else {
                print("意图", prompt.contains("外滩"), "搜索", prompt.contains("搜索"), "新图", jpeg != original)
                return
            }
            sent += 1
            session?.receive(ModelReply(type: "modelResult", id: query.id, text: text, error: nil))
        }
        session.startFixture(target: target)
        defer { session.cancel() }
        try await Task.sleep(for: .milliseconds(350))
        try ExampleState(pid: pid).verify(.show("搜索"), after: nil)
        let speech = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        let heard = try await SpeechReplay.recognize(speech, phrase: "请帮我找到有外滩的那座城市。[[slnc 5200]]停止。", freeform: true) {
            session.acceptFixture($0)
        }
        guard heard.contains("外滩"), verified, sent == 5, phases.last == "cancelled",
              !phases.contains("confirming"), !phases.contains("paused"), phases.filter({ $0 == "listening" }).count > 1
        else { throw PilotError("未能完成视觉验收。") }
        try ExampleState(pid: pid).verify(.type("上海"), after: nil)
        print("VisionDemo OK 本机识别、真实单窗截图、模拟模型、原版规划器、AX 输入、换图复核和口头停止通过。")
    }
}
#endif
