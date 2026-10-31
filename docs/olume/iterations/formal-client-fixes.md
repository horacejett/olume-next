# 正式客户端通用修复候选（R03）

核验日期：2026-10-31（Asia/Shanghai）。工作目录 `/Users/horacejett/Documents/OLume-next-worktrees/feature-parity`，候选分支 `codex/formal-client-fixes`。正式基线 `d6f5ebc000a4048ef5a6936c63d47f7a73e99915`；演示来源快照 `03294ee9aa94092853967dcbcc027ab59441a529`。本批代码与下述合成验收已完成，待总控审查合入；正式安装包、原生实际交互和跨平台运行尚未验收，不能宣称完整产品交付。

桌面版本从 **0.0.14 升为 0.0.15**，没有沿用演示分支的较低版本。根版本、锁文件、CHANGELOG、PROJECT-STATE、NEXT-PHASE、ACCEPTANCE 与公共视觉文档由总控串行整合，本分支只维护本报告和产品/测试文件。

## 1. 来源、许可与源码映射

本批逐文件回收内部演示修复，没有整体 cherry-pick 演示提交。原始上游仍为 `https://github.com/makecindy/cindy` 的 **v0.1.115 / `6e12261af3121a1fc8f56a23481f3b99bb32787c`**，没有升级上游。客户端 Apache-2.0，现有 LICENSE、NOTICE 和第三方声明保留；随包 CLI 各自许可不由客户端许可替代，打包保留完整目录中的许可文件。来源事实以本地锁定 Git 对象、源码与既有 [基线映射](../../upstream-parity/BASELINE.md) 为依据。

表中 `D` 表示 `apps/desktop`。以下来源提交均来自同一 OLUME 仓库，来源与目标路径相同，新增路径单列；状态描述相对演示源码的采用方式。品牌差异相对原始 Cindy 上游属于既有维护者授权的 intentional-divergence。

| 来源提交 | 行为 → 来源链 → OLUME 实现/测试 | 最终实施状态 |
| --- | --- | --- |
| `4620dd4c976af6981fe3f97202eff506eea78672` | `scripts/ensure-agent-binaries.mjs` 固定版本准备 → 新 `D/forge-agent-runtimes.ts` → `forge.config.ts` prePackage/extraResource → `resources/tools/agent-runtimes` → 新 `main/agent-binaries/bundled-runtime.ts` 与 `index.ts` → `bootstrap-electron.ts` 启动/进度、maker-host 获取受管路径；`startup-policy.test.ts` 与新增 `bundled-runtime-packaging.test.ts` | **adapted-port**：移植完整目录、manifest 和启动读取，保留正式分支已安装版本、更新检查及显式 Pi 选择；没有采用演示无条件随包优先策略 |
| `1aa695853b02d1d6571a9e89ab78d44a82e239b7` | Forge 编译辅助程序 → `packages/remote-credentials-native/Sources/DesktopNativeCaller/DesktopNativeCaller.swift` → remote-desktop 输入；`scripts/__tests__/brand-identity-sync.test.mjs` | **direct-port**：调用者身份限定改为 `com.olume.next` / `com.olume.next.cn`；审计令牌、stdio、uid/父进程、Team ID、Main 可执行文件、hardened runtime 与密封资源验证保持 |
| `9110c53b6ff1c10a963d244207851a986bf28cd4` | `main/menubar/{snapshot,logos,MacMenubarNativeHost}.ts` → helper 协议 → `native/menubar/macos-menubar-helper.swift` → 新增三档 template PNG；Forge 与开发资源复制；helperProtocol / snapshot 测试 | **direct-port**：原生状态栏与面板内品牌标志使用 18pt 圆环 template，AppKit 按系统主题着色；原 `cindy:mark` 协议、生命周期与设置保留 |
| `e17dcf838500c82af8f5225c16c26dcee531f804` | `LoginHandoffContext` / `LoginBrandStage` → LoginPage / SplashScreen 共用素材和转场；LoginPage.harness / LoginHandoffContext 测试；新增 login-brand 预览 | **adapted-port**：复用圆环与紧凑几何；预览改为正式自有账户能力，未带入演示手机号/社交登录定义；转场状态机、资产就绪与失败恢复保持 |
| `4215e24b5b73760f66a4c2fb773bb9baee2bbc4a` | `releaseNotesService.ts` → Electron net.request；releaseNotesService 测试 | **direct-port**：CDN 空值/空白值先返回 null，版本页和索引均不发请求；不改应用更新器、渠道、非空地址的原有缓存/错误语义 |
| 同上 | `heartbeatService.ts` → heartbeat-client；heartbeatService 测试 | **intentional-divergence**：不回收演示旧守卫。正式已有空端点、owner/region/endpoint 和待切号边界复核，保留并回归验证，防止覆盖后退化 |
| 同上 | `applicationMenuLabels.ts`、`ConnectProviderCard.tsx`、`MyDevicesPanel.tsx`、`RetiredFeatureDetail.tsx` → 既有导航/详情 | **adapted-port**：原生 CLI 对话框、推荐行兜底名、退役内置功能宿主文案使用 BRAND_NAME；设备列表只标本机 OLUME 版本，远端保留 v版本，用户设备名不改 |
| 同上 | botDisplayName、插件列表/详情作者与说明重写 | **intentional-divergence**：不移植名称猜测和作者隐藏。正式 `main/localDb/ipc/bots.ts` 已用 BRAND_NAME 创建默认伙伴，既有 `botCanonicalSession.test.ts` 有对应断言；已存伙伴名、第三方作者/说明保持原文，避免把用户内容和来源误作品牌残留 |
| 本次截图发现，正式基线的内置模型标识链 | `ProviderLogoMark`、`ProvidersSection`、`ModelSelector.ModelIconMark` 原使用 XDIncMark → 新 `OlumeMark` 复用现有 `assets/olume-symbol.png`；ProviderLogoMark、模型选择及供应商测试与 client-brand 预览 | **intentional-divergence**：按维护者补充要求修复实际可达入口的旧图形；移除旧组件，圆环按正方形尺寸显示，内部 `xd` / `cindy` 图标键和第三方 Logo 均不改。没有扩展全仓品牌审计范围 |

