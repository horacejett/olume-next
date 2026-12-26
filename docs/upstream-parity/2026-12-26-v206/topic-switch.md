# 切号后同名插件的通知与等待处理

本次从 `e1483a5ffb2366b8f4c404dd56dab46a312bc50f` 接续[任务状态授权](plugin-topic-proof.md)。沿用上游 v0.1.206 的订阅网关、`dropGhost`、桌面切号清退顺序和测试夹具。上游 `runtimePluginHostCore.ts` 在 `spawn` 成功时结束唤醒，但已有常驻实例仍可能处于 `starting`。此时复用桌面已有的 `GhostRuntime.waitUntilRunning` 等待同一沙箱，仍由网关在发送前复核账号、授权、安装标识和运行实例。

## 故障和处理

- 两个账号都装有键为 `reader` 的插件。A 的唤醒未结束时切到 B，网关按同键复用了队列。两个桌面切号入口的回归均观测到失效处理被调用两次，B 首条通知未到达。现在 `interruptGhostCallsForAccountBoundary` 和 `suspendAllGhosts` 在异步清理前同步逐项调用原有的 `dropGhost`，结清旧等待并清除队列和序号。
- 旧唤醒成功回调已经排入微任务时，原处理会清掉 B 同键的消息钩子，令 B 期望阻止的消息被当作放行。现在只有网关仍持有同一条目时，失效处理才能清理等待项和调用停止回调。已切走账号的定时控制点等待以 `AbortError` 结束。
- 常驻实例正在加载时，第一条任务状态在加载完成后仍未送达。复用实际运行时等待加载，确认加载前没有发送，加载后仅发送一次，无须第二条消息触发。未调整收据、默认授权、超时或自动执行规则。

## 验收

从 `apps/desktop` 执行以下命令。

```sh
../../node_modules/.bin/vitest run --maxWorkers=1 --minWorkers=1 \
  src/main/cindy-brain/__tests__/subscriptionGateway.test.ts \
  src/main/cindy-brain/runtime/__tests__/GhostRuntime.test.ts \
  src/main/__tests__/ghostAccountBoundaryOrdering.test.ts \
  src/main/__tests__/authSessionExpiredDetection.test.ts \
  src/main/cindy-brain/__tests__/taskCapability.test.ts \
  src/main/cindy-brain/__tests__/ghostInstanceBoundaries.test.ts
```

两个切号入口、钩子竞争及常驻实例加载这四条用例修复前分别失败，修复后通过。另验控制点取消及原有撤权和切号场景，共 6 文件 182 项通过。按桌面 tsconfig 对变更及直接相关的 5 个文件做 TypeScript 语法和语义检查，通过。使用生产回调、真实状态机、内存沙箱和合成账号代次，未启动 Electron、真实插件或生产服务。整仓检查由集成分支统一执行。
