# 同账号新电脑设置迁移的协议与离线传输

桌面基线 `1b237436290aeb5d1814a5e266f1741eb032addf`，上游 v0.1.206 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，沿用 Apache-2.0。该功能面向同账号、两台运行中设备。原有 `legacy-olume-import` 从本机旧目录读取记录，与此流程相互独立。本批没有注册远程读写、设置页或安装入口。

## 可核对的交付

- `packages/device-link/src/setupSnapshot.ts`、`setupTransfer.ts` 及 `apps/desktop/src/main/setup-migration/__tests__/transfer.test.ts` 与上游同名文件的 Git blob 完全一致。包根按上游原位置导出两种协议。保留原有版本协商、协议标识、格式校验、传输预算及旧版本不支持技能时的降级。未修改包版本、依赖或中转实现。
- `apps/desktop/src/main/setup-migration/transfer.ts` 复用源端确认与传输、接收端请求和技能分块处理。增加账号复核。实测在等待设备名称或技能说明时切换账号，原实现还会再调用一次说明读取或确认。现在换号后拒绝继续，并清除旧授权。确认中、打包中、分块间换号也拒绝。该代码只通过测试注入内存对端，没有接通真实设备、账号、凭据、网络或 SSH 写入。
- 原协议测试先得到两处预期差异，均为上游已经开放通道。其余原测沿用。当前两项改为检查两个通道都未开放、原超时常量保留、未给未开放通道配置超时覆盖。遵守现有 `allowlist.test.ts` 的覆盖表要求。桌面 `setupChannelsDormant.test.ts` 在模拟同账号与已允许控制的环境中实际调用 `runInvoke`，两个通道均返回 `CHANNEL_NOT_ALLOWED`，处理器未执行。没有增加产品开关。

## 后续需要成组接入的实现

以下路径的桌面起点为 `apps/desktop/src`，Host 起点为 `apps/host/src`。按依赖安排接线，避免单独套用旧 Host 回退补丁。

| 层次 | 上游入口与前置 | 需要验收的行为 |
| --- | --- | --- |
| 新电脑入口与清单 | `d8a3cf8b3a`、`3864011545`、`c4bfed7f33`。桌面 `shared/setupMigration.ts`、`renderer/components/settings/SetupMigrationSection.tsx`、`renderer/features/setup-migration/`、预加载接口 | 同账号选源、清单选择、预览与实际完成情况一致，保留本机设置及 OLUME 品牌 |
| 设置来源与传输授权 | `6365b61524`、`1f68c61b25`、`336c7d8e32`。桌面 `main/setup-migration/{register,service,snapshot,plan,settingsGroups,rendererPrefsHost,transferPrompt}.ts`、`main/bootstrap-electron.ts` 的 `registerSetupMigration` | 绑定真实账号代次、来源设备及原窗口。区分离线、取消、超时与切换账号。源端明确确认后才提供所选项目，拒绝和换号不再继续 |
| 同账号路由 | 上游桌面 `main/device-link/dispatch.ts` 第 307、582、926、7594、7612、8605 行附近。现仓已有 `isSameAccountController` 和 `runInvoke`，缺两个专用处理器与对应注册。对齐 `transferDispatch.test.ts` | 绑定已建立的同账号设备链路，复核来源、撤权与账号切换。访客、共享任务、供应商分享和缺处理器均不得获得设置内容 |
| 应用与恢复 | `daea512184`。桌面 `main/setup-migration/{apply,transferApply,setupExecutionCore,setupMigrationActionsCore,setupReconciliationCore}.ts`，`main/remote-ssh/setupMigrationSsh*.ts` | 接收端按选项和当前授权执行。换号停止，按回执恢复，重复运行不重复安装。不自动采用旧目录权限 |
| 窗口和 Host 写入权 | `2fe67cb6de`、`256da1cfa2`、`5c126300b7`、`190d7e2912`。桌面 `main/setup-migration/{setupWindowCore,setupWindowHandoffCore,setupApplyWriterCore,setupHostApplyPort}.ts`，Host `agent/m10/deviceSetupMigration.ts`、`agent/wave4/{setupMigrationCore,setupHostExecutionCore}.ts`，`packages/maker-shared/src/hostIpcEntries/setupHostExecution.ts` | 验证可信窗口、文档、设备与账号一致。Host 接手和交还时最多一方有写权。断线、旧 Host、重启、混合选择均需覆盖 |
| Host 业务执行 | `69ec879863`、`23943ceee2`、`9416ab7ff7`、`37317edb4b`、`69b35730d7`。Host `agent/wave4/setupTransfer*Core.ts`、`assembly/setup-transfer*.ts` | 主机能力协商、设置归属和插件授权按原逻辑验证。缺能力时保留用户选择及可重试状态 |
| 技能来源及旧 Host 回退 | `2a5cdb935c`、`55f877b5b6`、`b198580b45`、`874a6ed804`、`8b100bd5eb`（#24964）。桌面 `setupLocalSkillPortsCore.ts`、`setupHostSkillPortsCore.ts`、`register.ts` 和 `bootstrap-electron.ts` 第 2187–2221、9292–9296 行，上游 `packages/maker-shared/src/hostIpcEntries/skillhub.ts` | 旧 Host 回退仍经 Host 读取、安装和启停，同名不同来源不误覆盖。当前普通 SkillHub 的 `skillhub:install` 与 `skillhub:set-enabled` 不提供该回退链路 |

