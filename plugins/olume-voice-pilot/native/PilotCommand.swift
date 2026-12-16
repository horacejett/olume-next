import Foundation

struct PilotRequest: Codable {
    let mode: String
    let source: String
    let text: String
    var examplePID: Int32? = nil
    var engine: String? = nil

    var visual: Bool { ["vision", "background", "preview"].contains(engine ?? "") }
    var visualTitle: String? {
        switch engine {
        case "vision": "OLUME 视觉"
        case "background": "后台视觉"
        case "preview": "仅预演"
        default: nil
        }
    }
}

struct PilotError: LocalizedError, Equatable {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

enum PilotAction: Equatable {
    case show(String), press(String), type(String), scroll(Int), key(String)

    var summary: String {
        switch self {
        case .show(let name): return "圈出「\(name)」"
        case .press(let name): return "点击「\(name)」"
        case .type(let content): return "输入以下内容（将替换选中文字）「\(content)」"
        case .scroll(let direction): return direction > 0 ? "向下滚动一页" : "向上滚动一页"
        case .key(let key): return PilotParser.keyNames[key] ?? "未知操作"
        }
    }
}

// 对应 Freefall instant.py 的本地指令。只生成具名动作，不接受坐标、脚本或任意快捷键。
enum PilotParser {
    static let keyNames = ["nextTab": "下一个标签页", "previousTab": "上一个标签页",
                           "zoomIn": "放大", "zoomOut": "缩小", "find": "查找"]
    private static let quotes: [Character: Character] = ["「": "」", "『": "』", "“": "”", "\"": "\""]
    private static let typing = ["输入", "键入", "打字", "type "]
    private static let searchEntry = ["点击搜索框输入", "点击搜索输入", "在搜索框里面输入", "在搜索框里输入",
                                      "在搜索框中输入", "在搜索框输入", "在搜索栏里输入",
                                      "在搜索栏输入", "搜索框里面输入", "搜索框里输入", "搜索框中输入", "搜索框输入",
                                      "搜索栏里输入", "搜索栏输入", "搜索一下", "搜索"]
    private static let separators = ["然后", "接着", "最后", "，再", ",再", "；", ";", " then "]

    private static let locationSuffixes = ["在哪里", "在哪儿", "在哪", "圈出来", "标出来"]
    private static let endMarks = CharacterSet(charactersIn: "，,。！？!? ")
    private static let unsupported = PilotError("请说出具体操作，例如“指出搜索按钮”或“向下滚动”。")

