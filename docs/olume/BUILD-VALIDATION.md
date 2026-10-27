# 本轮构建与验证

最新补充（2026-10-28）：[0.0.18 精确基线源码构建](iterations/bundle-acceptance-018.md) 已在独立工作树完成，`6524a8364` 的 4 个远程 bundle 和 29 个生产目标通过，耗时 43.63 秒。没有启动应用、重写既有 preview 输出、安装或上线；警告分类和输出摘要见该报告。0.0.19 只更新翻译检查器及文档/版本，完整 desktop typecheck 和 14 项检查通过，未为这些检查器改动重复源码构建。

日期：2026-10-27。范围：下一代 OLUME 桌面源码、独立账户服务及经维护者授权的 macOS 开发版启动预览；**未运行安装包或真实账户/模型调用**。

## 工具链与源码构建

- Node.js 22.22.3、pnpm 10.33.2，依赖版本沿用锁文件；新增账户服务依赖另行核验并锁定。
- 首次依赖安装使用宿主 Node 24；当时 better-sqlite3 为 ABI 137，DB 测试使用同一 Node 24。后续启动预览时，标准依赖检查器将本仓根 SQLite 模块恢复到 Node 22 ABI 127，并另外生成 Electron 专用缓存；未改动其它项目的模块。
- 初次安装曾跳过 Electron / Agent 下载。启动预览时已补齐当前 macOS arm64 的锁定运行文件，具体版本与验证范围见下文；不据此宣称所有平台的原生资产可用。
- `pnpm build:bundles` 完成 4 个远程 bundle 和 Forge 定义的 29 个生产 Vite 目标（主进程、worker、preload、renderer）。仅编译，不执行 Forge 签名、上传、安装或启动钩子。
- 构建仍有上游代码的空值运算、chunk 大小等警告；未为消除警告扩展重构范围。
- 构建脚本复用锁定 Forge 的内部配置生成器；未来升级 Forge 时须核对该入口。

## 复现命令

以下从仓库根运行；使用与本机原生模块匹配的 Node。

```sh
pnpm --filter desktop typecheck
pnpm --filter @olume/account-service typecheck
pnpm --filter @olume/account-service test
pnpm --filter @cindy/auth-client test
pnpm --filter @cindy/im --filter @cindy/voice-input-core build
pnpm --filter @cindy/maker-core --filter @cindy/mcps exec tsc --noEmit --types node,vite/client
pnpm build:bundles
```

Desktop 的标准 `typecheck` 脚本已设置 12 GB 堆上限；直接调用 `tsc` 的默认 4 GB 堆曾内存不足，使用标准脚本后通过。maker-core / MCP 的单包 tsconfig 缺少其跨包引入的 `ImportMeta.glob` 类型；上述命令显式引入 Vite 类型后通过，未借此修改上游工具链。

本轮桌面收尾的定向测试：

```sh
# 原生 SQLite 测试须使用安装 better-sqlite3 时的 Node ABI
pnpm --filter desktop exec vitest run src/main/localDb/ipc/__tests__/botCanonicalSession.test.ts

pnpm --filter desktop exec vitest run src/shared/__tests__/botTemplatePreset.test.ts src/renderer/components/splash/__tests__/SplashScreen.test.tsx src/renderer/hooks/__tests__/useSplashPhases.test.tsx
node --test scripts/__tests__/brand-identity-sync.test.mjs scripts/__tests__/desktop-dev-region.test.mjs scripts/__tests__/restart-desktop-remote.test.mjs
pnpm --filter desktop exec vitest run src/main/cindy-make/__tests__/sourcePreparation.test.ts src/main/cindy-make/__tests__/upstreamMerge.test.ts src/main/cindy-make/__tests__/upstreamMergeRuntime.test.ts src/main/__tests__/appearanceSettingsReader.test.ts src/main/__tests__/appearanceSettingsIpcSecurity.test.ts
pnpm --filter desktop exec vitest run scripts/native-deps-packaging.test.mjs scripts/runtime-deps-packaging.test.mjs src/main/cindy-make/__tests__/personalRemote.test.ts src/main/cindy-make/__tests__/latestSourceVersion.test.ts src/main/cindy-make/__tests__/upstreamInclusion.test.ts src/main/cindy-make/__tests__/upstreamQuery.test.ts
pnpm --filter @cindy/mcps exec vitest run src/__tests__/submitGithubIssueTool.test.ts
node --test scripts/__tests__/package-args.test.mjs
```

