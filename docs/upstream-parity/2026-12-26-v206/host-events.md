# 独立 Host 暂停队列的跨进程刷新

本批以 `e9feb7e392d302244e48da6df0acd622ff89a8ce` 为起点，范围为 [隔离 Host 专窗](host-attach.md) 的暂停队列。原先控制器写入后，只读窗口需要手动刷新。现在窗口按提交事件重读，保持选中会话、草稿和已有权限。

## 上游与接入位置

对照 [v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，2026 XD Inc.，Apache-2.0。按 Git 对象核验，五个文件完整复用，分别为 `apps/host/src/events.mjs`、`packages/maker-shared/src/` 下的 `hostEventStream.ts`、`hostDeviceTerminal.ts`、`hostModelProgress.ts` 和 `__tests__/hostEventStream.test.ts`。后两个传输依赖没有向专窗开放终端、模型或插件能力。

- 对照 `apps/host/src/agent/input-queue.mjs`。本地 `agent/paused-input.ts` 记录发生持久化的会话，`isolated-task-service.ts` 在 SQLite 提交成功后通知 `serve.ts`。只读、重复入队、无变化的暂缓、无效移动和事务回滚不触发刷新。
- 对照上游 `server.mjs` 与 `events.test.mjs`。本机隔离 Host 使用回环 `GET /events?protocol=2`。沿用实例、授权、原生来源、账号和代次校验，拒绝浏览器和未绑定身份。SSE 回放按运行代次和序号恢复，隐藏帧保留序号。回放历史只保存 `input_projection` 通知，不留队列正文、工作目录和执行参数。
- 对照桌面 `host-delegation.ts` 的 `startHostEventBridge`。本地 `startHostQueueBridge` 复用原传输的重连、游标和截断恢复，仅在原实例继续订阅。登录代次、控制管道、窗口或文档变化时撤销。旧 Host 不支持事件时保留手动刷新。
- `host-ipc-proxy.ts` 只向绑定的专窗发无参数通知。专用预加载和 `host-client-entry.tsx` 通过已有受限接口重新读会话、摘要和队列，不重放写请求。没有轮询，未开放普通桌面、daemon、H5 或生产数据订阅。

## 本机复核

macOS arm64，Node 22.22.3。下列命令从仓库根目录执行。

```sh
(cd apps/host && node --import tsx --test --test-concurrency=2 src/cli.test.ts src/desktop-launch.test.ts src/events.test.ts src/agent-input.test.ts src/detached.test.ts)
(cd packages/maker-shared && ../../node_modules/.bin/vitest run src/__tests__/hostEventStream.test.ts)
(cd apps/desktop && ../../node_modules/.bin/vitest run src/main/__tests__/hostIpcProxy.test.ts src/main/__tests__/hostClientStartup.test.ts src/renderer/__tests__/hostClientEntry.test.tsx --maxWorkers=1 --minWorkers=1)
node_modules/.bin/tsc --noEmit -p apps/host/tsconfig.json
node_modules/.bin/tsc --noEmit -p packages/maker-shared/tsconfig.json
```

- Host 43 项、共享传输 21 项、桌面 46 项通过。新增 Host 回环文件独立执行约 0.16 秒，原共享测试约 0.25 秒。两个包类型检查通过，桌面 7 个变更文件按桌面 tsconfig 做 TypeScript 语法和语义检查，整仓类型由总控复核。
- 真实 CLI `local` 写入合成数据。独立 Host 通知后，桌面代理分别核对入队、暂缓和移除的实际结果，重启后旧订阅失效。另验注册器只发无正文通知，跨代次即撤销。未改代码前，组件测试在 CLI 更新后仍看到旧队列，改后通过。
- 默认 UI 清单未覆盖专窗。另以临时入口挂载实际组件，Chromium 在 1040 × 760 浅色、深色均展示通知后的暂缓项。使用合成预加载接口。未启动 Electron 实窗，未验打包版本。
- 本次只接队列变更。单独新建、重命名或归档会话的通知、用量聚合、跨机接管和正式用户资料不在本项结论内。