## 2. 运行时边界与差异

打包只读取目标 `platformKey` 的固定目录：Claude `apps/claude-code-bin`、Codex `apps/codex-package-bin`、Pi `apps/pi-bin`。Codex 保留 package JSON、code-mode-host 和 rg；Pi 保留主题 JSON；Windows 可执行文件使用 `.exe`。准备脚本失败、缺版本、缺旁侧文件时中止打包。目标目录先清除旧架构载荷，manifest 最后写入。启动只读取本应用 `process.resourcesPath`，核对架构、版本、文件与执行权限，再探测实际 `--version`。

适配处保留以下行为：

- 已安装的受管内核与 Linux 原有本地路径继续优先；随包资源只补首次安装的本地入口，开发目录查找保持原链。
- 显式 `checkForUpdates` 和宿主升级标记仍走正式 manifest/provisioner 仲裁，下载失败仍报告失败并可重试。随包版本不强行参与该仲裁，也不借此修改应用更新政策；相应场景在 CDN 不可用时仍可能失败，这是保留的正式策略，不能声称所有更新场景均离线可用。
- 显式选择的 Pi 版本在有完整随包资源时可离线恢复，状态展示实际选择的版本/路径。未提供随包资源时仍保留原正式离线策略。
- 随包版本探测失败/取消不报就绪；失败状态沿现有进度 IPC 推送，后续重试可恢复。没有另建 UI 下载状态机。
- macOS CI 签名代码仅给 `agent-runtimes` 中的 Mach-O 沿用已有 helper entitlement，以满足内核执行要求；其他 tools 沿原规则。没有实际执行签名，也没有放松原生调用者校验。

回退方式：本候选可整体 revert，恢复正式基线的资源和启动路径；无 schema、配置或用户数据迁移。若只回退随包策略，应一并回退 Forge staging、runtime 入口及签名分支，不能留下只有资源或只有入口的半套实现。若回退图形，可独立回退组件和对应素材，不触及账户与用户头像。

## 3. 资产来源与用户内容

登录圆环与原生 template 来自内部演示提交，上溯旧 OLume 源资产 commit **`4de146addfd08b27c2af2e6766ceb43096cb6362`** 的 `apps/electron/resources/olume-logos/`。没有生成或重绘图像。原始来源说明与授权沿既有 OLUME 资产记录保留。

| 目标资产 | SHA-256 |
| --- | --- |
| login/hero.png、hero@2x.png（源 olume-cool.png，1024²） | `107a281d87adde62b819585337d66a0de6c89923ea5e3dce4b0bb8aefc92c5a3` |
| native/menubar/iconTemplate.png（22²） | `22f3be2663ee0704c7d41992ebee10d9f0d67d0e7b75e4d25a4c2d660a000819` |
| native/menubar/iconTemplate@2x.png（44²） | `cf72fde77ef0eeab5b65286e3f35a090fae0cfc5ce52e4c33bb51461d6d64696` |
| native/menubar/iconTemplate@3x.png（66²） | `f6538a81fc2f10f28d0f3320572b0b761fb3ec54637921a97cd12fb7c7712095` |
| renderer/assets/olume-symbol.png（正式基线已有，本次只复用） | `40650cd15b0cb2de4d88c24bca9a2d3bec470be6975b63f3e5eed70d2466aa17` |