    static func parse(_ text: String, guide: Bool) throws -> [PilotAction] {
        guard text.utf16.count <= 320, !text.isEmpty,
              !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .format ||
                CharacterSet.controlCharacters.contains($0) || CharacterSet.newlines.contains($0) })
        else { throw PilotError("请使用不超过 320 个字符的单行指令。") }
        let commands = try split(text)
        let actions = try commands.flatMap { part -> [PilotAction] in
            // 仅定位搜索区并写入，绝不替用户按回车，也不接受以搜索词拼出的新指令。
            if !guide, let query = searchQuery(part) {
                let content = try value(query)
                guard !content.trimmingCharacters(in: .whitespaces).isEmpty else { throw unsupported }
                return [.press("搜索框"), .type(content)]
            }
            return [try action(part, guide: guide)]
        }
        guard (1...5).contains(actions.count) else { throw PilotError("一次最多执行五步，请分开说。") }
        return actions
    }

    private static func searchQuery(_ part: String) -> String? {
        guard let prefix = searchEntry.first(where: { part.hasPrefix($0) }) else { return nil }
        let query = String(part.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
        guard !query.isEmpty else { return nil }
        // 听写可能省略问号。“搜索按钮在哪”仍是定位，不能误写进搜索框。
        if prefix == "搜索", query == "按钮" || query.hasPrefix("框") || query.hasPrefix("栏")
            || locationSuffixes.contains(where: query.hasSuffix) { return nil }
        return query
    }

    private static func textArgument(_ command: String) -> String? {
        if let prefix = typing.first(where: { command.lowercased().hasPrefix($0) }) {
            return String(command.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
        }
        return searchQuery(command)
    }

    static func carriesText(_ command: String) -> Bool {
        textArgument(clean(command)) != nil
    }

    static func clean(_ part: String) -> String {
        var value = part.trimmingCharacters(in: .whitespaces)
        for prefix in ["哔哔代驾", "言出法随", "请你", "请", "麻烦", "帮我", "给我", "先", "please "] {
            if value.lowercased().hasPrefix(prefix) {
                value = String(value.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
                if value.first == "，" || value.first == "," { value.removeFirst() }
                value = value.trimmingCharacters(in: .whitespaces)
            }
        }
        if let prefix = typing.first(where: { value.lowercased().hasPrefix($0) }) {
            let content = value.dropFirst(prefix.count).drop(while: { $0.isWhitespace })
            if let first = content.first, let end = quotes[first], let close = content.dropFirst().firstIndex(of: end),
               content[content.index(after: close)...].allSatisfy({ "，,。！？!? ".contains($0) }) {
                return String(value[...close])
            }
            return value
        }
        return value.trimmingCharacters(in: endMarks)
    }

    // 输入的内容即使包含“然后点击”，也不能成为下一条指令。
    private static func split(_ text: String) throws -> [String] {
        var result = [String]()
        var part = ""
        var closing: Character?
        var rest = text[...]
        while let first = rest.first {
            if let expected = closing {
                if first == expected { closing = nil }
            } else if let end = quotes[first] {
                closing = end
            } else if let separator = separators.first(where: { rest.hasPrefix($0) }) {
                let command = clean(part)
                guard !command.isEmpty else { throw unsupported }
                if let content = textArgument(command) {
                    guard let first = content.first, let end = quotes[first], content.last == end else {
                        throw PilotError("如需继续操作，请用「」括起输入内容。")
                    }
                }
                result.append(command)
                part = ""
                rest = rest.dropFirst(separator.count)
                continue
            }
            part.append(rest.removeFirst())
        }
        guard closing == nil else { throw PilotError("请补齐指令中的引号。") }
        let last = clean(part)
        guard !last.isEmpty else { throw unsupported }
        return result + [last]
    }

    private static func value(_ raw: String) throws -> String {
        let text = raw.trimmingCharacters(in: .whitespaces)
        guard let first = text.first else { throw unsupported }
        if let end = quotes[first] {
            guard text.count > 2, text.last == end else { throw unsupported }
            return String(text.dropFirst().dropLast())
        }
        return text
    }

    private static func action(_ text: String, guide: Bool) throws -> PilotAction {
        let lower = text.lowercased()
        let compact = lower.replacingOccurrences(of: " ", with: "")
        let guideOnly = PilotError("指引只能圈出控件。需要操作时，请切换到“帮我操作”。")
        if let prefix = typing.first(where: { lower.hasPrefix($0) }) {
            guard !guide else { throw guideOnly }
            let content = try value(String(text.dropFirst(prefix.count)))
            guard !content.trimmingCharacters(in: .whitespaces).isEmpty else { throw unsupported }
            return .type(content)
        }
        let shortcut: PilotAction?
        switch compact {
        case "翻下一页", "下翻一页", "向下滑一页", "往下滑动", "往下滑一页", "向下滑", "下翻", "向下翻", "往下滚动一页", "往下翻一页", "向下翻一页", "往下翻", "往下滑", "向下滑动", "向下滚动", "向下滚动一页", "往下滚", "往下滚动", "下滑一页", "向下翻页", "下一页", "scrolldown", "pagedown":
            shortcut = .scroll(1)
        case "翻上一页", "上翻一页", "向上滑一页", "往上滑动", "往上滑一页", "向上滑", "上翻", "向上翻", "往上滚动一页", "往上翻一页", "向上翻一页", "往上翻", "往上滑", "向上滑动", "向上滚动", "向上滚动一页", "往上滚", "往上滚动", "上滑一页", "向上翻页", "上一页", "scrollup", "pageup":
            shortcut = .scroll(-1)
        case "下一个标签页", "切换到下一个标签页", "下个标签页", "nexttab": shortcut = .key("nextTab")
        case "上一个标签页", "切换到上一个标签页", "上个标签页", "previoustab": shortcut = .key("previousTab")
        case "放大一下", "放大一点儿", "放大", "放大一点", "放大页面", "zoomin": shortcut = .key("zoomIn")
        case "缩小一下", "缩小一点儿", "缩小", "缩小一点", "缩小页面", "zoomout": shortcut = .key("zoomOut")
        case "查找", "打开查找", "find": shortcut = .key("find")
        default: shortcut = nil
        }
        if let shortcut {
            guard !guide else { throw guideOnly }
            return shortcut
        }
        let presses = ["聚焦", "点击一下", "点一下", "点击", "按一下", "点开", "点", "按下", "click "]
        let shows = ["指给我看", "只给我看", "给我指出", "指出来", "指出", "找到", "找一下", "找出", "圈出", "标出", "定位", "show ", "find "]
        var name = text
        var press = false
        if let prefix = (presses + shows).first(where: { lower.hasPrefix($0) }) {
            press = presses.contains(prefix)
            name = String(text.dropFirst(prefix.count)).trimmingCharacters(in: endMarks)
        } else if let suffix = locationSuffixes.first(where: text.hasSuffix) {
            name = String(text.dropLast(suffix.count))
            if name.hasPrefix("把") { name.removeFirst() }
        } else if !guide { throw unsupported }
        if name.hasSuffix("按钮") { name = String(name.dropLast(2)) }
        let label = try value(name).trimmingCharacters(in: .whitespaces)
        guard !label.isEmpty, label.count <= 64 else { throw unsupported }
        return press && !guide ? .press(label) : .show(label)
    }
}
