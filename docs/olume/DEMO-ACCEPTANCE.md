# 2026-10-29 演示候选验收

记录日期：2026-10-28；候选版本根/desktop 0.0.9、maker-shared 0.0.4（首轮构建为 0.0.8）；分支 `codex/olume-demo-cloud`。本地目录 `/Users/horacejett/Documents/OLume-next-demo-cloud`。基线和实施方式见 [源码矩阵](../upstream-parity/DEMO-CLOUD-2026-10-28.md)，启动方法见 [当前状态](PROJECT-STATE.md)。

**结论：代码候选已推送，真实中国大陆桌面已启动并正常登录，手机链路仍待验收。** 维护者明确选择“启动中国大陆版并联调”；未提取或复制已有 token、未调用收费模型、发布安装包或修改旧生产。

## 工具链和检查方式

Node 22.22.3、pnpm 10.33.2，依赖严格沿用锁文件：`pnpm install --frozen-lockfile --prefer-offline`。未升级依赖。以下命令在演示目录运行，日志保存在忽略目录 `.codex-audit/`；源码检查不包含签名、安装或上线。

| 检查/命令 | 结果与证据 |
| --- | --- |
| `pnpm --filter desktop typecheck` | 通过；`typecheck-desktop.log` |
| `pnpm --filter @cindy/maker-shared exec tsc --noEmit` | 通过；`typecheck-shared.log` |
| `pnpm build:bundles` | 29/29 桌面源码目标及既有远程 bundle 构建通过；`build-bundles-final.log`。JSON import attribute 与 bundle size 警告保留 |
| `node --test scripts/__tests__/olume-demo.test.mjs` | 2/2；显式区域、隔离参数及合成宿主环境清理；`test-launch.log` |
| `pnpm --filter @cindy/maker-shared exec vitest run src/__tests__/olumeBundledEndpoints.test.ts src/__tests__/clientEndpoints.test.ts` | 76/76；真实随包清单、同区信任域及错误边界；`test-endpoints.log` |
| `pnpm --filter @cindy/maker-shared exec vitest run src/__tests__/clientEndpointResilience.test.ts` | 40/40；网络/缓存/区域恢复，仍保留 bundled 硬边界；`test-resilience-final.log` |
| Desktop `manifestService` / `updateService` | 115/115；生产常量确认为禁用，覆盖三平台检查、启动补丁、Agent 更新、重启、beta、下载和缓存；`test-update-final.log`（另含设备名 12 项，共 127/127） |
| Desktop `deviceName` / `appCapabilitiesIpc` / `olumeAnalyticsDisabled` / `olumeTapdbDisabled` | 17/17；`test-desktop.log`。同一日志另含上述 115 项，不重复累计 |
| Auth client `client.test.ts` | 56/56；`test-auth.log` |
| Device Link `client` / `remoteDesktopIce` / `remoteDesktopIceConfig` / `invokePolicy` | 360/360；断链、重试、权限和 ICE 合成合同；`test-device-link.log` |
| Desktop 远控 `permissions` / `inputPermission` / `authentication`、云伙伴 `homes`、登录 `LoginPage.consent` / 区域 harness | 81/81；`test-phone-boundaries.log`。不代表手机真实权限/画面成功 |
| Desktop `authLoopbackCallback` / `authHostedCallback` / `authRealmPolicy` / `devCliFlags` | 76/76；`test-auth-startup.log` 中这四个文件通过；该轮缓存两文件曾失败，已单独修复复测 |
| Desktop `endpointManifestCache` / `endpointManifestLoader` | 50/50；`test-cache-final.log` |
| `node --test scripts/__tests__/{restart-desktop-remote,desktop-dev-region,endpoint-consistency,brand-identity-sync}.test.mjs` | 104/104；`test-scripts.log` |
| `pnpm check:brand-terminology` | 通过；`check-brand.log` |
| `pnpm check:endpoints` | 通过；`check-endpoints.log` |
| `GITHUB_BASE_REF=codex/olume-demo-cloud pnpm check:test-hygiene` | 通过，364 个文件未超基线。运行时远端 ref 为锁定的 `390e92f…`；未改 baseline；`check-hygiene.log` |
| `pnpm check:dev-docs` | 归档链接修复后通过；`check-docs-final.log` |
| `pnpm ui:check --changed=390e92f0c793091780f4475128237a8fd1e0653d --theme all --engine chromium` | 244/244；`ui-changed.log`，图片在 `artifacts/ui-check/changed-9RmfBF/`。另跑设备选择器 Light/Dark 2/2，见 `.codex-audit/ui-device/` |