Notionists 30 款本地头像、既有品牌头像选项与商务/政务/科技背景保持；自定义头像、用户图片、伙伴名和设备名没有覆盖。没有批量改协议 ID、包作用域、历史迁移键、许可证、作者或第三方品牌。

## 4. 验证记录

所有命令在本候选工作树执行，环境为 macOS arm64、Node 22.22.3 / pnpm 10.33.2。未安装新依赖。临时过程材料在 `.codex-audit/formal-client-fixes/`，以下正文是可提交的关键证据。

### 4.1 先复现，再移植

产品修改前把最小回归放到正式基线运行：startup-policy + releaseNotes 共 **6 失败 / 28 通过**，复现随包启动、离线 Pi 选择、异常语义和空 CDN 缺口；身份门禁 **1 失败 / 7 通过**，定位原生 helper 仍写旧 bundle ID。实施后上述回归转绿。

过程中修正了合成 Claude gzip 夹具后缀、一个 TypeScript options 联合类型和预览缺少 Router 的夹具问题。最初误用 `node --test` 跑两个 Vitest 打包文件导致 runner 解析失败，已改用下述 Vitest 命令通过；没有修改运行器或放宽断言掩盖问题。

### 4.2 定向行为与门禁

```sh
pnpm --dir apps/desktop exec vitest run \
  src/main/agent-binaries/__tests__ \
  src/main/menubar/__tests__/helperProtocol.test.ts \
  src/main/menubar/__tests__/snapshot.test.ts \
  src/main/__tests__/heartbeatService.test.ts \
  src/main/__tests__/releaseNotesService.test.ts \
  src/main/__tests__/applicationMenuLabels.test.ts \
  src/main/__tests__/manifestService.test.ts \
  src/renderer/components/login/__tests__/LoginPage.harness.test.tsx \
  src/renderer/contexts/__tests__/LoginHandoffContext.test.tsx \
  src/renderer/__tests__/myDevicesPanel.test.ts \
  src/renderer/__tests__/connectProviderCard.test.tsx \
  src/renderer/features/plugin/__tests__/RetiredFeatureDetail.test.tsx \
  src/renderer/__tests__/olumeTapdbDisabled.test.ts --maxWorkers=2
```

结果：**26 文件，322 通过、1 跳过，5.60s**。跳过项为原有 `pi-self-update.test.ts` 的真实官方二进制在线 smoke（未设置 `CINDY_PI_BINARY_UPDATE_SMOKE=1`）；不把该项计为通过。新增打包测试文件与 startup-policy 单独合跑 **34/34，0.595s**，在新增单文件 5 秒预算内。覆盖正常启动、旁侧资源缺失、架构不匹配、版本错误、取消/重试、已安装版本、Pi 选择及重启恢复、显式升级失败和重试；使用合成文件与假网络，没有执行真实内核。

```sh
pnpm --dir apps/desktop exec vitest run \
  scripts/runtime-deps-packaging.test.mjs \
  scripts/native-deps-packaging.test.mjs --maxWorkers=2

pnpm --dir apps/desktop exec vitest run \
  src/renderer/components/icons/__tests__/ProviderLogoMark.test.tsx \
  src/renderer/__tests__/modelSelectorTriggerVariant.test.ts \
  src/renderer/__tests__/providersSectionAssetModule.test.tsx \
  src/renderer/__tests__/providersSectionDeepLink.test.tsx --maxWorkers=2

node --test scripts/__tests__/brand-identity-sync.test.mjs
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
pnpm check:dev-docs
git diff --check
```

结果依次为：打包 **21/21（2 文件，0.331s）**；图标/模型选择/供应商 **143/143（4 文件，6.06s）**；身份 **8/8**；测试卫生 **363 文件通过**；开发文档 **10/10**；diff 无空白错误。行为与打包/身份累计 **494 项通过、1 项原有 smoke 跳过**，不含 UI 组合和重复定向运行。

### 4.3 类型、原生源码与构建

```sh
pnpm --filter desktop typecheck
xcrun swiftc -typecheck -module-cache-path .codex-audit/formal-client-fixes/swift-module-cache \
  packages/remote-credentials-native/Sources/DesktopNativeCaller/DesktopNativeCaller.swift
xcrun swiftc -typecheck -parse-as-library -target arm64-apple-macos14.0 \
  -module-cache-path .codex-audit/formal-client-fixes/swift-module-cache \
  apps/desktop/native/menubar/macos-menubar-helper.swift
pnpm build:bundles
```

