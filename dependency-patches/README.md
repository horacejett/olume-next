# 第三方依赖补丁

本目录保存 OLUME 对第三方 npm 依赖的本地补丁。根目录 `package.json` 中的
`pnpm.patchedDependencies` 会在 `pnpm install` 时让 pnpm 自动把这些改动应用到对应依赖。

这些补丁既可能是尚未进入上游版本的通用问题修复，也可能是 OLUME 所需的行为适配；
它们不是可以随意删除的临时文件，也不要通过直接编辑 `node_modules` 替代。

## 当前补丁

| 依赖 | 用途 |
| --- | --- |
| `@discordjs/ws@1.2.3` | 连接和恢复使用同一 WebSocket 工厂。主动停止时取消待连接和延迟恢复，避免旧通道重连。 |
| `@earendil-works/pi-ai@0.85.1` | Google 模型请求沿用当前客户端的 fetch 与重试策略，配套 `@google/genai@1.52.0`。 |
| `@electron-forge/plugin-vite@7.11.2` | 允许单个构建入口选择构建函数。未指定时保留 Forge 默认行为。 |
| `@terrazzo/parser@2.7.1` | 按前缀查找设计变量的父组，避免反复对完整分组排序。 |
| `sortablejs@1.15.7` | 卸载其他列表时保持当前拖动和滚动状态。清理本列表时移除拖动影子。 |
| `prosemirror-view@1.42.9` | 修复桌面端（Tiptap / ProseMirror）在 IME 组合输入期间触发视图更新时，`renderDescs` 因重复 DOM 所有权调用 `rm(null).nextSibling` 崩溃、组合剥离兄弟 DOM 导致 React Portal 卸载二次 `NotFoundError`，以及 `updateStateInner` / `focus` 抛错后 `DOMObserver` 永久停摆的问题。1) 约束 `textNodeBefore$1` / `textNodeAfter$1`、`findCompositionNode` 与 `NodeViewDesc.localCompositionInfo` 不进入或向上逃逸出 `contenteditable="false"`、不透明 `WidgetViewDesc` / 无 `contentDOM` 的 `NodeViewDesc`、自定义 NodeView 的非 `contentDOM` 区域、脱离文档或空文本节点；2) 为 `ViewTreeUpdater` 的 `findNodeMatch`、`placeWidget` 及 `updateNextNode`（校验 `next.nodeDOM == this.lock`）补齐组合锁校验，防止已有 `NodeView` / `outerDeco` 节点与 `CompositionViewDesc` 重复持有同一 DOM；3) `protectLocalComposition` 在剥离兄弟 DOM 前先校验 `topNode` 未被现有子描述持有且替换区间可安全切分；4) `MarkViewDesc.slice` 改为单趟非破坏性切片，避免切分前后重复挂载零宽 Widget / Hack DOM；5) `updateStateInner` / `focus` 用 `try/finally` 恢复 `DOMObserver`，`destroyInput` 先置 `destroyed = true` 并清空组合态，`DOMObserver.start` / `connectSelection` 拒绝在销毁后重连。`dist/index.js` 与 `dist/index.cjs` 同步修改。`allowUnusedPatches` 开启时升级版本会让补丁静默失效，升级 `prosemirror-view` 时先跑 `composerCompositionOwnership.test.tsx`，并核查上游（`ProseMirror/prosemirror-view`）是否已有等价修复。 |
| `expo-image-manipulator@57.0.14` | 修复 iOS HDR / 10-bit HEIC 图片在方向归一化时因原生 `CGContext` 参数不兼容而抛出 `ERR_IMAGE_CONTEXT_LOST`；正常方向直接复用原图，其余方向交给 `UIGraphicsImageRenderer`。同类问题与真机验证见 [`tloncorp/tlon-apps#5951`](https://github.com/tloncorp/tlon-apps/pull/5951)，待 Expo 上游提供等价修复后移除。 |
| `expo-paste-input@0.2.2` | 优化移动端粘贴图片的处理时序，将耗时的解码、压缩和写盘移出 UI 线程，并补充加载中与失败事件。 |
| `expo-router@57.0.17` | `Stack.Toolbar.Menu` 子菜单透传 `subtitle`，让 iOS 顶栏菜单的一级行在标题下显示当前值（如「任务信息」下显示已选项）。配合下方 `react-native-screens` 补丁生效。 |
| `harmonyos-sans-sc-webfont-splitted` | 移除依赖按语言全局覆盖 `font-family` 的规则，由 OLUME 决定界面字体。 |
| `react-native@0.85.3` | 回移 Yoga 对 `display: none` 与 `display: contents` 测量过程的布局状态修复，避免 Fabric 布局阶段因错误的 owner 关系触发断言崩溃（上游 `6fa330693fba313a2fe1121545c1efd558b60983`、`2546ce4d8219050fcd1bf432c7c830c9fd70c9af`）。移动端 iOS 通过 `expo-build-properties` 的 `buildReactNativeFromSource` 编译该补丁，不能改回预编译 RN Core。 |
| `react-native-gesture-handler@2.32.0` | 修复 Android 手势桥接管滚动时文字子视图收不到 `ACTION_CANCEL`、抬手后仍触发长按误选的问题（[#6219](https://github.com/makecindy/cindy/issues/6219)）。`ScrollViewHook` 经 `dispatchTouchEvent` 保留系统对子视图的取消分发，保留文字选择及滚动。修改原生依赖会改变 runtime fingerprint，须重新构建并随冷更发布；升级 RNGH 时核查上游是否已有等价修复。 |
| `react-native-screens@4.26.2` | iOS 顶栏菜单支持「保持展开」的复选：原实现每次顶栏更新都先清空再重建全部 bar button，展开中的菜单必然被关掉。补丁改为只在按钮列表真正变化时才赋值，顶栏里的普通按钮与菜单按钮在配置（菜单除外）不变时都复用原对象；菜单结构不变时原地写入勾选／副标题／禁用（整份替换会让打开的子菜单退回根层），并通过系统 `updateVisibleMenu` 把这些值同步到正在显示的菜单副本；复选项点击时立即翻转勾选；子菜单支持 `subtitle`。改变 iOS 原生指纹，需随冷更发版。 |
| `react-native-uitextview@2.2.0` | 修复 iOS 长文本渲染闪烁、布局性能、文本选择与选择手柄滚动等问题，并支持自定义选择菜单操作。 |
| `react-native-webview@13.16.1` | 将 OLUME 的文本引用操作并入 iOS 系统选择菜单，同时保留复制、翻译等系统操作。 |

## 维护方式

1. 升级被补丁覆盖的依赖时，先确认补丁对应的改动是否已经进入上游。
2. 若仍需保留，使用 `pnpm patch <依赖名>@<版本>` 创建可编辑副本，完成修改后执行
   `pnpm patch-commit <编辑目录> --patches-dir dependency-patches` 生成新补丁。
3. 确认 `package.json` 与 `pnpm-lock.yaml` 都引用本目录中的正确文件，并重新执行
   `pnpm install` 验证补丁可以干净应用。
4. 删除补丁前同时移除 `pnpm.patchedDependencies` 中的声明，并验证相关功能不再依赖该改动。

提交补丁时，应在代码注释或 PR 描述中记录问题背景、受影响平台，以及对应的上游 issue / PR（如有）。
