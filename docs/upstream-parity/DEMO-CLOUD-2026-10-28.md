# OLUME 演示云与手机路径源码映射

## 0.0.13 安装版远控身份修复（2026-10-29，本机验收通过）

上游仍固定 `makecindy/cindy@6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。反向核查完整链：`MyDevicesPanel` 权限按钮 → `remote-desktop/index.ts` 的 `DESKTOP_LOCAL.OPEN_PERMISSION` → `permissions.ts` → `inputHost.ts` 的生产辅助程序 `--check` / `--request-permission` → `macos-input.swift` → `DesktopNativeCaller.authenticate()`。应用捕获错误映射为 `unknown`，失败请求仍打开系统设置；因此辅助进程在权限检查前退出会形成反复授权的表象。

| 上游行为及同路径源码 | 实施状态 | 差异、验证与回退 |
| --- | --- | --- |
| 生产调用方身份、同团队与封印：`packages/remote-credentials-native/Sources/DesktopNativeCaller/DesktopNativeCaller.swift` | `adapted-port` | 两个正式应用 ID 改为品牌单点中的 OLUME 身份；保留 Apple anchor、Team ID、非 ad-hoc、runtime、真实主进程路径、资源封印、三条 stdio audit token 验证。身份同步回归修复前失败；正式安装版先返回未授权，重新授权并重启后回读已授权，证明生产辅助程序可通过调用方验证。回退该提交会重新拒绝 OLUME 安装版，不能通过关闭身份检查回退。 |
| 录屏、辅助功能授权 UI、撤销、重试、远控协议与持久化 | `direct-port` | 本批不改默认授权、已有系统权限、远控状态或云协议。0.0.12 实见系统授权 on，而应用 unknown；开发态远控通过不能作为安装版通过。 |
| Forge 生产 helper 编译 → `ci/lib.mjs:signMacAppWithIdentity` → DMG | `adapted-port` | 生产编译，无开发绕过宏；应用与辅助程序由同一 Developer ID 团队签名，保留 runtime。应用及挂载副本严格签名验证通过；DMG 使用既有 hdiutil 路径生成并签名，无新增依赖。完整命令和产物见演示验收记录。未公证，未发布。 |

本轮只修 macOS 安装版身份适配。源码许可证与 NOTICE 保持；没有迁入新上游版本，没有修改 Windows/Linux 的路径或实现，两个平台未实测。

验证：`node --test scripts/__tests__/brand-identity-sync.test.mjs`（6/6）；`pnpm --filter desktop exec vitest run src/main/remote-desktop/__tests__/macosInput.test.ts src/main/remote-desktop/__tests__/permissions.test.ts src/main/remote-desktop/__tests__/inputPermission.test.ts src/main/remote-desktop/__tests__/authentication.test.ts --maxWorkers=1 --minWorkers=1`（35/35）；`pnpm --filter desktop typecheck`（通过）。实机为安装路径 `/Applications/OLUMENextCN.app` 的 0.0.13，重启后录屏和实际输入辅助程序均回读授权；只验证本次权限链路，未冒充手机画面、点击、输入重测。源码提交、DMG 校验与限制见 [演示验收](../olume/DEMO-ACCEPTANCE.md)。

核验日：2026-10-28（Asia/Shanghai）。来源 `https://github.com/makecindy/cindy`，tag `v0.1.115`，commit `6e12261af3121a1fc8f56a23481f3b99bb32787c`；Apache-2.0，根 LICENSE、NOTICE 和第三方声明保留。OLUME 起点 `390e92f0c793091780f4475128237a8fd1e0653d`，不升级上游。源码同路径整体导入；本批不是依据截图重新实现远控。入口以实际 0.0.7 为准，没有新增主线 gateway-binding 入口。

## 固定服务来源

