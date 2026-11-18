# OLUME 国内桌面安装候选

2026-11-15（北京时间）。固定桌面产品源码 `6932281337847ef1ad4bee933ce1ec1c5ef3e75e`、root 0.0.54 / desktop 0.0.37。以干净独立 checkout、Node 22.22.3 和 pnpm 10.33.2 的锁文件安装依赖。版本无关包使用产品身份和正式国内端点，包版本哨兵为 0.0.0。启动、安装、实机与出站流量检查另行验收。 [原发行检查表](desktop-release-v128-2026-11-10.md)

## 打包中的修复

- Git 克隆同时带有上游参照 `main`，首次打包的迁移校验误把 Cindy 较新的 0130–0133 条迁移当作 OLUME 删除。修复后默认优先比较正式 OLUME 分支，显式基线与固定 SHA-256 校验的优先级保持。130 条 SQL 与 45 条配套脚本的正式分支冻结检查通过。
- Codex、Pi 完整目录只允许通过固定版本和目录校验准备。网络超时后，从既有同版本构建缓存逐文件核对 44 个 Codex 和 216 个 Pi 散列后重用。安装包阶段验证 Claude、Codex、Pi 三套资产均经 Forge 的原目录检查。
- 本机 Command Line Tools 默认 SDK 27.2 的 SwiftUI 宏插件缺席。单独复验 Agent Island Swift 文件时，使用已安装的 SDK 26.5 可通过，无须改 Swift 源码或系统默认工具链。完整重打也固定该 SDK。
- 五语登录故障和限流界面改为向 OLUME 支持私下提供所需日志，现有命令与开源出处保留。桌面 typecheck、47 项错误提示回归、35 项端点/打包/身份测试、21 项迁移/文档回归及端点检查通过。

```sh
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk \
node apps/desktop/scripts/package-desktop.mjs --platform darwin --arch arm64 --region cn --no-sign --skip-smoke
```

使用完整兼容 Xcode 的构建机沿其工具链。指定 `SDKROOT` 只作用当前构建进程。

## 实际产物

- `olume-next-unversioned-arm64.zip`，487,690,055 bytes，SHA-256 `b3374c845e32ae649078b00d861a15b69147ef81894913073a482ef53f99da84`。本机位于独立构建目录 `.codex-audit/desktop-package-cn.1st1Or/source/apps/desktop/release/artifacts/cn/unversioned/darwin-arm64/`，`build-info.json` 绑定上述提交和摘要。
- `com.olume.next.cn`、`olume-next`、arm64 和 ad-hoc 签名通过静态核验。包内 Claude 2.1.296、Codex 0.159.2、Pi 1.0.2 和 ripgrep 侧车在位。此次没有启动应用或做系统安装。
- 从实际 ASAR 主包解析国内、国际随包服务清单。国内核心业务仍指向 `c.olume.cn`，官方推理地址和自更 CDN 为空，国际业务未配置。检查 202 个生产 Main/Renderer JS 和 HTML 资源，未发现扫描范围内的 Cindy 业务域名直写和旧支持邮箱。保留一处源码归属链接。动态出站、失败后的目的地和真实用户路径要在运行环境核验。

## 旧版做法与新版接续

旧版按 `26227bf6` 读取 Bun、electron-builder 与 CI。旧版曾因 Bun workspace 符号链接导致 Playwright 的 ASAR 解包规则未匹配，安装仍成功但浏览器 MCP 整条用户路径不可用。后来在 `apps/electron/scripts/verify-pack.cjs` 断言最终目录内的真实可执行文件、目标架构和资源。新版保留 Forge，已补 `postPackage` 守卫，复用真实启动解析器，在生成 ZIP/DMG/EXE 前检查三套内核、旁侧文件和版本清单。回归覆盖复制后丢失 Codex 伴随程序、Pi 版本漂移及正常产物，并用上述真实 .app 同目录调用新守卫。

旧版 macOS ARM、Intel 的发布工作流分别运行目标架构，最终 DMG 做 Developer ID 签名、公证、装订、Gatekeeper 验证、只读挂载和 SHA-256，再进入草稿。旧版 Windows 的安装、卸载和真实窗口检查脚本可复用其验收标准，历史有零作业失败记录，需以实际通过为准。新版当前已具备原生目标构建和 App 签名步骤。正式发布待移植最终 DMG 级公证与校验证据，公证凭据采用钥匙串配置或 API 密钥文件，并按目标架构保存 CI、安装/并存、升级及回退结果。本地 ad-hoc ZIP 用于隔离联调。

## 正式 macOS 端点门禁

