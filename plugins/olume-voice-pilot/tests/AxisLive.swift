// 真实 macOS 辅助功能自测。只操作当次启动的合成 AppKit 子进程，测试代码不打入发行包。
import AppKit
import ApplicationServices

@MainActor private final class Fixture: NSObject {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 320),
                          styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    let search = NSSearchField(frame: NSRect(x: 24, y: 231, width: 305, height: 26))
    let scroll = NSScrollView(frame: NSRect(x: 24, y: 26, width: 412, height: 190))
    var events = Set<String>()

    func display() {
        NSApp.setActivationPolicy(.regular)
        let bar = NSMenu()
        for (heading, labels) in [("验证窗口", [String]()), ("编辑", ["查找…"]), ("显示", ["放大", "缩小"]),
                                  ("窗口", ["显示下一个标签页", "显示上一个标签页"])] {
            let menu = NSMenu(title: heading)
            menu.autoenablesItems = false
            bar.addItem(withTitle: heading, action: nil, keyEquivalent: "").submenu = menu
            for label in labels {
                menu.addItem(withTitle: label, action: #selector(menuInvoked(_:)), keyEquivalent: "").target = self
            }
        }
        NSApp.mainMenu = bar
        let banner = NSTextField(labelWithString: "本地兼容性测试，窗口将自动关闭。")
        banner.frame = NSRect(x: 26, y: 275, width: 410, height: 20)
        search.placeholderString = "搜索"
        let button = NSButton(title: "帮助", target: self, action: #selector(buttonInvoked))
        button.frame = NSRect(x: 341, y: 228, width: 95, height: 32)
        // 只记录本地哨兵，不发送、不删除，也没有联网逻辑。
        let risky = NSButton(title: "提交", target: self, action: #selector(markApproved))
        risky.frame = NSRect(x: 335, y: 270, width: 95, height: 32)
        banner.frame.size.width = 294
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = false
        scroll.scrollerStyle = .legacy
        let page = NSView(frame: NSRect(x: 0, y: 0, width: 370, height: 1200))
        for index in 0..<40 {
            let label = NSTextField(labelWithString: "仅供自测的第 \(index + 1) 行")
            label.frame = NSRect(x: 12, y: 1170 - index * 30, width: 340, height: 22)
            page.addSubview(label)
        }
        scroll.documentView = page
        scroll.contentView.scroll(to: NSPoint(x: 0, y: 1010))
        scroll.reflectScrolledClipView(scroll.contentView)
        window.title = "言出法随 · 隔离验收"
        window.isRestorable = false
        for view in [banner, button, risky, search, scroll] { window.contentView?.addSubview(view) }
        window.center()
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(search)
        NSApp.activate()
        Task { @MainActor in
            let deadline = ContinuousClock.now + .seconds(20)
            while ContinuousClock.now < deadline, getppid() != 1, window.isVisible {
                if search.stringValue == "验收成功" { record("typed") }
                if scroll.contentView.bounds.origin.y < 1000 { record("scrollDown") }
                if events.contains("scrollDown"), scroll.contentView.bounds.origin.y >= 1000 { record("scrollUp") }
                try? await Task.sleep(for: .milliseconds(40))
            }
            exit(0)
        }
    }

    private func record(_ name: String) {
        guard events.insert(name).inserted else { return }
        FileHandle.standardOutput.write(Data((name + "\n").utf8))
    }
    @objc func markApproved() {
        record(events.contains("已确认") ? "重复确认" : "已确认")
    }
    @objc func buttonInvoked() { record("button") }
    @objc func menuInvoked(_ item: NSMenuItem) { record(item.title) }
}

#if !PILOT_TEST
@main
#endif
struct AxisLive {
    @MainActor static func main() {
        let app = NSApplication.shared
        if CommandLine.arguments.dropFirst().first == "--fixture" {
            let fixture = Fixture()
            fixture.display()
            withExtendedLifetime(fixture) { app.run() }
            return
        }
        guard AXIsProcessTrusted() else { print("SKIP 未获辅助功能权限，未请求权限。"); return }
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do { try await run(); exit(0) }
            catch { print("FAIL", error.localizedDescription); exit(1) }
        }
        app.run()
    }

    // 无参数时自建一次性验证窗口。仅允许 --example /绝对路径/城市手册.app 指定练习程序。
    @MainActor static func run(useExample: (@MainActor (Process, NSRunningApplication) async throws -> Void)? = nil) async throws {
        let fm = FileManager.default
        let test = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
        let nonce = UUID().uuidString
        let home = test.deletingLastPathComponent().appendingPathComponent("trial-" + nonce)
        try fm.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: home) }
        let bundleID: String
        let binary: URL
        let example = CommandLine.arguments.count > 1
        guard example || useExample == nil else { throw PilotError("语音回放只允许使用指定的练习程序。") }
        if example {
            bundleID = "app.olume.voicepilot.example"
            guard CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--example",
                  CommandLine.arguments[2].hasPrefix("/") else { throw PilotError("请指定 --example 和示例程序的绝对路径。") }
            let url = URL(fileURLWithPath: CommandLine.arguments[2]).resolvingSymlinksInPath()
            guard url.pathExtension == "app", let bundle = Bundle(url: url),
                  bundle.bundleIdentifier == bundleID, let executable = bundle.executableURL?.resolvingSymlinksInPath(),
                  executable.deletingLastPathComponent().path == url.appendingPathComponent("Contents/MacOS").path,
                  NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).isEmpty else {
                throw PilotError("仅可启动尚未运行的官方练习程序。")
            }
            binary = executable
        } else {
            bundleID = "org.olume.axislive." + nonce
            let name = "AxisLive-" + nonce
            let contents = home.appendingPathComponent(name + ".app/Contents")
            binary = contents.appendingPathComponent("MacOS/AxisFixture")
            try fm.createDirectory(at: binary.deletingLastPathComponent(), withIntermediateDirectories: true)
            let plist = ["CFBundleIdentifier": bundleID, "CFBundleExecutable": "AxisFixture",
                         "CFBundleName": name, "CFBundleVersion": "1", "CFBundlePackageType": "APPL"]
            let data = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
            try data.write(to: contents.appendingPathComponent("Info.plist"))
            try fm.copyItem(at: test, to: binary)
        }
        let child = Process()
        child.executableURL = binary
        child.arguments = example ? [] : ["--fixture"]
        child.environment = ["HOME": home.path, "CFFIXED_USER_HOME": home.path, "TMPDIR": home.path, "PATH": "/usr/bin:/bin"]
        let events = Pipe()
        child.standardOutput = example ? FileHandle.nullDevice : events
        try child.run()
        defer { if child.isRunning { child.terminate() }; child.waitUntilExit() }
        var requestedActivation = false
        for attempt in 0..<50 {
            try await Task.sleep(for: .milliseconds(100))
            if let target = NSRunningApplication(processIdentifier: child.processIdentifier),
               target.isFinishedLaunching, target.bundleIdentifier == bundleID, child.isRunning,
               target.executableURL?.resolvingSymlinksInPath() == binary.resolvingSymlinksInPath() {
                if target.isActive { break }
                if attempt >= 5, !requestedActivation {
                    requestedActivation = true
                    _ = target.activate(options: [.activateAllWindows])
                }
            }
        }
        guard child.isRunning, let target = NSRunningApplication(processIdentifier: child.processIdentifier)
        else { throw PilotError("没有找到新建的进程。") }
        guard target.bundleIdentifier == bundleID,
              target.executableURL?.resolvingSymlinksInPath() == binary.resolvingSymlinksInPath()
        else { throw PilotError("测试目标的包或路径不匹配。") }
        guard target.isActive else { throw PilotError("测试程序未获得前台焦点。") }
        guard AxisController.allows(target) else { throw PilotError("测试程序不是唯一可用的应用。") }
        print("OK 本次新建的目标进程已核验")
        if let useExample {
            try await useExample(child, target)
            return
        }
        let axis = AxisController()
        defer { axis.clear() }
        try await Task.sleep(for: .milliseconds(250))
        let fixtureSteps = ["指出帮助按钮", "指出搜索", "点击帮助", "点击搜索", "输入「验收成功」",
                            "向下滚动", "向上滚动", "查找", "放大", "缩小", "下一个标签页", "上一个标签页"]
        let exampleSteps = ["指出搜索按钮", "向下滚动", "向上滚动", "放大", "缩小", "查找", "先点击搜索，然后输入『上海』"]
        let controls = try await axis.visibleControls(in: target)
        guard controls.contains(where: { $0.label == "搜索" }), controls.contains(where: { $0.label == "帮助" }) else {
            throw PilotError("可见控件摘要缺少搜索或帮助。")
        }
        print("OK 可见控件摘要包含搜索、帮助")
        var previous: ExampleState?
        for command in example ? exampleSteps : fixtureSteps {
            let guide = command.hasPrefix("指出")
            let actions = try PilotParser.parse(command, guide: guide)
            for action in actions {
                guard child.isRunning, target.isActive, target.processIdentifier == child.processIdentifier,
                      target.bundleIdentifier == bundleID, !target.isTerminated else { throw PilotError("目标窗口已变化。") }
                guard case .completed(let result) = try await axis.performLive(action, in: target, guide: guide) else {
                    throw PilotError("低风险步骤被错误拦截。")
                }
                try await Task.sleep(for: .milliseconds(command.contains("滚动") ? 400 : 160))
                print("OK", action.summary, result)
                if example {
                    guard child.isRunning, !target.isTerminated else { throw PilotError("练习程序已退出。") }
                    guard target.isActive else { throw PilotError("练习程序已失去前台焦点。") }
                    let state = try ExampleState(pid: child.processIdentifier)
                    try state.verify(action, after: previous)
                    previous = state
                }
            }
        }
        if example { print("AxisLive Example OK"); return }
        guard case .confirmation = try await axis.performLive(.press("提交"), in: target, guide: false)
        else { throw PilotError("模拟提交没有请求确认。") }
        axis.clear()
        guard (try? await axis.confirmLive(in: target)) == nil else { throw PilotError("取消后不应执行。") }
        guard case .confirmation = try await axis.performLive(.press("提交"), in: target, guide: false)
        else { throw PilotError("第二次模拟提交没有请求确认。") }
        _ = try await axis.confirmLive(in: target)
        guard (try? await axis.confirmLive(in: target)) == nil else { throw PilotError("不应重复执行。") }
        try await Task.sleep(for: .milliseconds(200))
        print("OK 本地模拟提交等待确认，取消、单次确认与重复确认拦截")
        child.terminate()
        child.waitUntilExit()
        let observed = String(decoding: events.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        let expected: Set<String> = ["button", "typed", "已确认", "scrollDown", "scrollUp", "查找…", "放大", "缩小", "显示下一个标签页", "显示上一个标签页"]
        let delivered = Set(observed.split(separator: "\n").map(String.init))
        print("合成目标收到", expected.intersection(delivered).sorted())
        guard delivered == expected else { throw PilotError("仍有操作未通过目标侧核验。") }
        print("AxisLive OK")
    }
}

