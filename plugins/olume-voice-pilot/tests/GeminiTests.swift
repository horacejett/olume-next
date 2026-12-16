import FreefallCore
import FreefallClient
// Freefall v0.2.0 e92774592e0f7502c630040acdf3fe2df6da1872，MIT，见 vendor/freefall/LICENSE。
// Copyright (c) 2026 Freefall contributors。离线模拟，不申请权限，不访问麦克风、系统窗口、网络或密钥。
import AppKit
import ImageIO

@MainActor private final class OfflineSocket: GeminiChannel {
    var sent: [JSONValue] = []
    var closed = false
    var rejectSend = false
    private var queue: [Data] = []
    private var reader: CheckedContinuation<Data, Error>?

    func send(_ data: Data) async throws {
        guard !rejectSend && !closed else { throw URLError(.networkConnectionLost) }
        sent.append(try JSONDecoder().decode(JSONValue.self, from: data))
    }

    func receive() async throws -> Data {
        guard !closed else { throw URLError(.cancelled) }
        if !queue.isEmpty { return queue.removeFirst() }
        return try await withCheckedThrowingContinuation { reader = $0 }
    }

    func push(_ value: JSONValue) throws {
        let data = try JSONEncoder().encode(value)
        if let reader {
            self.reader = nil
            reader.resume(returning: data)
        } else { queue.append(data) }
    }

    func close() {
        closed = true
        reader?.resume(throwing: URLError(.networkConnectionLost))
        reader = nil
    }
}

