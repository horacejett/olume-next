# 本轮构建与验证

日期：2026-10-27。范围：下一代 OLUME 桌面源码和独立账户服务，**未启动真实应用，未运行安装包**。

## 工具链与源码构建

- Node.js 22.22.3、pnpm 10.33.2，依赖版本沿用锁文件；新增账户服务依赖另行核验并锁定。
- 首次依赖安装使用宿主 Node 24；better-sqlite3 因而为 ABI 137。Node 22 为 ABI 127。DB 测试使用同一 Node 24 运行，未改动用户或 Electron 的原生模块。
- 安装阶段设置过 `XDT_SKIP_AGENT_BIN_INSTALL=1 ELECTRON_SKIP_BINARY_DOWNLOAD=1`，因此不能宣称真实 Electron、Agent 二进制和全部原生辅助程序已准备好。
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

## 尚未验收

真实桌面 UI、系统浏览器登录、真实网关与模型调用、完整 macOS/Windows/Linux 安装包、签名和更新交付、跨平台 CI、移动端。上线前还需正式域名、部署环境、模型元数据、账户策略和法律/客服入口。未配置的自有服务不会回退到原产品服务。
