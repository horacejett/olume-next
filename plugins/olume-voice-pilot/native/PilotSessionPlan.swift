/// 本机与实时模型共用同一个串行计划。每步取出时重核进程，风险确认由 AX 另行绑定。
final class PilotSessionPlan<Target: Equatable> {
    let target: Target
    let guide: Bool
    private let actions: [PilotAction]
    private(set) var index = 0
    private(set) var executing = false

    var total: Int { actions.count }
    var done: Bool { index == total }
    var summary: String? { done ? nil : actions[index].summary }

    init(actions: [PilotAction], guide: Bool, target: Target) throws {
        guard !actions.isEmpty, actions.count <= 12 else { throw PilotError("请用较短的指令。") }
        self.actions = actions
        self.guide = guide
        self.target = target
    }

    convenience init(text: String, guide: Bool, target: Target, validate: (PilotAction) throws -> Void = { _ in }) throws {
        try self.init(actions: PilotParser.parse(text, guide: guide), guide: guide, target: target)
        try actions.forEach(validate)
    }

    func next(frontmost: Target?) throws -> PilotAction {
        guard !executing, !done else { throw PilotError("这一步已开始执行。") }
        guard frontmost == target else {
            throw PilotError("请先将所选应用切到前台，再发出指令。")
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