`pnpm release:package` 的正式 CN/Global Developer ID 路径先核对来源配置，然后在签名、公证和归集之前只读 Mac 应用的 `Info.plist` 与实际 ASAR。使用客户端运行时的端点 schema，检查核心登录、协作、设备、对象、模型目录和推理六项地址，以及双区自举和备用发现地址。专用试用包和 dev、ad-hoc 路径仍用于各自验收。前述旧安装包通过身份与内核静态验收，但正式端点检查退出 1（国内缺 `modelAccessApiBaseUrl`）。同一检查拒绝实际私用包的试用地址和缺少六项核心端点的国际源配置。

```sh
node apps/desktop/scripts/ci/formal-mac-endpoints.mjs cn
node apps/desktop/scripts/ci/formal-mac-endpoints.mjs cn /absolute/OLUMENextCN.app
node --test apps/desktop/scripts/__tests__/formal-mac-endpoints.test.mjs \
  scripts/__tests__/notarize-mac-app.test.mjs scripts/__tests__/package-args.test.mjs \
  scripts/__tests__/release-regions.test.mjs
```

32 项打包、公证和端点回归通过，包含经符号链接调用门禁。`pnpm --filter desktop typecheck`、品牌、端点防回退以及 `pnpm test:runner` 全部通过。全量 runner 602 项通过、2 项按平台跳过。修复了测试临时仓的 macOS 路径、Android CDN 测试隔离和两条设计台账生成项，正式 CDN 配置仍为空。本批未执行 Apple Developer ID 签名或公证。当前仓库的 GitHub 流程是 CI 与 PR 检查，正式本地打包入口不直接上传；放行后还需以最终签名产物完成安装、运行、下载和自更验证。

## 云35国内安装候选复验

固定源码 `4392598f3672600c73946f4bda9c31810bbafc75`，root 0.0.56 / desktop 0.0.39。独立 checkout 使用 Node 22.22.3、pnpm 10.33.2、SDK 26.5，保留上述构建命令的 `--no-sign` 并默认运行启动冒烟。Swift 依赖从锁定提交缓存重编；Electron 42.11.12 上游下载超时后，从已核验与锁定 SHA 一致的本机 ZIP 通过临时回环供 Forge 读取并正常校验。

- macOS arm64 本机 ZIP `olume-next-unversioned-arm64.zip`，487,694,424 bytes，SHA-256 `11b0b83480483e3b05b91742f89c8d85f6dcdefeb71da8f6d015dbdfb2109dc6`。本机相对路径 `.codex-audit/desktop-package-cloud35.kN8Najsw/source/apps/desktop/release/artifacts/cn/unversioned/darwin-arm64/`，同目录 `build-info.json` 固定源码与制品。
- 签名前构建目录的应用在临时配置下冒烟通过（schema 129、空会话、空消息）。ZIP 解压后通过 `codesign --verify --deep --strict`，实际 ASAR 的国内正式端点含 `https://c.olume.cn`。解包启动的默认环境 60 秒未返回结果。第二次运行采样显示主线程等待 `SecItemCopyMatching` 的钥匙串解密授权，包内没有 quarantine 属性。正式签名包需在干净用户环境复验真实钥匙串，保留现有钥匙串及授权不变。
- 同一解压程序仅增加 Chromium 诊断参数 `--use-mock-keychain` 即返回 `ok: true`、schema 129 并正常退出。该结果验证其余启动链。正式验收仍以系统钥匙串默认路径为准。
- 桌面 typecheck 与 31 项发行门禁回归通过；固定源码另复验旧版导入的首页和设置组件 9 项通过。这 9 项使用组件测试，实机旧版副本导入和绘画验证仍见[迁移验收](../LEGACY-MODEL-AND-DRAWING-MIGRATION.md)。同一候选的交互式登录、工作台实际模型请求和手机双端会话仍须执行。
- 版本哨兵 0.0.0，本地验证用。正式 Developer ID、带版本 DMG、公证、票据装订和新版独立更新需要另验。Apple 已验证旧凭据遇团队协议 403，见[发布输入](../RELEASE-OWNER-INPUTS.md)。

## 国内 0.0.39 正式签名候选

Apple 权限恢复后以 `9ceb9e996520704bd5e8c5dec6e53c114a337c1b` 构建 `com.olume.next.cn`。版本 `0.0.39`，Darwin arm64，正式云地址从实际 ASAR 复核。显式 `--disable-cloud-log-upload`，本地日志保留。Developer ID 签名包含 Hardened Runtime 和安全时间戳。正式签名后、装订后 ZIP 解包和最终 DMG 只读挂载均用系统默认钥匙串，三个烟测均返回 schema 129。旧 ad-hoc 包的钥匙串等待在这次 Developer ID 验收中未复现。

