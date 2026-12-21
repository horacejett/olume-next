# 消息平台插件入口及设置搜索

桌面基线为 `f56425075d`。来源为 Apache-2.0 上游 `v0.1.192`（`1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`）。按 Git 树核对上游设置、插件、BOT 消息平台页面、绑定对话框及相关测试。

## 可验收路径

1. 打开「设置 → IM 机器人 → 消息平台插件」。已启用且同时声明 `imEntrance: true`、`agent.tasks: true`、`agent.targets: true` 的插件显示在这里。优先显示 `imEntranceMetadata.name`，未声明时显示插件名。没有符合条件的插件时通常隐藏分区，通过设置搜索进入会说明当前状态。
2. 选择「打开插件」进入所选安装实例的已有详情页。重名插件使用各自的实例标识。停用或移除后清单随桌面通知更新。此入口没有申请权限、绑定账号或向外发消息。
3. 搜索 OLUME 也可找到记忆设置，已连接的 Discord 频道按钮能匹配搜索定位目标。

## 对标与兼容

- 复用上游 `ImPluginEntrances.tsx`、安装实例路由、设置搜索描述和 `GhostPluginIcon` 的小图标尺寸。保留 OLUME 的官方和个人平台分区、现有图标加载逻辑及插件详情页，增加五种语言的短文案、带平台名的按钮读屏标签、搜索空状态。上游设置单测模拟了空插件列表，不能覆盖实际点击。本批沿用其插件示例，补测真实安装清单订阅、两种实例、开关变化与路由。
- 隔离导出基线后，设置搜索原测 15 项中 2 项失败。上游记忆项标题为固定品牌，OLUME 用 `{{appName}}`。索引生成时显式传入 `BRAND_NAME`，避免未预设插值的翻译环境出现空标题。上游 Discord 以 `data-setting-id` 定位，OLUME 保留 DOM ID。覆盖检查同时识别动态 ID，并用真实渲染的按钮和插件分区核对搜索目录。
- 已对照 `BotChannelsPage`、`BotImPluginBindDialog`、`BotImPluginConnectionStatus`。上游要求本地 `botImConnection.bindPlugin`、`pluginConnections` 和候选配对数据。本地现有清单解析与任务权限不提供这些接口。下一组需接齐共享类型、主进程绑定与撤权、插件状态和配对事件、preload 以及本机 BOT 页面，再用换号、停用、卸载和重连回归。没有接入这些接口前不显示绑定或已连接状态。

## 验证

- 桌面 Vitest 的清单校验、已安装插件缓存、IM 设置、可见性、状态、Discord 频道、设置搜索和插件详情导航共 8 个文件 151 项通过。已有详情页测试有重复命令和 React act 提示。独立复跑搜索目录 15 项通过。
- 专项 TypeScript、改动文件 ESLint 和差异空白检查通过。按 apple-design 复核窄列换行、主题、键盘按钮和辅助标签，按 code-simplifier 复用现有缓存与路由。使用合成清单和 jsdom，未连接真实 IM、操作真实账号或启动桌面实机。
