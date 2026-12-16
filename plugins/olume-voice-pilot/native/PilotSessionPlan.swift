/// 预览后绑定到同一个进程对象。只有一次新的明确确认可以取出下一步。
final class PilotSessionPlan<Target: Equatable> {
    let target: Target
    let guide: Bool
    private let original: String
    private let actions: [PilotAction]
    private(set) var index = 0
    private(set) var executing = false

    var total: Int { actions.count }
    var done: Bool { index == total }
    var summary: String? { done ? nil : actions[index].summary }

    // 已执行的步骤不能在返回编辑时被悄悄带入下一次预览。
    var draft: String { index == 0 ? original : "" }

    init(text: String, guide: Bool, target: Target, validate: (PilotAction) throws -> Void = { _ in }) throws {
        self.target = target
        self.guide = guide
        original = text
        actions = try PilotParser.parse(text, guide: guide)
        try actions.forEach(validate)
    }

    func confirm(frontmost: Target?) throws -> PilotAction {
        guard !executing, !done else { throw PilotError("这一步已确认。") }
        guard frontmost == target else {
            throw PilotError("请先将所选应用切到前台，再确认这一步。")
        }
        let action = actions[index]
        if guide {
            guard case .show = action else { throw PilotError("指引只能圈出控件。") }
        }
        executing = true
        return action
    }

    func succeeded() {
        guard executing else { return }
        index += 1
        executing = false
    }
}
