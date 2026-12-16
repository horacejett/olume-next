import Foundation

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
        print("Access OK")
    }
}
