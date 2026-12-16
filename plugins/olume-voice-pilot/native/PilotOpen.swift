import FreefallCore
// Freefall v0.2.0，MIT。移植 instant.py 的 open 和 AX.swift 的 Apps.find。
// 仅用户本机说出的独立口令可切换应用。云端、指引、固定目标和示例均不能改变目标。
import AppKit

enum PilotOpen {
    static func name(_ text: String) -> String? {
        let line = PilotParser.clean(text)
        guard let verb = ["切换到", "切到", "打开", "open "].first(where: { line.lowercased().hasPrefix($0) }),
              !["打开查找", "切换到下一个标签页", "切换到上一个标签页"].contains(line) else { return nil }
        let name = line.dropFirst(verb.count).trimmingCharacters(in: .whitespaces)
        guard (1...60).contains(name.count), name.split(separator: " ").count <= 4,
              name.range(of: #"^[\w .'&+-]+$"#, options: .regularExpression) != nil,
              name.range(of: #"(?i)然后|接着|最后|并且|\b(and|then|in|into|on|onto|to|with|for|from|at|about|after|before|until|so|that|which|if)\b"#,
                         options: .regularExpression) == nil,
              AxisRules.allowsApp([name]) else { return nil }
        return name
    }

    // 只允许系统自带应用的固定名称，打开前复核路径和标识。
    static func systemApp(_ name: String) -> URL? {
        let names = ["备忘录": "Notes", "文本编辑": "TextEdit", "计算器": "Calculator",
                     "日历": "Calendar", "地图": "Maps", "提醒事项": "Reminders", "浏览器": "Safari"]
        let query = names[name] ?? name
        guard let canonical = names.values.first(where: { $0.caseInsensitiveCompare(query) == .orderedSame }),
              case let .app(path) = OpenTarget.resolve(canonical, home: "", isFolder: { _ in false }, list: { dir in
                  guard dir == "/System/Applications" || dir == "/Applications" else { return [] }
                  return (try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? []
              }) else { return nil }
        let url = URL(fileURLWithPath: path, isDirectory: true)
        guard url.resolvingSymlinksInPath().path == path,
              Bundle(url: url)?.bundleIdentifier?.lowercased() == "com.apple." + canonical.lowercased()
              || (canonical == "Calendar" && Bundle(url: url)?.bundleIdentifier == "com.apple.iCal") else { return nil }
        return url
    }

    @MainActor static func open(_ name: String) async throws -> NSRunningApplication {
        let matches = NSWorkspace.shared.runningApplications.filter { app in
            [app.localizedName, app.executableURL?.lastPathComponent, app.bundleIdentifier]
                .contains { $0?.caseInsensitiveCompare(name) == .orderedSame } && AxisController.allows(app)
        }
        if matches.count == 1, let app = matches.first { return app }
        guard matches.isEmpty, let url = systemApp(name) else {
            throw PilotError("没有找到唯一可用的应用，请先手动打开，或从菜单选择。")
        }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.promptsUserIfNeeded = false
        try Task.checkCancellation()
        return try await NSWorkspace.shared.openApplication(at: url, configuration: config)
    }
}
