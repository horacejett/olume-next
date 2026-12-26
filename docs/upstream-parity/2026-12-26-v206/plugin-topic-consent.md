# 插件通知声明与安装授权

桌面专项基线 `1f0f0551ae`。上游 `v0.1.206`，提交 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0。接续[会话标题与子任务用量](forge-events.md)。

## 真实入口

- 清单校验沿用 `shared/ghost.ts` 和 `plugin-protocol` 的声明类型，复用上游 `declaredGhostTaskEventTopics`、输入框双能力校验、逐主题权限键和五种语言的说明。清单允许保留未来的合法标识，空数组、非法格式和重复项仍然报错。市场清单与下载包仍由 `ghostSubscribeAuthorizationWithinCap` 逐项比对，包括暂未接入的声明。
- `ghostPermissionItems` 只把桌面当前可接收的三个主题交给权限展示。首次安装、市场详情、升级确认和任务内确认使用同一份权限清单。轮次和会话沿用同一个历史键，文案明确可能接收轮次用量或会话标题。活动时间是独立授权项。增加活动主题会请求确认，自动更新被拦截，拒绝后取消本次更新。
- `GhostSubscriptionGateway.publish` 与 `simulateForgePlugin` 共用现有的事件表。三种主题涵盖 3 项轮次、4 项会话和 6 项活动通知。未支持、未知或归属不符的事件在查找订阅者前就会丢弃。没有增加插件唤醒、消息内容或运行权限。

## 尚未接入

协议的 `message`、`task-state`、`tool-execution`、`native-recovery`、`composer-state` 在本版只有声明识别与权限说明。它们不会进入当前安装授权或通知投递。前四种有上游预演输入，桌面明确返回 `UNSUPPORTED_SIMULATION`。输入框快照还需要 `draft` 和 `context` 两项能力，上游预演协议也没有对应场景。

上游 `ghostTaskEventApproved` 接受已批准清单中的主题。旧桌面可以保存未来声明，历史批准记录不能证明用户看到过这些权限。接真实通知时需同时补齐安装及更新确认、回执、历史授权差异和运行时撤销，按实例与版本核对已确认的主题，禁止将历史声明直接视为同意。现有 `turn` 和 `session` 的共用授权键与上游一致，二者之间切换仍不另弹确认。

## 验收

```sh
pnpm --filter desktop exec vitest run --maxWorkers=2 src/shared/__tests__/{ghost,ghost.forward-compat,ghostInstallConsent}.test.ts src/main/{cindy-brain/__tests__/{ghostInstallConsent,ghostInstallConsentWindowBridge,ghostInstallConsentInteraction,subscriptionGateway,forgeSimulation},plugin-market/__tests__/install-manifest-read}.test.ts src/renderer/cindy-brain/__tests__/GhostInstallConsentHost.test.tsx src/main/mcp-integrations/__tests__/ghostWorkdirGate.test.ts src/renderer/features/plugin/__tests__/GhostPluginDetailSections.test.tsx
```

12 个测试文件 707 项通过。覆盖 13 种真实网关投递、错配和未接入主题、禁用、账户切换、安装更新与预演。插件详情组件有 React `act` 提示，未导致失败。TypeScript 5.9.3 严格模式对本批 7 个 TS 文件逐个做语法与语义检查，零错误。整仓检查由集成端统一执行。

使用项目的 `ui-page` 组件预览在离线 Chromium 挂载 `GhostInstallConsentContent`，传入实际 `evaluateGhostInstallConsent` 计算的合成样本。在 420 像素宽度验证五种语言共 15 个组合。首次安装列出两项订阅和可执行代码，升级只列出新增的活动时间，只有暂未接入主题的插件只显示可执行代码。没有词条键外露、行内溢出或外部请求。首轮脚本漏算了原有可执行代码行，核对实显后修正断言并重跑。未启动 Electron、接入真实账户或操作线上插件。
