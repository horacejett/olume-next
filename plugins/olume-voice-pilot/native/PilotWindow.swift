import AppKit

/// 面板接收键盘输入，但不替换用户要操作的前台应用。
@MainActor
final class PilotWindow: NSPanel, NSWindowDelegate, NSMenuDelegate, NSTextViewDelegate {
    enum Action { case listen, install, run, cloud, confirm, back, stop, select, hidden }
    var onAction: ((Action) -> Void)?

    private let picker = NSPopUpButton()
    private let heading = NSTextField(labelWithString: "中文指令")
    private let editor: NSTextView
    private let status = NSTextField(wrappingLabelWithString: "")
    private let listen = NSButton(title: "开始听写", target: nil, action: nil)
    private let install = NSButton(title: "安装普通话模型", target: nil, action: nil)
    private let run = NSButton(title: "执行指令", target: nil, action: nil)
    private let cloud = NSButton(title: "Gemini Live…", target: nil, action: nil)
    private let confirm = NSButton(title: "确认执行", target: nil, action: nil)
    private let back = NSButton(title: "取消操作", target: nil, action: nil)
    private let stop = NSButton(title: "停止", target: nil, action: nil)

    var target: NSRunningApplication? { picker.selectedItem?.representedObject as? NSRunningApplication }
    var isExposed: Bool { isVisible && occlusionState.contains(.visible) }
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    var text: String {
        get { editor.string }
        set {
            editor.string = newValue
            editor.scrollRangeToVisible(NSRange(location: 0, length: 0))
        }
    }

