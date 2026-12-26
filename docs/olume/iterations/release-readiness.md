# R01 / U01：独立发行与新旧并存准备

核验：2026-10-27 至 2026-10-28（Asia/Shanghai）。工作分支 `codex/release-readiness`，输入基线 `74db8cd4568972f9f83caa04700e52084adb20f8`（根 0.0.15、desktop 0.0.9）。本批是源码审计、发行命名修复与验收方案，**部分完成；不是已打包、已签名、已发布或已完成跨平台并装验收**。根版本、PROJECT-STATE、CHANGELOG、AGENTS 与 README 由统筹合入时更新，本批不改。

后续记录（2026-10-28）：R-DL 桌面接收与 guest 二次消费已在独立后续批次实现，完整映射、测试与保留的网页缺口见 [桌面分享深链报告](share-deep-links.md)。以下正文及“未应用”附录保留本批交付时的历史状态，不代表后续实现仍未开始。

后续记录（2026-11-10）。未打包实例的系统深链注册保护已从 v0.1.128 引入。原回归结果与签名、安装和并装执行单见 [桌面发行准备 v0.1.128](desktop-release-v128-2026-11-10.md)。

当前国内桌面放行门禁和开发顺序见 [上线开发清单](../LAUNCH-BACKLOG.md)，其中 L06–L08 跟踪品牌、发行和运维。本报告保留历史基线和验证方法。

## 1. 来源与许可