Desktop Vitest 命令前缀为 `pnpm --filter desktop exec vitest run`，后接上表对应源码同目录的 `__tests__/*.test.ts`（登录同意为 `.tsx`），均使用 `--maxWorkers=1 --minWorkers=1`。Auth client / Device Link 用各自包的 `pnpm --filter <package> exec vitest run`。完整日志保留实际用例名与结果；不将重复执行累计成不同测试数量。

可复用的关键行为复测命令（类型检查、源码构建和 UI 命令见上表）：

```bash
pnpm --filter desktop exec vitest run src/main/__tests__/manifestService.test.ts src/main/__tests__/updateService.test.ts src/main/device-link/__tests__/deviceName.test.ts --maxWorkers=1 --minWorkers=1
pnpm --filter desktop exec vitest run src/main/__tests__/endpointManifestCache.test.ts src/main/__tests__/endpointManifestLoader.test.ts --maxWorkers=1 --minWorkers=1
pnpm --filter desktop exec vitest run src/main/__tests__/authLoopbackCallback.test.ts src/main/__tests__/authHostedCallback.test.ts src/main/__tests__/authRealmPolicy.test.ts src/main/__tests__/devCliFlags.test.ts --maxWorkers=1 --minWorkers=1
pnpm --filter desktop exec vitest run src/main/remote-desktop/__tests__/permissions.test.ts src/main/remote-desktop/__tests__/inputPermission.test.ts src/main/remote-desktop/__tests__/authentication.test.ts src/main/companion-cloud/__tests__/homes.test.ts src/renderer/components/login/__tests__/LoginPage.consent.test.tsx src/renderer/components/login/__tests__/LoginPage.region.harness.test.tsx --maxWorkers=1 --minWorkers=1
pnpm --filter @cindy/auth-client exec vitest run src/__tests__/client.test.ts
pnpm --filter @cindy/device-link exec vitest run src/__tests__/client.test.ts src/__tests__/remoteDesktopIce.test.ts src/__tests__/remoteDesktopIceConfig.test.ts src/__tests__/invokePolicy.test.ts
```


## 公开接口与原生检查

- 2026-10-28 17:53（Asia/Shanghai），无凭证 GET 两区公开 providers：200；设备目录无认证：401。实际 `providerConfigSchema` 与 `parseClientEndpointManifest` 均成功解析两区响应（4 项），时间与结果在 `.codex-audit/public-check.json`、`public-parser.log`，清单哈希见源码矩阵。没有用户 token、账号配额或模型调用。
- macOS arm64：按生产源码列出的 xcrun/clang frameworks 编译 `macos-capture.m` 成功；按 inputHost 的 development caller verifier + `macos-input.swift` 拼接方式，使用 `swiftc -D DESKTOP_INPUT_DEVELOPMENT -O` 编译成功。输出在 `.codex-audit/native/`，没有执行 helper 或触发录屏/辅助功能授权。
- Swift 原有 `activateIgnoringOtherApps` 弃用与冗余类型判断警告保留。编译不代表真实屏幕、输入、TCC 权限成功。
- Windows/Linux 仅静态核对原平台路径、Shell/辅助进程、Forge 打包资源分支，并运行平台 mock 测试；未制作/运行安装包，未做各系统真机验收。
- UI 自动检查使用合成 fixture，已查看总览及设备选择器 Light/Dark；未逐张人工目检 244 个状态。设备选择器 fixture 自定义伙伴名仍为 Cindy，不能据此替代真实 OLUME 品牌验收。

## 已处理的检查失败

1. 区域信任域恢复 Cindy 后，旧测试夹具仍写 OLUME 域导致缓存/恢复断言失败；只对齐允许域夹具，跨区、第三方、伪后缀拒绝测试保留。最终缓存 50 项与恢复 40 项通过。
2. 文档归档引用主线后续文件，0.0.7 分支不存在；改为锁定主线提交的来源链接，未把后续功能搬入演示版。
3. 卫生门禁默认查 `origin/main`，本仓远端没有该分支；显式用演示起点 remote ref 进行同一基线检查，没有改检查器或放宽门禁。
4. UI 检查首次未找到默认 base，改用明确的 `390e92f…`；原生 helper 首次路径误指 desktop/node_modules，按仓库 hoisted node_modules 修正后成功。