- App Apple `Accepted` `f53a30dc-29fa-4d93-afb1-527fb3a80c52`。重压已装订应用的 ZIP SHA-256 `30992e4e4ca77a490ec7e33673ebc0161572ffb60c6175614b0952ba0587dd43`。
- DMG Apple `Accepted` `9cb2c81e-a34a-42f5-a316-5f13b62d8789`，531,743,820 bytes，最终 SHA-256 `67bca10b435e1e9c3867f04920b4baf5fede15b0f7fab471a0cd569521569f3c`。Apple 日志与两件实际提交归档 SHA 一致且无 issues；DMG 装订、票据验证、Gatekeeper、镜像验证、只读挂载内层签名与默认钥匙串通过。已解除挂载。
- 本机产物位于 `.codex-audit/mac-cn-formal-0039.3XKZPn1N/notary-assets/`，含 `build-info.json`。公开下载和新版更新未发布。可选 WebAuthn Touch ID provisioning 未配置。
- 同一签名产物的独立副本真实进入 `c.olume.cn` 浏览器授权并完成桌面回环，独立账户和通道测试账号进入工作台。授权表单由受控 HTTP 提交。使用合成 v3 渠道副本走包内「任务导入 → 导入旧版 OLume 数据」，预检、保存未启用草稿及撤销均通过。测试不迁真实旧用户数据。工作台实际 DeepSeek 请求、绘画、物理双设备及跨平台发行继续验收。[现阶段云服务缺口](../CLOUD-RELEASE-GAPS.md)

## 国内 0.0.41 应用内登录候选

固定产品源码 `acb690b3bf6f835323e967a6ef9f2169be978e43`，国内 arm64、`com.olume.next.cn`。正式来源和实际 ASAR 端点门禁通过。0.0.41 新增桌面内账号登录，已包含自有 SkillHub 和 BOT 文案。本轮采用现有 Developer ID 和 Apple 钥匙串配置。

- 真实桌面包连接已上线云37，显示官方通道账号表单和独立 OLUME 账号切换。独立 TLS 合成服务验证包内两种表单通过主进程提交、S256 换码、MFA 拒绝及密码输入清除。模拟旧服务的浏览器入口仍可显示。
- 受影响 SDK 和 desktop typecheck 通过，SDK 133 项、隔离工作树桌面登录 117 项通过，整合分支复验新增路径 21 项通过。Developer ID 签名包默认系统钥匙串烟测返回 schema 129。
- App Apple `Accepted` `ba5fe932-bfb4-441f-85ea-c6e1a3d5caea`，归档 SHA-256 `20509339742e2cf296f406ea9e36847ccef1f88bdd79404ce981832e9e5b2e35` 与 Apple 日志一致，issues 0。装订 App 的 ZIP `olume-next-0.0.41-arm64-hotfix.zip` SHA-256 `c5fd49fea0e4d602d917c9a4ab7815fddebc7792f925387258de97ccbe3eba5d`，解包后 Developer ID 严格签名、Apple 票据、Gatekeeper 和默认钥匙串启动通过。保存于 `.codex-audit/mac-cn-v0041.mwLmIfap/notary-assets/`。
- 正式安装 DMG Apple `Accepted` `a1f4324a-01b7-4277-aaeb-a2a6093446e7`，提交文件 SHA-256 `dc07e09fe42c2e0e3588c0eeca3eb489dffe491bcacf9ddb6fb17fe597e11889` 与 Apple 日志一致，issues 0。最终装订 DMG `olume-next-0.0.41-arm64.dmg` 531,749,392 bytes，SHA-256 `ac64041d187a1fc6cbf43cff4a803c7084e6ef6ff3b74b0b0b71ae0034b15c54`。票据、Gatekeeper、镜像和只读挂载内层签名均通过。只读运行默认钥匙串退出 0、schema 129。首次卸载提示资源忙，应用结束后仅重试该镜像并复核已卸载。
- 真实账号完整包测试在本机隔离目录中未建立应用调试连接，未提交账号。云端实际登录换码和 App 表单证据保持各自范围。正式下载和更新尚未发布。 [云端公网验收](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/cloud37-native-account-rollout-2026-11-16.md)

## 国内 0.0.44 App 与 DMG 公证（2026-11-16）

国内 Apple 芯片构建，产品源码 `dc260e34c35e9773471153b114968c093cdb59ef`。`com.olume.next.cn`，0.0.44。默认 SDK 27.2 的 SwiftUI 宏编译失败后，沿本记录固定 SDK 26.5 重打，随包正式端点与 130 条迁移校验通过。由现有 Developer ID 签名，App 公证 `Accepted`，任务 `aef2fea9-238e-4f73-bea8-3194ff88246e`。