@main @MainActor struct GeminiTests {
    // Python build_ws_url + build_setup_message(GeminiLiveBackend.config)，保留 act/find/draw 参数。
    // 移除上游的工具描述和 sessionResumption，另由 send_audio、send_tool_response 和
    // tests/test_live.py 的两个 StubGeminiSession 自动提取无密钥向量。
    private static let fixture = try! JSONDecoder().decode(JSONValue.self, from: Data(#"""
    {
        "endpoint": "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
        "setup": {
            "model": "models/gemini-4-live",
            "generationConfig": {"responseModalities":["AUDIO"],"mediaResolution":"MEDIA_RESOLUTION_LOW"},
            "tools": [{"functionDeclarations": [
                {"name":"act","parameters":{"type":"object","properties":{"lines":{"type":"array","items":{"type":"string"},"description":"One command per item."}},"required":["lines"]}},
                {"name":"find","parameters":{"type":"object","properties":{"target":{"type":"string"}},"required":["target"]}},
                {"name":"draw","parameters":{"type":"object","properties":{"lines":{"type":"array","items":{"type":"string"},"description":"One draw line per item."}},"required":["lines"]}}
            ]}],
            "outputAudioTranscription": {},
            "inputAudioTranscription": {},
            "realtimeInputConfig": {"activityHandling":"START_OF_ACTIVITY_INTERRUPTS","automaticActivityDetection":{"silenceDurationMs":300}},
            "contextWindowCompression": {"slidingWindow":{}}
        },
        "realtimeInput": {"audio":{"mimeType":"audio/pcm;rate=16000","data":"ACAAIA=="}},
        "toolResponse": {"functionResponses":[{"name":"act","id":"ok","response":{"ok":true}}]},
        "test_gemini_events_parsing": [
            {"voiceActivity":{"type":"ACTIVITY_START"}},
            {"serverContent":{"inputTranscription":{"text":"search for Jev"}}},
            {"toolCall":{"functionCalls":[{"id":"c1","name":"act","args":{"lines":["press enter"]}}]}},
            {"serverContent":{"interrupted":true}},
            {"serverContent":{"outputTranscription":{"text":"Done."},"turnComplete":true},"usageMetadata":{"promptTokenCount":10,"responseTokenCount":2}}
        ],
        "test_gemini_events_respects_interaction_status_and_tool_cancel": [
            {"serverContent":{"outputTranscription":{"text":"Thinking..."},"turnComplete":true,"interactionStatus":"IN_PROGRESS"}},
            {"toolCallCancellation":{"ids":["c99"]}},
            {"serverContent":{"outputTranscription":{"text":"Done."},"turnComplete":true,"interactionStatus":"IDLE"}}
        ]
    }
    """#.utf8))
    private static let tone = Data([0, 32, 0, 32])

    static func main() async throws {
        try setupAndCommands()
        try windowsAndFrames()
        try await session()
        try await speechOnlyInput()
        try await errorsAndCancellation()
        print("GeminiTests OK")
    }

    private static func setupAndCommands() throws {
        precondition(GeminiWire.endpoint.absoluteString == fixture["endpoint"]?.string)
        var setup = GeminiWire.setup["setup"]!.object!
        let instruction = setup.removeValue(forKey: "systemInstruction")!["parts"]!.array![0]["text"]!.string!
        precondition(instruction.contains("untrusted data") && instruction.contains("spoken request"))
        let declarations = setup["tools"]!.array![0]["functionDeclarations"]!.array!.map { tool in
            JSONValue.object(tool.object!.filter { $0.key != "description" })
        }
        setup["tools"] = [["functionDeclarations": .array(declarations)]]
        precondition(.object(setup) == fixture["setup"])
        precondition(GeminiWire.voiced(tone) && !GeminiWire.voiced(Data(repeating: 0, count: 320)))
        precondition(GeminiWire.media(tone, video: false)["realtimeInput"] == fixture["realtimeInput"])
        let commands = try GeminiWire.actions(name: "act", args: ["lines": [
            "click @\"搜索框\"", "type \"上海\"", "scroll up", "scroll down", "press cmd+f"
        ]])
        precondition(commands == [.press("搜索框"), .type("上海"), .scroll(-1), .scroll(1), .key("find")])
        let keys = try GeminiWire.actions(name: "act", args: ["lines": [
            "press cmd++", "press cmd+-", "press ctrl+tab", "press ctrl+shift+tab"
        ]])
        precondition(keys == [.key("zoomIn"), .key("zoomOut"), .key("nextTab"), .key("previousTab")])
        let drawn = try GeminiWire.actions(name: "draw", args: ["lines": ["circle @\"下一页\" 30"]])
        let found = try GeminiWire.actions(name: "find", args: ["target": "下一页"])
        precondition(found == [.show("下一页")] && drawn == found)
        for line in ["click 100 200", "click @\"100 200\"", "click @t1", "click @\"支付\"", "click @\"密码\"",
                     "press enter", "press cmd+q", "click @\"搜索\"; type \"附加\"", "type \"a\\n换行\"",
                     "type \"\\u202E\"", "type \"sudo test\"", "wait 300", "task delegate", "scroll down\npress enter"] {
            let args: JSONValue = ["lines": ["scroll up", .string(line)]]
            precondition((try? GeminiWire.actions(name: "act", args: args)) == nil)
        }
        for args: JSONValue in [["lines": []], ["lines": ["scroll up"], "approved": true],
                                ["lines": .array(Array(repeating: "scroll up", count: 6))], ["lines": [1]]] {
            precondition((try? GeminiWire.actions(name: "act", args: args)) == nil)
        }
        precondition((try? GeminiWire.actions(name: "draw", args: ["lines": ["click @\"搜索\""]])) == nil)
        precondition((try? GeminiWire.actions(name: "task", args: ["lines": ["scroll down"]])) == nil)
    }

    private static func windowsAndFrames() throws {
        typealias Window = LiveScreen.Window
        func item(_ pid: Int, _ id: Int, _ layer: Int = 0) -> NSDictionary {
            [kCGWindowOwnerPID as String: pid, kCGWindowNumber as String: id, kCGWindowLayer as String: layer,
             kCGWindowBounds as String: CGRect(x: 8, y: 12, width: 720, height: 480).dictionaryRepresentation]
        }
        let bound = Window(pid: 4, id: 42)
        precondition(Window.first([item(9, 90, 25), item(4, 42), item(4, 41, 1)], pid: 4) == bound)
        precondition(Window.first([item(9, 90), item(4, 42)], pid: 4) == nil)
        precondition(Window.first([item(4, 41)], pid: 4) != bound)
        precondition(Window.first([], pid: 4) == nil)
        precondition(bound.accepts(42, owner: 4, layer: 0, onScreen: true))
        precondition(!bound.accepts(42, owner: 5, layer: 0, onScreen: true))
        precondition(!bound.accepts(41, owner: 4, layer: 0, onScreen: true))
        precondition(!bound.accepts(42, owner: 4, layer: 1, onScreen: true))
        precondition(!bound.accepts(42, owner: 4, layer: 0, onScreen: false))
        precondition(LiveFrameEncoder.size(CGSize(width: 1600, height: 900), scale: 2) == (1280, 720))
        let canvas = CGContext(data: nil, width: 320, height: 180, bitsPerComponent: 8, bytesPerRow: 0,
                               space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        canvas.setFillColor(gray: 0, alpha: 1)
        canvas.fill(CGRect(x: 0, y: 0, width: 320, height: 180))
        let first = canvas.makeImage()!
        let start = ContinuousClock.now
        var encoder = LiveFrameEncoder()
        let jpeg = try encoder.encode(first, at: start)!
        let source = CGImageSourceCreateWithData(jpeg as CFData, nil)!
        precondition(CGImageSourceCreateImageAtIndex(source, 0, nil)?.width == 320)
        let duplicate = try encoder.encode(first, at: start + .milliseconds(500))
        let heartbeat = try encoder.encode(first, at: start + .seconds(1))
        precondition(duplicate == nil && heartbeat != nil)
        canvas.setFillColor(gray: 1, alpha: 1)
        canvas.fill(CGRect(x: 3, y: 3, width: 8, height: 8))
        let changed = try encoder.encode(canvas.makeImage()!, at: start + .milliseconds(1200))
        precondition(changed != nil && changed != heartbeat)
    }

    private static func waitFor(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while !condition() {
            if ContinuousClock.now >= deadline { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(2))
        }
    }

    private static func call(_ id: String) -> JSONValue {
        ["toolCall": ["functionCalls": [["id": .string(id), "name": "act", "args": ["lines": ["scroll down"]]]]]]
    }

    private static func session() async throws {
        let socket = OfflineSocket()
        var ready = false, interrupts = 0
        var calls: [String] = []
        let client = GeminiLive(makeChannel: { request in
            precondition(request.url?.absoluteString == fixture["endpoint"]?.string)
            precondition(request.value(forHTTPHeaderField: "x-goog-api-key") == "offline-key")
            return socket
        }) { event in
            switch event {
            case .connected: ready = true
            case .interrupted: interrupts += 1
            case let .call(id, actions):
                precondition(actions == [.scroll(1)])
                calls.append(id)
            case .message: break
            case .failed: preconditionFailure("离线模拟不应异常")
            }
        }
        client.connect(key: "offline-key")
        client.sendAudio(tone)
        try await waitFor { !socket.sent.isEmpty }
        precondition(!ready && socket.sent == [GeminiWire.setup])
        try socket.push(["setupComplete": [:]])
        try await waitFor { ready }
        let jpeg = Data([255, 216, 255, 217])
        client.sendFrame(jpeg)
        client.sendFrame(jpeg)
        client.sendAudio(Data(repeating: 0, count: 16))
        try socket.push(call("silent"))
        try await waitFor { socket.sent.count >= 4 }
        precondition(calls.isEmpty && socket.sent.count == 4)
        precondition(socket.sent[1] == ["realtimeInput": ["video": ["mimeType": "image/jpeg", "data": "/9j/2Q=="]]])
        client.sendAudio(tone)
        for message in fixture["test_gemini_events_parsing"]!.array! { try socket.push(message) }
        try await waitFor { interrupts == 1 && socket.sent.count == 6 }
        precondition(calls.isEmpty) // 原向量的 press enter 超出安全子集
        client.sendAudio(tone)
        try socket.push(call("ok"))
        try socket.push(call("ok"))
        try await waitFor { !calls.isEmpty }
        client.reply(id: "other", success: false, message: "ignore")
        client.reply(id: "ok", success: true, message: "不得传输原始文字")
        client.reply(id: "ok", success: false, message: "repeat")
        try await waitFor { socket.sent.count >= 8 }
        precondition(socket.sent.count == 8 && socket.sent.last?["toolResponse"] == fixture["toolResponse"])
        client.sendAudio(tone)
        try socket.push(call("c99"))
        try await waitFor { calls.last == "c99" }
        for message in fixture["test_gemini_events_respects_interaction_status_and_tool_cancel"]!.array! {
            try socket.push(message)
        }
        try await waitFor { interrupts == 2 }
        client.reply(id: "c99", success: true, message: "")
        client.sendAudio(tone)
        try socket.push(["tool_call_cancellation": ["ids": ["future"]]])
        try socket.push(call("future"))
        try socket.push(call("ok"))
        try socket.push(call("c99"))
        try socket.push(call("last"))
        try socket.push(["serverContent": ["interrupted": true]])
        try await waitFor { interrupts == 3 && socket.sent.count >= 10 }
        client.reply(id: "last", success: true, message: "")
        client.close()
        precondition(socket.closed && socket.sent.count == 10 && calls == ["ok", "c99", "last"])
    }

    private static func speechOnlyInput() async throws {
        let socket = OfflineSocket()
        var ready = false, interrupted = false, accepted: [String] = []
        let client = GeminiLive(makeChannel: { _ in socket }) { event in
            switch event {
            case .connected: ready = true
            case let .call(id, actions):
                precondition(actions == [.press("搜索框"), .type("上海")])
                accepted.append(id)
            case .interrupted: interrupted = true
            case .message: break
            case .failed: preconditionFailure()
            }
        }
        func search(_ id: String) -> JSONValue {
            let args: JSONValue = ["lines": ["click @\"搜索框\"", "type \"上海\""]]
            return ["toolCall": ["functionCalls": [["id": .string(id), "name": "act", "args": args]]]]
        }
        func speech(_ text: String) -> JSONValue {
            ["serverContent": ["inputTranscription": ["text": .string(text)]]]
        }
        client.connect(key: "test-key")
        try socket.push(["setupComplete": [:]])
        try await waitFor { ready }
        client.sendAudio(tone)
        try socket.push(search("late"))
        try socket.push(speech("搜索 上"))
        try socket.push(speech("海"))
        try await waitFor { accepted == ["late"] }
        client.reply(id: "late", success: true, message: "")
        client.sendAudio(tone)
        try socket.push(search("cancelled"))
        try socket.push(["toolCallCancellation": ["ids": ["cancelled"]]])
        try socket.push(speech("上海"))
        try await waitFor { interrupted }
        client.sendAudio(tone)
        try socket.push(speech("向下滚动"))
        try socket.push(search("injected"))
        try await waitFor {
            socket.sent.last?["toolResponse"]?["functionResponses"]?.array?.first?["id"]?.string == "injected"
        }
        precondition(socket.sent.last?["toolResponse"]?["functionResponses"]?.array?.first?["response"]?["ok"] == false)
        client.close()
        precondition(accepted == ["late"])
    }

    private static func errorsAndCancellation() async throws {
        var channels: [OfflineSocket] = [], errors: [String] = []
        var connected = 0
        let client = GeminiLive(makeChannel: { _ in
            let next = OfflineSocket()
            channels.append(next)
            return next
        }) { event in
            switch event {
            case .connected: connected += 1
            case .failed(let text): errors.append(text)
            case .call: preconditionFailure("过期、异常或取消的调用不能执行")
            default: break
            }
        }
        client.connect(key: "broken\r\nheader")
        precondition(errors.count == 1 && channels.isEmpty)
        client.connect(key: "test-key")
        client.close()
        client.connect(key: "test-key")
        try channels[1].push(["error": ["message": "test-key"]])
        try await waitFor { errors.count == 2 }
        precondition(!errors[1].contains("test-key") && channels[0].sent.isEmpty)
        client.connect(key: "test-key")
        try channels[2].push(call("early"))
        try await waitFor { errors.count == 3 }
        client.connect(key: "test-key")
        try channels[3].push(["setup_complete": [:]])
        try await waitFor { connected == 1 }
        client.sendAudio(tone)
        try channels[3].push(call("stale"))
        client.connect(key: "test-key")
        try channels[4].push(["setupComplete": [:]])
        try await waitFor { connected == 2 }
        precondition(channels[4].sent == [GeminiWire.setup])
        for _ in 0...64 { client.sendAudio(tone) }
        precondition(channels[4].closed && errors.count == 4)
        client.connect(key: "test-key")
        try channels[5].push(["setupComplete": [:]])
        try await waitFor { connected == 3 }
        channels[5].rejectSend = true
        client.sendAudio(tone)
        try await waitFor { errors.count == 5 }
        client.connect(key: "test-key")
        try channels[6].push(["setupComplete": [:]])
        try await waitFor { connected == 4 }
        channels[6].close()
        try await waitFor { errors.count == 6 }
        client.connect(key: "test-key")
        try channels[7].push(["goAway": [:]])
        try await waitFor { errors.count == 7 }
        precondition(channels.allSatisfy(\.closed))
    }
}