## 首次实机阶段记录（截至 0.0.9，已被下方 0.0.10 结果更新）

| 环节 | 状态 | 验收动作 |
| --- | --- | --- |
| 独立桌面启动与品牌 | 部分通过 | 18:17 使用 demo 入口启动 CN，返回 `DESKTOP_DEV_VERDICT=ready`；独立 profile，0.0.8 / `75995d867`，目检 OLUME 字标与头像。背景切换尚未实测 |
| 正常登录/条款/回调/恢复 | 部分通过 | 初始为 CN 登录页，随后进入已登录工作台；登录/条款由维护者操作，未读取凭据；恢复启动后登录保留 |
| 手机发现与任务控制 | 待手机确认 | 桌面本机 `OLUME Demo PC CN` 显示已连接；本机控制开关初始关闭，随后已开启且重启后保留。目录中的 iPhone 检查时离线，尚未证明手机端成功 |
| 流式、权限、取消、重试 | `not-started` | 明确模型与费用上限后验证；自动测试不替代收费真实调用 |
| 屏幕画面与输入 | 权限就绪，实测待完成 | 设置页显示录屏/辅助功能已授权、允许远程桌面开启；实际手机画面、鼠标、键盘及停止控制未验证 |
| 断网/桌面重启/蜂窝网络 | 重启恢复部分通过 | 原进程退出后标准入口恢复 ready，登录/设备身份/开关保留，relay 再次已连接；手机链路、断网及蜂窝网络 ICE/TURN 未验证 |

独立 profile 只隔离本机演示数据；同账号云数据仍共享。`--isolated-auth` 隔离并重置演示 Codex 授权，不等于所有全局 CLI/技能目录完全隔离；上游 Claude CLI 仍可自动检查本机订阅状态，不声称它受 Codex 沙箱隔离；不选择旧工作区或本机订阅、不安装/删除全局技能。现成手机 App 的统计不由本仓控制。原更新器、协议、数据库与迁移保留，但本分支应用更新/热更常量硬禁。

按 code-simplifier 完成本批复核：保留原服务与合同，只增加清楚的策略守卫及一个复用标准 runner 的启动器；调整 import 位置和设备名回退保持原语义，不新增平行远控/认证架构。回退为停止演示进程、使用主线独立目录；后续若删除演示云对象，必须精确核对本次设备和任务。

实机启动日志 `.codex-audit/demo-launch-cn.log`：`ready`，pid 81980，region cn，commit `75995d8674c8bb553ffd1068adf9f153628c8d73`。标准 runner 仅准备本 checkout 的 Electron native cache，保留其他 checkout 的 14 个开发进程；未把 Node/Electron ABI 重建误作依赖版本升级。实际画面含同账号已有云数据，不将截图或账户标识提交 Git。

## 0.0.9 追加验证

- `pnpm --filter desktop exec vitest run src/renderer/__tests__/myDevicesPanel.test.ts src/renderer/__tests__/myDevicesModel.test.ts --maxWorkers=1 --minWorkers=1`：19/19，通过原设备身份合同验证本机 OLUME 与其他客户端 Cindy 描述；`test-device-brand.log`。
- `pnpm --filter desktop typecheck`：通过，`typecheck-device-brand.log`；code-simplifier 复核仅改展示分支，未改协议、控制状态或权限。
- `pnpm ui:check --changed=75995d8674c8bb553ffd1068adf9f153628c8d73 --theme all --engine chromium` 报 MyDevicesPanel `UNCOVERED`；追加 `pnpm ui:check --entry .codex-audit/my-devices-ui.tsx --theme all --engine chromium --output .codex-audit/ui-my-devices`，使用真实组件和合成设备，Light/Dark 2/2 通过并目检。总览 `.codex-audit/ui-my-devices/entry-MKTQm1/overview.png`，无私有账号数据。
- 实际本机设置页已确认 `OLUME Demo PC CN · OLUME 0.0.9 · 已连接`，两项控制开关开启、录屏及辅助功能显示已授权。正式 iPhone 报告客户端版本 0.1.0，目录查询时离线；与当前源码基线的真实兼容性尚未验证。
- 首次桌面进程曾退出，原因未确认（不能据此断言产品崩溃或用户退出）；标准入口恢复启动后 ready，pid 84702，见 `.codex-audit/demo-relaunch-cn.log`。0.0.9 在提交前工作树启动，运行时构建标识仍显示父提交 `75995d867`。
- 保留限制：CDN/heartbeat 地址为空，原 release-notes/heartbeat 路径在开发日志中出现 Invalid URL 警告；没有因警告恢复更新源或心跳。版本日志在线入口不纳入本次演示成功范围。