从已装订的 App 生成 `.codex-audit/olume-desktop-044-verified/olume-next-0.0.44-arm64.zip`。SHA-256 `67fab30308a5fd7cbdb2a352b308c521d65e2f96ab09b44564cc3280a9619d0c`。解压后 `codesign --verify --deep --strict`、`stapler validate`、Gatekeeper 均通过；签名 App 本机独立目录启动检查 schema 129，退出码 0。

国内 DMG `olume-next-0.0.44-arm64.dmg` 已签名。Apple 公证 API 复查返回 `Accepted`，提交编号 `0b3a0c19-cf6f-4f60-b9fd-b50c08e458c6`。构建日志记录票据装订、镜像校验和只读挂载通过。对最终 DMG 复验 `xcrun stapler validate`、Gatekeeper（`Notarized Developer ID`）及 SHA-256。文件大小为 531,915,150 字节，装订后 SHA-256 为 `160cbf085e67d1c1516aff6110f47f285ee8c9b4202df4cc5d78d8f0ae5fce1a`。产物位于 `apps/desktop/release/artifacts/cn/0.0.44/darwin-arm64/`。

余额、图标及两轮 DeepSeek 实际交互的证据来自隔离开发版，正式安装包的业务复验另计。 [业务验收](model-gateway-h5-feedback-2026-11-16.md)

### 0.0.44 DMG 外观修订

截图问题来自背景生成器将 274 × 69 字标绘制到固定 180 × 58 pt 框。改为 116 pt 宽、高度按原始尺寸等比例计算，去掉重复的大图标。背景及 Finder 默认布局对齐到 560 × 330 pt，应用和 Applications 的中心为 `(150, 192)`、`(410, 192)`，箭头中心为 `(280, 192)`。

同一 App 先通过深层签名与票据验证，再重新生成 `apps/desktop/release/artifacts/cn/0.0.44/darwin-arm64-r2/olume-next-0.0.44-arm64-r2.dmg`。已挂载核对 PDF 字节、Finder 窗口和图标坐标、Applications 链接及实际显示。桌面 typecheck 和签名流程 13 项测试通过。修订件独立签名和公证，Apple 任务 `06a7fed7-bcba-4e9d-880b-fa492eccf743` 为 `Accepted`。票据装订、Gatekeeper、镜像校验及内层签名通过。最终 531,785,657 字节，SHA-256 `3a388481cff67244d63e1c4fb2496aaa1274d2ea6a58ffe2c70111a6aae05f6b`。

## 国内 0.0.50 DMG 签名与公证

2026-11-18 从 `codex/olume-foundation` 的 `6d0f4c7fb74429279ba92f388d7f32e4ae0abd15` 重打国内 Apple 芯片安装包。App 的标识为 `com.olume.next.cn`，版本为 0.0.50。使用 SDK 26.5 与 Electron 42.11.12。源码不变，构建使用核对过提交的 JOSESwift 3.0.0 缓存与核对过官方 SHA-256 的 Electron 归档。

- 使用既有 Developer ID 依次签名 App 和 DMG。Apple 公证均为 `Accepted`，两份日志均无问题项。App 提交号为 `409a02d8-db76-4ca7-b948-24139780d68c`，DMG 提交号为 `b2391acf-f920-486f-889c-55224f25f4ab`。Apple 日志中的提交 DMG SHA-256 `d361702140d7a39bbf0aa6cce5abcde275e553917dacfd97de8c5160c4a6121b` 与装订前文件一致。
- 最终 DMG 为 `apps/desktop/release/artifacts/cn/0.0.50/darwin-arm64/olume-next-0.0.50-arm64.dmg`，共 534,479,138 字节。装订后 SHA-256 为 `f24bef4f0b40e789e51d24cc78af82f80230411e94e98bfa9d5dd307dfc2bbfa`，实测与同目录 `build-info.json` 一致。
- `codesign --verify --strict`、`xcrun stapler validate`、Gatekeeper 和 `hdiutil verify` 均通过。只读挂载后，内层 App 深度签名、票据和 Gatekeeper 均通过。复核 arm64、安装所需的读写执行权限、Applications 链接、等比例字标背景与 Finder 图标坐标。
- 构建预检校验了 130 条数据库迁移，打包与正式端点 41 项回归通过。读取签名镜像内的实际资源，核对国内随包端点、旧版默认目录与手动选目录两个入口，以及四项办公 Skill 的源码内容、`LICENSE.txt` 和 `NOTICE`。本轮只读挂载验包，首次安装启动与真实旧数据导入待现场验证。产物保存在本机。
