import AppKit

// 仅渲染未显示的自有控件。绝不启动会话、展开应用选择器、读取屏幕或请求权限。
@main struct WindowPreview {
    @MainActor static func main() throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let output = URL(fileURLWithPath: CommandLine.arguments[1])
        for state in ["guide", "assist", "install", "vision", "preview"] {
            let dark = state == "assist"
            let engine = ["vision", "preview"].contains(state) ? state : nil
            let panel = PilotWindow(guide: !dark && engine == nil, engine: engine)
            precondition(panel.styleMask.contains(.nonactivatingPanel) && panel.becomesKeyOnlyIfNeeded)
            precondition(panel.canBecomeKey && !panel.canBecomeMain, "须允许编辑指令，不能替换目标主窗口")
            panel.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            if let engine {
                panel.visualTitle = engine == "preview" ? "仅预演" : "OLUME 视觉"
                panel.text = "帮我找到有外滩的那座城市。"
                panel.live(cloud: false)
                panel.tell("正在根据画面规划，随时可以说“停止”。")
            } else if dark {
                let popup = panel.contentView?.subviews.compactMap { $0 as? NSStackView }.first?
                    .arrangedSubviews.compactMap { $0 as? NSPopUpButton }.first
                popup?.addItem(withTitle: "示例文稿")
                popup?.selectItem(withTitle: "示例文稿")
                panel.review("将用「上海」替换选中的 2 个字符，是否继续？", app: "城市手册")
                panel.tell("请核对目标窗口和操作。收听期间不会接受语音确认。")
            } else if state == "install" {
                panel.edit(offerInstallation: true)
                panel.tell("系统需要联网下载普通话模型，文件可能较大。安装不会开启麦克风，也可以直接键入。")
            } else {
                panel.text = "指出搜索按钮"
                panel.live(cloud: false)
                panel.tell("已圈出搜索按钮。请继续说，或说“停止”结束。")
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
