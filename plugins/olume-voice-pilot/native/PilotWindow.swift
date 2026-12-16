import AppKit

/// 面板接收键盘输入，但不替换用户要操作的前台应用。
@MainActor
final class PilotWindow: NSPanel, NSWindowDelegate, NSMenuDelegate, NSTextViewDelegate {
    enum Action { case listen, install, preview, showTarget, confirm, back, stop, done, activity, hidden }
    var onAction: ((Action) -> Void)?

    private let picker = NSPopUpButton()
    private let heading = NSTextField(labelWithString: "中文指令")
    private let editor: NSTextView
    private let status = NSTextField(wrappingLabelWithString: "")
    private let listen = NSButton(title: "开始听写", target: nil, action: nil)
    private let install = NSButton(title: "安装普通话模型", target: nil, action: nil)
    private let preview = NSButton(title: "预览", target: nil, action: nil)
    private let showTarget = NSButton(title: "显示应用", target: nil, action: nil)
    private let confirm = NSButton(title: "确认这一步", target: nil, action: nil)
    private let back = NSButton(title: "返回修改", target: nil, action: nil)
    private let stop = NSButton(title: "停止", target: nil, action: nil)
    private let done = NSButton(title: "结束", target: nil, action: nil)

    var target: NSRunningApplication? { picker.selectedItem?.representedObject as? NSRunningApplication }
    var isExposed: Bool { isVisible && occlusionState.contains(.visible) }
    override var canBecomeKey: Bool { true }

    var text: String {
        get { editor.string }
        set {
            editor.string = newValue
            editor.scrollRangeToVisible(NSRange(location: 0, length: 0))
        }
    }

    init(guide: Bool) {
        let scroll = NSTextView.scrollableTextView()
        editor = scroll.documentView as! NSTextView
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 414, height: 348),
            styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: false
        )
        title = guide ? "言出法随 · 指给我看" : "言出法随 · 帮我操作"
        isReleasedWhenClosed = false
        isRestorable = false
        hidesOnDeactivate = false
        isFloatingPanel = true
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        delegate = self

        let scope = guide
            ? "确认后，只读取所选应用的控件并圈出位置。不会点击或输入。"
            : "确认后，读取所选应用的控件并执行这一步。请将它切到前台。"
        let note = NSTextField(wrappingLabelWithString: scope + " 听写仅在本机进行。")
        note.textColor = .secondaryLabelColor
        picker.setAccessibilityLabel("目标应用")
        picker.autoenablesItems = false
        picker.addItem(withTitle: "选择正在运行的应用")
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

        let buttons = [stop, done, install, listen, preview, back, showTarget, confirm]
        for button in buttons {
            button.target = self
            button.action = #selector(didPress(_:))
        }
        let shortcut = NSTextField(labelWithString: "在面板内连按两次 Esc 停止")
        shortcut.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        shortcut.textColor = .secondaryLabelColor
        stop.toolTip = shortcut.stringValue
        let actions = NSStackView(views: [stop, done, install, NSView(), listen, preview, back, showTarget, confirm])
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

    func edit(completed: Bool = false, offerInstallation: Bool = false) {
        heading.stringValue = "中文指令"
        listen.title = completed ? "继续听写" : "开始听写"
        var actions = [completed ? done : stop, preview]
        if #available(macOS 26, *) { actions.append(offerInstallation ? install : listen) }
        display(actions, editable: true)
    }

    func dictating(requesting: Bool) {
        heading.stringValue = "普通话听写"
        listen.title = requesting ? "取消听写" : "结束听写"
        display([stop, listen])
    }

    func review(_ summary: String, step: Int, total: Int) {
        heading.stringValue = "第 \(step)/\(total) 步 · \(target?.localizedName ?? picker.title)"
        heading.toolTip = heading.stringValue
        text = summary
        back.title = step == 1 ? "返回修改" : "放弃后续"
        display([stop, back, showTarget, confirm])
    }

    func busy() { display([stop]) }

    private func display(_ buttons: [NSButton], editable: Bool = false) {
        picker.isEnabled = editable
        editor.isEditable = editable
        editor.setAccessibilityLabel(heading.stringValue)
        for button in [stop, done, install, listen, preview, back, showTarget, confirm] {
            button.isHidden = !buttons.contains(button)
        }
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
        menu.addItem(withTitle: "选择正在运行的应用", action: nil, keyEquivalent: "")
        let apps = NSWorkspace.shared.runningApplications.filter(AxisController.allows)
        for app in apps.sorted(by: { ($0.localizedName ?? "") < ($1.localizedName ?? "") }) {
            guard let name = app.localizedName, !name.isEmpty else { continue }
            let item = menu.addItem(withTitle: "\(name)  (\(app.processIdentifier))", action: nil, keyEquivalent: "")
            item.representedObject = app
            item.toolTip = app.bundleIdentifier
            if let selected, !selected.isTerminated, selected.isEqual(app) { picker.select(item) }
        }
    }

    @objc private func didSelect() { onAction?(.activity) }

    @objc private func didPress(_ sender: NSButton) {
        // 连点预览或上一步时，第二击不得落到新出现的确认按钮上。
        guard !sender.isHidden else { return }
        if sender == confirm || sender == install, let event = NSApp.currentEvent {
            if event.type == .leftMouseUp && event.clickCount > 1 { return }
            if event.type == .keyDown && event.isARepeat { return }
        }
        switch sender {
        case listen: onAction?(.listen)
        case install: onAction?(.install)
        case preview: onAction?(.preview)
        case showTarget: onAction?(.showTarget)
        case confirm: onAction?(.confirm)
        case back: onAction?(.back)
        case stop: onAction?(.stop)
        case done: onAction?(.done)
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

    func textDidChange(_ notification: Notification) { onAction?(.activity) }
    func windowWillClose(_ notification: Notification) { onAction?(.stop) }
    func windowDidChangeOcclusionState(_ notification: Notification) {
        if !isExposed { onAction?(.hidden) }
    }
}