本次无凭证重新 GET `https://hotfix.cindy.com.cn/cindy/endpoint.json` 和 `https://hotfix.cindy.app/cindy/endpoint.json`，只选择 auth/callback、device-link、model-access、oss、voice、OAuth broker、plugin、cindySkillHub、chat、website。SkillHub 固定为当前公开的 `cindy-skill-hub.*`。保留 `region` 和 `endpointDiscovery=bundled`；CDN、mobileUpdate、反馈、心跳和三个官方 IM Hook 留空；不整体应用线上清单。

- cn 清单 SHA-256：`4144a28f6a43df56893e6351154ce2f92c6d8129f8b25f31ff55bf8edc51c4c9`
- global 清单 SHA-256：`43f593f86f4b8007d83cb635ca6a58dc33ba0160613ae80857a56f5beabf3fb4`

两区公开 `/api/auth/providers` 为 200；设备目录无认证 GET 为 401。原始公开响应和时间在 `.codex-audit/`，不含用户认证。这仅证明接口可达及解析兼容，不证明实际登录、额度或手机连接。

## 行为 → 源码 → 验证

以下路径相对仓根；`main/` 指 `apps/desktop/src/main/`。上游路径与 OLUME 路径相同，新增差异显式列明。`direct-port` 只描述代码来源，不代表真机通过。

| 行为 | 上游与 OLUME 源码/测试 | 实施状态与验收 |
| --- | --- | --- |
| 登录入口/授权/PKCE/回调/续期/退出 | `renderer/components/login/LoginPage.tsx`、`main/authManager.ts`；`packages/auth-client/src/{client,types}.ts` 和 client 测试 | `adapted-port`：保留现有上游流程及 0.0.7 可选 account 扩展；公开 providers 不选择 account 分支。56 项 client、42 项登录同意/区域回归通过；正常登录待实测 |
| 设备身份/新 profile/重启恢复 | `main/{devCliFlags,devKeychainName,authManager}.ts`、`scripts/restart-desktop-remote.mjs`；新增 `scripts/olume-demo.mjs` | `adapted-port`：复用命名隔离和 isolated-auth，新设备 hello 名称为 OLUME Demo PC（大陆加 CN）；不复制已有 token，2 项启动入口与 12 项命名测试通过；登录续期跨重启待实测 |
| 设备目录、WS relay、会话权限、断链重连 | `main/device-link/{index,dispatch,ipc}.ts`；`packages/device-link/src/{client,directPath}.ts`、client/invokePolicy 测试；手机 `DeviceLinkContext.tsx` | `direct-port`：对比锁定上游未改协议/权限默认值，保留登录态切换、刷新退避、relay 授权和直连回退。client/ICE/invokePolicy 共 360 项通过；手机发现和任务创建、流式、权限/取消仍待实测 |
| 屏幕画面/输入/系统权限 | `main/remote-desktop/{controller,nativeCapture,permissions,inputPermission,authentication}.ts`；`packages/device-link` remoteDesktopIce；手机 RemoteDesktopScreen/viewerRuntime | `adapted-port`：继承 0.0.7 展示文案差异，控制与授权链不改；32 项权限/身份回归通过；macOS 录屏与辅助功能由用户授权，画面/输入、蜂窝网络与重连待验 |
| 原生与打包 | `apps/desktop/native/remote-desktop/`、`main/remote-desktop/{nativeCapture,windowsHost,linuxCapture}.ts`、`forge.config.ts` | `direct-port`：macOS 开发捕获 helper 使用 xcrun/clang 按源码哈希构建到独立 userData；Windows/Linux 分支和资源路径保留，29 个 JS 构建目标及 macOS capture/input helper 编译通过；没有运行 helper，Windows/Linux 未原生编译或真机验收 |
| 持久化/迁移/设备锁 | `main/appSessionState.ts`、`main/device-link/{crossProcessLock,settingsStore,mirrorCacheStore}.ts`、`apps/desktop/drizzle/` | `direct-port`：数据库/迁移未改；隔离模式禁旧 profile 迁移。现有默认远控开关、撤销控制器和 IPC allowlist 不放宽 |
| 云伙伴主力电脑 | `main/companion-cloud/{runtime,host,homes}.ts` | `direct-port`：仅空归属 compare-and-set，已有归属不自动覆盖；7 项 homes 测试通过。云数据仍共享，不手动接管或使用旧材料 |
| 端点/缓存/区域 | `config/endpoint*.json`、`packages/maker-shared/src/clientEndpoint{Schema,Resilience,Origins}.ts`、`main/clientEndpointsService.ts` | `adapted-port`：固定本批清单，CN 只信 cindy.com.cn、Global 只信 cindy.app，跨区只有原 chat/hook 白名单；无 CDN 时不读网络和旧缓存。76 项解析/演示边界、50 项缓存和 40 项恢复测试通过 |
| 条款/品牌/素材 | `shared/legalLinks.ts`、`packages/maker-shared/src/{branding,brandIdentity}.ts`、`docs/olume/VISUAL-ASSETS.md` | `adapted-port`：恢复真实同区官方条款，桌面品牌和旧头像/办公背景不变；`MyDevicesPanel.tsx` 仅本机版本说明采用 BRAND_NAME，其他客户端保留实际 Cindy 描述，原 device identity 合同测试同步。外部官方网页和手机 App 不改写；必要来源保留 |
| 更新/热更 | `main/{updateService,manifestService}.ts`、相关原测试 | `intentional-divergence`：构建常量硬禁检查、清单、beta、自动轮询、Agent 更新、启动补丁应用与重启更新器；避免上游覆盖演示版。115 项更新测试通过，原合同测试仅在测试环境显式开启策略；运行资源按锁定版本独立下载，不恢复 CDN |
| TapDB/IM/反馈 | `renderer/analytics/tapdbClient.ts`、`main/tapdb*`、随包端点 | `intentional-divergence`：TapDB 永久 false；官方 IM、反馈、心跳端点留空。2 项永久禁用测试通过；现成手机 App 的统计不受本仓控制 |

