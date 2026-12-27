## 4.6.5 用 Forge 预演订阅事件和自动化前置检查

在当前账号的本机任务中调用 `ghost_forge_install` 安装自测插件。可以从
[示例目录](examples/forge-simulation/)
取 `ghost.json` 和 `main.js`，放入自己的插件源码目录。安装完成后，将回执中的 `instanceId`
原样传给 `ghost_forge_simulate` 的 `instance_id`。工具校验当前实例的安装来源与批准状态。

### 订阅事件

将示例的 `event.json` 用作 `scenario`。以下调用在示例插件订阅了 `turn` 且启用时，
返回 `wouldDeliver: true` 和 `resultType: "none"`。

```json
{
  "instance_id": "<安装回执的 instanceId>",
  "scenario": {
    "kind": "event",
    "name": "did-turn-end",
    "data": { "agent": "codex", "durationMs": 450, "endReason": "completed" }
  }
}
```

如需测试插件尚未运行时的投递，在场景中传 `"runtime": "asleep"`。缺省模拟已运行。

支持的[事件订阅](plugin-event-subscriptions.md)包括轮次、会话、任务状态与活动。会话创建、归档、切换和活动起止事件使用 `"data": {}`。预演在内存中完成，任务 ID 与活动 ID 由宿主生成。只使用合成样例，不传入真实会话内容。

预演任务状态变化时，将 `"name": "did-task-state-changed"` 搭配 `"data": { "state": { "status": "active" } }`。
插件须声明 `task-state`，并由用户授权接收任务状态。仅有旧清单声明时，预演返回 `wouldDeliver: false`。

`wouldDeliver` 表示按当前启用状态与订阅范围预计是否投递。预演不会启动插件，也不会发送真实事件。

### 自动化前置检查

将示例的 `control-point.json` 用作 `scenario`。已批准的 `will-schedule-run` 会返回
`wouldDeliver: true`、`resultType: "skip"` 和 `failure: false`。

```json
{
  "instance_id": "<安装回执的 instanceId>",
  "scenario": {
    "kind": "control-point",
    "name": "will-schedule-run",
    "data": { "prompt": "检查示例库存。" },
    "reply": { "action": "skip", "reason": "库存已更新。" }
  }
}
```

- `reply.action` 可选 `allow`、`skip` 或 `block`。宿主会补齐回执的 `type` 和 `hookId`。
- 用 `"reply": "timeout"` 模拟超时。通过 `onFailure` 指定异常时照常运行、跳过或停止，未指定时按停止处理。
- 缺省模拟任务已选择该插件。传入 `"selection": "none"` 预演未选择时的行为。
- 定时任务与运行 ID 由宿主生成。预演只在内存中处理示例数据，不会运行插件、自动化或模型。

预演已保存的消息使用 `did-message-created`，预演工具执行通知使用 `did-tool-execution`。对应的订阅主题分别是 `message` 和 `tool-execution`。模拟只使用给定的示例数据，仍检查当前实例声明和用户授权。
