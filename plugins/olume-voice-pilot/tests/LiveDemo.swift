// 测试专用。用单条合成音频驱动真实 PilotSession，限本次启动且核验过身份的《城市手册》。
// 不打开麦克风，不注入指令文本，不点击确认按钮，不启动或读取用户当前应用。
#if PILOT_TEST
import AppKit
import ApplicationServices
import Speech

@main struct LiveDemo {
    @MainActor static func main() {
        guard #available(macOS 26, *), SpeechTranscriber.isAvailable else {
            return print("SKIP Mac 不支持离线语音识别。")
        }
        guard AXIsProcessTrusted() else { return print("SKIP 未获辅助功能权限，未请求权限。") }
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "zh-CN")),
                      await SpeechTranscriber.installedLocales.contains(locale) else {
                    print("SKIP 普通话模型未安装。")
                    exit(0)
                }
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
        let request = PilotRequest(mode: "assist", source: "voice", text: "", examplePID: pid)
        var phases = [String]()
        let session = PilotSession(request: request) { phase, _ in
            phases.append(phase)
            print("会话", phase)
        }
        let module = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        var previous = try ExampleState(pid: pid)
        var pending = [PilotAction]()
        var verified = [PilotAction]()
        var failure: Error?
        var stopped = false
        session.startFixture(target: target)
        defer { session.cancel() }
        _ = try await SpeechReplay.recognize(module, phrase: SpeechReplay.voice) { event in
            guard failure == nil else { return }
            do {
                guard child.isRunning, target.isActive, !target.isTerminated, target.processIdentifier == pid else {
                    throw PilotError("练习程序已退出或失去前台焦点。")
                }
                switch event {
                case .utterance, .halt:
                    // 新口令交给会话前，先从练习窗口反查上一句的效果，不能只检查解析结果。
                    if !pending.isEmpty {
                        let current = try ExampleState(pid: pid)
                        for action in pending {
                            try current.verify(action, after: previous)
                            verified.append(action)
                            print("OK 已在语音流中核验", action.summary)
                        }
                        previous = current
                    }
                    if case .utterance(let text) = event {
                        pending = try PilotParser.parse(text, guide: false)
                    } else {
                        guard !phases.contains("cancelled"), !phases.contains("completed") else {
                            throw PilotError("会话在停止口令前已结束。")
                        }
                        stopped = true
                    }
                default: break
                }
                session.acceptFixture(event)
            } catch {
                failure = error
                session.cancel()
            }
        }
        if let failure { throw failure }
        guard verified == SpeechReplay.expected,
              phases.filter({ $0 == "working" }).count == verified.count, !phases.contains("confirming"),
              stopped, phases.contains("listening"), !phases.contains("error"), phases.last == "cancelled" else {
            throw PilotError("未能核验连续操作、搜索和停止。")
        }
        print("LiveDemo OK 连续语音使练习窗口下滚、上滚、聚焦搜索、只剩上海、放大、缩小，口头停止已结束会话")
    }
}
#endif