## 保留差异、回退与缺口

- 更新禁用经过维护者在交接中的明确授权，仅用于本分支，未修改旧更新源或发布安装包。回退为停止演示进程、使用正式主线独立目录；本批提交可单独回退，不迁移已有用户数据。
- 服务端版本许可、真实账户登录、额度、手机版本兼容性和现场网络未验证。客户端版本如实为 0.0.8，不伪造上游版本身份。
- 仅新 profile 的本机数据隔离；同账号云记录仍共享。全局 CLI 和技能目录属于既有共享资源，不选择本机订阅/旧工作区、不安装或删除全局技能。
- 不将 macOS 构建、合成 socket 测试或 HTTP 401 称为真实桌面/手机成功；Windows/Linux 未运行真实应用。完整演示状态为**部分完成，待集中实机验收**。

## 0.0.10 源码映射补充与实机结果

上方为首批候选证据；原“待手机/模型实测”状态已由 [桌面云验收表](../olume/DEMO-CLOUD-VALIDATION.md) 更新，未升级锁定的上游 commit。

| 上游行为 → 同路径 OLUME 实现 | 本批实施状态、差异与证据 |
| --- | --- |
| `main/heartbeatService.ts` 认证后心跳；原同名测试 | `intentional-divergence`：未配置端点不启动；空端点和切区回归先红后绿。回退只需撤销早返，但演示禁止恢复遥测。 |
| `main/releaseNotesService.ts` CDN 版本与索引、同名测试 | `intentional-divergence`：空 CDN 立即返回 null；不执行相对 URL/退避，已配置 CDN 行为保持。 |
| `renderer/features/bots/{botListDisplay,CindyDeviceRow,TeammatesSection}`、侧栏/设备选择 UI | `adapted-port`：仅稳定内置身份+默认 Cindy 名做显示别名；自建同名、改名与云端值不动。botListDisplay 回归与 16 项双主题检查。 |
| `renderer/features/plugin/{GhostPluginPage,GhostPluginDetailView,MarketPluginDetailView}` 与 `ghostPluginDetailModel` | `adapted-port`：展示层适配服务方默认说明、精简首屏作者行；详情保留作者和信任来源，安装/沙箱/协议未改。目录、Art 下载/隔离安装实测，组件回归覆盖。 |
| `main/applicationMenuLabels.ts`、`ConnectProviderCard`、`RetiredFeatureDetail`、`MyDevicesPanel` | `adapted-port`：跟随 BRAND_NAME，对端版本中性显示；不假称远端官方手机为 OLUME。 |
| `main/companion-cloud/{host,homes,room,mirror}` 与伙伴/群聊入口 | `direct-port`：正常新建/资料/合成附件/云群短回复；已有主力电脑不接管。手机范围已结束。 |
| `main/cindy-brain/{cindySlot,index,cindyMediaCatalog}` → `main/cindy-media/invocationService.ts` | `direct-port`：旧 Art Guide 不兼容原样早拒；内置媒体正常生成入库。此行为未“补齐”为旧入口可用，保留 blocked 状态与差异原因。 |

