// Freefall v0.2.0 的 CommandParser、guide 安全规则及本地风险底线。
// 上游语义命令只交给这一处解析。上游规划器的批准不能取代本机原生确认。
import Foundation
import FreefallCore

enum FreefallPolicy {
    static func parse(_ line: String, mapping: Mapping, guide: Bool) throws -> Command {
        guard line.utf8.count <= 8192, !line.unicodeScalars.contains(where: {
            $0.properties.generalCategory == .format || CharacterSet.controlCharacters.contains($0)
                || CharacterSet.newlines.contains($0)
        }) else { throw FreefallFailure.denied }
        // 限制数字令牌，保护上游坐标、面积和偏移的整数计算。带引号的正文可含长数字。
        let syntax = line.replacingOccurrences(of: #""(?:[^"\\]|\\.)*""#, with: "\"\"", options: .regularExpression)
        guard syntax.range(of: #"\d{9}"#, options: .regularExpression) == nil,
              syntax.range(of: #"(?:^|[\s,'"])=+(?:$|[\s,'"])"#, options: .regularExpression) == nil,
              validRectangles(in: syntax, mapping: mapping),
              let command = CommandParser.parse(line, width: mapping.shotW, height: mapping.shotH)?.command,
              !guide || command.isGuideSafe else { throw FreefallFailure.denied }
        switch command {
        case .move, .click, .double, .drag, .pressElement, .focusElement, .clearInk: break
        case let .pointAt(_, _, label), let .pointElement(_, label):
            if !label.isEmpty { try overlayText(label) }
        case let .draw(spec):
            if let text = spec.text { try overlayText(text) }
        case let .type(text), let .typeElement(_, text):
            guard syntax.range(of: #"^type (?:#[0-9]+ )?""$"#, options: .regularExpression) != nil,
                  text.utf16.count <= 2048 else { throw FreefallFailure.denied }
            try AxisRisk.checkText(text)
        case let .press(keys):
            guard navigation.contains(keys.joined(separator: "+")) || consequential.contains(keys.joined(separator: "+"))
            else { throw FreefallFailure.denied }
        case let .scroll(_, _, dx, dy):
            guard (-4000...4000).contains(dx), (-4000...4000).contains(dy) else { throw FreefallFailure.denied }
        case let .wait(ms):
            guard (0...5000).contains(ms) else { throw FreefallFailure.denied }
        case let .inspect(x, y, width, height):
            guard x >= 0, y >= 0, x + width <= mapping.shotW, y + height <= mapping.shotH else {
                throw FreefallFailure.denied
            }
        case let .say(text): try overlayText(text)
        case .done: break
        case .open, .copyRegion, .taskAdd, .taskActivate, .taskDone, .note, .hold, .release, .holdMouse, .releaseMouse:
            // 本机切换目标由 PilotOpen 处理。任务由规划器处理，不允许跨调用留键或改写系统剪贴板。
            throw FreefallFailure.denied
        }
        return command
    }

    private static func overlayText(_ value: String) throws {
        try AxisRisk.checkText(value)
        if DrawParser.asksForSecret(value) || AxisRules.sensitive([value]) { throw FreefallFailure.refused }
    }

    // Draw.swift::geometry 的 where 仅修饰 erase，矩形命令在进入上游解析器前统一检查尺寸。
    // 元素编号与 erase @id 不消费坐标。
    private static func validRectangles(in syntax: String, mapping: Mapping) -> Bool {
        let tokens = syntax.split { $0.isWhitespace || $0 == "," }
        let shape = tokens.dropFirst(tokens.first == "ink" ? 1 : 0)
        guard let verb = shape.first, ["box", "rect", "rectangle", "highlight", "ellipse", "oval", "erase"].contains(verb)
        else { return true }
        let args = shape.dropFirst()
        if let first = args.first, first.first == "#" || first.first == "@" { return true }
        let xywh = args.prefix(4).compactMap { Int($0) }
        guard xywh.count == 4 else { return false }
        return xywh[0] >= 0 && xywh[1] >= 0 && xywh[2] > 0 && xywh[3] > 0
            && xywh[0] + xywh[2] <= mapping.shotW && xywh[1] + xywh[3] <= mapping.shotH
    }

    private static let navigation: Set<String> = [
        "tab", "shift+tab", "left", "right", "up", "down", "pageup", "pagedown", "home", "end", "escape",
        "cmd+f", "cmd+g", "cmd+shift+g", "cmd+a", "cmd+=", "cmd++", "cmd+-", "cmd+0", "cmd+[", "cmd+]",
        "cmd+left", "cmd+right", "cmd+up", "cmd+down", "cmd+shift+[", "cmd+shift+]", "control+tab",
        "control+shift+tab", "shift+left", "shift+right", "shift+up", "shift+down", "shift+home", "shift+end",
        "option+left", "option+right", "cmd+shift+left", "cmd+shift+right", "cmd+shift+up", "cmd+shift+down"
    ]

    private static let consequential: Set<String> = [
        "return", "space", "shift+return", "cmd+return", "delete", "forwarddelete", "cmd+delete",
        "cmd+n", "cmd+s", "cmd+shift+s", "cmd+w", "cmd+z", "cmd+shift+z", "cmd+c", "cmd+x", "cmd+b", "cmd+i", "cmd+u"
    ]

    static func confirmation(_ command: Command, role: String, labels: [String], editing: AxisEditing?,
                             subrole: String = "") throws -> String? {
        guard !AxisRules.sensitive(labels) else { throw FreefallFailure.refused }
        // SafetyGate 已结合原图给出判断。本机只提高有明确外部影响或破坏性的操作风险。
        switch command {
        case let .type(value), let .typeElement(_, value):
            // 同上游 SafetyGate.floor，只按目标控件加风险底线，文稿正文交给视觉判定。
            // 例如“试试这句口令”不是口令输入框。安全输入、敏感字段和危险命令另行拒绝。
            try AxisRisk.checkText(value)
            if case .typeElement = command, !AxisRules.textRoles.contains(role), role != "AXComboBox" {
                throw FreefallFailure.denied
            }
            if AxisRisk.visualEffect(labels) {
                return "目标控件可能涉及敏感操作。确认输入「\(value)」？"
            }
            if let editing, editing.range.length > 0 {
                let search = role == "AXSearchField" || (role == "AXTextField" && subrole == "AXSearchField")
                if !search || editing.range.length != editing.count {
                    return "将替换选中的 \(editing.range.length) 个字符。确认输入「\(value)」？"
                }
            }
        case let .press(keys):
            let chord = keys.joined(separator: "+")
            if navigation.contains(chord) { return nil }
            guard consequential.contains(chord) else { throw FreefallFailure.denied }
            if ["cmd+return", "cmd+delete"].contains(chord) ||
               (["return", "space"].contains(chord) && AxisRisk.visualEffect(labels)) {
                return forcedPrompt(command, labels: labels)
            }
        case .click, .double, .drag, .pressElement:
            if AxisRisk.visualEffect(labels) { return forcedPrompt(command, labels: labels) }
        default: break
        }
        return nil
    }

    private static func visibleName(_ first: String) -> String {
        String(first.unicodeScalars.filter {
            $0.properties.generalCategory != .format && !CharacterSet.controlCharacters.contains($0)
        }.prefix(80))
    }

    static func forcedPrompt(_ command: Command, labels: [String]) -> String {
        let name = visibleName(labels.prefix(3).first { !$0.isEmpty } ?? "")
        let fallback = command.element.map { "控件 #\($0)" } ?? "当前控件"
        let target = name.isEmpty ? fallback : "「\(name)」"
        let action: String
        switch command {
        case .pressElement: action = "点击\(target)"
        case .focusElement: action = "聚焦\(target)"
        case let .type(text), let .typeElement(_, text): action = "在\(target)输入「\(text)」"
        case let .press(keys): action = "在\(target)按下 \(keys.joined(separator: "+"))"
        case let .click(x, y, _, n): action = "在 (\(x), \(y)) 点击\(target) \(n) 次"
        case let .drag(x, y, u, v): action = "将\(target)从 (\(x), \(y)) 拖到 (\(u), \(v))"
        case .double: action = "双击\(target)"
        case let .scroll(x, y, _, _): action = "在截图位置 (\(x), \(y)) 滚动"
        case let .move(x, y): action = "将指针移到截图位置 (\(x), \(y))"
        default: action = "执行当前步骤"
        }
        return "此操作可能产生重要影响。确认\(action)？"
    }

}

// 只在执行器内部消费，确认不允许换指令、换帧、换控件，也不能重复使用或跨越失焦。
struct FreefallApproval<Identity: Equatable> {
    private var pending: (key: Identity, until: ContinuousClock.Instant)?

    mutating func validate(_ key: Identity, approved: Bool, prompt: String?,
                           now: ContinuousClock.Instant = .now) throws -> String? {
        let ticket = pending
        pending = nil
        if approved {
            guard let ticket, ticket.key == key, now <= ticket.until, prompt != nil else { throw FreefallFailure.stale }
            return nil
        }
        if let prompt {
            pending = (key, now + .seconds(30))
            return prompt
        }
        return nil
    }

    mutating func invalidate() { pending = nil }
}
