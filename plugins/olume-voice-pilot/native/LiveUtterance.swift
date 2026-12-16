// 适配 Freefall v0.2.0 的 audio/utterance.py、server/session.py 和 live/agent.py。
// Copyright (c) 2026 Freefall contributors，MIT，见 vendor/freefall/LICENSE。
import Foundation

/// 一次本机转写由多条临时修订和一条定稿组成。只保存尚未定稿的这段音频的状态。
struct LiveUtterance {
    private static let stopWords: Set<String> = [
        "停", "停停", "停停停", "停止", "停止停止", "停下", "停一下", "暂停", "别动", "取消", "算了",
        "停止操作", "停止听写", "结束听写", "结束会话", "停止控制", "停止操控", "退出语音",
        "stop", "stop it", "stop now", "stop that", "stop stop", "cancel", "cancel that", "cancel it",
        "abort", "halt", "never mind", "nevermind", "freeze"
    ]
    private static let polite: Set<Substring> = ["hey", "ok", "okay", "please", "freefall"]
    private static let punctuation = CharacterSet(charactersIn: "，,。！!；;、").union(.whitespacesAndNewlines)
    private static let connectors = ["然后", "接着", "最后", "再"]
    private static let commandStarts = ["输入", "键入", "打字", "点击", "点一下", "指出", "圈出", "放大", "缩小",
                                        "查找", "搜索", "往下", "往上", "向下", "向上", "下一页", "上一页", "切换"]
    private var through = -Double.infinity
    private var delivered: [PilotAction] = []
    private var previous: [String] = []
    private var halted = false

    static func isStop(_ phrase: String) -> Bool {
        var words = PilotParser.clean(phrase).lowercased().split { $0.isPunctuation || $0.isWhitespace }[...]
        while let first = words.first, polite.contains(first) { words = words.dropFirst() }
        while let last = words.last, polite.contains(last) { words = words.dropLast() }
        if (2...3).contains(words.count), let first = words.first, words.allSatisfy({ $0 == first }) {
            return stopWords.contains(String(first))
        }
        return stopWords.contains(words.joined(separator: " ")) || stopWords.contains(words.joined())
    }

    private static func isNegative(_ text: String) -> Bool {
        let phrase = PilotParser.clean(text)
        return ["不要", "别", "不用", "取消", "不对", "算了", "等等", "等一下", "不需要", "不能", "不想", "不要再"].contains {
            phrase.hasPrefix($0)
        }
    }

    // 只沿清晰的指令边界前进。引号内和「输入」「搜索」后的文字交由普通解析器整体核对。
    private static func clauses(_ raw: String) -> [String] {
        var result: [String] = []
        var current = ""
        var rest = raw[...]
        let quotes: [Character: Character] = ["「": "」", "『": "』", "“": "”", "\"": "\""]
        var close: Character?
        while let ch = rest.first {
            if let closing = close {
                if ch == closing { close = nil }
            } else if let closing = quotes[ch] {
                close = closing
            } else {
                let joiner = connectors.first { word in
                    rest.hasPrefix(word) && (word != "再" || current.isEmpty ||
                        commandStarts.contains { rest.dropFirst().hasPrefix($0) })
                }
                if "。！？!?，,、；;".contains(ch) || joiner != nil {
                    let tail = rest.dropFirst(joiner?.count ?? 1).drop(while: { $0.isWhitespace })
                    if PilotParser.carriesText(current) {
                        // “输入停止”是正文，“输入上海，停止”是独立的停止口令。
                        let next = connectors.first { tail.hasPrefix($0) }
                        let after = String(tail.dropFirst(next?.count ?? 0))
                        if isStop(after) { return [after] }
                        if isNegative(after) { return [] }
                        current += rest
                        break
                    }
                    let part = current.trimmingCharacters(in: punctuation)
                    rest = tail
                    // “请，帮我…”等称呼仍属于同一句，语气词不产生单独动作。
                    if !part.isEmpty && !PilotParser.clean(part).isEmpty { result.append(part) }
                    current = ""
                    continue
                }
            }
            current.append(rest.removeFirst())
        }
        let tail = current.trimmingCharacters(in: punctuation)
        if !tail.isEmpty { result.append(tail) }
        return result
    }

    // 只有独立、有明确边界、低风险且可重复核对的前缀可抢先执行。写入必须等定稿。
    private static func earlyAction(_ text: String) -> PilotAction? {
        guard let actions = try? PilotParser.parse(text, guide: false), actions.count == 1,
              let action = actions.first else { return nil }
        switch action {
        case .scroll, .show, .key("zoomIn"), .key("zoomOut"), .press("搜索"), .press("搜索框"): return action
        default: return nil
        }
    }

    private mutating func halt() -> [PilotSpeech.Event] {
        halted = true
        return [.halt]
    }

    mutating func update(_ raw: String, start: Double, end: Double, final: Bool, freeform: Bool = false) -> [PilotSpeech.Event] {
        guard !halted, start.isFinite, end.isFinite, start >= 0, end > start, end > through else { return [] }
        // 不因同一句的旧定稿、迟到的临时结果或重叠范围而重复执行。
        guard start + 0.001 >= through else { return [] }
        defer {
            if final {
                through = end
                previous.removeAll()
                delivered.removeAll()
            }
        }

        // 沿用本机解析器的单段上限，避免识别器持续追加长段时反复扫描整段。
        guard raw.utf16.count <= 320 else { return final && !delivered.isEmpty ? halt() : [] }
        let parts = Self.clauses(raw)
        if parts.contains(where: Self.isStop) { return halt() }
        // 视觉规划必须拿到原话，包括否定、条件和疑问，不能提前执行中间识别结果。
        if freeform {
            let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            // Freefall audio/utterance.py::clean_transcript 按字母、数字识别有效内容。
            guard text.contains(where: { $0.isLetter || $0.isNumber }) else { return [] }
            return final ? [.utterance(text)] : [.transcript(text)]
        }
        if raw.contains("？") || raw.contains("?") {
            // “搜索框在哪里？”只能用于定位。“点击搜索？”一类不确定的动作不应执行。
            guard parts.count == 1, case .show = Self.earlyAction(parts[0]) else {
                previous.removeAll()
                return final && !delivered.isEmpty ? halt() : []
            }
        }
        if parts.contains(where: Self.isNegative) {
            previous.removeAll()
            return final && !delivered.isEmpty ? halt() : []
        }

        let prefix = parts.prefix(delivered.count)
        guard prefix.count == delivered.count,
              zip(prefix, delivered).allSatisfy({ Self.earlyAction($0) == $1 }) else {
            // 已执行的前缀被识别器改写，不能把改写后的后缀送入另一个上下文。
            return final ? halt() : []
        }
        let outstanding = parts.dropFirst(delivered.count)
        guard let first = outstanding.first else { return [] }
        if final {
            return [.utterance(outstanding.joined(separator: "然后"))]
        }

        var events: [PilotSpeech.Event] = [.transcript(first)]
        var index = delivered.count
        while index + 1 < parts.count, index < previous.count, previous[index] == parts[index],
              let action = Self.earlyAction(parts[index]),
              Self.commandStarts.contains(where: { PilotParser.clean(parts[index + 1]).hasPrefix($0) }) {
            delivered.append(action)
            events.append(.utterance(parts[index]))
            index += 1
        }
        previous = parts
        return events
    }
}