接线时恢复上游 `packages/device-link/src/allowlist.ts` 中两个专用通道和超时映射，恢复两份协议原测的通道断言，替换桌面临时拒绝用例为同账号批准成功、跨账号及撤权拒绝的分发回归。须和真实来源确认、接收端写入及中断恢复一起验证。不得通过直接打开通用 SkillHub 写入或裸 IPC 达到迁移效果。

## 本批证据

`pnpm --dir packages/device-link run build` 类型检查通过。设备协议、调用策略与白名单 4 个文件 125 项通过。桌面迁移 3 个文件 15 项通过。9 个变更 TS 文件定向语义及语法、品牌术语和测试卫生检查均通过。未做 Electron、真实双机迁移、真实资料导入或打包验收。此记录不代表 #24964 已接入。

## 接收端清单与合并预览

专项 `codex/v206-setup-preview` 从 `05489ebca234b59b8d2879df1b09bdf520a2f3e1` 继续。沿用 v0.1.206 的设置迁移实现，Apache-2.0，Copyright 2026 XD Inc.。本批只在合成数据上验证。桌面尚无可点击的同账号迁移入口，不开放远程通道或执行安装。

### 已移植的业务路径

- `shared/setupMigration.ts`、`main/appearance/portableAppearanceCore.ts`、`main/setup-migration/__tests__/{fixtures.ts,plan.test.ts,snapshot.test.ts}` 五个文件与上游 Git blob 相同。本机 IPC 错误表补入对应六个设置错误，未改设备链路权限。
- `main/setup-migration/service.ts` 复用来源枚举、首次引导、能力协商、单次快照缓存和预览。接收方经 `preview → readPreview → buildPreview` 依次读来源设备与本机信息。源方经 `handleRemote → collectSetupSnapshot` 提供选项摘要。测试直接在两个内存服务间调用，切换账号和窗口不符时中止。引导进度、忽略项、上次检查项均用内存测试，未接生产存储。原写入流程中的同设备清单合并按原算法独立验证，使用合成成功回执，未执行安装。
- `plan.ts` 与 `snapshot.ts` 保留设置的同值、保留本机、可新增及不可用状态，插件同名空间、供应商、本机回环地址、MCP、内置工具、远控、SSH 和后续手动事项按上游判定。供应商筛选沿用 `register.ts`，适配本机模型来源并明确排除官方通道 `xd`。供应商及 MCP 清单读取失败原先误报为可新增，现标作不可用，不勾选或请求对应凭据。渲染侧移入 `rendererPrefs.ts` 的读取与差异函数和 `SetupMigrationDialog.tsx` 的默认选择及凭据联动函数，保留本机已选偏好及账号归属。保留和现用富文本组件匹配的内部存储键。
- `setupLocalSkillPortsCore.ts` 复用 `b198580b45` 和 `c2753dc8cb` 后的真实来源、启停与冲突投影，抽出 `register.ts` 的接收端 Host 扫描结果校验。缺能力或全局技能扫描错误显示不可用，同名异来源保留，同来源已装只比较启停。排除内置、项目和插件管理的技能。另批 `bdb75ebdb6` 在主线上补入旧 Host 接口，尚需统一接入执行与回执。

### 设置组范围和实测

`settingsGroups.ts` 依照上游登记 24/29 组。只导出已有存储的迁移接口，不切换已有桌面功能的设置读写方式。沿用当前文件的外观、浏览器、静默重试、运行降级和辅助模型存储。其余 5 组为 `appShortcuts`（系统快捷键占用及回执）、`displayLanguage`（独立语言设置）、`screenshotTranslation`（截图翻译偏好）、`lspMode`（沿用旧的读写格式）及 `pluginEnginePrefs`（新增引擎偏好）。这些组缺少等价的设置存储或授权/应用契约，未用默认值代替。

普通设置读取可在解析失败时清理无效文件。临时目录先复现了预览后原文件消失的 `ENOENT`，仅将迁移专用的 `portableOverrideSettings.readCustomized` 改用现有无写入的 `inspect()`。损坏、超出原读取预算或不可访问的本机文件保留原样，预览中不可选。修复后同目录重新预览可以识别新值。

`settingsActivation.test.ts` 在隔离目录装入现有的 24 组，比较加载前后和两个模拟账号读取前后的文件，核对官方供应商顺序、更新偏好、桌面壁纸以及浏览器本机授权。另用 `previewFlow.test.ts` 经两端预览和勾选逻辑，验证源目录和接收目录逐字节不变、旧 Host 扫描、跨来源技能、账号和窗口变更、凭据关联与失败状态。

桌面定向 Vitest 29 个文件 361 项通过，含迁移 9 个文件 98 项、设置及其关联 20 个文件 263 项。45 个变更 TS 文件按桌面 tsconfig 做语法及语义检查通过。品牌术语及测试卫生通过。尚未做整仓、图形界面、Electron、真实双机连接、真实账号、带凭据导入、主机写入或安装包验证。

### 剩余接线

下一批沿上表连接 `register.ts` 的实际读取端口、`rendererPrefsHost.ts`、同账号设备来源确认与调用边界、可信窗口归属、写入回执、Host 路径和渲染入口。恢复上游 `service.ts` 中执行、撤销和恢复部分时保留本批的损坏文件、读取失败与换号回归，恢复原始的完整 `service.test.ts`，将三项同设备清单合并测试从合成回执改回真实 `service.apply`。来源权限、安装确认和写入回执全部验证后才接入远程调用。
