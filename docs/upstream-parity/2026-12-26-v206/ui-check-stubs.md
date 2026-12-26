# 组件检查与预览资源回归

## 范围

桌面基线 `3d015c068c`，上游 `v0.1.206`（`ac1bb38cef`）。只改桌面预览脚本和场景，不改生产源码、权限、市场或分发配置。

逐页执行 `loadPages()` 与 `scanPage()`，初次 47 个依赖图中仅 `teammates-section` 失败。七处导入错误对应四个符号。整模块替换屏蔽了 `readRemoteBots`、`markRemoteBotRead`、`useDeviceLinkDeviceListSettled` 和 `useDeviceLinkDeviceListRequestState`。沿用上游相同页的两个局部替身，保留真实导出，只提供场景需要的 BOT 和设备列表、请求状态。可见样本改用 OLUME，旧模板标识和路由保留以覆盖兼容分支。

恢复编译后，计算依赖摘要又暴露出 `pcm16k-worklet.js?url` 文件不存在。复用上游 `scripts/ui-page/build.mjs` 的 `urlAssets`、真实路径转换、MJS 响应类型和比较版本覆盖。预览把 URL 依赖按独立文件提供，内联 CSS 按原文提供，保留原有查询后缀兼容。复用上游 `runner.selftest.mjs` 的临时目录规范化和 PDF 工作线程测试，增加真实缺文件、缺导出的失败断言。未跳过扫描，未屏蔽构建错误。

## 2026-12-26 验收

以下在专项分支仓库根目录运行。定向自测显式选 Chromium，其余运行器自测可能启动 Electron，未执行。

```sh
OLUME_UI_SELFTEST_ENGINE=chromium node --test \
  --test-name-pattern '^(loads PDF URL assets|reports unresolved URL assets)' \
  apps/desktop/scripts/ui-page/runner.selftest.mjs

pnpm ui:check --changed=3d015c068c --case all --theme all --engine chromium --timeout 12000
pnpm ui:check --page self-hosted-relay --case export,incomplete \
  --locale zh-TW,en,ja,ko --theme light --engine chromium --timeout 12000
```

- 两项自测通过。Chromium 实际加载脚本和独立工作线程，解析内存中的单页 PDF，验证内联样式、版本覆盖、文件指纹和包摘要。故意缺失的 URL 资源和命名导出均产生预期错误。
- 变更扫描完成 47 个页面的依赖图编译。仅两页实际渲染，简中明暗两种主题共 30 项通过。六条 BOT 路由覆盖列表展开、收起、头像和选中行。九个中转场景含设置、搜索、启用、加入、取消、审批和部署失败，另将前批导出验收固化为两个场景。未完整部署时无导出按钮，已部署场景加载时无导出操作，按 Enter 只调用一次指定的中转 ID，显示合成的保存错误。
- 中转导出和未完成部署两场景另测繁中、英、日、韩，共 8 项通过。查看了合并 BOT 和中转错误态截图。修改的四个 MJS 通过 `node --check`，一个 TSX 按桌面配置做 TypeScript 5.9.3 严格增量检查，0 错误。
- 未运行全部页面交互或整仓检查。使用合成数据和内存 IPC，未启动 Electron，未读写真实中转、凭据、消息或用户文件。
