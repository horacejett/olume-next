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
