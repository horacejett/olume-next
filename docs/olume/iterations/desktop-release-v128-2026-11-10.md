# OLUME 桌面发行准备 · v0.1.128 协议注册边界

2026-11-10。客户端输入基线 `160e5a83820234606b057c59c3bd996dbd8e5b6a`，专项分支 `codex/desktop-release-v128`。本批交付未打包桌面不接管系统深链的修复及发行实测步骤。

## 源码与范围

- 正式上游为 `makecindy/cindy v0.1.128 @9d62b213c960c63daa46996de8a606965f2f2299`，2026-11-06 发布，Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。核验时未发布 main 为 `df8d7dd59d3ca82bb9ad46d1445386a8e3db228d`。本批对照 `v0.1.121` 至 `v0.1.128` 的桌面发行链。 [正式标签](https://github.com/makecindy/cindy/tree/9d62b213c960c63daa46996de8a606965f2f2299)
- 原代码按 `process.defaultApp` 选择注册参数。未打包实例无论该字段是否存在都可能把 `olume-next` 的默认处理器替换为临时 Electron。上游提交 `eb5b9b4cd60ecd209d625b19b957fc208807f6ea` 改为 `app.isPackaged` 守卫，打包版注册成功后再写 Windows 显示名。最终标签的完整注册函数及四项原回归用例块逐字一致地引入。 [上游修复](https://github.com/makecindy/cindy/commit/eb5b9b4cd60ecd209d625b19b957fc208807f6ea)
- `direct-port` 注册函数及用例块。`adapted-port` 将测试 mock 合入 OLUME 已有 argv、邀请、供应商导入和保密回归，文档使用 OLUME 独立协议。启动仍由 `bootstrap-electron.ts` 接收 `open-url`、第二实例和冷启动 argv，经 `deepLink.ts` 转到已验证的窗口交接。系统协议继续从 `deepLinkSchemes.ts` 派生，macOS `Info.plist` 仍由 Forge 打包配置声明。打包版在 Windows 使用原有协议范围的 `ApplicationName` helper。
- `not-started` 上游发布手册与打包字节绑定（`28791dcf8d`）、Windows 远控组件静态运行库和新版原生语言资源另行评估。`blocked` Linux ARM64 Beta 及 Windows updater 安装/重试改动属于更新链路，按仓库既定门禁审阅目标、兼容和回退后再实施。 [更新器门禁](../../dev-rules/cindy-updater.md)
- 同一台机器上多个**已打包**的 OLUME 版本仍共享 `olume-next`，系统选择哪个版本需要在并装时核对。此前开发实例留存的错误关联需要从目标打包版重新启动恢复。退出时移除处理器没有恢复前任处理器的保证。 [开发深链与系统关联](../../dev-rules/desktop-development.md#开发深链与系统关联) · [Electron 协议 API](https://www.electronjs.org/docs/latest/api/app#appsetasdefaultprotocolclientprotocol-path-args)

## 已执行的验证

macOS arm64，Node `22.22.3`，pnpm `10.33.2`，Vitest `3.2.7`。先引入四项上游回归，旧实现下两项未打包用例均实际复现关联被替换，打包成功与失败两项通过。引入守卫后执行以下检查。

```sh
pnpm --filter desktop exec vitest run src/main/__tests__/deepLink.test.ts src/main/__tests__/deepLinkWindowsRegistration.test.ts --maxWorkers=2 --reporter=dot
node --test scripts/__tests__/brand-identity-sync.test.mjs scripts/__tests__/package-args.test.mjs
pnpm --filter desktop exec vitest run src/main/__tests__/olumeAnalyticsDisabled.test.ts src/renderer/__tests__/olumeTapdbDisabled.test.ts --maxWorkers=2 --reporter=dot
pnpm check:dev-docs
pnpm --filter desktop typecheck
pnpm --filter desktop exec eslint src/main/deepLink.ts src/main/__tests__/deepLink.test.ts
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
git diff --check
```

深链和模拟 Windows 协议注册 78 项通过，身份与打包参数 23 项通过，TapDB 禁用 2 项通过，文档 10 项通过。desktop typecheck、定向 ESLint、测试卫生检查（363 文件）和差异空白检查通过。按 code-simplifier 复核，注册函数直接沿用上游，留在 Main 现有入口，原有应用身份、解析、Windows helper、IPC 与数据合同保持。文档同步纠正此前 `XDT_TAPDB_DEV` 可启用上报的上游说明，当前 OLUME 的永久禁用守卫仍生效。

## 首次打包、签名与并装验收

以下为执行单，当前证据覆盖源码和合成测试。真实包、签名、公证、系统唤起、安装、升级与回退待验。先确定首发区域和原生平台、受控构建机、独立测试 OS 用户和更新渠道，固定候选提交、版本及端点配置摘要。

1. **本机测试产物。** 获得对应打包授权后，在独立 checkout 和干净发行环境先构建 macOS ARM64 版本无关候选。选择 `cn` 可验证 `OLUMENextCN` 的身份。`--no-sign` 在 macOS 会产生 ad-hoc 签名的 app ZIP。`--skip-smoke` 跳过打包入口内会启动 Electron 的检查，启动单列在下一步。生成目录为 `apps/desktop/release/artifacts/cn/unversioned/darwin-arm64/`。

   ```sh
   node apps/desktop/scripts/package-desktop.mjs --platform darwin --arch arm64 --region cn --no-sign --skip-smoke
   ```

2. **静态核验与签名。** 记录 `build-info.json` 的产品、区域、架构、提交、版本、文件长度、SHA-256 和签名模式。用 `plutil` 核对 app 的 `CFBundleIdentifier` 为 `com.olume.next.cn`、`CFBundleURLTypes` 只有 `olume-next`，用 `lipo -archs` 核对可执行文件。正式版使用固定 `--version`，需要 OLUME Developer ID、Team ID、公证配置及独立地区日志目标。签名公证后执行 `codesign --verify --deep --strict "$APP"`、`xcrun stapler validate "$APP"`、`spctl --assess --type execute "$APP"`。Windows 原生 x64 构建核对安装器、卸载器及内部 exe 的签名，其中安装器可用 `Get-AuthenticodeSignature` 检查签发者和状态。Linux 核对 `dpkg-deb --field` 的包名、架构和摘要。每个平台保存原始退出码与脱敏结果。
3. **并装和唤起。** 使用已批准的打包启动和安装权限，在隔离 OS 用户或 VM 放入新旧版独立安装及合成数据。记录新旧 bundle／exe、profile 与账号身份，再测试冷启动与运行中 `olume-next://focus/release-smoke`。分别在未打包开发版运行、退出后重试，验证链接始终交给选定的打包版。再覆盖登录前暂存、主窗口导航、供应商假 Key 导入预览、旧协议仍交给其原处理方。Windows 检查默认应用、显示名、快捷方式和安装目录，macOS 核对 Finder 与默认协议的目标。包级 smoke 通过后仍需按平台登记这些系统操作结果。
4. **升级与回退。** 首次内测可使用独立的安装包完成升级。将两个已验版本、摘要、签名和独立测试源写入验收表，再演练拒绝错误包、中断、恢复和重启。遇数据格式升级，保留升级前测试快照并验证恢复，旧二进制只读兼容数据。自动更新改动需单独确认。正式更新源和发布凭证须由维护者提供批准的 OLUME 目标，先完成独立环境小范围验收。

首次实测清单保存在 [独立发行与新旧并存准备](release-readiness.md)，客户端与云的综合状态以 [统一交接](../HANDOVER.md) 为准。
