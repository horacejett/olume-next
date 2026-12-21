# 原生工具与桌面功能交付核验

2026-12-22，macOS arm64。核对起点为 `65229857d7`。**本轮补齐 Windows ARM64 的 ADB 资产选择、macOS 登录项和 WebView 双指触控输入。** 旧验证包不含本轮改动。新安装包、签名、公证和真实设备仍由集成线验收。

更新记录见 [macOS 桌面模糊专项](mac-blur.md)。下表中的缺失结论针对原检查包。新增源码、组件预览与原生双架构编译已有验证，尚待集成包签名后核对。

## 核验依据

- [上游 v0.1.198](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623) 对应本地 `refs/olume-audit/v0.1.198`，提交 `23943ceee2a77fbf81c8e54632be8f6198dde623`。Apache-2.0，Copyright 2026 XD Inc.。根 LICENSE、NOTICE 与上游同对象，前缀为 `d645695673`、`8a0a725caa`。新代码和相关测试从该提交复用。
- 只读检查 `OLUMENextCN-darwin-arm64/OLUMENextCN.app`。检查时 `Contents/Resources/cindy-source.json` 记录 `65229857d7ace151530ac2a6041a00dac49325a3`，桌面版本 `0.0.65`。检查 `Contents/Resources/tools/`、`app.asar.unpacked/native/` 和 `Contents/PlugIns/`。没有运行该应用。
- 该包有原有的 Agent Island、桌面输入/捕获和凭证工具、语音快捷键和文字插入工具。缺下表所列的七个 Mac 目标，也没有随包 ADB。`tools/{claude,codex,codex-package,pi,ripgrep}/latest.json` 五份清单和 Windows ADB 的 NOTICE、source.properties 与 v198 一致。清单核验之外，CLI 及 Agent Net 成品复核见 [Mac 工具验收脚本](../../../scripts/verify-packaged-mac-tools.mjs)。
- 下表相对 `apps/desktop/`。三个 Git 对象前缀依次对应 v184、v192、v198 的指定源文件。缺项表示该版本无此路径。落点与条件按 v198 代码核对，不能只查 v192 到 v198 的新增文件。

| 功能与源文件 | v184 / v192 / v198 | 条件、真实调用路径及状态 |
| --- | --- | --- |
| 登录项 `native/login-item/login-item.mm` | `3976d70e01` / `3976d70e01` / `3976d70e01` | **已接** `49d1f4f082`。macOS 13+ 打包态经窗口行为设置 → 可信桌面 IPC → `src/main/login-item-settings.ts` → `macos-login-item.ts` → `tools/login-item/olume-login-item.node`。后台读取 SMAppService，写后确认系统是否应用或等待批准。macOS 12 沿用 Electron。开发态不登记，Windows/Linux 维持原行为。 |
| 触控板 `native/trackpad/trackpad.mm` | `07404f3917` / `07404f3917` / `07404f3917` | **直接触控已接** `4b52272510`。`src/main/webview-security.ts` 安装 `nativeTrackpad.ts`，加载 `tools/trackpad/olume-trackpad.node`。仅页面主动声明触控、焦点及表面命中有效时启用。插件复核当前归属与安装实例。验证码和远程设置不接入。保留上游声明与事件协议。滑动导航另见下文。 |
| 桌面模糊 `native/desktop-blur/desktop-blur.mm` | `f6228ef672` / `f6228ef672` / `767c8806a6` | **仍缺**。macOS 12+ 构建，v198 `src/main/macosDesktopBlur.ts` 和 `vibrancyConfig.ts` 按每窗壁纸、半径、侧栏宽度和 GPU 回退决定材质。当前仅有 Electron 系统透明材质和旧主题参数。 |
| GPU 捕获 `native/remote-desktop/macos-gpu.mm` | 缺 / `26fac7d71c` / `26fac7d71c` | **仍缺**。macOS 12.3+ 运行，`src/main/remote-desktop/macGpuCapture.ts` → `nativeCapture.ts`，需配合同版纹理帧、窗口排除和会话租约。已有屏幕捕获可执行文件不能证明 GPU 纹理直传可用。 |
| 实时活动 `native/agent-island/live-activity/build.mjs` | `67264fc8af` / `67264fc8af` / `67264fc8af` | **仍缺**。SDK 27.3+，arm64 或 universal，目标 arm64 macOS 27.3。需 `src/main/agent-island/liveActivity.ts`、原生模块和扩展，核对 OLUME Bundle ID、entitlements、签名和扩展安装。 |
| 桌面小组件 `native/desktop-widgets/build.mjs` | `b4c361f4b6` / `b4c361f4b6` / `b4c361f4b6` | **仍缺**。SDK / 系统 14+，arm64 或 x64。`src/main/quota-overview/desktopWidgets.ts`、共享 Swift 源 `apps/mobile/plugins/usage-widgets/`、字体及本地化、模块和小组件扩展需成组。应核对应用身份和存储隔离。本次未改移动端。 |
| 端侧语音 `native/voice-input/macos-speech-recognition-helper.swift` | 缺 / `80ecc7f3e3` / `ab8102c317` | **仍缺**。目标 macOS 12+，编译器 6.2+ 且系统 26+ 可探测 SpeechTranscriber，旧路径要求支持本机识别。`src/main/voice-input/MacOnDeviceAsrProvider.ts`、`desktopHybridAsr.ts`、`index.ts` 及 `desktopHybridAsr`、`macSpeechMerger` 原测需成组。需验离线语言包、权限、不可用时回退。 |
| Windows 更新器 `native/cindy-updater-runtime/arm64/cindy-updater-runtime/manifest.json` | `3bd441224c` / `3bd441224c` / `3bd441224c` | **ARM64 整包仍缺**。本地 `forge.config.ts` 的 updater 仍只准 x64。上游 `src/main/windowsUpdaterPrerequisites.ts`、`forge.config.ts`、安装器脚本与原测按架构校验。上游清单为 Microsoft VC++ Runtime 14.44.35211.0，两个 DLL 从 Git 读取，199200 / 53320 字节且 SHA-256 均匹配清单，未运行、未验 Windows 签名、未分发。 |

