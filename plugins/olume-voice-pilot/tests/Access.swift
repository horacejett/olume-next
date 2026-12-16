import Foundation

@MainActor final class SyntheticIdentity: PilotPresence {
    let result: Bool
    private(set) var invalidated = false
    var pause = false
    private(set) var response: CheckedContinuation<Void, Never>?
    init(result: Bool) { self.result = result }
    func confirm() async -> Bool {
        if pause { await withCheckedContinuation { response = $0 } }
        return result
    }
    func invalidate() { invalidated = true }
}

@main struct AccessTests {
    @MainActor static func main() async throws {
        if CommandLine.arguments.count > 1 {
            guard let owned = PilotInstance(name: CommandLine.arguments[1]) else { exit(75) }
            withExtendedLifetime(owned) { print("独立会话已释放，可重新取得。") }
            return
        }
        let lockName = "app.olume.voicepilot.test." + UUID().uuidString
        func trySecond() throws -> Int32 {
            let another = Process()
            another.executableURL = Bundle.main.executableURL
            another.arguments = [lockName]
            try another.run()
            another.waitUntilExit()
            return another.terminationStatus
        }
        do {
            guard let lock = PilotInstance(name: lockName) else { preconditionFailure() }
            let busy = try withExtendedLifetime(lock) { try trySecond() }
            precondition(busy == 75)
        }
        let released = try trySecond()
        precondition(released == 0)
        let access = PilotAccess<Int>()
        let denied = SyntheticIdentity(result: false)
        let first = await access.authorize(1, using: denied)
        precondition(!first && !access.permits(1) && denied.invalidated)
        let accepted = await access.authorize(1, using: SyntheticIdentity(result: true))
        precondition(accepted && access.permits(1) && !access.permits(2))
        let next = await access.authorize(2, using: SyntheticIdentity(result: false))
        precondition(!next && !access.permits(1) && !access.permits(2))
        let suspended = SyntheticIdentity(result: true)
        suspended.pause = true
        let pending = Task { await access.authorize(3, using: suspended) }
        while suspended.response == nil { await Task.yield() }
        access.stop()
        precondition(suspended.invalidated)
        suspended.response?.resume()
        let late = await pending.value
        precondition(!late && !access.permits(3))
        print("Access OK")
    }
}
