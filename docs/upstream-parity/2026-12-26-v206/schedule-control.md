# 自动化运行前的插件检查

以桌面集成快照 `f061e070be` 为起点，对齐上游 `v0.1.206`（`ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0）的 `will-schedule-run`，接续 [插件自动化主机选择](plugin-operations.md) 的执行前检查缺口。

## 使用和执行

1. 桌面安装或更新声明此控制点的插件。安装确认中会提示插件能够读取任务名称、指令并决定是否运行。只有用户已授权、已启用且当前版本仍声明该项的实例才可选。旧收据、默认安装及自动更新不能凭声明获取新权限。
2. 在桌面新建或编辑普通自动化的「前置检查」里选择插件，并设置插件异常时照常运行、跳过或停止。手选插件的默认异常处理为停止。插件也可以通过 `agent.requestSchedule` 请求预填 `preRunCheck`，沿用上游建议的照常运行，用户可修改，保存前不会建立任务。插件草稿只能指定发起请求的实例。
3. 真实入口依次经过 `GhostScheduleSlot`、`MainLayout`、`pluginScheduleCreateIntent`、`ScheduleFormDialog`、`buildScheduleInput`、`maker:schedule:create` 与 `Scheduler`。运行时 `bootstrap-electron.ts` 向 `startScheduler` 提供实例解析与控制点投递。主机租约和任务锁先于插件检查，允许后继续原有执行器。普通未配置任务、续跑和 BOT 例行任务不请求检查。
4. `GhostSubscriptionGateway` 按实例唤醒，等待 `event-verdict`，30 秒超时遵从任务异常设置。检查前后核实账号、实例及授权版本。撤销运行不会启动后续任务或误发失败通知。明确跳过保存检查记录，异常跳过不记为成功检查。明确停止只发一次失败通知。脚本执行模式不传脚本内容及指令。

## 复用和差异

移入上游调度门控、协议、候选选择器、表单转换、运行结果及相关测试。沿用本仓现有收据、会话隔离、`useInstalledGhosts` 已装列表和调度服务，适配主机租约和脚本检查，不增加公共 IPC。插件检查与消息钩子分别累计超时，预演不授予正式执行权限。上游默认安装会授权已声明的控制点，本仓沿用手动确认规则。未接入使用统计。未修改云服务、H5、项目自动化、脚本任务配置界面及旧任务数据。其他控制点及通用诊断入口不在本次范围。

## 验证

桌面 18 套 804 项、IPC 两套 30 项、引擎 455 项通过。类型检查首轮发现网关回复类型未完全收窄，改为显式区分任务检查与消息钩子允许的动作。桌面及调度引擎类型检查均已通过。核对五份语言文件的 16 个新增字段，纠正英文提示中遗留的上游品牌。桌面测试包含真实 `startScheduler` 装配、租约拒绝、取消、超时、跨实例回执、插件更新、授予权限、脚本及会话执行分支和 JSDOM 候选组件。Electron、租约服务与执行器使用替身。

另做两项本机临时联验。第一项使用合成插件包在临时目录执行真实安装和两次更新，确认同名组织实例与个人实例的授权相互独立，更新仍声明检查时保留原授权，取消声明后收据和可用列表同步清除授权。

第二项用合成组织插件从草稿经表单转换、真实 IPC 保存处理器和内存调度引擎生成任务，执行时使用主机守卫、真实网关及独立 Node Worker 收发合成裁决。首次样例仅比较草稿原文，发现桌面会附加插件命名空间，改为核对完整草稿及实例地址。复验两次分别跳过、放行，主机租约均释放，跳过记录保留主机验证，执行器共启动一次。未实测真实 Electron 窗口、用户实际插件、生产账户或双机云端租约。

```sh
pnpm --filter desktop typecheck
pnpm --filter @cindy/maker-scheduler exec tsc --noEmit
pnpm --filter desktop exec vitest run --maxWorkers 2 src/main/cindy-brain/__tests__/{ghostInstallConsent,ghostInstallReceipt,subscriptionGateway,scheduleControlPointGate,forgeSimulation,ghostInstallConsentInteraction,GhostManager}.test.ts src/main/scheduler-host/__tests__/{pluginAutomationHostGuard,schedulerQueueWiring,scriptRunner,runnerModelSelection}.test.ts src/renderer/features/scheduler/components/__tests__/PreRunPluginFields.test.tsx src/main/cindy-brain/__tests__/scheduleSlot.test.ts src/renderer/features/scheduler/lib/__tests__/{pluginScheduleCreateIntent,scheduleFormLogic}.test.ts src/renderer/features/scheduler/hooks/__tests__/{useScheduleForm.interval.test.ts,useScheduleForm.validate.test.tsx} src/renderer/__tests__/schedulerTemplateEntry.test.ts
pnpm --filter desktop exec vitest run --maxWorkers 1 src/main/maker-ipc/__tests__/{scheduleIntervalJsonBoundary,scheduleReadiness}.test.ts
pnpm --filter @cindy/maker-scheduler exec vitest run --maxWorkers 1 src/__tests__/scheduler.test.ts
```

## 插件检查表单可读性复验

基于 `2cb72f8c17` 调整 `PreRunPluginFields.tsx`。复用桌面已有颜色变量 `--text-secondary-mid` 和 `Select.contentClassName`，只给异常策略的弹出菜单设 144px 最小宽度。保留深色辅助字、按钮尺寸、选项语义及任务数据。

- 实测原始提示为 12px，浅色组件预览白底对比度从 3.56∶1 提高到 5.35∶1。深色预览背景为 `#121212`，对比度保持 10.41∶1。颜色取自浏览器计算样式和预览背景像素。
- 在「照常运行」为当前值时重新打开下拉菜单，原来「停止并记为失败」会分成两行。修补后在 420px、680px 窗口均为一行，实测菜单宽 144px。测量正文文本节点的行矩形，避免把嵌套元素的边框当成文字行。
- 使用项目 `scripts/ui-page` 预览、合成的已安装列表和离线 Chromium 156.0.8078.4，挂载本次组件及真实 `buildPreRunPlugin` 转换。常规和窄窗口各验证普通多候选、旧任务缺插件、全部未授权或停用、仅一个候选四种场景。8 项通过，无外部请求、页面异常或控件水平溢出。点击与键盘均可切换候选和三项异常策略，Esc 取消不改变选择，替换缺失插件保留异常策略。使用简体中文，分别检查深浅色，开启减少动态效果。
- TypeScript 5.9.3 以桌面 tsconfig 为基础，增量检查该组件、组件测试、共享选择器及所需类型依赖。下列两个文件共 92 项测试通过。未启动 Electron，未连接实际插件或账号，未重复运行整仓检查。

```sh
pnpm --filter desktop exec vitest run --maxWorkers 1 src/renderer/features/scheduler/components/__tests__/PreRunPluginFields.test.tsx src/renderer/features/scheduler/lib/__tests__/scheduleFormLogic.test.ts
```
