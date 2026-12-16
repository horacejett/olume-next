import AppKit

private final class Pages: NSView {
    override var isFlipped: Bool { true }
}

@main @MainActor
private final class CityGuide: NSObject, NSApplicationDelegate, NSSearchFieldDelegate {
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 610, height: 600),
                                  styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
    private let search = NSSearchField()
    private let count = NSTextField(labelWithString: "")
    private let scroll = NSScrollView()
    private let pages = Pages()
    private var size: CGFloat = 15
    private var parentExit: DispatchSourceProcess?

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let guide = CityGuide()
        app.delegate = guide
        withExtendedLifetime(guide) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let parent = getppid()
        guard parent > 1 else { return NSApp.terminate(nil) }
        let source = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .main)
        source.setEventHandler { NSApp.terminate(nil) }
        source.setRegistrationHandler { if getppid() != parent { NSApp.terminate(nil) } }
        source.resume()
        parentExit = source

        installMenus()
        window.isRestorable = false
        window.isReleasedWhenClosed = false
        window.title = "城市手册"
        window.contentMinSize = NSSize(width: 450, height: 360)
        if let area = NSScreen.main?.visibleFrame {
            let width = min(610, max(450, area.width - 484))
            window.setContentSize(NSSize(width: width, height: min(630, max(360, area.height - 84))))
            window.setFrameOrigin(NSPoint(x: area.minX + 26, y: area.midY - window.frame.height / 2))
        }
        buildPage()
        render()
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(search)
        NSApp.activate()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func installMenus() {
        let bar = NSMenu()
        func section(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            bar.addItem(item)
            let menu = NSMenu(title: title)
            item.submenu = menu
            return menu
        }
        let app = section("城市手册")
        app.addItem(withTitle: "退出城市手册", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = section("编辑")
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        edit.addItem(.separator())
        edit.addItem(withTitle: "查找", action: #selector(find), keyEquivalent: "f").target = self
        let display = section("显示")
        display.addItem(withTitle: "放大", action: #selector(larger), keyEquivalent: "+").target = self
        display.addItem(withTitle: "缩小", action: #selector(smaller), keyEquivalent: "-").target = self
        display.addItem(withTitle: "实际大小", action: #selector(reset), keyEquivalent: "0").target = self
        let file = section("窗口")
        file.addItem(withTitle: "关闭", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = bar
    }

    private func buildPage() {
        guard let content = window.contentView else { return }
        let title = NSTextField(labelWithString: "城市漫步")
        title.font = .systemFont(ofSize: 25, weight: .bold)
        let sample = NSTextField(labelWithString: "示例文稿")
        sample.textColor = .secondaryLabelColor
        let help = NSButton(title: "帮助", target: self, action: #selector(showHelp))
        let heading = NSStackView(views: [title, sample, NSView(), help])
        heading.spacing = 12
        search.delegate = self
        search.placeholderString = "搜索"
        search.setAccessibilityLabel("搜索")
        search.toolTip = "按城市、地标或正文查找"
        search.controlSize = .large
        search.sendsSearchStringImmediately = true
        search.sendsWholeSearchString = false
        count.textColor = .secondaryLabelColor
        count.setContentHuggingPriority(.required, for: .horizontal)
        let tools = NSStackView(views: [search, count])
        tools.spacing = 16
        scroll.hasVerticalScroller = true
        scroll.scrollerStyle = .legacy
        scroll.autohidesScrollers = false
        scroll.drawsBackground = false
        scroll.documentView = pages
        scroll.setAccessibilityLabel("城市列表")
        let line = NSBox()
        line.boxType = .separator
        for view in [heading, tools, line, scroll] {
            view.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(view)
            let margin: CGFloat = view == scroll ? 0 : 28
            view.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: margin).isActive = true
            view.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -margin).isActive = true
        }
        pages.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            heading.topAnchor.constraint(equalTo: content.topAnchor, constant: 22),
            tools.topAnchor.constraint(equalTo: heading.bottomAnchor, constant: 16),
            line.topAnchor.constraint(equalTo: tools.bottomAnchor, constant: 18),
            scroll.topAnchor.constraint(equalTo: line.bottomAnchor),
            scroll.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            pages.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            pages.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
            pages.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor)
        ])
    }

    private func render() {
        let results = City.matching(search.stringValue)
        count.stringValue = "\(results.count) 座城市"
        pages.subviews.forEach { $0.removeFromSuperview() }
        var top = pages.topAnchor
        for city in results {
            let name = NSTextField(labelWithString: city.name)
            name.font = .systemFont(ofSize: size + 4, weight: .semibold)
            let landmark = NSTextField(labelWithString: city.landmark)
            landmark.font = .systemFont(ofSize: size - 1)
            landmark.textColor = .secondaryLabelColor
            let heading = NSStackView(views: [name, landmark])
            heading.spacing = 12
            heading.alignment = .firstBaseline
            let walk = NSTextField(wrappingLabelWithString: city.walk)
            walk.font = .systemFont(ofSize: size)
            walk.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            let separator = NSBox()
            separator.boxType = .separator
            for view in [heading, walk, separator] {
                view.translatesAutoresizingMaskIntoConstraints = false
                pages.addSubview(view)
                view.leadingAnchor.constraint(equalTo: pages.leadingAnchor, constant: 28).isActive = true
            }
            NSLayoutConstraint.activate([
                heading.topAnchor.constraint(equalTo: top, constant: 18),
                walk.topAnchor.constraint(equalTo: heading.bottomAnchor, constant: 7),
                walk.trailingAnchor.constraint(equalTo: pages.trailingAnchor, constant: -20),
                separator.topAnchor.constraint(equalTo: walk.bottomAnchor, constant: 18),
                separator.trailingAnchor.constraint(equalTo: walk.trailingAnchor)
            ])
            top = separator.bottomAnchor
        }
        if results.isEmpty {
            let empty = NSTextField(labelWithString: "没有匹配的城市，换个关键词试试。")
            empty.textColor = .secondaryLabelColor
            empty.translatesAutoresizingMaskIntoConstraints = false
            pages.addSubview(empty)
            empty.topAnchor.constraint(equalTo: top, constant: 54).isActive = true
            empty.centerXAnchor.constraint(equalTo: pages.centerXAnchor).isActive = true
            top = empty.bottomAnchor
        }
        pages.bottomAnchor.constraint(equalTo: top, constant: 18).isActive = true
        window.contentView?.layoutSubtreeIfNeeded()
        pages.scroll(.zero)
    }

    func controlTextDidChange(_ notification: Notification) { render() }

    @objc private func find() {
        window.makeFirstResponder(search)
        search.selectText(nil)
    }

    @objc private func larger() { size = min(size + 2, 23); render() }
    @objc private func smaller() { size = max(size - 2, 13); render() }
    @objc private func reset() { size = 15; render() }

    @objc private func showHelp() {
        let alert = NSAlert()
        alert.messageText = "城市手册 · 示例文稿"
        alert.informativeText = "在搜索框输入城市或地标，如「上海」或「西湖」。清空搜索框可浏览全部城市。在「显示」菜单中调整字号。关闭窗口后不会保留搜索内容。"
        alert.addButton(withTitle: "知道了")
        alert.beginSheetModal(for: window)
    }
}
