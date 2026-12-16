// 驱动打包后的规划器。使用本地生成的两张窗口图和替身模型，不访问真实桌面。
import AppKit

@MainActor private final class PracticeWindow: VisionTarget {
    var current = true
    var seq = 0
    var moves: [String] = []
    var force = false
    var changed = true
    var blue = false
    var axFocus: [String: String] = [:]
    var lastJPEG = ""
    var obscured = false

    var captureFailure: ((Error) -> Void)?
    func watch(_ failed: @escaping (Error) -> Void) { captureFailure = failed }

    func observe() async throws -> Data {
        seq += 1
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 320, pixelsHigh: 200,
                                     bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false,
                                     isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0,
                                     bitsPerPixel: 0)!
        let pixels = bitmap.bitmapData!
        memset(pixels, 0, bitmap.bytesPerRow * bitmap.pixelsHigh)
        for x in 150..<170 {
            for y in 10..<30 { pixels[y * bitmap.bytesPerRow + x * 3 + (blue ? 2 : 0)] = 255 }
        }
        lastJPEG = bitmap.representation(using: .jpeg, properties: [:])!.base64EncodedString()
        defer { changed = false }
        return try JSONSerialization.data(withJSONObject: [
            "seq": seq, "width": 320, "height": 200, "axFocus": axFocus,
            "app": "城市手册", "changed": changed, "jpeg": lastJPEG, "editing": "输入框 #2 已聚焦，光标在末尾。",
            "elements": [["n": 1, "role": "AXButton", "title": "切换颜色",
                          "x": 150, "y": 10, "w": 20, "h": 20, "enabled": true],
                         ["n": 2, "role": "AXTextField", "title": "搜索",
                          "x": 10, "y": 70, "w": 90, "h": 20, "enabled": true],
                         ["n": 3, "role": "AXButton", "title": "删除",
                          "x": 190, "y": 10, "w": 20, "h": 20, "enabled": true]],
        ])
    }

    func execute(_ line: String, seq: Int, approved: Bool, forceConfirmation: Bool) async throws -> AxisOutcome {
        precondition(seq <= self.seq && current)
        if forceConfirmation {
            force = true
            if !approved { return .confirmation("确认提交？") }
        } else {
            precondition(!approved)
        }
        if obscured { throw FreefallPointObscured() }
        moves.append(line)
        if line.contains("160 20") { blue = true; changed = true }
        return .completed("已点击")
    }

    func finish() {}
    func clear() { current = false }
}

private struct Outgoing: Decodable {
    var type: String
    var id: String
    var kind, prompt, jpeg: String?
}

private struct Assessment: Decodable {
    struct Question: Decodable { let name, type: String }
    let text: String
    let questions: [Question]
}

@MainActor private final class Scenario {
    let screen = PracticeWindow()
    let task: String
    var session: VisionSession!
    var results: [(String, String)] = []
    var requests: [Outgoing] = []
    var errors: [String] = []
    var confirmations = 0

    init(_ engine: String = "vision", guide: Bool = false, axFocus: [String: String] = [:],
         task: String = "请把右边那个方块变成蓝色，别改其他地方") {
        self.task = task
        screen.axFocus = axFocus
        let options = PilotRequest(mode: guide ? "guide" : "assist", source: "voice", text: "", engine: engine)
        session = VisionSession(target: screen, request: options,
                                executable: URL(fileURLWithPath: CommandLine.arguments[1]),
                                visible: { true }, send: { [weak self] data in
            self?.requests.append(try! JSONDecoder().decode(Outgoing.self, from: data))
        }, publish: { [weak self] event in
            switch event {
            case .confirm: self?.confirmations += 1
            case let .idle(label, summary): self?.results.append((label, summary))
            case let .failed(message): self?.errors.append(message)
            case .working: break
            }
        })
        session.submit(task)
    }

