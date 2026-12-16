import AppKit

// 对应 Freefall live/agent.py 的工具调度。识别和工具并行，写操作串行。
// 只保留未完成的短计划，确认票据始终在 AX 执行器内，网页和模型拿不到。
@MainActor final class LiveDispatcher {
    typealias Plan = PilotSessionPlan<NSRunningApplication>
    private struct Job {
        let plan: Plan
        let call: String?
        let window: LiveScreen.Window
    }
    enum Event {
        case working(String)
        case confirm(String, NSRunningApplication)
        case reply(String, Bool)
        case idle(String)
    }

    private let axis = AxisController()
    private var queue = [Job]()
    private var work: Task<Void, Never>?
    private var generation = 0
    private(set) var confirming = false
    var event: ((Event) -> Void)?
    var permits: ((NSRunningApplication) -> Bool)?
    var busy: Bool { !queue.isEmpty }

    func enqueue(_ plan: Plan, call: String? = nil) throws {
        guard !confirming, queue.count < 5 else { throw PilotError("请等当前操作完成再说。") }
        guard let window = LiveScreen.Window.front(plan.target) else {
            throw PilotError("请切到目标应用的普通窗口。")
        }
        queue.append(Job(plan: plan, call: call, window: window))
        if work == nil { advance() }
    }

    func clear() {
        generation += 1
        work?.cancel()
        work = nil
        confirming = false
        axis.clear()
        let abandoned = queue
        queue.removeAll()
        for job in abandoned {
            if let id = job.call { event?(.reply(id, false)) }
        }
    }

    func approve() {
        guard confirming, work == nil else { return }
        confirming = false
        advance(approved: true)
    }

    private func advance(approved: Bool = false) {
        guard let job = queue.first else { return }
        let plan = job.plan
        let ticket = generation
        work = Task { [weak self] in
            guard let self, ticket == generation else { return }
            do {
                guard permits?(plan.target) == true, LiveScreen.Window.front(plan.target) == job.window else {
                    throw PilotError("窗口已变化，已取消后续操作。")
                }
                event?(.working(plan.summary ?? "正在执行…"))
                let message: String
                if approved {
                    message = try await axis.confirmLive(in: plan.target)
                } else {
                    let action = try plan.next(frontmost: NSWorkspace.shared.frontmostApplication)
                    switch try await axis.performLive(action, in: plan.target, guide: plan.guide) {
                    case .confirmation(let reason):
                        guard ticket == generation else { return }
                        work = nil
                        confirming = true
                        // 后续语音可能以为这一步已经完成，不能留到确认后再补执行。
                        let abandoned = queue.dropFirst()
                        queue = [job]
                        for pending in abandoned {
                            if let id = pending.call { event?(.reply(id, false)) }
                        }
                        guard ticket == generation else { return }
                        event?(.confirm(reason, plan.target))
                        return
                    case .completed(let result):
                        message = result
                        if case .show = action, plan.index + 1 < plan.total {
                            try await Task.sleep(for: .seconds(1))
                        }
                    }
                }
                guard ticket == generation else { return }
                plan.succeeded()
                work = nil
                if plan.done {
                    queue.removeFirst()
                    if let id = job.call { event?(.reply(id, true)) }
                }
                guard ticket == generation else { return }
                if queue.isEmpty { event?(.idle(message)) } else { advance() }
            } catch {
                guard ticket == generation else { return }
                clear()
                event?(.idle(error.localizedDescription))
            }
        }
    }
}