    init(guide: Bool, engine: String? = nil) {
        let scroll = NSTextView.scrollableTextView()
        editor = scroll.documentView as! NSTextView
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 436, height: 326),
            styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: false
        )
        title = guide ? "言出法随 · 指给我看" : "言出法随 · 帮我操作"
        isReleasedWhenClosed = false
        isRestorable = false
        hidesOnDeactivate = false
        // 沿用 Freefall OverlayPanel 的焦点策略，点击确认时不抢走目标应用的键盘焦点。
        becomesKeyOnlyIfNeeded = true
        isFloatingPanel = true
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        delegate = self

        let scope: String
        if engine == "preview" { scope = "仅预演。查看所选窗口并列出步骤，不会操作。" }
        else if guide { scope = "在所选窗口显示指引，不点击或输入。" }
        else { scope = "自动执行日常操作。敏感操作会先请你确认。" }
        let note = NSTextField(wrappingLabelWithString: scope + " 默认在本机识别普通话。")
        note.textColor = .secondaryLabelColor
        picker.setAccessibilityLabel("目标应用")
        picker.autoenablesItems = false
        picker.addItem(withTitle: engine == nil || engine == "local" ? "跟随前台应用" : "选择要共享的应用")
        picker.menu?.delegate = self
        picker.target = self
        picker.action = #selector(didSelect)
        picker.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        editor.delegate = self
        editor.isRichText = false
        editor.importsGraphics = false
        editor.font = .systemFont(ofSize: 15)
        editor.textContainerInset = NSSize(width: 5, height: 7)
        editor.isAutomaticQuoteSubstitutionEnabled = false
        editor.isAutomaticDashSubstitutionEnabled = false
        editor.isAutomaticTextReplacementEnabled = false
        editor.isContinuousSpellCheckingEnabled = false
        editor.allowsUndo = false
        scroll.borderType = .bezelBorder
        scroll.autohidesScrollers = true

        let buttons = [stop, install, listen, run, back, cloud, confirm]
        for button in buttons {
            button.target = self
            button.action = #selector(didPress(_:))
        }
        let shortcut = NSTextField(labelWithString: "连按两次 Esc 停止")
        shortcut.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        shortcut.textColor = .secondaryLabelColor
        stop.toolTip = shortcut.stringValue
        let actions = NSStackView(views: [stop, install, NSView(), listen, run, back, cloud, confirm])
        heading.font = .systemFont(ofSize: 13, weight: .semibold)
        heading.lineBreakMode = .byTruncatingTail
        heading.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        shortcut.setContentCompressionResistancePriority(.required, for: .horizontal)
        let caption = NSStackView(views: [heading, NSView(), shortcut])
        let stack = NSStackView(views: [note, picker, caption, scroll, status, actions])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        guard let contentView else { return }
        contentView.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -20),
            stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 18),
            stack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -18),
            status.heightAnchor.constraint(greaterThanOrEqualToConstant: 38),
            scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 82)
        ])
        for view in stack.arrangedSubviews {
            view.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }
        center()
        if let area = screen?.visibleFrame {
            setFrameTopLeftPoint(NSPoint(x: max(area.minX, area.maxX - frame.width - 16), y: area.maxY - 20))
        }
    }

    func select(_ app: NSRunningApplication?) {
        picker.selectItem(at: 0)
        guard let app else { return }
        let item = NSMenuItem(title: app.localizedName ?? "当前应用", action: nil, keyEquivalent: "")
        item.representedObject = app
        picker.menu?.addItem(item)
        picker.select(item)
    }

    var visualTitle: String?

    func edit(offerInstallation: Bool = false) {
        heading.stringValue = visualTitle.map { $0 + " · 中文指令" } ?? "中文指令"
        listen.title = "开始收听"
        var actions = [stop, run]
        if #available(macOS 26, *) { actions.append(offerInstallation ? install : listen) }
        display(actions, editable: true, selectable: true)
    }

    func live(cloud online: Bool) {
        heading.stringValue = online ? "Gemini Live · 共享单个窗口与语音" : "正在收听 · 本机普通话"
        if let visualTitle { heading.stringValue = visualTitle + " · 正在收听" }
        listen.title = online ? "断开并暂停" : "暂停收听"
        display(online || visualTitle != nil ? [stop, listen] : [stop, cloud, listen], selectable: !online)
    }

    func review(_ summary: String, app: String) {
        heading.stringValue = "等待确认 · " + app
        heading.toolTip = heading.stringValue
        text = summary
        display([stop, back, confirm])
    }

    func busy() { display([stop]) }

    private func display(_ buttons: [NSButton], editable: Bool = false, selectable: Bool = false) {
        picker.isEnabled = selectable
        editor.isEditable = editable
        editor.setAccessibilityLabel(heading.stringValue)
        for button in [stop, install, listen, run, back, cloud, confirm] {
            button.isHidden = !buttons.contains(button)
        }
    }

    func requestCloudKey(for app: String) -> String? {
        let alert = NSAlert()
        alert.messageText = "在「" + app + "」中使用 Gemini Live？"
        alert.informativeText = "仅本次会话，麦克风声音和该应用当前窗口的画面将发送给 Google，可能计费。请先关闭敏感内容。切换窗口或暂停会断开。密钥只保存在内存里。"
        let field = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 26))
        field.placeholderString = "Gemini API Key"
        field.setAccessibilityLabel("Gemini API Key")
        alert.accessoryView = field
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "同意并连接")
        alert.window.initialFirstResponder = field
        defer { field.stringValue = "" }
        guard alert.runModal() == .alertSecondButtonReturn else { return nil }
        let key = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        return key.isEmpty ? nil : key
    }

    func tell(_ message: String) {
        status.stringValue = message
        NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
            .announcement: message, .priority: NSAccessibilityPriorityLevel.medium.rawValue
        ])
    }

    // 用户点开时刷新列表，执行前另行核对目标唯一性。重建菜单时不能用同名应用替代旧进程。
    func menuNeedsUpdate(_ menu: NSMenu) {
        guard isExposed, picker.isEnabled else { return }
        let selected = target
        menu.removeAllItems()
        menu.addItem(withTitle: visualTitle == nil ? "跟随前台应用" : "选择要共享的应用", action: nil, keyEquivalent: "")
        let apps = NSWorkspace.shared.runningApplications.filter(AxisController.allows)
        for app in apps.sorted(by: { ($0.localizedName ?? "") < ($1.localizedName ?? "") }) {
            guard let name = app.localizedName, !name.isEmpty else { continue }
            let item = menu.addItem(withTitle: "\(name)  (\(app.processIdentifier))", action: nil, keyEquivalent: "")
            item.representedObject = app
            item.toolTip = app.bundleIdentifier
            if let selected, !selected.isTerminated, selected.isEqual(app) { picker.select(item) }
        }
    }

    @objc private func didSelect() { onAction?(.select) }

    @objc private func didPress(_ sender: NSButton) {
        // 连点执行或上一步时，第二击不得落到新出现的确认按钮上。
        guard !sender.isHidden else { return }
        if sender == confirm || sender == install, let event = NSApp.currentEvent {
            if event.type == .leftMouseUp && event.clickCount > 1 { return }
            if event.type == .keyDown && event.isARepeat { return }
        }
        switch sender {
        case listen: onAction?(.listen)
        case install: onAction?(.install)
        case run: onAction?(.run)
        case cloud: onAction?(.cloud)
        case confirm: onAction?(.confirm)
        case back: onAction?(.back)
        case stop: onAction?(.stop)
        default: break
        }
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command else {
            return super.performKeyEquivalent(with: event)
        }
        if event.charactersIgnoringModifiers == "w" {
            onAction?(.stop)
            return true
        }
        guard firstResponder === editor else { return super.performKeyEquivalent(with: event) }
        switch event.charactersIgnoringModifiers {
        case "a": editor.selectAll(nil)
        case "c": editor.copy(nil)
        case "v" where editor.isEditable: editor.pasteAsPlainText(nil)
        case "x" where editor.isEditable: editor.cut(nil)
        default: return super.performKeyEquivalent(with: event)
        }
        return true
    }

    func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        switch selector {
        case #selector(insertTab(_:)): selectNextKeyView(nil)
        case #selector(insertBacktab(_:)): selectPreviousKeyView(nil)
        default: return false
        }
        return true
    }

    func windowWillClose(_ notification: Notification) { onAction?(.stop) }
    func windowDidChangeOcclusionState(_ notification: Notification) {
        if !isExposed { onAction?(.hidden) }
    }
}
