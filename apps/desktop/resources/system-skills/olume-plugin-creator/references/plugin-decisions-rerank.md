## 4.0.3c 桌面插件选择决策模型（pickDecisionModel）

在桌面插件的设置页、面板或主视图中，用户可以通过 OLUME 的模型选择器选择一个决策模型。
在 `ghost.json` 中声明相应页面和 `decisions` 权限。以下是设置页的清单片段。

```json
{
  "settingsHtml": "settings.html",
  "cindy": { "models": ["decisions"] }
}
```

安装或更新时，用户需要确认「可请求选择决策模型」。已安装的插件只有旧声明、没有授权时，
需在下次更新时确认。选模授权只允许取得用户选择的结果，不会执行模型或产生调用费用。

在按钮的异步点击处理函数里使用以下代码。`button` 是当前页的按钮，坐标取自按钮在视口中的位置。

```js
if (typeof window.cindyUI?.pickDecisionModel === 'function') {
  const { x, y, width, height } = button.getBoundingClientRect();
  const result = await window.cindyUI.pickDecisionModel({
    anchor: { x, y, width, height },
    allowRemote: true,
    // initial: { model, providerId, agentDeviceId },
    // extraOptions: [{ id: 'fallback', label: '其他方式', description: '说明', selected: false }],
    // clearOption: { label: '恢复默认', selected: false },
  });
  if (result.ok && result.cleared) {
    // 用户点击了 clearOption
  } else if (result.ok && result.extraOptionId) {
    // 用户选中了插件传入的某项 extraOptions
  } else if (result.ok && result.selection) {
    // 完整保存 selection.model / providerId / agentDeviceId / name / source / deviceName / shared
  }
}
```

- 默认提供已连接的本机模型、OLUME AI 以及有权使用的远程电脑和共享供应商。仅需本机与官方模型时传 `allowRemote: false`，并省略远程初始值。
- 请原样保留 `selection.model`、`providerId` 和可选的 `agentDeviceId`。同名模型的来源可能不同。`source` 的值为 `own`、`olume` 或 `remote`。
- `extraOptions` 最多 8 项。每项 `id` 唯一且为 1–64 个字符，`label` 为 1–80 个字符。可选的 `description` 最多 160 个字符。`selected` 指定选中状态。
- 未获授权时返回 `PERMISSION_DENIED`。用户取消、滚动页面或关闭选择器时，保留原有设置。只有用户明确选择 `clearOption` 时才清除原值。
- 手机、远程设置页和旧版桌面可能没有这个入口。请先检测方法是否存在，缺少时隐藏选模按钮，保留已有设置。