## 0.0.10 桌面云能力验收

维护者已结束手机范围：远控各项通过，伙伴、合成附件和回复跨端可见；后续只测桌面工作台。原先等待模型预算的条件已由维护者明确使用余额测试的授权满足。

完整能力结果、失败和未验证项见 [DEMO-CLOUD-VALIDATION](DEMO-CLOUD-VALIDATION.md)。默认名字、插件产品说明、设备版本与原生菜单按 OLUME 展示；用户内容、来源与协议标识不改。

- 空心跳/空 CDN：先用新增最小回归复现 2 项失败，再修复；`heartbeatService` + `releaseNotesService` 共 17 项通过（0.812s）。
- 名称、插件说明、菜单与组件定向回归 8 文件 96/96；desktop 类型检查通过，详细命令与日志见云能力验收。
- `pnpm ui:check --changed=HEAD --theme all`：16/16，通过并查看三张 overview；自动覆盖伙伴侧栏与设备选择。插件/引导/设置部分仍标 UNCOVERED，另用实际桌面核对可达页面，不冒充全覆盖。
- 真实云数据/账号标识/余额/任务 ID 不进入 Git。没有部署、打包发布或生产修改。

0.0.10 标准入口再次返回 ready，登录、伙伴/群聊、合成附件历史与插件安装保留；空心跳/CDN Invalid URL 均为 0。Art 测试后停用，内置图像仍可用。

## 0.0.11 macOS DMG（2026-10-29，已停用）

更正：下列 smoke 仅验证数据库，未覆盖环境初始化。此包遗漏 Agent 内核，在空 CDN 配置下完整首次启动失败；使用下方 0.0.12 修复版。

维护者要求打 macOS DMG。沿用已验收中国大陆演示分支，当前宿主为 Apple Silicon，仅制作 ARM64：

- 源码：`e17dcf838500c82af8f5225c16c26dcee531f804`；Electron `42.11.12`、应用 `0.0.11`、Bundle ID `com.olume.next.cn`。本条之后的文档提交不改变包内源码。
- 产物：`apps/desktop/release/artifacts/cn/0.0.11/darwin-arm64/OLUME-0.0.11-cn-arm64.dmg`；元数据同目录 `build-info.json`，另复制到维护者下载目录。
- 大小：`236031296` 字节；SHA-256：`bf640b1066ae9c74e244dc01a753ad31f40a1dc407ddf63b258c648774725502`，下载目录副本校验一致。
- 包内为 `OLUMENextCN.app`（显示名 OLUME）与指向 `/Applications` 的快捷入口。应用使用既有 `writeMacEntitlements` / `adhocSignMacApp` 做 ad-hoc 本地签名，未做 Developer ID 公证；未制作 Intel、Windows 或 Linux 包。

构建使用既有 `pnpm --dir apps/desktop package --platform darwin --arch arm64`，环境由 `desktopClientBuildEnv({allowEnvOverride:false,authRegion:'cn'})` 生成，并设置 `APP_VERSION=0.0.11`、`CINDY_AUTH_REGION=cn`、`NODE_ENV=production`、空 `XDT_LOG_UPLOAD_TARGET` 与空 `CINDY_WEBAUTHN_APPLE_TEAM_ID`。原生工具、全部生产 Vite 目标、原生依赖及第三方声明均经 Forge 正常生成；未更换依赖版本。TapDB、应用更新/热更维持关闭，未上传发布服务。

首次打包因 node-gyp 下载头文件连接超时失败；从 Electron 官方 `www.electronjs.org/headers/v42.11.12/` 获取 tarball 与 `SHASUMS256.txt`，SHA-256 `8794961c57530942cbad83da5264f3e6076d7ef9920bddfa9c584353bb90ab2a` 核对一致，使用 node-gyp `install --target=42.11.12 --tarball=… --devdir=~/.electron-gyp --ensure` 填充缓存后重跑通过。