对应结果为 595、43、100、118、184、8、12 项通过。分发测试使用临时文件 fixture，覆盖原生依赖布局、Windows 资源和 Linux 参数；**不等于这些平台的编译、安装或运行通过**。

此前批次：账户服务 34 项、共享授权 131 项、桌面登录/IPC 268 项；端点与统计 251 项；原身份基线 18 项及适配后 41 项。具体命令见 `docs/upstream-parity/BASELINE.md`。

## 素材与兼容边界

- 应用、更新器图标和登录/分享/伙伴头像来自旧 OLume 自有 icon / olume-default；字标来自旧 OLume 的明暗色 wordmark。
- `resources/dmg/render-background.swift` 生成自有 DMG 背景，已查看生成文件。未实际挂载或运行安装器。
- 默认伙伴、模板、主题、协议和内部包继续使用稳定 ID，兼容指纹与原版权声明保留；用户自行编辑的伙伴身份不强制覆盖。
- 原品牌人物壁纸与悬浮皮肤不再提供选择入口；历史资源仍保留，未拿单张 Logo 冒充原生动画 atlas。
- 桌面深链和数据目录独立，未导入旧 OLume 或原应用用户目录。
- Mobile 原生配置、完整素材与独立授权接入仍待处理，不能发布为已经完成的 OLUME 手机客户端。

## 0.0.5 系统路径补充

216 项通过、6 项 Linux 事务测试跳过：desktop Vitest 文件 `linuxInstallation`、`linuxInstallationPreflight`、`devCliFlags`、`built-in-skill-activation`、`sharedMutationLease`、`oauthResultPage`、`oauthResultPageGlossary`、`notificationService`、`reviewArtifactConfirmWindow`、`botCreationDraft`、`browserManagedConfig`。另有 `versionStartup`、`workLouderCodexTaskActions`、`updateScriptLinux` 合计 43 项通过；Bot 数据库链路 595 项复核通过。

`node apps/desktop/scripts/help-kb-guard.mjs`、`node scripts/brand-terminology-guard.mjs`、`pnpm --filter desktop typecheck` 和三个 Linux Shell 的 `bash -n` 均通过。`pnpm build:bundles` 再次完成 29 个生产目标及 4 个远程 bundle。

Linux 的 `install-omarchy.sh` 不再自带远程下载域名，须由维护者提供 `OLUME_GLOBAL_UPDATE_BASE_URL` 或 `OLUME_CN_UPDATE_BASE_URL`。本轮只核对脚本语法、模拟所有权/区域/标记判定；完整 DEB 与真实安装/回滚仍待 Linux 环境验证。

## macOS 开发版启动预览（维护者授权）

验证代码：0.0.5，commit `3c3ef8ba94a928784d81dfbdc07b9fc3363ecaf8`。源码基线仍为 `6e12261af3121a1fc8f56a23481f3b99bb32787c`，未为启动修改产品代码。

```sh
XDT_CDP_PORT=9237 pnpm restart:desktop:remote --region=global --isolated=preview --passive
```

- 启动器返回 `DESKTOP_DEV_VERDICT=ready`，确认窗口及 auth/local database 就绪；独立数据位于 `~/Library/Application Support/OLUMENext-dev2-preview`，定时任务采用 passive 模式。
- 当前平台运行文件：Electron 42.11.12、Claude Code 2.1.296、Codex 0.159.2、ripgrep 15.1.0、Pi 1.0.2。除 Claude 外均由既有准备脚本下载/校验；Claude 官方下载站连接超时，改从官方 npm 平台包获取，npm SHA-512 与仓内锁定二进制 SHA-256 / 大小均一致。版本 pin 未变。
- `ensure-deps.mjs` 完成根 Node SQLite 模块恢复及 Electron 专用 SQLite 缓存构建；`ensure-dev-runtime-assets.mjs` 全部通过，未绕过启动守卫。
- 通过实际 UI 的「跳过登录」进入 `#/cc-agent/new`，查看 OLUME 字标、默认伙伴及工作台首页；使用 Playwright 连接该实例 CDP 保存截图并将窗口置前，应用保留运行。
- 本地截图：`.codex-audit/output/playwright/olume-preview.png`；启动日志：`apps/desktop/logs/dev-terminal.log`。均不提交 Git，避免夹带本机运行信息。
- 已知限制：未配置线上账户时登录页显示泛化的网络失败提示；可进入本地模式，但文案仍需改进。没有发送消息、使用现有凭据登录、调用付费模型或测试账户服务。