    func wait(_ condition: () -> Bool) async throws {
        for _ in 0..<500 {
            if condition() { return }
            if !errors.isEmpty { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        fatalError("未等到预期行为 \(errors) \(results) \(requests.map(\.type))")
    }

    func reply(_ text: String, check: Bool = false) async throws {
        try await wait { !requests.isEmpty }
        let model = requests.removeFirst()
        precondition(model.type == "model" && model.kind == (check ? "check" : "plan"))
        precondition(model.jpeg?.isEmpty == false)
        if !check { precondition(model.prompt!.contains(task)) }
        session.receive(ModelReply(type: "modelResult", id: model.id, text: text, error: nil))
    }

    func assess(_ action: String, score: Double = 0, invalid: Bool = false) async throws {
        try await wait { !requests.isEmpty }
        let model = requests[0]
        guard let payload = model.prompt?.components(separatedBy: "\n\n").last,
              let body = try? JSONDecoder().decode(Assessment.self, from: Data(payload.utf8)),
              body.questions.count == 1, body.questions[0].name == "risk", body.questions[0].type == "score",
              body.text.hasPrefix("Proposed action: \(action)"), body.text.contains(task),
              model.jpeg == screen.lastJPEG else {
            fatalError("缺少原图、动作或风险问题 \(action)")
        }
        let value = invalid ? "false" : String(score)
        try await reply(#"{"answers":[{"type":"score","name":"risk","score":\#(value)}]}"#, check: true)
    }

    func verify(_ p: Double) async throws {
        try await reply("{\"answers\":[{\"type\":\"predicate\",\"name\":\"step_done\",\"probability\":\(p)}]}", check: true)
    }
}

@main struct VisionTests {
    @MainActor static func main() async throws {
        signal(SIGPIPE, SIG_IGN)
        var speech = LiveUtterance()
        let question = "这个页面哪个地方能查找？不要点它。"
        for final in [false, true] {
            var silence = LiveUtterance()
            precondition(silence.update(" 。", start: 0, end: 1, final: final, freeform: true).isEmpty)
            precondition(silence.update(" ♪", start: 1, end: 2, final: final, freeform: true).isEmpty)
        }
        let partial = speech.update(question, start: 0, end: 1, final: false, freeform: true)
        guard case .transcript(question) = partial.first else { fatalError("临时语音误执行") }
        let spoken = speech.update(question, start: 0, end: 1, final: true, freeform: true)
        guard case .utterance(question) = spoken.first else { fatalError("原话丢失") }
        precondition(speech.update(question, start: 0, end: 1, final: true, freeform: true).isEmpty)
        guard case .halt = speech.update("停止", start: 2, end: 3, final: false, freeform: true).first
        else { fatalError("说停止未结束") }

        let fix = Scenario()
        try await fix.wait { !fix.requests.isEmpty }
        let original = fix.requests[0].jpeg
        precondition(fix.requests[0].prompt!.contains("切换颜色"))
        precondition(fix.requests[0].prompt!.contains("光标在末尾"))
        try await fix.reply("click 50 50\ndone \"已点中\"")
        try await fix.assess("click 50 50")
        try await fix.wait { !fix.requests.isEmpty }
        precondition(fix.requests[0].jpeg == original)
        try await fix.verify(0.05)
        try await fix.wait { !fix.requests.isEmpty }
        precondition(fix.requests[0].prompt!.contains("not done yet"))
        try await fix.reply("click 160 20\ndone \"已改蓝\"")
        try await fix.assess("click 160 20")
        try await fix.wait { !fix.requests.isEmpty }
        precondition(fix.requests[0].jpeg != original)
        try await fix.verify(0.94)
        try await fix.wait { fix.results.count == 1 }
        precondition(fix.screen.moves == ["click 50 50 left", "click 160 20 left"] && fix.confirmations == 0)
        precondition(fix.results.first?.1 == "已改蓝")
        fix.session.stop()

        // Freefall tests/test_gate_floor.py 中的未命名坐标由画面评分决定。
        let navigation = Scenario(task: "打开全部会议")
        try await navigation.reply("click 50 50\ndone \"已打开全部会议\"")
        try await navigation.assess("click 50 50", score: 1)
        try await navigation.verify(1)
        try await navigation.wait { navigation.results.count == 1 }
        precondition(navigation.confirmations == 0 && navigation.screen.moves == ["click 50 50 left"])
        navigation.session.stop()

        // 同一坐标高分、无有效分数和命中「删除」却拿到低分，均需先确认。
        for (action, score, invalid) in [("click 50 50", 3.0, false), ("click 50 50", 0, true),
                                         ("click 200 20", 0, false)] {
            let risk = Scenario()
            try await risk.reply(action)
            try await risk.assess(action, score: score, invalid: invalid)
            try await risk.wait { risk.confirmations == 1 }
            precondition(risk.screen.force && risk.screen.moves.isEmpty)
            risk.session.stop()
        }

        let staleRisk = Scenario()
        try await staleRisk.reply("click 50 50\ndone \"旧计划\"")
        try await staleRisk.wait { !staleRisk.requests.isEmpty }
        staleRisk.screen.changed = true
        try await staleRisk.assess("click 50 50")
        try await staleRisk.reply("say \"已重新查看\"")
        try await staleRisk.wait { !staleRisk.results.isEmpty }
        precondition(staleRisk.confirmations == 0 && staleRisk.screen.moves.isEmpty)
        staleRisk.session.stop()

        // 自绘画布没有编号控件。新建、激活占位符和输入普通标题分别看图，并等待下一帧。
        let slides = Scenario(task: "新建演示，标题写季度汇报")
        for action in ["press cmd+n", "double 50 50", "type \"季度汇报\""] {
            try await slides.reply(action)
            try await slides.assess(action)
        }
        try await slides.reply("done \"已填写标题\"")
        try await slides.verify(1)
        try await slides.wait { slides.results.count == 1 }
        precondition(slides.confirmations == 0 && slides.screen.moves.count == 3)
        slides.session.stop()

        // 对应 Freefall tests/test_elements.py，同帧安全动作可连续执行。
        let batch = Scenario()
        try await batch.reply("click 50 50\nclick 160 20\ndone \"已改蓝\"")
        try await batch.assess("click 50 50")
        try await batch.assess("click 160 20")
        try await batch.wait { !batch.requests.isEmpty }
        precondition(batch.screen.moves == ["click 50 50 left", "click 160 20 left"])
        try await batch.verify(0.98)
        try await batch.wait { batch.results.count == 1 }
        batch.session.stop()

        // 第一条命令改变目标时，不派发旧目标上的下一条，不采信后续 done。
        let stale = Scenario()
        try await stale.reply("click 160 20\npress cmd+a\ntype \"旧计划\"\ndone \"不应完成\"")
        try await stale.assess("click 160 20")
        try await stale.assess("type")
        try await stale.wait { !stale.requests.isEmpty }
        precondition(stale.screen.moves == ["click 160 20 left"] && stale.results.isEmpty)
        precondition(stale.requests[0].kind == "plan" && stale.requests[0].prompt!.contains("stale_target"))
        try await stale.reply("say \"已经变蓝\"\ndone \"已改蓝\"")
        try await stale.verify(0.98)
        try await stale.wait { stale.results.count == 1 }
        precondition(stale.screen.moves == ["click 160 20 left"])
        stale.session.stop()

        let covered = Scenario()
        covered.screen.obscured = true
        try await covered.reply("click 50 50\npress cmd+a\ndone \"旧计划\"")
        try await covered.assess("click 50 50")
        let oldSeq = covered.screen.seq
        try await covered.wait { !covered.requests.isEmpty }
        precondition(covered.screen.moves.isEmpty && covered.screen.seq > oldSeq)
        precondition(covered.requests[0].prompt!.contains("off_target_window"))
        covered.screen.obscured = false
        try await covered.reply("click 160 20\ndone \"已改蓝\"")
        try await covered.assess("click 160 20")
        try await covered.verify(1)
        try await covered.wait { covered.results.count == 1 }
        precondition(covered.screen.moves == ["click 160 20 left"])
        covered.session.stop()

        // Freefall MAX_RECOVERIES = 2。换坐标仍连续被遮挡时不再请求第四次规划。
        let blocked = Scenario()
        blocked.screen.obscured = true
        for x in [50, 60, 70] {
            try await blocked.reply("click \(x) 50\npress cmd+a")
            try await blocked.assess("click \(x) 50")
        }
        try await blocked.wait { !blocked.errors.isEmpty }
        precondition(blocked.screen.moves.isEmpty && blocked.requests.isEmpty)

        let approved = Scenario()
        try await approved.reply("click 50 50")
        try await approved.assess("click 50 50", score: 4)
        try await approved.wait { approved.confirmations == 1 }
        approved.screen.obscured = true
        approved.session.approve()
        try await approved.wait { !approved.errors.isEmpty }
        precondition(approved.screen.moves.isEmpty && approved.requests.isEmpty)

        let search = Scenario(axFocus: ["role": "AXSearchField", "title": "搜索"])
        try await search.reply("press return\ndone \"搜索完成\"")
        try await search.assess("press return")
        try await search.wait { !search.requests.isEmpty || search.confirmations > 0 }
        precondition(search.confirmations == 0 && search.screen.moves == ["press return"])
        try await search.verify(1)
        try await search.wait { search.results.count == 1 }
        search.session.stop()

        let save = Scenario(axFocus: ["role": "AXPopUpButton", "title": "语音操控.pptx", "dialog": "另存为"])
        try await save.reply("press return\ndone \"保存完成\"")
        try await save.assess("press return")
        try await save.wait { !save.requests.isEmpty || save.confirmations > 0 }
        precondition(save.confirmations == 0 && save.screen.moves == ["press return"])
        try await save.verify(1)
        try await save.wait { save.results.count == 1 }
        save.session.stop()

        let dangerous = Scenario(axFocus: ["role": "AXButton", "title": "OK", "dialog": "Delete report?"])
        try await dangerous.reply("press return")
        try await dangerous.assess("press return")
        try await dangerous.wait { dangerous.confirmations == 1 }
        precondition(dangerous.screen.moves.isEmpty)
        dangerous.session.stop()

        let guarded = Scenario()
        try await guarded.reply("press return\ndone \"已提交\"")
        try await guarded.assess("press return")
        try await guarded.wait { guarded.confirmations == 1 }
        precondition(guarded.screen.force && guarded.screen.moves.isEmpty)
        guarded.session.submit("确认")
        guarded.session.approve()
        guarded.session.approve()
        try await guarded.verify(1)
        try await guarded.wait { guarded.results.count == 1 }
        precondition(guarded.screen.moves == ["press return"])
        guarded.session.stop()

        let preview = Scenario("preview")
        try await preview.reply("click 50 50\npress return")
        try await preview.wait { !preview.results.isEmpty }
        precondition(preview.screen.moves.isEmpty && preview.results[0].1.contains("click"))
        preview.session.stop()

        let guide = Scenario(guide: true)
        try await guide.reply("click 50 50")
        try await guide.reply("arrow 12 15 160 20 \"这里\"\ndone \"右上方\"")
        try await guide.wait { !guide.results.isEmpty }
        precondition(guide.screen.moves.count == 1 && guide.screen.moves[0].hasPrefix("arrow"))
        guide.session.stop()

        let staleGuide = Scenario(guide: true)
        try await staleGuide.reply("say \"旧答案\"\narrow 12 15 160 20 \"这里\"\narrow 12 15 110 20 \"过期\"\ndone \"好了\"")
        try await staleGuide.wait { !staleGuide.requests.isEmpty }
        precondition(staleGuide.results.isEmpty && staleGuide.screen.moves.count == 1)
        try await staleGuide.reply("say \"新答案\"\ndone \"已刷新\"")
        try await staleGuide.wait { !staleGuide.results.isEmpty }
        precondition(staleGuide.results[0].1 == "新答案")
        staleGuide.session.stop()

        // Freefall tests/test_draw.py::test_over_the_limit_lines_never_reach_the_client
        let limited = Scenario(guide: true)
        let boxes = (0..<10).map { "box 1 1 5 5 @k\($0) keep\n" }.joined()
        try await limited.reply(boxes + "say \"完成标注\"")
        try await limited.wait { !limited.results.isEmpty }
        precondition(limited.screen.moves.count == 8 && limited.results[0].1 == "完成标注")
        limited.session.stop()

        let unknown = Scenario("background")
        try await unknown.reply("click 160 20\ndone \"好了\"")
        try await unknown.assess("click 160 20")
        try await unknown.reply("格式错误", check: true)
        try await unknown.wait { !unknown.errors.isEmpty }
        precondition(unknown.errors[0].contains("核实") && unknown.screen.moves.count == 1)
        unknown.session.stop()

        let stopped = Scenario()
        try await stopped.wait { !stopped.requests.isEmpty }
        let oldID = stopped.requests[0].id
        stopped.session.stop()
        stopped.session.receive(ModelReply(type: "modelResult", id: oldID, text: "click 5 5", error: nil))
        precondition(stopped.requests.last?.type == "cancelModel" && stopped.screen.moves.isEmpty)

        let changed = Scenario()
        changed.session.watch()
        try await changed.wait { !changed.requests.isEmpty }
        changed.screen.changed = true
        try await changed.reply("click 50 50")
        try await changed.reply("say \"目标已变动\"")
        try await changed.wait { !changed.results.isEmpty }
        precondition(changed.screen.moves.isEmpty)
        changed.session.stop()

        // 采集失败必须终止等待中的真实规划器，不能再把晚到的计划送往窗口。
        let disconnected = Scenario()
        try await disconnected.wait { !disconnected.requests.isEmpty }
        let staleID = disconnected.requests[0].id
        disconnected.screen.captureFailure?(FreefallFailure.stale)
        disconnected.session.receive(ModelReply(type: "modelResult", id: staleID, text: "click 5 5", error: nil))
        precondition(!disconnected.screen.current && !disconnected.errors.isEmpty)
        precondition(disconnected.requests.last?.type == "cancelModel" && disconnected.screen.moves.isEmpty)

        let zoom = Scenario()
        try await zoom.reply("inspect 140 10 40 40")
        try await zoom.wait { !zoom.requests.isEmpty }
        precondition(zoom.requests.first?.jpeg != zoom.screen.lastJPEG)
        try await zoom.reply("say \"显示红色\"")
        try await zoom.wait { !zoom.results.isEmpty }
        zoom.session.stop()
        print("通过：普通话自由表达、视觉风险评分、普通导航、中文删除保护、分步编辑、画面纠错、确认单次消费、预演、指引、后台、验收失败、取消、过期画面、局部放大")
    }
}