首次修正测试 options 类型后，完整 desktop typecheck 通过；末次图标修改后的完整类型复核也退出 0（`typecheck-final.log`）。两个 Swift typecheck 均退出 0，未执行辅助程序。源码 bundle 构建成功（`build.log` 的 `OLUME_BUNDLES_BUILD=passed`），包含本批原生/运行时/登录修复；末次模型图标补漏在此构建之后，已由正式模块的 Chromium/Vite 预览构建与相关测试覆盖，不把早一次 bundle 冒充最终图标版本。原有动态/静态混合导入及大 chunk 警告仍在，没有改打包策略来消除警告。

### 4.4 Chromium 视觉验收

先执行 `pnpm ui:check --changed=d6f5ebc000a4048ef5a6936c63d47f7a73e99915 --theme all --engine chromium`，4 个自动发现的登录组合通过，查看 overview 后为未覆盖入口增加专用夹具。最终显式矩阵：

```sh
pnpm ui:check --page login-brand --case all --theme all --locale all \
  --viewport 1280x800,720x600 --engine chromium \
  --output .codex-audit/formal-client-fixes/login-ui
pnpm ui:check --page client-brand --case all --theme all --locale all \
  --engine chromium --output .codex-audit/formal-client-fixes/client-ui-final
```

- 登录/加载：两场景 × 两主题 × 五语言 × 两尺寸，**40/40**。
- 其他入口：图标、连接引导、设备、退役功能四场景 × 两主题 × 五语言，**40/40**；1040×760。真实 OlumeMark、ProviderLogoMark、ModelIconMark 保持各使用尺寸为正方形且图片加载成功，第三方三种 Logo 保留。ProvidersSection 仅共用图标尺寸及相关交互单测，未声称整个设置页真实交互完成。
- 已目视检查登录 `login-brand-zTWdFz/overview-4.png`、`overview-7.png` 及初次变化总览，确认圆环与登录面板不重叠；最终 `client-brand-zQ31sm/overview.png`、`overview-2.png`、`overview-3.png`、`overview-7.png`，确认浅深色图标、推荐行与退役详情。设备页前一轮 `client-brand-AhSE56` 总览已目视，最终自动断言继续通过：`Cindy — 用户设备名` 保持，只有本机版本显示 OLUME。
- 预览使用合成设置/目录，所有写入和登录动作禁止；没有真实账户、远控、插件安装、云服务或付费模型调用。以上 **80 组合** 不包含重复首轮/失败夹具运行，不能代替真实 Electron 截图。

## 5. 简化复核、边界及下一动作

已按 code-simplifier 复核本次改动：打包与运行时共用文件契约，保留原 provisioner / 更新仲裁，复用单一 OlumeMark 和现有品牌素材；没有新依赖、新状态框架或顺带架构重构。失败状态与恢复分支保持显式，未以减少代码为由删异常处理。

正式账户、旧数据只读导入与暂停调度、TapDB 禁用、自有云配置保持。演示端点、启动器、profile、凭据、临时条款、演示更新策略均未引入；没有修改旧 OLume 仓库或实际用户数据。未合入 ASR、未升级上游、未部署服务。云开发由独立服务分支承接。

未验证项分别保留：

1. **not-started：正式安装包验收。** 没有运行 Forge 安装包准备、安装、签名、启动 Electron 或正式内核；安装体积、签名后 `--version`、真实远控身份与菜单可见性需后续获准实测。
2. **not-started：Windows/Linux 原生与 CI 验收。** 本次覆盖五种平台 key 的目录、`.exe`、架构闭包及现有打包测试；它们运行在 macOS 合成文件系统上，不是相应平台的进程、Shell、安装包或 CI 实测。macOS 也只完成 Swift 源码检查和 Chromium 组件验证。
3. **not-started：全仓品牌审计及移动端。** 本批交付已发现、可定位的小范围修复，没有把有限入口核验写成全部品牌已完成。
4. **总控合入动作。** 审查候选后同步根版本/CHANGELOG/状态/验收；同步 `docs/design-rules/DESIGN.md` 中旧菜单轮廓、登录构图和内置服务图标说明，以及 `docs/olume/VISUAL-ASSETS.md` 的素材来源。专项目录归属不允许此分支并行覆盖这些正本；本报告已提供具体变化和哈希供整合。

交付补记：最终 desktop typecheck 退出 0，文档门禁 10/10，diff 检查通过。DCO 与远端提交校验在生成提交后记录于交付回复；候选提交自身以 Git 记录为准，避免在文件中预填尚未生成的提交号。