## 0.0.6 办公头像与背景

来源仍锁定 `6e12261af3121a1fc8f56a23481f3b99bb32787c`。实施前头像读取与壁纸设置基线 19 项通过；实现后以下 11 个文件共 **157 项分批复核通过**：

```sh
pnpm --filter desktop exec vitest run \
  src/main/localDb/ipc/__tests__/botAvatarSelection.test.ts \
  src/main/bot-import/__tests__/nativePackage.test.ts \
  src/renderer/features/bots/__tests__/botPortraitPicker.test.tsx \
  src/renderer/components/settings/__tests__/ProfileEditDialog.avatarCrop.test.tsx \
  src/shared/__tests__/appearanceWallpaper.test.ts \
  src/renderer/components/settings/__tests__/WallpaperSection.keyboard.test.tsx \
  src/renderer/components/settings/__tests__/WallpaperSection.download.test.tsx \
  src/renderer/components/settings/__tests__/WallpaperSection.blur.test.tsx \
  src/renderer/hooks/__tests__/useWallpaperAsset.test.tsx \
  src/renderer/hooks/__tests__/useWallpaperSettings.test.tsx \
  src/renderer/hooks/__tests__/olumeWallpaperOffline.test.tsx
pnpm --filter desktop typecheck
pnpm check:i18n
pnpm check:brand-terminology
pnpm build:bundles
```

测试覆盖图片校验和完整性、30 款顺序/循环、选择/解码失败/关闭/上传竞态、个人裁剪取消、历史背景恢复、键盘切换、自定义导入与下载重试。第一轮发现模板 WebP 使用 VP8L，不满足原包约束；改为 256px 普通 VP8 后复测通过，未放宽断言。清单保留原紧凑 JSON 格式。

类型检查、五语结构（13,276 个 key）与品牌门禁通过；i18n 保留既有英文/技术词告警。生产源码构建完成 29 个 Vite 目标和 4 个远程 bundle；这是源码构建，不含安装包。类型检查曾发现三个测试的 JSON default 类型声明不正确，已修正后通过。

单页 UI 检查使用隔离组件窗口，不加载实际账户、数据库或 Agent：

```sh
pnpm ui:check --changed=HEAD --theme all
pnpm ui:check --page group-chat --case all --theme all
pnpm ui:check --entry .codex-audit/ui/appearance.tsx --theme all --locale all --output .codex-audit/ui/appearance
```

初次变更扫描因共享语言文件触及 244 个既有组件场景，其中 216 通过，群聊 28 项因工具不支持 `import.meta.glob` 失败。头像改为类型约束的显式静态导入后，仅复查受影响的群聊 28 项，全部通过；不重复其余已通过场景。另以临时入口挂载真实头像选择器、首页字标和壁纸设置，明暗主题 × 五语 **10/10 通过**，已查看两张 overview。英文/韩文长名称沿既有卡片布局截断，保留可访问名称；工具还提示 tooltip 的 OLUME 文本裁切，未扩大改动重做布局。

定向截图位于 `.codex-audit/ui/appearance/entry-sSG2Vg/overview*.png`；群聊复查位于 `artifacts/ui-check/group-chat-7GVxzT/`。这些本地临时证据不进入 Git。外观原生皮肤过滤仅静态检查；个人资料到云端的真实保存、已创建伙伴改头像、完整原生安装包仍未实测。

代码简化复核：主进程直接读取随包 PNG，移除运行时头像拼图裁切；个人资料复用现有选择器和裁剪守卫；图片顺序只有一个共享列表。未增加存储、IPC、依赖或状态管理。

按已有开发预览授权，使用同一 `preview` 沙箱执行安全重启命令，0.0.6 工作树再次返回 `DESKTOP_DEV_VERDICT=ready`。进入真实应用「设置 → 外观」，确认三款新背景可见并查看截图 `.codex-audit/output/playwright/olume-appearance-006.png`；未修改当前壁纸选择，窗口保留运行。此检查仅为启动与展示，不包含完整交互回归。开发文档合同检查也通过。

## 尚未验收

首页之外的完整桌面交互、Bot 实际执行、系统浏览器登录、真实网关与模型调用、完整 macOS/Windows/Linux 安装包、签名和更新交付、跨平台 CI、移动端。上线前还需正式域名、部署环境、模型元数据、账户策略和法律/客服入口。未配置的自有服务不会回退到原产品服务。
