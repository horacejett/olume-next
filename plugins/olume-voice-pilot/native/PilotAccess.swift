import Foundation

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
