# 桌面插件详情与右侧面板匹配

2026-12-11，维护者在已发行桌面 `0.0.63` 的连接器 `0.1.2` 详情看到会议面板。发行源码为 `d38953e5835ce4f8b96d9786122093bed210be28`，桌面修复分支以工作台主线 `e98770347fe0bb7f1913ec4f510313e5899ee104` 为基线。

## 源码与行为

- [GhostPluginPage](../../../apps/desktop/src/renderer/features/plugin/GhostPluginPage.tsx) 独立保存详情实例和当前打开的面板。原代码只校验面板对应的插件仍已安装、启用、声明页签，随后将同一个面板放到插件列表、已安装详情和市场详情。
- 本地详情将面板与当前安装实例匹配，市场详情收起插件面板。返回列表时已收起的面板保持关闭。同一插件自己的面板保持打开。用户从其它详情明确打开有效的面板入口时，先回插件列表，再打开该面板。无效面板链接保留当前详情。全局右侧栏和独立窗口沿用原入口。
- 本轮核对正式 [Cindy v0.1.172](https://github.com/makecindy/cindy/releases/tag/v0.1.172) 与固定提交 `ebc9832cef81527a140ef719c3285d9f2ddf51d4`，许可证 Apache-2.0，保留 NOTICE。该版 [GhostPluginPage](https://github.com/makecindy/cindy/blob/ebc9832cef81527a140ef719c3285d9f2ddf51d4/apps/desktop/src/renderer/features/plugin/GhostPluginPage.tsx#L2055) 仍将同一个 `panelAside` 传给本地与市场详情。此次为 OLUME 桌面局部修复，状态为 `intentional-divergence`。若上游改为按详情实例处理面板，可用本轮回归比较并移除补丁。

## 验收

- 在改动宿主前，三个新导航场景复现了面板错配，同一插件的面板保留场景通过。修复后共 107 项宿主定向测试通过，覆盖卡片详情、市场详情、同一面板保留、显式面板链接和无效链接。测试源位于 [GhostPluginPage.navigation.test.tsx](../../../apps/desktop/src/renderer/features/plugin/__tests__/GhostPluginPage.navigation.test.tsx)。
- Chromium 单页用真实插件列表、详情与导航组件，复验从已打开的会议面板切换连接器详情。简体中文、1280×800 通过并截图。安装清单和面板内容使用合成替身。原生 Electron WebView、签名安装包和实际用户配置待桌面发行验收。
- 修复位于桌面渲染进程，已上架连接器包可继续使用。桌面主线可独立审阅及发行此补丁。

```sh
pnpm --filter desktop typecheck
pnpm --filter desktop exec vitest run src/renderer/features/plugin/__tests__/GhostPluginPage.navigation.test.tsx src/renderer/features/plugin/__tests__/GhostMainViewHost.test.tsx src/renderer/cindy-brain/__tests__/ghostPanels.test.tsx
```