// 仅用于本次启动的《城市手册》。核对两条固定静态标签、字号变化和滚动条数字，不读取输入框内容。
struct ExampleState {
    private var shanghaiHeight: CGFloat = 0
    private var singleCity = false
    private var scrollPosition: Double?
    private var searchFocused = false

    init(pid: pid_t) throws {
        let app = AXUIElementCreateApplication(pid)
        func read(_ node: AXUIElement, _ key: String) throws -> CFTypeRef? {
            var owner: pid_t = 0
            guard AXUIElementGetPid(node, &owner) == .success, owner == pid,
                  AXUIElementSetMessagingTimeout(node, 0.25) == .success else { throw PilotError("练习程序已变化。") }
            var value: CFTypeRef?
            return AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success ? value : nil
        }
        guard let rawWindow = try read(app, kAXFocusedWindowAttribute),
              CFGetTypeID(rawWindow) == AXUIElementGetTypeID() else { throw PilotError("未找到练习窗口。") }
        var stack = [rawWindow as! AXUIElement]
        var seen = Set<AXUIElement>()
        while let node = stack.popLast() {
            guard seen.insert(node).inserted else { continue }
            let role = try read(node, kAXRoleAttribute) as? String
            switch role {
            case "AXStaticText":
                let label = try read(node, kAXValueAttribute) as? String
                if label == "1 座城市" { singleCity = true }
                if label == "上海", let raw = try read(node, kAXSizeAttribute),
                   CFGetTypeID(raw) == AXValueGetTypeID() {
                    var size = CGSize.zero
                    if AXValueGetValue(raw as! AXValue, .cgSize, &size) { shanghaiHeight = size.height }
                }
            case "AXScrollBar":
                if try read(node, kAXOrientationAttribute) as? String == "AXVerticalOrientation" {
                    scrollPosition = try read(node, kAXValueAttribute) as? Double
                }
            case "AXTextField":
                if try read(node, kAXSubroleAttribute) as? String == "AXSearchField" {
                    searchFocused = try read(node, kAXFocusedAttribute) as? Bool == true
                }
            default:
                stack += try read(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
            }
        }
        print("城市标题高度", shanghaiHeight, "单条结果", singleCity, "纵向滚动位置", scrollPosition ?? -1, "搜索聚焦", searchFocused)
    }

    func verify(_ action: PilotAction, after previous: ExampleState?) throws {
        let passed: Bool
        switch action {
        case .show: passed = !singleCity && shanghaiHeight > 0
        case let .scroll(direction):
            guard let old = previous?.scrollPosition, let current = scrollPosition else { throw PilotError("没有可核对的纵向滚动值。") }
            passed = direction > 0 ? current > old : current < old
        case .key("zoomIn"): passed = shanghaiHeight > (previous?.shanghaiHeight ?? 0)
        case .key("zoomOut"): passed = shanghaiHeight > 0 && shanghaiHeight < (previous?.shanghaiHeight ?? 0)
        case .key("find"), .press("搜索"): passed = searchFocused
        case .type("上海"): passed = singleCity && shanghaiHeight > 0
        default: passed = false
        }
        guard passed else { throw PilotError("练习窗口未呈现预期变化。") }
    }
}