验证结果：

- `XDT_MIGRATION_BASE_REF=390e92f0c793091780f4475128237a8fd1e0653d pnpm --dir apps/desktop db:validate`：6 步通过，130 条迁移、45 个 CommonJS 配套脚本。默认本地 main 已前进到 `88e9cfbbb1` 并新增 0130–0133，对旧演示分支默认检查会报告这四项缺失；本次明确以原演示基线复查，未复制、改写主线迁移，也不宣称是新版主线安装包。
- `verifyPackagedDrizzle`：包内迁移 SQL、journal 与配套脚本完整。`codesign --verify --deep --strict`：应用及挂载后的副本通过；`lipo -archs` 为 `arm64`。
- `node scripts/smoke-packaged.mjs --platform=darwin --arch=arm64 --app-name=OLUMENextCN`（desktop 目录）：临时 userData 启动退出码 0；`ok=true`、`schema_version=129`、sessions/messages 为 0、migration_meta 为 6；测试目录由脚本清理，未操作演示账号。
- ASAR 核对：版本及 sourceCommit 一致；浅色圆环 SHA-256 与旧版原图一致；未包含 `.env`、日志、`.git` 或 `.codex-audit`。
- `hdiutil create -format UDZO -imagekey zlib-level=9` 生成 DMG；`hdiutil verify`、只读挂载、Applications 链接、架构与签名复查通过；随后卸载。

日志保存在忽略目录 `.codex-audit/dmg-*`；DMG 与构建产物不提交 Git。本次为打包与启动验收，未重新执行登录/模型付费请求或把应用安装到 `/Applications`。

## 0.0.12 完整启动修复与 DMG（2026-10-29）

根因：开发态从工作树读取内核；旧 Forge 包仅附带 ripgrep 等工具，安装态仍向已关闭的 CDN 下载 Claude/Codex/Pi。加载错误为 `manifest_failed`，随后 Maker 未就绪。修复路径及锁定上游映射见 [演示源码映射](../upstream-parity/DEMO-CLOUD-2026-10-28.md)。

- 源码 `4620dd4c976af6981fe3f97202eff506eea78672`，应用 0.0.12、Electron 42.11.12、中国大陆 ARM64；沿用 0.0.11 构建环境和命令，APP_VERSION 改为 0.0.12。
- `pnpm --dir apps/desktop test src/main/agent-binaries/__tests__/startup-policy.test.ts src/main/agent-binaries/__tests__/binary-version-probe.test.ts --maxWorkers=2`：30 项通过，覆盖无 CDN 首启、目录资源缺失、架构拒绝、取消重试、Pi 选择和重启恢复，原 CDN/Linux 策略仍通过。
- `pnpm --dir apps/desktop typecheck`、`GITHUB_BASE_REF=codex/olume-demo-cloud pnpm check:test-hygiene`、固定演示基线的 `db:validate` 通过；按 code-simplifier 复核，共用目录契约，未另造下载器。
- Forge 正常构建，包内 `tools/agent-runtimes/` 为完整目标目录。macOS 签名后真实执行三个 `--version` 均退出 0：Claude 2.1.296、Codex 0.159.2、Pi 1.0.2；`lipo` 都是 arm64，重签保留 JIT 权限。
- 另跑数据库 smoke：退出 0，schema 129、sessions/messages 0、migration_meta 6。此项只代表数据库验证。
- **完整 GUI 验证**：使用普通启动入口、不传 `--smoke-test`，传入新建临时 `--user-data-dir`。日志确认三个随包内核就绪、Maker IPC 注册成功，无 `not provisioned` 错误；界面越过环境检测进入登录页。首次云登录方式请求超时，之后实际窗口已进入 0.0.12 工作台并显示既有演示伙伴；这次网络超时与环境初始化不同，不宣称云服务无波动。Agent 未输入凭据或发起模型请求；应用自身会链接系统共享 CLI 授权，因此空白 userData 不等于系统无任何授权。未复制用户 token。
- GUI 截图和进程/测试目录记录保存在 `.codex-audit/dmg-full-startup-0.0.12.*`；日志在记录中的测试 profile。截图、账号信息和日志不提交。测试窗口期间有用户交互，保留该目录与当前进程，未清除其数据。
- `hdiutil verify`、只读挂载后的 `codesign --verify --deep --strict`、Applications 链接和 arm64 检查通过，验证后卸载。ASAR 版本/sourceCommit 一致，无 `.env`、`.git`、`.codex-audit`。
- 新 DMG 已复制到下载目录；用镜像中的应用替换 `/Applications/OLUMENextCN.app` 0.0.11。先校验新副本再替换，旧应用备份到 `.codex-audit/installed-backup-0.0.11/`，未改原账户数据目录。GUI 证据来自同一签名构建目录，未另开安装目录应用抢占用户当前窗口。

