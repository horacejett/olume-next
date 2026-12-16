import Foundation
import AVFoundation
import Speech
import os

@main struct LiveUtteranceTests {
    private static func commands(_ events: [PilotSpeech.Event]) -> [String] {
        events.compactMap { event in
            switch event {
            case .utterance(let value): return value
            case .halt: return "<停止>"
            default: return nil
            }
        }
    }

    static func main() throws {
        try revisableSpeech()
        try repeatedCommands()
        cancellingSpeech()
        detectSilence()
        try speechIsNotCode()
        if #available(macOS 26, *) { try testPCM() }
        print("LiveUtteranceTests OK")
    }

    private static func revisableSpeech() throws {
        var voice = LiveUtterance()
        // 识别器在同一条音频上改写、加标点。前缀有稳定边界后立即发出，输入只取定稿。
        for partial in ["先", "先点击搜索", "先点击搜索 ，然", "先点击搜索 ，然后"] {
            precondition(commands(voice.update(partial, start: 0, end: 1, final: false)).isEmpty)
        }
        let first = commands(voice.update("先点击搜索 ，然后输入上", start: 0, end: 2, final: false))
        precondition(first == ["先点击搜索"])
        let interim = commands(voice.update("先点击搜索，然后输入上虞", start: 0, end: 2.2, final: false))
        precondition(interim.isEmpty)
        let last = commands(voice.update("先点击搜索。然后输入上海。", start: 0, end: 3, final: true))
        precondition(last == ["输入上海"])
        let actions = try (first + last).flatMap { try PilotParser.parse($0, guide: false) }
        precondition(actions == [.press("搜索"), .type("上海")])

        // 不提前执行有副作用的指令，定稿后仍需走风险判断。
        for partial in ["点击发送", "点击发送然后", "点击发送然后放大", "输入上海，", "输入上海，然后点击删除"] {
            precondition(commands(voice.update(partial, start: 3, end: 5, final: false)).isEmpty)
        }
        precondition(commands(voice.update("点击发送。", start: 3, end: 5, final: true)) == ["点击发送"])

        // 修改已执行的前缀后直接停止，后缀不再落到错误的控件。
        _ = voice.update("点击搜索", start: 5, end: 6, final: false)
        precondition(commands(voice.update("点击搜索然后输入", start: 5, end: 7, final: false)) == ["点击搜索"])
        precondition(commands(voice.update("点击帮助然后输入上海", start: 5, end: 8, final: true)) == ["<停止>"])
    }

    private static func repeatedCommands() throws {
        var stream = LiveUtterance()
        for number in 0..<1_000 {
            let time = Double(number)
            let event = stream.update("向下滚动。", start: time, end: time + 1, final: true)
            precondition(commands(event) == ["向下滚动"])
            precondition(stream.update("向下滚动。", start: time, end: time + 1, final: true).isEmpty)
            precondition(stream.update("向下滚动。", start: time, end: time + 1, final: false).isEmpty)
        }
        let transcript = "然后向上滚动。放大一点再缩小。"
        let grouped = commands(stream.update(transcript, start: 1_000, end: 1_003, final: true))
        let actions = try grouped.flatMap { try PilotParser.parse($0, guide: false) }
        precondition(actions == [.scroll(-1), .key("zoomIn"), .key("zoomOut")])
    }

    private static func cancellingSpeech() {
        for text in ["停", "停止", "停止操作！", "停，停", "请暂停", "哔哔代驾，取消", "别动",
                     "向下滚动，然后停止", "Stop!", "stop, stop", "cancel", "abort", "输入上海，停止",
                     "输入上海，然后停止", "Freefall stop please", "cancel cancel cancel"] {
            var stream = LiveUtterance()
            precondition(commands(stream.update(text, start: 0, end: 1, final: false)) == ["<停止>"], text)
            precondition(stream.update("放大", start: 1, end: 2, final: true).isEmpty)
        }
        for text in ["不要点击搜索，然后输入上海", "别向下滚动", "请不要帮我放大", "点击搜索？", "不用了", "，。"] {
            var stream = LiveUtterance()
            precondition(commands(stream.update(text, start: 0, end: 1, final: true)).isEmpty, text)
        }
        precondition(!LiveUtterance.isStop("stop the timer") && !LiveUtterance.isStop("输入停止"))
    }

    private static func speechIsNotCode() throws {
        var stream = LiveUtterance()
        let words = commands(stream.update("输入「停止。然后点击发送」", start: 0, end: 1, final: true))
        let content = try words.flatMap { try PilotParser.parse($0, guide: false) }
        precondition(content == [.type("停止。然后点击发送")])
        let ambiguous = commands(stream.update("输入上海，然后点击发送", start: 1, end: 2, final: true))
        precondition(ambiguous.count == 1 && (try? PilotParser.parse(ambiguous[0], guide: false)) == nil)
        let locate = commands(stream.update("搜索框在哪里？", start: 2, end: 3, final: true))
        let locations = try locate.flatMap { try PilotParser.parse($0, guide: true) }
        precondition(locations == [.show("搜索框")])
        let input = commands(stream.update("输入停止。", start: 3, end: 4, final: true))
        precondition(input == ["输入停止"])
        precondition(stream.update("输入上海，不对", start: 4, end: 5, final: true).isEmpty)
    }

    private static func detectSilence() {
        var activity = LiveVoiceActivity()
        func feed(_ volume: Int16, _ samples: Int) -> Bool {
            Array(repeating: volume, count: samples).withUnsafeBufferPointer { activity.ended($0) }
        }
        precondition(!feed(6_000, 1439) && !feed(0, 8_000)) // 短促噪声
        precondition(!feed(6_000, 1439) && !feed(6_000, 1))
        precondition(!feed(0, 7999) && !feed(6_000, 16)) // 中途续说
        precondition(!feed(0, 7999) && feed(0, 1) && !feed(0, 16_000))
        for _ in 0..<160 { precondition(!feed(150, 320)) }
        precondition(!feed(200, 1600) && !feed(150, 8000)) // 接近环境底噪
        precondition(!feed(6_000, 1600) && feed(150, 8000))
    }

    // 线上提供方只能接收已选择提供方时显式挂接的单声道 PCM，测试不触碰音频设备或网络。
    @available(macOS 26, *)
    private static func testPCM() throws {
        let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 2)!
        buffer.frameLength = 2
        buffer.int16ChannelData![0][0] = 0x1234
        buffer.int16ChannelData![0][1] = -1
        let data = OSAllocatedUnfairLock(initialState: Data())
        let audio = try LiveAudio(format: format, analyzer: SpeechAnalyzer(modules: [])) { chunk in
            data.withLock { $0.append(chunk) }
        }
        try audio.accept(buffer)
        precondition(data.withLock { $0 } == Data([0x34, 0x12, 0xff, 0xff]))
    }
}
