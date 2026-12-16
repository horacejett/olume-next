import Foundation
import LocalAuthentication

// 系统管理验证界面。插件只拿到成功或失败，不接触密码和生物识别数据。
@MainActor protocol PilotPresence {
    func confirm() async -> Bool
    func invalidate()
}

@MainActor final class MacPresence: PilotPresence {
    private let context = LAContext()

    func confirm() async -> Bool {
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return false }
        let reason = "允许「言出法随」在所选应用中按你逐步确认的指令操作"
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) == true
    }

    func invalidate() { context.invalidate() }
}

@MainActor final class PilotAccess<Target: Equatable> {
    private var approved: Target?
    private var pending: PilotPresence?
    private var stopped = false

    func permits(_ target: Target) -> Bool { !stopped && target == approved }

    func authorize(_ target: Target, using presence: PilotPresence) async -> Bool {
        guard !stopped, pending == nil, !Task.isCancelled else { return false }
        approved = nil
        pending = presence
        defer {
            pending?.invalidate()
            pending = nil
        }
        let allowed = await presence.confirm()
        guard allowed, !stopped, !Task.isCancelled else { return false }
        approved = target
        return true
    }

    func stop() {
        stopped = true
        approved = nil
        pending?.invalidate()
        pending = nil
    }
}

// 用登录会话内唯一的系统端口防止不同插件实例同时启动助手。没有消息源或外部控制接口。
final class PilotInstance {
    private let token: CFMessagePort
    init?(name: String = "app.olume.voicepilot.session") {
        guard let port = CFMessagePortCreateLocal(nil, name as CFString, { _, _, _, _ in nil }, nil, nil) else {
            return nil
        }
        token = port
    }
    deinit { CFMessagePortInvalidate(token) }
}