只读目录/余额/套餐不等于支付或新授权通过。完整结果仍为部分通过，受限/未执行项保留；macOS 已实测，Windows/Linux 未运行。LICENSE、NOTICE 和来源保持可追溯。

## 0.0.11 加载与登录视觉调整

上游继续锁定 `makecindy/cindy@6e12261af3121a1fc8f56a23481f3b99bb32787c`（v0.1.115，Apache-2.0）。本次没有迁入新业务能力。

| 行为与源码映射 | 实施状态与证据 |
| --- | --- |
| 上游 `renderer/components/login/LoginBrandStage.tsx` → OLUME 同路径；`SplashScreen`、`LoginPage` 共用品牌层 | `intentional-divergence`：维护者要求使用旧 OLume 浅底圆环并缩小；素材见 [来源与 SHA-256](../olume/VISUAL-ASSETS.md)。显示边长缩小 1/3，底边保持，回退可逐提交撤销，不改账号数据。 |
| 上游 `LoginHandoffContext` → OLUME 同路径；品牌资源加载/错误上报、转场与卸载 | `direct-port`：沿用原状态机。调整既有几何断言；77 项登录/加载/转场回归通过（LoginPage 及 SplashScreen 的 61 项、HandoffContext 16 项），未新增基于样式实现的业务测试。 |

验证命令：`pnpm --dir apps/desktop exec vitest run src/renderer/components/login/__tests__/LoginPage.harness.test.tsx src/renderer/components/splash/__tests__/SplashScreen.test.tsx src/renderer/contexts/__tests__/LoginHandoffContext.test.tsx`；修正几何断言后单独重跑最后一文件。`pnpm --dir apps/desktop typecheck`、`pnpm ui:check:selftest`、`pnpm check:dev-docs`、`GITHUB_BASE_REF=codex/olume-demo-cloud pnpm check:test-hygiene` 通过。8 项真实组件截图命令与范围见素材说明；页面场景以固定数据代替鉴权/环境初始化，不计作真实登录验收。Windows/Linux 和安装包本轮未运行。

## 0.0.12 安装包内核与首次启动修复（2026-10-29）

上游仍锁定 `makecindy/cindy@6e12261af3121a1fc8f56a23481f3b99bb32787c`（v0.1.115，Apache-2.0），本次未更新依赖与上游。原始源码链：`forge.config.ts:stageRipgrep` 仅打包工具；`agent-binaries/index.ts:prepare` 开发态读 `dev-fallback.ts`，安装态走 `factory.ts` / `manifestService.ts` 下载。`bootstrap-electron.ts:check-environment` 必须先准备 Claude/Codex 再注册 Maker；失败由 `EnvCheckContext.tsx` / `useSplash.ts` 展示。0.0.11 在演示版空 CDN 下无法完成该路径。