产物：`apps/desktop/release/artifacts/cn/0.0.12/darwin-arm64/OLUME-0.0.12-cn-arm64.dmg`；下载副本 `/Users/horacejett/Downloads/OLUME-0.0.12-cn-arm64.dmg`；498,173,450 字节，SHA-256 `498db1b4b002835a76de8da4f7e753a5d970ebbd0f2f00a4d5743178c882a79f`。元数据在产物目录 `build-info.json`。本地 ad-hoc 签名、未公证，未发布到更新服务。Intel、Windows、Linux 未实机验证。

## 0.0.13 安装版远控权限修复（2026-10-29）

根因有两项：生产原生辅助程序仍只接受旧产品 Bundle ID；0.0.12 又是无 Team ID 的 ad-hoc 签名。辅助程序在读取系统辅助功能权限之前退出，应用将错误映射为“未确认”，因此系统开关打开仍反复提示授权。上游固定 `makecindy/cindy@6e12261af3121a1fc8f56a23481f3b99bb32787c`（v0.1.115，Apache-2.0），完整调用链及实施状态见 [源码映射](../upstream-parity/DEMO-CLOUD-2026-10-28.md)。

- 源码提交 `1aa695853b02d1d6571a9e89ab78d44a82e239b7`；应用 0.0.13、中国大陆 ARM64、Electron 42.11.12。对齐正式区域 Bundle ID，保留 Apple anchor、同团队、runtime、非 ad-hoc、主进程路径、资源封印及 stdio audit token 校验；没有以开发宏绕过生产身份。
- `node --test scripts/__tests__/brand-identity-sync.test.mjs`：6/6；新增行为修复前失败、修复后通过。`pnpm --filter desktop exec vitest run src/main/remote-desktop/__tests__/macosInput.test.ts src/main/remote-desktop/__tests__/permissions.test.ts src/main/remote-desktop/__tests__/inputPermission.test.ts src/main/remote-desktop/__tests__/authentication.test.ts --maxWorkers=1 --minWorkers=1`：35/35。`pnpm --filter desktop typecheck` 通过。使用仓库固定 pnpm 10.33.2，无依赖安装或升级；按 code-simplifier 复核，保留最小改动。
- 使用 0.0.12 的 Forge 环境与命令，将 APP_VERSION 改为 0.0.13。复用 `writeMacEntitlements` 与 `signMacAppWithIdentity`，使用本机已有 Developer ID Application 证书，应用和输入辅助程序 Team ID 均为 `VJJ8TCBAJV`、flags 均含 runtime。未读取或导出私钥，未做公证或上传发布服务。
- `codesign --verify --deep --strict` 对构建包、安装副本及只读挂载副本均通过。签名后执行三个内核 `--version`，均退出 0：Claude Code 2.1.296、Codex 0.159.2、Pi 1.0.2。
- 已安装到 `/Applications/OLUMENextCN.app`，旧应用完整备份到 `.codex-audit/installed-backup-0.0.12/OLUMENextCN.app`。未清除 userData，重启后账号、三个运维伙伴和历史消息仍可见。
- **实际权限验收**：新签名首次启动后辅助功能从旧版“未确认”变为明确未授权。维护者在本聊天确认重新授权后，通过系统设置的文件选择器选定 `/Applications/OLUMENextCN.app`，重新登记辅助功能和录屏权限；系统要求退出并重新打开，照常重启后实见版本 0.0.13、设备已连接、两项均为“已授权”，并显示“系统权限已就绪，可以重新连接”。此状态由生产辅助程序真实回读，不是将界面标志强行改为已授权。
- 同时观察到“iPhone 已连接到 OLUME”提示，本轮没有让维护者重复手机画面、点击、输入测试，也不将该提示等同于完整远控输入验收。系统设置曾缓存本机更新暂存名 `.OLUMENextCN-0.0.13-installing.app`；通过文件选择器明确选中正式路径，Launch Services 正式路径与品牌名已核对，实际授权有效。未修改 TCC 数据库或重置其他应用权限。
- DMG 沿用系统 `hdiutil create -format UDZO -imagekey zlib-level=9`，随后 Developer ID 签名；`hdiutil verify`、DMG 签名、挂载应用严格签名、Applications 链接、版本检查通过。挂载验证后卸载；下载目录副本 SHA-256 一致。

