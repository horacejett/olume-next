import AppKit

// 仅渲染未显示的自有控件。绝不启动会话、展开应用选择器、读取屏幕或请求权限。
@main struct WindowPreview {
    @MainActor static func main() throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let output = URL(fileURLWithPath: CommandLine.arguments[1])
        for state in ["guide", "assist", "install"] {
            let dark = state == "assist"
            let panel = PilotWindow(guide: !dark)
            panel.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            if dark {
                let popup = panel.contentView?.subviews.compactMap { $0 as? NSStackView }.first?
                    .arrangedSubviews.compactMap { $0 as? NSPopUpButton }.first
                popup?.addItem(withTitle: "示例文稿")
                popup?.selectItem(withTitle: "示例文稿")
                panel.review("输入以下内容（将替换选中文字）「上海」", step: 2, total: 2)
                panel.tell("将所选应用切到前台，检查当前窗口。确认后才会使用辅助功能。")
            } else if state == "install" {
                panel.edit(offerInstallation: true)
                panel.tell("系统需要联网下载普通话模型，文件可能较大。安装不会开启麦克风，也可以直接键入。")
            } else {
                panel.text = "指出搜索按钮"
                panel.edit()
                panel.tell("选择目标应用，再预览要执行的指令。")
            }
            guard let view = panel.contentView else { preconditionFailure() }
            view.wantsLayer = true
            panel.appearance?.performAsCurrentDrawingAppearance {
                view.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
            }
            view.layoutSubtreeIfNeeded()
            precondition(!panel.isVisible, "测试面板必须不可见")
            guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { preconditionFailure() }
            panel.appearance?.performAsCurrentDrawingAppearance {
                view.cacheDisplay(in: view.bounds, to: rep)
            }
            let filename = "native-" + state + ".png"
            try rep.representation(using: .png, properties: [:])?.write(to: output.appendingPathComponent(filename))
            precondition(!panel.isVisible)
        }
        print("WindowPreview OK")
    }
}