| 行为 | OLUME 文件 | 状态与差异 |
| --- | --- | --- |
| 固定版本准备完整运行目录 | `scripts/ensure-agent-binaries.mjs`、`forge-agent-runtimes.ts`、`forge.config.ts` | adapted-port：复用现有固定版本、目录清单与下载校验，额外将目标架构目录随包分发 |
| 安装版首次启动、缓存状态、执行路径与进度 | `agent-binaries/bundled-runtime.ts`、`agent-binaries/index.ts` | intentional-divergence：有效随包内核优先于 CDN，不依赖远端更新清单；移除随包资源后恢复原下载策略。用户显式 Pi 版本优先级保留 |
| macOS 签名后仍可执行 JIT 内核 | `scripts/ci/lib.mjs` | adapted-port：复用现有签名与辅助进程 entitlement，覆盖新增内核资源 |
| 离线、残缺目录、错误架构、取消重试和 Pi 恢复 | `agent-binaries/__tests__/startup-policy.test.ts` | adapted-port：在原上游启动策略测试上增加上述行为，保留既有 CDN/Linux 测试 |

内核固定版本：Claude Code 2.1.296、Codex 0.159.2、Pi 1.0.2；各自版权和许可不因客户端 Apache-2.0 而改变，继续随包保留第三方声明及目录内许可。输入校验发生在签名前；Mach-O 签名会改变字节，签名后用 bundle 签名和真实执行验证。Windows/Linux 仅做路径与行为静态/单元检查，未做实机打包。完整 DMG 结果见演示验收记录。

## 0.0.14 macOS 菜单栏标志（2026-10-29）

上游仍固定 `makecindy/cindy@6e12261af3121a1fc8f56a23481f3b99bb32787c`（v0.1.115，Apache-2.0）。沿入口 `bootstrap-electron.ts` → `menubar/service.ts` → `MacMenubarNativeHost.ts` → `native/menubar/macos-menubar-helper.swift` 核对原图标加载、外观监听、状态文字、点击面板、设置预览和随包资源。既有 `helperProtocol` / `snapshot` 测试保留；设置持久化、IPC、后台刷新及 helper 恢复机制未改。

| 行为与源码映射 | 实施状态与差异 |
| --- | --- |
| 上游 Swift `Logos.statusIcon` / `StatusController` → OLUME 同路径 | `intentional-divergence`：按维护者要求，以自有单色圆环 Template 替换人物路径；去掉手动深浅色图标对和观察器，颜色由 AppKit 负责。回退可撤销本批资产与加载变更，不影响用户数据。 |
| `Logos.image` / `StatusPreview` / `BrandPromptMark` → OLUME 同路径 | `adapted-port`：沿用原入口及交互，共用新标志；内部 `cindy:mark` 协议值不变，名称与无障碍标签使用 OLUME。 |
| `MacMenubarNativeHost.ts:HELPER_ASSETS` / `forge.config.ts:buildMacMenubarHelper` → OLUME 同路径 | `adapted-port`：开发复制与发行打包同时携带 1×/2×/3× PNG；缺失资源继续按原链路报错，不借远端图片兜底。 |

素材来源及哈希见 [视觉素材](../olume/VISUAL-ASSETS.md)。验证：`pnpm --dir apps/desktop exec vitest run src/main/menubar/__tests__/helperProtocol.test.ts src/main/menubar/__tests__/snapshot.test.ts`（30 项通过）、`pnpm --dir apps/desktop typecheck`、`pnpm check:dev-docs`（10 项）、`GITHUB_BASE_REF=codex/olume-demo-cloud pnpm check:test-hygiene` 通过。`swiftc ... -O -parse-as-library -target arm64-apple-macos14.0` 编译通过；临时资源检查复用生产 `Logos`，确认 Template、18pt、22/44/66px representation 及标识共用，并渲染浅色/深色离屏图像目检。证据位于 `.codex-audit/menubar-0.0.14/`。0.0.14 已以相同 Developer ID 安装，工作台、版本与原有远控授权实见通过，原生 helper 正常运行；DMG 已校验并复制到下载目录。真实系统栏截图未取得，不能将离屏渲染等同于整屏验收；Windows/Linux 路径不变，未新增真机结论。交付详见 [演示验收](../olume/DEMO-ACCEPTANCE.md)。