| 来源 | 锁定版本 / commit | 使用方式 |
| --- | --- | --- |
| [makecindy/cindy](https://github.com/makecindy/cindy/tree/6e12261af3121a1fc8f56a23481f3b99bb32787c) | v0.1.115 / `6e12261af3121a1fc8f56a23481f3b99bb32787c` | Apache-2.0；保留 LICENSE、NOTICE、第三方声明。以下同路径映射均指该 commit，不以发布说明代替源码 |
| 旧 OLume 本地只读仓 | `26227bf615c7ec290e6e65731e0e91adb3d358db` | Apache-2.0；仅比较身份、配置和更新入口，本批没有移植旧实现 |
| 新 OLUME | `74db8cd4568972f9f83caa04700e52084adb20f8` | 既有独立身份适配加本批发行脚本修复；未读取真实配置、凭据或用户数据 |

本次执行锁定上游 `apps/desktop/scripts/ci/package-lib.mjs` 的原始纯函数最小复现：文件名前缀、product、显式版本不读取 CDN、默认 global 四项通过。没有启动上游真实应用或构建上游安装包。源码链和原有测试在下表对应；临时复现源和日志在 `.codex-audit/release-readiness/`，不提交二进制或个人数据。

## 2. 系统身份与持久化边界

| 表面 | 旧 OLume | 新 OLUME 当前源码 | 结论与限制 |
| --- | --- | --- | --- |
| 安装包 / 执行文件 | `OLume.app` / `OLume.exe`；`com.olume.app` | global `OLUMENext` / `com.olume.next`；cn 加 `CN` / `.cn`；dev 加 `Dev` / `.dev` | 大小写不敏感文件系统也不覆盖旧名称；实际安装未测 |
| Electron profile / 单实例锁 | 旧默认元数据、`@olume/electron` 品牌兼容目录；开发 `@olume/electron-dev` | `appData/OLUMENext{CN,Dev}`，global 无后缀；packaged 在 profile 下取锁，开发锁再按 flavor 隔离 | `regionUserData` 在 logger/bootstrap/锁之前运行；显式 `--user-data-dir` 和 `XDT_USER_DATA_DIR` 仍可覆写，不能指向旧目录 |
| 业务存储 | `~/.olume/`，开发 `~/.olume-dev/`；JSON/JSONL | profile 下 `olume-<owner>.db` 及现有附件、凭据、更新目录 | 沿用 Cindy SQLite 与历史 migration；本批没有迁移、复制或改写旧数据 |
| macOS 凭据 | 旧应用自身的 safeStorage 身份 | 默认 `OLUMENext`；隔离开发由 `keychain-identity` 认领 `OLUMENextDev` | 未读 Keychain、未实测解密；cn/global 默认 package productName 相同，不能承诺新版区域间 Keychain 完全隔离 |
| OS 深链 | 旧文件关联 `.olume-backup` / `.olume-share` | 系统仅注册 `olume-next`，legacySchemes 为空；Windows 标签 `OLUME` | 不注册 Cindy / xdt-maker / olume；新版各区域仍共用一个 scheme，最后注册者决定接收方；分享子链另见阻塞 R-DL |
| CLI / 菜单 / 文件关联 | 旧 OLume 独立文件关联 | macOS `/usr/local/bin/olumenext{cn,dev}`，包内仍 `cli/cindy`；NSIS 目录菜单键和快捷方式取区域 productName；`.cshare/.xdtshare` 作为附加入口 | 内部资源名不作装饰性改名；CLI 安装是显式操作，预览阶段不执行；Cindy 分享文件关联属于继承行为，不能算完全不接触其他产品 |
| 全局技能 | 旧 Agent 也发现 `~/.agents/skills`、`~/.codex/skills`、`~/.claude/skills` | 同样发现共享目录；跨 Agent 链接同步默认关闭；项目 `.agents/.claude` 投影仍可写 | **这些资源不隔离**。本机其他工具也能编辑；新 profile 不等于整个 HOME 隔离。新全局租约在 `appData/OLUMENext/shared-skill-mutation-locks`，不协调旧 OLume 写入 |

旧路径来源：`apps/electron/electron-builder.yml`、`src/main/index.ts`、`lib/config-paths.ts`、`lib/agent-workspace-manager.ts`。新路径单点：`packages/maker-shared/src/brandIdentity.ts`；消费：`apps/desktop/src/main/{index,bootstrap-electron,regionUserData,devCliFlags,devKeychainName,installCliCommand}.ts`、`localDb/index.ts`、`maker-host/shared-global-skills*.ts`、`skillhub/sharedMutationLease.ts`。没有触碰真实路径验证上述推断。

## 3. 上游行为 → 源码 → OLUME / 测试矩阵

`D` = `apps/desktop`；`S` = `scripts`；除明确新增行为，其余均是上游与 OLUME 的同路径。状态描述实现方式，不代表真实安装验收已经通过。

| 行为 / 完整入口 | 上游与 OLUME 源码、回归 | 状态 / 本批结果 |
| --- | --- | --- |
| 应用身份 → Forge → OS 注册 → profile / 锁 | `packages/maker-shared/src/brandIdentity.ts` → `D/forge.config.ts` → `D/src/main/{index,bootstrap-electron,regionUserData,devCliFlags}.ts`；`S/__tests__/brand-identity-sync.test.mjs`、regionUserData/devCliFlags 测试 | `adapted-port`：独立身份已存在；本批修复 regionUserData 旧断言，补不重合静态门禁 |
| 本地打包参数 → 命名 → 交接元数据 | `D/scripts/package-desktop.mjs` → `ci/package-lib.mjs`、`ci/lib.mjs`；`S/__tests__/package-args.test.mjs` | `adapted-port`：本批将 `cindy-*` / `cindy-desktop` 改为 `olume-next[-dev]-*` / `olume-next-desktop`；统一命名单点。原 build-info schemaVersion=2、摘要、大小、地区、架构、签名字段保持 |
| 深链生成 → 系统注册 → argv / 主窗口 → 分享解析 | `D/src/shared/deepLinkSchemes.ts` → `D/src/main/{deepLink,deepLinkWindowsRegistration}.ts` → `packages/device-link/src/{sharedTaskInvitation,providerShareInvitation}.ts` → `D/src/main/device-link/providerShareGuest.ts`；deepLink/WindowsRegistration 测试 | `adapted-port` **部分完成**：OS 注册已独立，Windows 无真实注册表写入的测试已适配；分享解析 R-DL `blocked`，不能写成全链闭环 |
| macOS 包、图标、CLI、签名 | `D/forge.config.ts`、`D/scripts/ci/lib.mjs`、`resources/cli/cindy`；notarize-mac-app 测试 | `adapted-port`：.app/executable/bundle ID 独立；PNG/ICO/ICNS 是有效原生文件；签名/公证身份没有默认值，不存在可证明已签名的本批产物 |
| Windows NSIS、快捷方式、目录与进程清理 | `D/forge.config.ts` → `resources/installer{,-directory}.nsh` → `src/main/windowsInstallationVersion.ts`；nsis-include-paths / installer-directory-messages / windowsInstallationVersion 测试 | `adapted-port`：appId/productName/shortcutName 同源；停止进程取 `${APP_EXECUTABLE_FILENAME}`，不匹配旧 OLume；安装目录允许用户选，验收时必须拒绝旧目录。未执行 Windows 原生工具链 |
| Linux DEB / 用户安装、验签摘要、锁、回退指针 | `D/forge-linux.ts` → `resources/linux/{install-user,install-omarchy,register-desktop}.sh` → `src/main/linuxInstallation.ts`；linuxInstallation/Preflight/updateScriptLinux 测试 | `adapted-port`：包名 `olumenext{cn}`，marker `.olume-next-user-install`，bootstrap 默认 `$HOME/.local/opt/olume-next[-cn]`；hash/size/架构/地区/目录约束保留。裸 install-user 默认只有 global 路径，cn 并装须显式 PREFIX；dev 不支持用户安装 |
| 随包依赖、资源、migration、声明 | `D/forge-{runtime-deps,prune-runtime,node-pty,third-party-notices}.ts`；runtime-deps-packaging/native-deps-packaging 测试 | `direct-port`：复用资源闭包、原生依赖及 migration runtime 策略；合成树测试通过，不等于实际包资源齐全 |
| 端点初始化 → manifest → 下载/恢复/重试 → relaunch | `config/endpoint*.json` → `clientEndpointsService/manifestService.ts` → `updateService.ts` → `downloader/`、`updateChannelStore.ts`、`updateArtifacts.ts`、三平台 executor；manifestService/updateService 测试 | 端点 `intentional-divergence`、流程 `direct-port`：随包 cdnBaseUrl 为空时不请求；原 beta/canary、取消、缓存、摘要和失败语义保留 |
| macOS 替换及重启失败 | `updateService.ts` → `updateScriptMacOS.ts`、`updateRelaunchSafety.ts`；updateScriptMacOS 测试 | `direct-port`：按当前完整 .app 路径处理，超时有界；**删除旧 app 后移动新 app，移动失败没有恢复旧 bundle 的事务**。源码未改，回退不能宣称自动完成 |
| Windows 更新 / retry / rollback | `updateService.ts` → `cindy-updater/src-tauri/src/{args,installer,pid_wait,installation_version}.rs`、prerequisites | `direct-port`：传当前 exe/appDir/PID/锁，保留备份恢复与重试；Tauri 显示与 identifier 已改 OLUME；内部 `cindy-updater` / 临时文件前缀保留。Rust/Windows 真实路径未跑 |
| 发布与上游升级 | `S/shared/{oss,release-env}.mjs`、`D/scripts/ci/release-regions.mjs`、`release-regions.json.example`、`.github/workflows/ci.yml` | 发布 `not-started`：已有基础库，不存在可验证的 OLUME 发布服务/独立 promote/回撤闭环；U01 本批给出可重复流程，首次实际升级尚未执行 |

## 4. 更新来源与发行阻塞

旧版实际不是当前新仓的 manifest 更新协议：旧 `lib/updater/auto-updater.ts` 在登录后读取 `lib/github-release-service.ts` 的 `/desktop-updates/v1/` 目录，带旧认证上下文，只提示并提供下载；`OLUME_UPDATE_SERVICE_URL` 可显式覆盖。新默认配置没有连接这条旧服务，不改变旧 DNS、路由、令牌和目录。

新 `manifestService.getBaseUrl()` 先读运行环境 `XDT_CDN_BASE_URL`，否则读初始化后的 `cdnBaseUrl`。manifest 为 `manifest-<platform>-<arch>[-beta|-canary].json`，下载路径来自 `app.hotfix/installer.file`，带 SHA-256/size；canary > beta > release，不以通道失败自动回退。下载和 patch-info 在当前 userData/updates，更新日志/锁也由当前 profile 派生。版本无关包 `0.0.0` 不参与应用自更。**空随包配置是当前默认安全状态，不是任意环境/任意 manifest 的产品认证。** 特别是 Windows/macOS manifest 没有独立产品 ID 校验，显式误配旧 CDN 仍可能投喂错误产品；必须在首次启用前约束并验证目标。

| ID / 优先级 | 当前事实、影响 | 收敛条件与回退 |
| --- | --- | --- |
| R-DL / 首发前 | 两个共享分享 parser 硬编码 Cindy schemes；主入口在通用协议校验之前调用它们。新 `olume-next://shared-task/join` 与 `provider-share/join` 返回 null，直接传入旧分享链接又可能被解析。网页分享 app hint 也仍为 Cindy 各区域 | 附录提供只改变桌面调用边界的最小候选补丁；共享包默认行为保留。统筹协调设备互联/服务专项，补 guest 消费、拒绝旧协议和自有落地页映射后全链验证。未启用分享服务前保留关闭；不向旧落地页切流 |
| R-PUB / Q05 | 发行文件名/product 已修正，但上游外置发布脚本未在仓库内，不能假设它接受新 product。OSS 环境变量仍用 XDT_* / XDT_GLOBAL_* / XDT_DEVCH_*，只检查齐全，不证明属于 OLUME | 新 publish 消费者须检查 product=`olume-next-desktop`、region/platform/arch、commit、摘要、签名，并只允许独立 bucket/prefix/CDN；拒绝 Cindy 和旧 OLume 元数据。无现成可发布结论 |
| R-ENV / Q01/Q05 | bundled 清单和 mirrors 为空；显式环境覆盖/本机 release-regions.json/.env 可以改变目标。示例签名/CDN/OSS 值也为空 | 用专用发行环境和批准的独立目标，先列变量名与脱敏目标清单再执行；不复制旧发版机环境或凭据。本批未打开这些本地私密文件 |
| R-MAC / Q05/Q06 | 原更新器并非完整原子替换/自动回滚；当前版本化打包还要求本地区合法 log-upload 配置 | 首次发布前决定不启用自更或批准专项加固；必须演练移动失败与重装恢复。不可用空 SLS 配置或旧端点假装满足。更新器调整遵守 `docs/dev-rules/cindy-updater.md` 的维护者确认门禁，本批只审计 |
| R-SHARED / Q06 | 全局技能、用户明确选的项目、部分工具缓存与其他客户端共用 | 首轮预览不安装/删除全局技能、不指向旧工作区、不登录旧 Bot/调度。若要验证共享操作，用临时 OS 账户/合成 HOME；不擅自改插件或技能基座 |
| R-SIGN / Q05 | 首发平台、证书/Team ID、公证、Windows 签名服务、分发域名、独立更新源、是否包含 Mobile 未确认 | 发行前逐项填真实值及资源归属；不得把来源的身份、测试域或自签包当正式签名。Mobile 单列未完成 |

## 5. 已执行检查与精确限制

环境：macOS arm64，Node 22.22.3，pnpm 10.33.2；并行 Vitest 最大 2 worker。以下命令在新仓根执行；工具 PATH 需指向已安装 Node 22，不需要安装新依赖。

```sh
node --test scripts/__tests__/brand-identity-sync.test.mjs scripts/__tests__/package-args.test.mjs scripts/__tests__/endpoint-consistency.test.mjs scripts/__tests__/client-endpoint-build-env.test.mjs scripts/__tests__/desktop-dev-region.test.mjs scripts/__tests__/notarize-mac-app.test.mjs
pnpm --filter desktop exec vitest run scripts/runtime-deps-packaging.test.mjs scripts/native-deps-packaging.test.mjs scripts/nsis-include-paths.test.mjs scripts/installer-directory-messages.test.mjs --maxWorkers=2 --reporter=dot
pnpm --filter desktop exec vitest run src/main/__tests__/regionUserData.test.ts src/main/__tests__/devCliFlags.test.ts src/main/__tests__/manifestService.test.ts src/main/__tests__/updateService.test.ts src/main/__tests__/deepLinkWindowsRegistration.test.ts src/main/__tests__/linuxInstallation.test.ts src/main/__tests__/linuxInstallationPreflight.test.ts src/main/__tests__/updateScriptMacOS.test.ts src/main/__tests__/updateScriptLinux.test.ts src/main/__tests__/windowsInstallationVersion.test.ts src/main/__tests__/sharedGlobalSkills.test.ts src/main/__tests__/devKeychainName.test.ts --maxWorkers=2 --reporter=dot
pnpm exec tsc --noEmit --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --types vitest/globals apps/desktop/src/main/__tests__/regionUserData.test.ts
pnpm --filter desktop exec eslint src/main/__tests__/regionUserData.test.ts src/main/__tests__/deepLinkWindowsRegistration.test.ts
node --check apps/desktop/scripts/ci/package-lib.mjs
node --check apps/desktop/scripts/ci/lib.mjs
node --check apps/desktop/scripts/package-desktop.mjs
bash -n apps/desktop/resources/linux/install-user.sh apps/desktop/resources/linux/register-desktop.sh apps/desktop/resources/linux/install-omarchy.sh
git diff --check
```

结果：脚本 **58/58**，资源 **26/26**，桌面 **271 通过、6 跳过**；限定 regionUserData tsc、两文件 ESLint、JS/Shell 语法、差异空白检查通过。无完整 desktop typecheck，本轮由统筹执行。全仓 `node scripts/check-test-hygiene.mjs` 因本地 `refs/remotes/origin/main` 可信基线不可读而未完成；未修改基线、补取仓库对象或将其记为通过。最初误用 Node runner 运行 4 个 Vitest 资源文件产生加载失败，改用正确 runner 后 26 项通过，没有为此改源码。

BDD：先新增 OLUME 文件名/product 断言，修复前 **2 红**（实际仍 Cindy），修复后通过。审计首轮 11 文件 **249 通过 / 36 失败 / 6 跳过**；其中区域目录 4 项、Windows 深链 3 项是旧身份断言，本批已适配。`deepLink.test.ts` 的 **29 项旧断言仍未合入适配**：临时适配其 scheme 后，剩共享任务和供应商分享 **2 项真实失败**。适配文件回退为输入基线并将证据保留于审计目录，避免本专项擅自改变共享协议。故绿色定向集不代表整仓无失败；统筹处理 R-DL 时须同时适配该完整测试文件，不应通过恢复旧协议别名让测试变绿。

复现未解决项：

```sh
pnpm --filter desktop exec vitest run src/main/__tests__/deepLink.test.ts --maxWorkers=1
```

迁移测试方法：将正常路径的 `cindy://` / `xdt-maker://` fixture 改为 `olume-next://`，增加旧协议拒绝断言；provider import 用新的 scheme。共享任务的合成 token 为 `A`.repeat(43)，server 为 `https://relay.example.test`；供应商分享同理。原路径消费保密性、重复字段、取消/覆盖队列用例不得删掉。日志 `vitest.log` / `vitest-fixed.log` 和临时 `deep-link-tests.patch` 保存了两轮观察。

code-simplifier 审查：发行名前缀仅在无副作用 `package-lib.mjs` 维护，`ci/lib.mjs` 复用导出；未增加运行时配置、依赖或新抽象；区域用例表驱动，保留显式覆写边界。未改 updater、数据库迁移、插件基座、账户/模型专项。

| 平台 | 本机已验证 | 未验证 / 后续环境 |
| --- | --- | --- |
| macOS arm64 | 上述静态/合成测试；macOS 更新生成脚本在临时 fixture 的真实 shell/进程测试 | 没有真实 Electron、当前版本 UI、DMG、签名、公证、安装、系统协议/Keychain或真实升级 |
| macOS x64 | 参数分支、资源及架构映射静态检查 | 原生模块、签名包、安装和运行均未测；不能用 arm64 结果替代 |
| Windows x64 | NSIS include/文案和路径静态约束、合成注册表/版本同步/更新状态 | 本机未运行 NSIS 编译、Rust updater、VC runtime、UAC、锁文件和实际快捷方式；CI 定义有 Windows 分片，但本批未查询/宣称远端 CI 通过 |
| Linux x64/arm64 | Shell 语法、DEB 身份、所有权/路径/摘要路由合成测试 | 6 项 Linux/libarchive 安装事务用例按平台跳过；Omarchy smoke 未执行；CI 有 Linux 分片和工具安装配置，不等于实际执行结果 |
| Mobile | 仅继承云边界报告的未完成状态 | 本批不含原生标识、回调、OTA、商店或设备验证 |

## 6. 首次预览、安装验收与回退方案（仅文档）

所有以下真实动作均未执行。关联 Q05/Q06；方案获对应动作授权后按顺序进行，不把文档落库当授权。

1. **冻结候选**：统筹先合入本批及 R-DL 所需修复，完整 typecheck 和上述回归通过；保存 commit、lockfile、版本、地区、平台/架构和配置摘要。确认测试身份、网络预算与首发平台；当前建议首先 macOS arm64，其他平台不据此宣布支持。记录旧 OLume 正常运行证据，只检查必要元数据，不复制凭据。
2. **源码预览**：新仓使用标准 `pnpm restart:desktop:remote --region=global --isolated=release-readiness --passive`；若 CDP 冲突选一个未占用端口。先核对启动器解析出的命名沙箱与迁移 epoch；不使用裸 XDT_USER_DATA_DIR 指向旧 profile。沿用 bundled 空云端点、TapDB 禁用；核对无 `XDT_CDN_BASE_URL` / discovery 覆盖残留。进入本地工作台，验证导航、退出/重启、深链队列；不注册 CLI、不触碰共享技能和旧项目、不连接真实 IM/定时任务。
3. **首个安装候选**：在批准的平台原生构建；先选 versionless（`--region global --arch arm64 --no-sign`，仅测试，内置 smoke 会启动应用，必须在授权范围内）。正式版本化候选用显式 `--version x.y.z --region global --arch arm64`，不能用 bump 关键字意外请求线上基线；这也不保证首次 Agent binary 下载离线，需核对缓存和网络范围。版本化日志上报配置、签名、公证条件分别满足后再构建。未授权时不运行这些命令。
4. **包级审查**：不运行包也先展开核对 plist/AUMID/exe/包名、图标、CLI、协议、架构、Agent/native 资源、迁移 manifest、LICENSE/NOTICE 与 SBOM。build-info 的 product、commit、版本、摘要必须吻合实际字节；签名证书与预期主体一致。只把新 `.app` 放独立路径，不替换 `/Applications/OLume.app`；Windows 选择新的 Programs/OLUMENext 路径；Linux cn 指定独立 PREFIX。
5. **并装矩阵**：旧版运行中启动新版，再反向启动；各自可聚焦、退出、重启，锁不相互拒绝。新版写合成对话/附件后验证旧应用数据无本轮修改；仅使用授权的隔离副本/测试 OS 用户。验证 olume-next 唤起新版、旧文件关联仍归旧版；测试 CN/global 的最后注册者语义并记录。卸载新版不删除旧快捷方式/目录，不把任何 profile 清空作为通用修复。
6. **更新演练**：先做独立暂存渠道、两份已签候选和合成 profile。确认客户端实际 CDN 与发布 bucket/prefix 一致且非旧生产源；签字节后计算摘要，先放不可变版本资产，再原子切换新渠道 manifest，缓存刷新只针对该命名空间。测试坏摘要、截断下载、取消/重试、切渠道、进程不退出、应用目录不可写、替换失败、重启失败和重复启动。旧版始终不读取新 manifest；所有旧服务行为不得变化。
7. **回退演练**：停止本轮新版进程，保留日志/失败 receipt，撤回仅新预览渠道的推广。未下载者可停发；已下载的客户端可能持有 patch-info，不能只改 manifest 就假定撤回。恢复保存的同一 OLUME 安装包；若 DB 已迁移，关闭进程后恢复配套的新 profile 快照，不让旧二进制直接打开新 schema。Linux 只有核实 owned marker/当前版本后才切回保留 release；Windows 演练 updater rollback；macOS 必须保留可重装 bundle。整个过程不卸载旧 OLume、不恢复旧云数据库、不轮换共享密钥、不修改旧网关路由。

停止条件：识别到旧安装目录/旧凭据、错误更新源、未签正式候选、错误架构、协议落入旧应用、共享技能被意外改写或任意平台回退失败时停止推广，收集脱敏证据并保持旧线上用户不受影响。

## 7. U01 可重复上游升级流程

### 整版试合与独立里程碑

1. 使用现有主线和固定的上游正式版。先核对 Git 祖先，再在隔离目录演练整版合并。两棵树没有共同祖先时，注明三方对照的上游基准、未覆盖的历史和对象完整性，不将基准登记为已交付版本。
2. 从整版结果筛选可直接采用的整组代码。保留许可证、依赖、原测和所有调用入口。自动合并成功后仍核对身份、端点、统计、权限、旧数据和其他产品差异。仅在有实际冲突或前置缺失时拆分。优先解决真实阻塞，避免按文件逐个重写。
3. 同类自研实现对照上游的行为、恢复和存量兼容。上游已覆盖就替换，以 OLUME 回归守住历史行为。必要适配须注明适用条件及移除办法。客户端与自有云有不同版本时验证旧新组合。
4. 每组跑受影响的行为测试和相关类型检查，集成后集中跑跨模块检查。记录输入提交、依赖、测试环境与结果，输入未变可复用对应证据。变动涉及的入口、平台、安装和回退仍要重新验证。
5. 冻结发行源码，后续工作放在独立分支。逐项核对并登记不同步发布的分支、精确提交和原因。桌面包、移动网页、云服务、官方插件独立发布。维护者确认范围后可交付阶段版本，保留默认全量校验，仍检查构建输入、原生内核、品牌、签名公证和成品。交付范围、缺口和剩余工作分别列明。

### 如何避免漏合与错报交付

- 开工时运行 `pnpm check:upstream --online` 核对最新正式发布与标签提交。上游前进须更新差异报告、入口和状态，包含桌面、云协议、移动和插件。网络失败时保留未核验状态。日常巡检只读，不会自动合并或部署。
- H5 独立仓的 `main` 与同批专项也要检查。由移动仓执行 `git merge-base --is-ancestor <专项提交> <主线提交>`，成功后才能在清单的 `mobile` 中更新上游提交、主线和仍保留的历史分支。与主线同一提交的分支不必重复登记。新分支、专项继续推进、主线改变或远端不可读均需复核。日常检查报告差异，全模块追平交付会等待复核，单项桌面修复仍能独立构建。代码同步、网站部署和手机验收分别记录。
- 每个专项在[交付清单](../../upstream-parity/integration.json)登记实际合入的提交及运行入口。常规分支使用 `codex/v192-模块` 格式，数字对应当前稳定版。已拣选的提交登记精确来源和去向，独立发行或暂缓必须写明原因和具体提交。有变动后重新核对。清单按差异表逐组覆盖，不用文件数计算功能完成率。
- CI 使用完整 Git 历史核对已登记的提交和入口。整合者在本机运行 `pnpm check:upstream --online --release`，对照本地、远端跟踪分支与 origin 实时返回的同版本专项。发现未知提交先获取和核对，独立仓另验。推送后检查正式分支与 GitHub 的 SHA。CI 未运行或失败时不得写成通过。
- 有版本的桌面构建自动联网预检，冻结 HEAD 并核对构建输入，结束后按 `build-info.json` 核对提交、文件大小和 SHA-256。输入变脏、分支前进、必需提交或登记入口缺失均会阻止交付。无版本开发包沿用原流程。
- 独立签名公证的单 DMG 必须在装订后按最终字节单独生成记录，在冻结的发布工作树运行 `pnpm deliver:dmg --root 交付目录 --build-info /绝对路径/build-info.json --team-id 团队标识 --freeze 冻结的完整SHA --require-parity`。交付目录必须已存在。默认检查全量追平，省略 `--require-parity` 也不会放宽。仅在维护者已明确按限定范围交付修复版时，改用 `--fix-scope '具体修复范围'`，并在交付记录列明未完成项。它只略过分组关闭检查，提交、上游版本和签名检查仍须通过。脚本在交付目录核验临时副本，调用 `--delivery-dmg` 重新联网核对，检查失败不生成目标文件，也不覆盖同名包。它同时检查 Apple 签名、票据、Gatekeeper 和镜像内应用的源码提交。保留原始发布记录。双制品热更沿用原有 DMG 和 ZIP 联合校验。
- 在完成桌面正式交付并核实包内源码后，将 `integration.json` 的 `shippedSkillsCommit` 更新为该次完整提交号。发包前对比上次交付与冻结候选的内置技能目录。技能内容有变化时递增 `BUILT_IN_SKILLS_BUNDLE_VERSION`，并按上次批号回放升级，避免老安装仍加载旧手册。仅修改根目录说明无需递增。
- 每一轮需对照上游完整的依赖补丁目录与本地锁定版本。即使上游在两次标签之间未修改补丁，也要检查同版本依赖是否遗漏了旧补丁。清单中 `dependencyPatches` 记录原件 SHA-256。安装依赖后执行 `pnpm check:upstream --installed`，检查根配置、锁文件、补丁内容和实际安装目录。对已安装包只做 Git 反向匹配检查，不写入依赖。桌面出包前后以同样的方式复核。
- 切换正式标签时，按新旧正式基线生成 `delta` 对应的文件清单，记录相对路径、Git 文件模式和对象号。检查覆盖各模块的全部增量路径。已标记为逐字一致的库逐项复核，源码或原测回退就会阻断。其余模块按使用入口验收，旧基线同内容的路径列入复核，独立移动仓与自有差异分别说明。
- `pnpm check:upstream --require-parity` 另查所有未完成组。存在缺口可以按实际范围发修复版，不能标注全面追平。源码入口检查只能发现缺失和部分回退，功能语义须由原测试、跨端回环和实际场景核验。构建记录不能代替签名和安装测试，独立云、移动网页及插件版本各查其实际部署。


**每轮 OLUME 功能开发、修复或优化，都要主动核验并追平 Cindy 最新正式发布。** 该流程适用于桌面、H5 和云的相关增量，跨仓事项写入统一交接，由各仓按独立版本和发行节奏推进。

1. 确认各仓当前已整合基线，查 GitHub 最新正式 release，锁定 tag、完整 commit、核验时间、LICENSE/NOTICE。获取候选时使用只读 fetch。单独记录 `main` 和预发行情况，以正式版为本轮基线。
2. 在隔离升级分支比较 `git diff --stat <old-commit> <new-commit>`，逐项检查 brandIdentity/Forge、所有端点和环境覆盖、深链/分享合同、profile/Keychain/锁、全局技能、更新协议和三平台 executor、打包资源、迁移、TapDB 与许可。旧 OLume checkout 只读。
3. 为每项上游增量记录实现路径、真实入口和验收证据。无实质冲突时直接整合上游完整源码和原测试，记录 `direct-port`。有必要的品牌、平台、数据和服务边界适配时记录 `adapted-port`，保留上游主体和许可声明。对于已自研的相同或类似功能，比较上游与 OLUME 的使用行为、边界情形、存量数据、升级和权限。上游完整覆盖时替换自研路径，并验证现有用户可以接续。上游有缺口时沿用其主体，仅保留必要的 OLUME 补充代码和对应回归。
4. 区分文本合并冲突与实质行为冲突：能同时保持上游行为和既定 OLUME 边界的文本冲突自行解决。确有自有功能、身份/服务、数据兼容、品牌、TapDB 禁用或旧生产保护冲突时，先列出上游提交/文件/行为、自有实现、受影响用户和数据、可选处理及兼容/回退影响、推荐方案，交维护者决定；未决定前不覆盖或删减争议功能。可以继续可独立验证的无冲突部分，不为局部冲突停下整批，也不为追上版本强行丢弃自有差异。明确选择的分歧记录为 `intentional-divergence`，未解决项保留 `blocked`。已有禁用和生产保护不因上游更新自动解除，历史 migration 不重写。
5. 按范围运行上节脚本、桌面与共享包回归及受影响包 typecheck；修改 updater 必须遵守其专门门禁。静态/source guard 与运行测试分别记录，Linux skip/Windows 未运行不能算通过。比较真实 native/资源 closure 后才提实际包验收。
6. 统筹更新 BASELINE/专项矩阵、PROJECT-STATE、ACCEPTANCE、CHANGELOG 和受影响 patch 版本，DCO 提交并及时同步远端；记录已合入、待决策和未验证项，不把部分整合称为整个上游版本完成。先独立预览，再包级/更新回退验收，最后才申请新渠道推广；旧生产入口保持不变。出现回归按本次完整集成批次撤销代码，用户数据只能用对应快照恢复。

本批下一步：统筹合入发行命名和回归、同步根文档/版本并集中 typecheck；处理 R-DL 和发布消费端校验；确认 Q05/Q06 后执行上述预览与包级验收。R01 与 U01 不关闭为“发行完成”。

## 附录：R-DL 最小桌面接收边界补丁（未应用）

下列补丁只让桌面调用方显式传入允许的 scheme；共享库默认 Cindy 合同、HTTP URL app hint、Mobile 都不修改。也覆盖 providerShareGuest 的二次解析，避免入口接受但实际使用失败。**仅 `git apply --check` 通过，未应用、未 typecheck 或运行该候选补丁**；它不解决自有网页落地页的 app hint。统筹应与设备互联/服务专项一起评审并补测试，不将此视为已完成实现。

```diff
--- a/packages/device-link/src/sharedTaskInvitation.ts
+++ b/packages/device-link/src/sharedTaskInvitation.ts
@@ -58,11 +58,11 @@
 export interface SharedTaskInvitationIntent { invitation: string; server: string }

 /** Strict custom-scheme handoff. Other deep links remain owned by their existing handlers. */
-export function parseSharedTaskInvitationIntent(value: string): SharedTaskInvitationIntent | null {
+export function parseSharedTaskInvitationIntent(value: string, schemes: readonly string[] = ['cindy', 'cindycn', 'cindydev']): SharedTaskInvitationIntent | null {
   if (value.length > 4096) return null;
   try {
     const url = new URL(value);
-    if (!['cindy:', 'cindycn:', 'cindydev:'].includes(url.protocol) || url.username || url.password || url.port || url.hash) return null;
+    if (!schemes.some(scheme => url.protocol === `${scheme}:`) || url.username || url.password || url.port || url.hash) return null;
     if (!(url.host === 'shared-task' && url.pathname === '/join') && !(url.host === 'shared-session' && !url.pathname)) return null;
     if ([...url.searchParams.keys()].some(key => key !== 'invitation' && key !== 'server')) return null;
     if (url.searchParams.getAll('invitation').length !== 1 || url.searchParams.getAll('server').length !== 1) return null;
--- a/packages/device-link/src/providerShareInvitation.ts
+++ b/packages/device-link/src/providerShareInvitation.ts
@@ -22,11 +22,11 @@
 }

 /** Strict custom-scheme handoff: `cindy://provider-share/join?invitation=…&server=…`. */
-export function parseProviderShareInvitationIntent(value: string): ProviderShareInvitationIntent | null {
+export function parseProviderShareInvitationIntent(value: string, schemes: readonly string[] = ['cindy', 'cindycn', 'cindydev']): ProviderShareInvitationIntent | null {
   if (value.length > 4096) return null;
   try {
     const url = new URL(value);
-    if (!['cindy:', 'cindycn:', 'cindydev:'].includes(url.protocol) || url.username || url.password || url.port || url.hash) return null;
+    if (!schemes.some(scheme => url.protocol === `${scheme}:`) || url.username || url.password || url.port || url.hash) return null;
     if (url.host !== 'provider-share' || url.pathname !== '/join') return null;
     if ([...url.searchParams.keys()].some((key) => key !== 'invitation' && key !== 'server')) return null;
     if (url.searchParams.getAll('invitation').length !== 1 || url.searchParams.getAll('server').length !== 1) return null;
--- a/apps/desktop/src/main/deepLink.ts
+++ b/apps/desktop/src/main/deepLink.ts
@@ -114,9 +114,9 @@
  */
 export function parseDeepLink(url: string): DeepLinkPayload | null {
   if (typeof url !== 'string') return null;
-  const invitation = parseSharedTaskInvitationIntent(url);
+  const invitation = parseSharedTaskInvitationIntent(url, DEEP_LINK_SCHEMES);
   if (invitation) return { type: 'shared-task-join', ...invitation };
-  if (parseProviderShareInvitationIntent(url)) return { type: 'provider-share-join', link: url };
+  if (parseProviderShareInvitationIntent(url, DEEP_LINK_SCHEMES)) return { type: 'provider-share-join', link: url };
   const prefix = matchDeepLinkPrefix(url);
   if (prefix === null) return null;
   const rest = url.slice(prefix.length);
--- a/apps/desktop/src/main/device-link/providerShareGuest.ts
+++ b/apps/desktop/src/main/device-link/providerShareGuest.ts
@@ -9,6 +9,7 @@
  *    在这里换成分享者那台电脑的本地 peer key(`providerShareHostPeer`)。旧版本读到这个值只会
  *    当作连不上的电脑处理。
  */
+import { DEEP_LINK_SCHEMES } from '../../shared/deepLinkSchemes';
 import {
   parseProviderShareInvitationIntent,
   parseProviderShareLink,
@@ -324,7 +325,7 @@
 /** 粘贴的链接或 scheme intent → 口令与它所属的区域。只认两个官方区域。 */
 export async function resolveProviderShareLink(input: string | ProviderShareInvitationIntent): Promise<ResolvedLink> {
   const intent = typeof input === 'string'
-    ? parseProviderShareInvitationIntent(input) ?? parseProviderShareLink(input)
+    ? parseProviderShareInvitationIntent(input, DEEP_LINK_SCHEMES) ?? parseProviderShareLink(input)
     : input;
   if (!intent) throwIpcError('INVALID_PARAMS', 'Invalid provider share link');
   const region = await crossRegionOfIntent(intent, getClientEndpoint('deviceLinkApiBaseUrl'));
```
