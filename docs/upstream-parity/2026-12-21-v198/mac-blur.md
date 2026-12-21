# macOS 桌面透明和模糊

2026-12-22，独立分支 `codex/v198-mac-blur`，起点 `77d62ad3a8`。基线 [v0.1.198](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623) 对应提交 `23943ceee2a77fbf81c8e54632be8f6198dde623`。Apache-2.0，Copyright 2026 XD Inc.，根 LICENSE、NOTICE 与上游相同。检查正式发布时，更新的 v0.1.199-beta 仍是预发布。

## 使用与范围

macOS 在「设置 → 外观 → 壁纸」选择「无」，将「桌面透明度」调至 0 以上后调节「桌面模糊」。首次开启时现有普通窗口会先使用系统材质，重启后窗口按保存的透明偏好创建。桌面与壁纸各自保存透明度，共用模糊强度。恢复默认清除覆盖值。未启用的用户无需改配置。保留商务、政务、科技三张随包壁纸。旧偏好中的主题 ID 与 CSS 选择器沿用内部约定，五语新增界面文案使用 OLUME。

- 从上游复制 `native/desktop-blur`、`macosDesktopBlur.ts`、分窗材质计算、`useSidebarMaterial`、主进程和渲染器原测及两份原生验收脚本。Objective-C 类名、工具名和构建路径改用 OLUME。Forge 与开发资源准备均生成 `tools/desktop-blur/olume-desktop-blur.node`，没有新增依赖或修改应用身份。
- 既有壁纸 hook 复用上游 WallpaperPresenter 的 DOM 状态。主题通知观察实际覆盖状态，主进程先校验来源、参数和窗口，再分别记住主副窗口的背景与半径。缩放和侧栏动画同步可见宽度。系统开启「减弱透明度」或 Electron 禁用硬件加速时使用不透明底色。模块缺失、私有系统接口不可用或 `XDT_DISABLE_DESKTOP_BLUR=1` 时保留系统材质降级。
- 只接 macOS 真实入口。Windows/Linux 保持原有窗口行为，Windows 最低构建号仍为 22000。尚未接完整 GPU 启动策略，当前以 Electron 实际硬件加速状态判断。遮挡监听、全屏恢复和离开保护的原生接口随模块存在，各自消费者仍待单独集成。没有更改登录项、系统偏好、旧业务、云端和 H5。

## 专项验证

- Node 22.22.3，`CI=1 pnpm install --offline --frozen-lockfile --ignore-scripts`。类型检查 `node --max-old-space-size=12288 node_modules/typescript/bin/tsc --noEmit --allowImportingTsExtensions -p apps/desktop/tsconfig.json` 通过。首轮扩展视频夹具时类型检查发现 JSON 默认导出类型不符，已按现有 mock 类型修正并重跑。在 apps/desktop 下运行 Vitest，覆盖主进程外观和窗口材质、IPC、preload、设置页交互、主题、侧栏、离线壁纸与统计禁用等 25 文件 207 项，均通过。原来依赖已退役角色壁纸的测试改用中性视频夹具与当前三个办公主题，未恢复线上下载。
- `node --test scripts/__tests__/verify-packaged-mac-tools.test.mjs` 6 项通过，签名资源清单、缺件、伪文件与缺导出检查已覆盖该模块。`pnpm check:i18n`、`pnpm check:i18n-glossary`、`pnpm check:test-hygiene` 通过，原有警告仍在。
- 按 build.mjs 的 Cocoa、CoreGraphics、QuartzCore 与 Node 头文件参数，另加 `-Wl,-no_adhoc_codesign`，用 xcrun clang++ 编译 arm64、x86_64，最低 macOS 12。两者均有 `_napi_register_module_v1`，otool 未见签名段。`away-mask.test.mm` 两架构仅做语法检查。两个运行时脚本通过 node --check，内存构建了性能夹具和验证用宿主模块。没有启动 Electron、启用屏幕录制、签名或操作实际用户设置。
- Chromium 独立渲染真实 WallpaperSection 和 WallpaperSettingsProvider，合成外观配置为无壁纸、透明度 30%、模糊 8。窄窗口初验发现英文壁纸名截断，改用自然换行后重跑 620×740、五语、明暗共 10 个画面，全部通过。另查 760×860 简中两种主题。此项验证标签与布局，无法证明系统合成效果。

### 复验范围

针对源码 `c7924f5435` 的 Vitest 命令可从仓库根目录在 zsh 中执行。

```sh
(
  cd apps/desktop &&
  node ../../node_modules/vitest/vitest.mjs run --maxWorkers=2 --minWorkers=1 \
    src/main/__tests__/{macosDesktopBlur,vibrancyConfig,window-theme-mode-store,windowThemeVibrancyIpcSecurity,appearance*,customWallpaper}.test.ts \
    src/preload/__tests__/appearanceSnapshot.test.ts \
    src/renderer/__tests__/{detachedWallpaperEntry.test.tsx,olumeTapdbDisabled.test.ts,sidebarCollapseReset.test.tsx,sidebarNavigation.test.tsx} \
    src/renderer/components/settings/__tests__/{WallpaperSection.*,AppearanceSection.accessibility}.test.tsx \
    src/renderer/hooks/__tests__/{olumeWallpaperOffline,useTheme,useWallpaper*,useSidebarMaterial*}.test.tsx
)
```

针对早期记录中失败过的群聊气泡和微信连接设置，额外执行 `pnpm ui:check --page group-chat --case bubbles,bubbles-wrapped --compare 77d62ad3a8 --platform darwin --theme all --engine chromium` 和 `pnpm ui:check --page wechat-companion --case all --compare 77d62ad3a8 --platform darwin --theme all --engine chromium`，分别通过 4/4 和 8/8。均用合成数据，未连接真实 IM。

`pnpm ui:check --changed=77d62ad3a8 --platform darwin --theme all --engine chromium` 的通用组件预览通过 542/542，70 个场景带有非阻断警告，已抽看 overview。自动覆盖清单未加载 WallpaperSection、Sidebar、useWallpaperBackground、useWallpaperSettings、useSidebarMaterial、vite-env.d.ts。上述专项挂载、Vitest 与类型检查分别覆盖设置界面、侧栏几何行为和类型。真实侧栏界面与原生材质仍需联验。通用矩阵启动后仅修订了未被矩阵加载的窄屏壁纸标签、测试和验收脚本，壁纸页修订后已重跑独立五语预览。

## 成品复核

由发布线在合入后对同一份签名应用执行 `node scripts/verify-packaged-mac-tools.mjs --commit <打包提交> <应用路径>`，检查 tools.desktopBlur、加载绑定、apply 和 setSidebar 两个导出。需要在独立环境另验 `node apps/desktop/scripts/desktop-blur.verify.mjs` 的半径 0/5/20 对比和 `node apps/desktop/scripts/desktop-blur.perf.mjs` 的实际渲染。前者会构建临时模块、开测试窗；已有录屏权限才执行可见画面对比。只得到 NATIVE_CALLS_ONLY 不能当作视觉通过。最后用隔离应用数据核对主副窗、侧栏折叠、缩放、明暗切换、重启和降级，不改真实用户偏好。
