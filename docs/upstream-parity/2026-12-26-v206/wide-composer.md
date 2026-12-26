# 聊天输入框宽前缀

从 `a3ac7e5e79` 复用上游 v0.1.206 `ac1bb38cef`（Apache-2.0，Copyright 2026 XD Inc.）。#24465 `46cef4ad33` 依赖 #24459 `2a3f5679d3` 的列表项边距、逻辑方向和正文装饰，以及 `ce9855f45b` 的独立引用段和组词作用域。本次沿本机 `ChatInput` 的 Tiptap 入口同步列表、CJK 装饰器和标点扫描函数、引用换段、列表 Tab 和现有 `handleComposerTextPaste` 接线。保留文件、路径、长文本及自有胶囊处理顺序、字号、字库和颜色。仅迁移编辑区的书写方向规则，未改消息气泡或其他编辑器。

## 从失败到验证

- 旧组件在 360 × 480 测量窗口中粘贴一个引用标记、110 个空格和一句正文，横向溢出 159 px，正文碎成 16 行。中文输入法开始组词时上一行引用移位。上游装饰器原测 49 项中 10 项失败，独立引用换段用例预期两段却只有一段。
- 只换缩进样式仍会在阿拉伯语正文中溢出 133 px，按上游将聊天输入段设为自动方向。双向文本多行粘贴另在两种主题下都缺 `composer-list-line-indent`。旧路径遇到 HTML 和纯文本同时存在会直接插入裸换行，现已把实际剪贴板切片传给仓内原有列表粘贴函数，保留真实文本和换行。
- 旧结构列表测试从列表容器取额外顿号宽度，移植后在列表项上应用。保留容器的宽度变量和顿号额外宽度断言，增加容器零内边距、列表项起始边距检查。
- 七类关键行为由真实编辑器及离线宿主验证，覆盖 5 组超宽粘贴、逐字复制与本地发送回调、等宽编号、11 组双向文本、中文预编辑与提交、列表 Tab 进退及普通中文发送。浅深色输入框 10/10，另复测会话切换浅深色 2/2。10 个测试文件 228 项通过，9 个 TS/TSX 文件定向检查、测试规范和品牌检查通过。

```sh
pnpm ui:check --engine electron --page companion-composer --case all --theme all --locale zh-CN
pnpm ui:check --engine electron --page session-switch --theme all --locale zh-CN
pnpm --dir apps/desktop exec vitest run src/renderer/__tests__/{composerListIndentDecoration,composerStructuredLists,composerQuoteDocument,composerDocState,composerListDocument,slashCommandDecoration,voiceInputDraftDecoration}.test.ts src/renderer/lib/__tests__/{composerListContinuation,composerListContinuationEditor,composerListTextarea}.test.ts --maxWorkers=1 --minWorkers=1
```

夹具沿用上游 companion-composer 中的输入框用例与 chat-bidi 的列表场景。宿主及模型配置采用合成数据，粘贴、复制使用测试事件，中文组词使用 Chromium 的输入法事件。未调用系统剪贴板、真实输入法、麦克风、外部模型和用户任务。未迁入依赖未导出状态栏等其他场景，不能据此判定完整聊天或 Windows 实机已验。
