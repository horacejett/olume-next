import FreefallCore
import Foundation

@main struct Commands {
    static func main() throws {
        let examples: [(String, Bool, [PilotAction])] = [
            ("指出搜索按钮", true, [.show("搜索")]), ("设置在哪儿？", true, [.show("设置")]),
            ("指给我看，搜索按钮", true, [.show("搜索")]),
            ("只给我看搜索按钮。", true, [.show("搜索")]),
            ("请帮我往下翻一页，最后放大一点", false, [.scroll(1), .key("zoomIn")]),
            ("请帮我找到搜索框", true, [.show("搜索框")]),
            ("先点击搜索框，然后输入上海。", false, [.press("搜索框"), .type("上海。")]),
            ("搜索上海。", false, [.press("搜索框"), .type("上海")]),
            ("搜索按钮在哪", false, [.show("搜索")]),
            ("搜索框在哪里？", false, [.show("搜索框")]),
            ("搜索框输入上海在哪里", false, [.press("搜索框"), .type("上海在哪里")]),
            ("搜索一下北京", false, [.press("搜索框"), .type("北京")]),
            ("点击搜索框输入上海", false, [.press("搜索框"), .type("上海")]),
            ("请帮我在搜索栏里输入北京", false, [.press("搜索框"), .type("北京")]),
            ("请你帮我在搜索框里输入杭州", false, [.press("搜索框"), .type("杭州")]),
            ("搜索框输入「你好，然后点击发送」", false, [.press("搜索框"), .type("你好，然后点击发送")]),
            ("先点击搜索 ，然后输入上海", false, [.press("搜索"), .type("上海")]),
            ("请把设置圈出来", true, [.show("设置")]), ("点击搜索", true, [.show("搜索")]),
            ("请帮我点一下「搜索」按钮", false, [.press("搜索")]),
            ("先点击搜索，然后输入『上海』", false, [.press("搜索"), .type("上海")]),
            ("输入「你好，然后发给他。」", false, [.type("你好，然后发给他。")]),
            ("输入「  test  」", false, [.type("  test  ")]),
            ("输入你好，世界！", false, [.type("你好，世界！")]),
            ("先输入「你好，然后点击」，然后放大", false, [.type("你好，然后点击"), .key("zoomIn")]),
            ("输入「你好！」。", false, [.type("你好！")]),
            ("哔哔代驾，向下滚动，接着向上滚动", false, [.scroll(1), .scroll(-1)]),
            ("切换到下一个标签页；上一个标签页", false, [.key("nextTab"), .key("previousTab")]),
            ("放大，接着缩小，然后查找", false, [.key("zoomIn"), .key("zoomOut"), .key("find")]),
            ("Please click Search then type Hello", false, [.press("Search"), .type("Hello")])
        ]
        for (text, guide, expected) in examples {
            let actual = try PilotParser.parse(text, guide: guide)
            precondition(actual == expected, text)
        }
        let invalid = ["搜索上海然后点击发送", "搜索框输入上海然后点击发送", "先点击搜索，然后输入上海最后放大", "", "先", "输入", "输入「」", "输入abc然后点击搜索", "点击；输入", "输入「你好",
                       "输入a\n点击搜索", "输入\u{202E}abc", "按下回车键并执行脚本；", "open Terminal",
                       "放大；放大；放大；放大；放大；放大", String(repeating: "字", count: 321)]
        for text in invalid { precondition((try? PilotParser.parse(text, guide: false)) == nil, text) }
        for text in ["输入 文本", "向下滚动", "放大", "指出搜索；输入文字"] {
            precondition((try? PilotParser.parse(text, guide: true)) == nil)
        }
        var stop = KillSwitch()
        precondition(!stop.onEscape(at: 1) && !stop.onEscape(at: 2.1) && stop.onEscape(at: 3.1))
        stop.reset()
        precondition(!stop.stopped && !stop.onEscape(at: 3.2))
        print("Commands OK")
    }
}