产物：`apps/desktop/release/artifacts/cn/0.0.13/darwin-arm64/OLUME-0.0.13-cn-arm64.dmg`；下载副本 `/Users/horacejett/Downloads/OLUME-0.0.13-cn-arm64.dmg`；495,028,703 字节；SHA-256 `42bc81101d7ca17b18ad82fb6976cc810322cd3ef6ee9518be91ba83f4446af3`。元数据同目录 `build-info.json`。正式 Developer ID 签名但未公证，Intel/Windows/Linux 未实机验证。

测试、构建、签名、镜像验证日志在忽略目录 `.codex-audit/remote-permission-*`；含账号信息的 GUI 观察和运行日志不提交。源码与验收记录提交，安装包不提交 Git。

## 0.0.14 菜单栏单色标志交付（2026-10-29）

- 源码提交 `9110c53b6ff1c10a963d244207851a986bf28cd4`；中国大陆 ARM64、Electron 42.11.12。原生菜单栏、设置预览、余额产品标志与打开 OLUME 按钮使用旧 OLume 自有单色圆环；Template 着色、18pt、三种像素资源检查通过，来源及哈希见 [视觉素材](VISUAL-ASSETS.md)。
- 30 项菜单栏定向回归、desktop 类型检查、10 项开发文档检查、测试卫生检查、Swift ARM64 编译通过。按 code-simplifier 复核，未新增抽象或依赖；删去失效人物路径与手动主题观察器。
- 首次 Forge 构建因 GitHub HTTPS 拉取 JOSESwift 失败。核对本机缓存 `3.0.0` 与 `Package.resolved` 同为 `c2664a902e75c0426a1d43132bd4babc6fd173d3`，仅本次本地构建 PATH 中的 Swift 包装器增加 `--skip-update --only-use-versions-from-resolved-file`，后续构建通过；未改仓库工具链或依赖版本。完整记录在 `.codex-audit/build-menubar-0.0.14*.log`。
- 复用既有 Developer ID 签名，Team ID `VJJ8TCBAJV`；新旧应用 designated requirement 完全一致。构建包、安装副本和 DMG 挂载副本的 `codesign --verify --deep --strict` 通过。签名后 Claude Code 2.1.296、Codex 0.159.2、Pi 1.0.2 的版本命令均成功。随包资源哈希一致，ASAR 不含 `.env`、`.git`、`.codex-audit`。
- 通过应用菜单正常退出旧版，将旧包保存在 `.codex-audit/installed-backup-0.0.13/OLUMENextCN.app`，安装 `/Applications/OLUMENextCN.app` 并启动。CUA 实见工作台 `CN · 0.0.14`、设备已连接、辅助功能/屏幕录制均已授权及“系统权限已就绪”；未修改账号、伙伴、权限数据库或用户配置。安装版菜单 helper 运行路径与新资源已核对。
- AppKit 浅色/深色离屏图标已目检，证据 `.codex-audit/menubar-0.0.14/icon-theme-check.png`。CUA 读取原生预览面板成功，但面板截图不可用；因此本轮未取得真实系统菜单栏截图，不将离屏图像写成整屏实测。Windows/Linux 未实机验证，路径未改。
- DMG 经 `hdiutil verify`、镜像签名、只读挂载应用签名/版本/资源及 Applications 链接检查；完成后已卸载。下载目录副本 SHA-256 与源文件一致。未公证、未上传发布服务。

产物：`apps/desktop/release/artifacts/cn/0.0.14/darwin-arm64/OLUME-0.0.14-cn-arm64.dmg`；下载副本 `/Users/horacejett/Downloads/OLUME-0.0.14-cn-arm64.dmg`；495,316,372 字节；SHA-256 `794ff80a208f64edde58ec484c519d7a34a5c8cfef0519a9d9c109a06c12aaf8`。元数据同目录 `build-info.json`。