## 两个独立的后续接入范围

- 触控板左右滑动导航依赖 `windowNavigationGestures.ts`、`shared/navigationGestures.ts`、评论和弹窗 preload、主副窗及右侧栏、`useSessionBrowseHistory`、`useHorizontalSwipeNavigation`、`useBrowserWebviewSwipe` 和 `InlineHtmlPreview`。当前主线缺会话浏览历史与内嵌 HTML 预览入口。需连同 BrowserTabBody、手势指示、浏览器后退/前进和锁定态原测一起验。新增双指输入的页面协议不自动改变普通页面的滚动。
- 桌面模糊需要 `gpuRenderingPolicy.ts` 及其启动和写入依赖、`window-theme-mode-store.ts`、受信主题 IPC、preload、`useTheme`、WallpaperPresenter、WallpaperSection 及各语言、主窗/副窗背景和侧栏同步。当前 IPC 没有桌面模糊半径与壁纸覆盖状态，单加原生文件不会启用该路径。v198 模块还提供窗口遮挡、全屏恢复和隐私遮罩，需按消费者分别检查。

## Android 工具与离线行为

- `919abbb938` 按 v198 `forge.config.ts` → `scripts/ensure-android-platform-tools.mjs` 接入。Windows ARM64 请求保留目标架构，校验及暂存复用 Windows x64 的三件套，桌面 `src/main/mcp-integrations/android.ts` 读取同一资源目录。构建脚本与上游对象 `510ea97fce` 一致，保留 OLUME 端点及离线 ZIP。
- macOS 缺预置目录与上游一致，常规应用和其它工具不依赖 ADB。Android 功能关闭时不主动探测。启用后优先用户指定或环境 ADB，显式无效路径须用户更正。自动查找随包、已准备、SDK、常用路径及 PATH。如无可用版本，`prepareAndroidAdb` 需从 Google 下载当前平台工具。无本地 ADB 且断网时首次准备会失败。Windows 固定版校验不能代替 Mac 按需下载验证。
- 首次准备另有 Host 差距。v198 `mcp-integrations/androidRuntimeCore.ts` 和 `maker-ipc/androidSettingsActionsCore.ts` 使用租约、跨进程锁和临时文件验证后发布。本地替换后才探测。应与 `cindy-files/localFileActionsCore.ts`、`savedSettingsProjections.ts` 成组迁移，补中断回退和并发验收。

## 本轮证据

- macOS SDK 27.3，Node 22.22.3，pnpm 10.33.2。Android 固定版本 Google `platform-tools_r32.0.0-windows.zip` 在独立临时目录离线解压，校验 adb.exe、AdbWinApi.dll、AdbWinUsbApi.dll 三个摘要。`node --test scripts/__tests__/ensure-android-platform-tools.test.mjs` 在准备好工具的隔离副本通过 18 项，Android 设置、准备、禁用与状态展示 71 项通过。没有运行 ADB、访问设备或构建 Windows 安装包。
- 登录项迁前两项原测失败，迁后登录、IPC 与设置测试 39 项通过。触控、WebView 安全、事件回收及 CSP 111 项通过，合计 7 文件 150 项。覆盖登录项查询合并、3 秒超时、迟到响应、批准状态、拒绝未授权来源，以及触控跨 iframe、焦点、坐标、页面更换、销毁、弹窗和验证码隔离。使用空 HOME、临时 TMPDIR、模拟回执和禁止联网的沙盒。没有执行真实登录项操作。
- 在仓库根可使用下列命令复核测试。`native-trackpad.verify.mjs` 与 `native-trackpad-teardown/run.mjs` 另需真实 Electron，本轮只做语法检查。未实测用户设备、物理触控、主窗口操作、应用签名或公证。

```sh
cd apps/desktop
node ../../node_modules/vitest/vitest.mjs run --maxWorkers=2 --minWorkers=1 \
  src/main/__tests__/{loginItemSettings,loginItemIpc,nativeTrackpad,webview-security,webContentsEventHubCore}.test.ts \
  src/main/security/__tests__/csp.test.ts src/renderer/__tests__/windowBehaviorSection.test.tsx
```

- 原生验证使用 `xcrun clang++`，登录项链接 Foundation、ServiceManagement，触控板链接 Cocoa。两个模块以 `-mmacosx-version-min=12.0` 分别编译 arm64、x86_64 的独立临时动态模块，显式 `-Wl,-no_adhoc_codesign`。4 份 Mach-O 的 `nm` 各含 `_napi_register_module_v1`，`otool` 均无 `LC_CODE_SIGNATURE`。主进程两个入口通过 esbuild 内存构建，Forge 及新入口通过严格 TypeScript 检查。正式打包后仍须检查文件是否入包、嵌套签名和加载。

- 首次全桌面类型检查发现专项树缺 Host 工作区链接和 Discord 补丁类型。使用 `pnpm install --offline --ignore-scripts --frozen-lockfile` 在本树复用冻结依赖，下载 0。pnpm 提示旧的嵌套 esbuild 临时链接失效，两个实际入口使用的根 esbuild 构建成功。复跑上列 150 项全部通过，完整桌面 `node --max-old-space-size=12288 node_modules/typescript/bin/tsc --noEmit --allowImportingTsExtensions -p apps/desktop/tsconfig.json` 通过。未修改依赖清单或锁文件。
