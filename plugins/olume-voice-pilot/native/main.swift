import AppKit

// 只收一条启动请求。用户输入和选中的应用留在本机，不写日志，也不放到参数列表。
private func readRequest() -> PilotRequest? {
    guard let line = readLine(), line.utf8.count <= 4096,
          let request = try? JSONDecoder().decode(PilotRequest.self, from: Data(line.utf8)),
          ["guide", "assist"].contains(request.mode) else { return nil }
    switch request.source {
    case "voice" where request.text.isEmpty: return request
    case "text" where !request.text.isEmpty && request.text.utf16.count <= 320: return request
    default: return nil
    }
}

@main struct VoicePilot {
    @MainActor static func main() {
        guard let request = readRequest() else { exit(64) }
        guard let instance = PilotInstance() else {
            FileHandle.standardOutput.write(Data("{\"phase\":\"busy\"}\n".utf8))
            exit(75)
        }
        let app = NSApplication.shared
        // 启动期间 AppKit 会排队激活新进程。先禁止接管前台，等启动事件过去再显示浮动面板。
        app.setActivationPolicy(.prohibited)
        let session = PilotSession(request: request) { phase, _ in
            guard let line = try? JSONEncoder().encode(["phase": phase]) else { exit(70) }
            FileHandle.standardOutput.write(line + Data([10]))
            if ["completed", "error", "cancelled"].contains(phase) {
                DispatchQueue.main.async { app.terminate(nil) }
            }
        }

        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(150)) {
            app.setActivationPolicy(.accessory)
            session.start()
        }
        // 停用、更新和 worker 退出都会关闭管道，即使主线程卡住也要终止。
        DispatchQueue.global(qos: .userInitiated).async {
            _ = readLine()
            DispatchQueue.main.async { session.cancel() }
            usleep(500_000)
            exit(0)
        }
        let notifications = NSWorkspace.shared.notificationCenter
        let observers = [NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification,
                         NSWorkspace.screensDidSleepNotification].map { name in
            notifications.addObserver(forName: name, object: nil, queue: .main) { _ in
                DispatchQueue.main.async { session.cancel() }
            }
        }
        withExtendedLifetime((session, instance)) { app.run() }
        observers.forEach(notifications.removeObserver)
    }
}
