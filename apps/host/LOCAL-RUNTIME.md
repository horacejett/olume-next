# 独立 Host 本机接入验收

本批部分完成。入口为 `cli local`，只在临时目录中创建合成身份和数据，启动独立 Host，退出后清理。原有 `cli tasks` 仍经过守护进程。桌面没有切换数据所有者，未启用真实资料接管、模型调用或远程服务。

## 锁定来源

2026-12-22 01:59（北京时间）核对 [makecindy/cindy 正式发布 v0.1.198](https://github.com/makecindy/cindy/releases/tag/v0.1.198) 以及 [tag 对应源码](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623)。正式发布的提交为 `23943ceee2a77fbf81c8e54632be8f6198dde623`，Host 子树为 `514019df89734c0ec3a9ff97f0ca3f79b273efdd`。Copyright 2026 XD Inc.，Apache-2.0，保留仓库根目录 LICENSE、NOTICE。核对时 main 为 `ecf773b5c7c6d865e89f8c16cf6815cfbda19875`，v0.1.199-beta 为 `e54b958c3db2994563a7a9be68399c005de80c2c`，两者均未纳入。OLUME 基线为 `5b7549058289f291336ade4b116f2335ed19c66f`。

## 行为与源码

下表默认相对 `apps/host/src/`。共享契约在上游 `packages/maker-shared/src/`，桌面队列逻辑在上游 `apps/desktop/src/main/`。

| 行为 | 上游文件与测试 | OLUME 实现与验证 | 状态 |
| --- | --- | --- | --- |
| 本机附着与契约协商 | server.mjs、server.test.mjs、ipc-route.mjs、service.mjs，共享 hostChannelContract.ts、hostIpcRegistry.ts 与 hostIpcEntries/{makerInputEdit,sessionReads}.ts | serve.ts、server.mjs、service.ts、host-ipc-{client,registry}.ts、test-support/detached.ts、detached.test.ts。只公布移动、合并和恢复摘要三个实际可调用的 IPC 通道。重新绑定前后核对进程、实例、所有者代次与契约 | adapted-port |
| 读取会话的范围 | session-read-scope.ts | session-read-scope.ts，service.ts 调用，detached.test.ts 覆盖 | direct-port |
| 外观、布局、重置与交还 | service.mjs、main.ts、profile-settings.mjs、device-link/settingsOwnershipCore.ts、assembly/settings-observation.ts | profile-settings.ts、profile-settings.test.ts、cli.test.ts。复用单写入者租约，交还时重读。自动恢复沿用 interrupted-turn-auto-resume-settings.json | adapted-port |
| 暂停队列移动和合并 | assembly/maker-input-edit.ts、agent/input-queue.mjs、ipc-bindings/input-queue-move.test.ts，桌面 maker-ipc/{agent-input-coordinator,inputQueueEditCore,manualQueueMergeCore,queuedTurnBatch}.ts 与 localDb/agentInputQueueSnapshots.ts | agent/paused-input{,-edit}.ts、isolated-task-service.ts、agent-input.test.ts、cli.test.ts。核对清空边界和锚点，连续纯文本保留首个编号与接收时间。拒绝暂缓项、命令和不兼容参数的合并 | adapted-port |
| 启动批次状态机 | agent/startupResumeCore.ts 与同名测试 | agent/startupResumeCore.ts 中 createStartupResumeCore 函数体与上游一致，startupResumeCore.test.ts 含移植用例 | direct-port |
| 启动声明、候选筛选、取消和失败回退 | main.ts、agent/startupResumeDispatcher.ts、agent/goal-runtime.ts、server.test.mjs | lifecycle.ts、agent/resident-tasks.ts、resident.test.ts、detached.test.ts。附着声明 startup-resume-v1 后按启动快照和当前所有者处理，失败保留手动处理路径，旧代次不可覆盖新任务 | adapted-port |

## 限制与回退

- **intentional-divergence** 仅接受受控回环端点。写入核对持有者和实例，拒绝浏览器来源、Cookie 及过期客户端。守护进程桥能重读本机编辑结果，不开放移动和合并。切回 `cli tasks` 可复测原入口。上游全量共享契约到位后可以替换本地三通道子集，须先验证指纹和调用权限。
- **intentional-divergence** 只有显式创建的 `probe-resident-<UUID>` 合成只读预览可以自动续跑。普通输入保持暂停，未执行模型、消息、附件、目标任务或远端工作。关闭 autoResume 后，下一次启动保留待处理预览。重置后可再次启动或手动处理。测试退出清理整套临时数据，无业务数据迁移。
- **blocked** 桌面主进程开关、正式登录与权限下的数据所有者交接、完整共享 IPC、跨进程设置锁和变更广播、快捷键及侧栏设置仍需桌面和共享包配合。上线普通会话恢复还需接通 startupQueuedInputResume.ts、sessionDispatchSnapshot、networkRecoveryStore、startupResumeRules 和真实 Agent 调度。未宣告桌面或远程就绪。

## 本机复现

在依赖已就绪的仓库根目录执行。以下 18 条命令依次创建三条输入、移动合并、关闭自动恢复再重启、重置开关再重启，最后收取预览结果。

```sh
pnpm --silent --filter @olume/host-storage-probe run cli local <<'JSON'
{"op":"settings-set","section":"appearance","value":{"uiSize":18}}
{"op":"create","title":"本机队列"}
{"op":"enqueue","clientId":"a","text":"a"}
{"op":"enqueue","clientId":"b","text":"b"}
{"op":"enqueue","clientId":"c","text":"c"}
{"op":"move","clientId":"c","targetIndex":0,"opts":{"expectedClearBoundaryMs":null}}
{"op":"merge","clientIds":["c","a"]}
{"op":"preview","id":"62981ed1-b619-40c9-9ae1-e2a52dc710a3"}
{"op":"settings-set","section":"autoResume","value":false}
{"op":"restart"}
{"op":"queue"}
{"op":"startup-summary"}
{"op":"interrupted-pending"}
{"op":"settings-reset","section":"autoResume"}
{"op":"restart"}
{"op":"startup-summary"}
{"op":"collect","id":"62981ed1-b619-40c9-9ae1-e2a52dc710a3"}
{"op":"interrupted-candidates"}
JSON
```

macOS arm64，Node 22.22.3、pnpm 10.33.2。18 条均成功，三个不同的 Host 进程。第一次重启后队列依次为 `c\n\na` 和 `b`，摘要为 disabled、0，保留一个待处理预览。第二次重启摘要为 resumed、1，收取后候选为空。

| 验证 | 结果 | 本机日志，相对 .codex-audit/hr198/，不提交 |
| --- | --- | --- |
| `pnpm --filter @olume/host-storage-probe test` | 基线 137 项，最终 158 项全部通过，无跳过。新增用例先复现旧入口缺失、旧实例未拒绝和参数校验缺口 | logs/base、logs/red、logs/ipcred、logs/guardsred、logs/final |
| `pnpm --filter @olume/host-storage-probe typecheck`、变更源文件 ESLint、`pnpm check:test-hygiene` | 均通过，目录检查 362 个文件 | logs/tsfinal、logs/lint、logs/hygiene |
| 上游隔离复现 | 附着声明 1 项，设置和所有权 11 项、服务 2 项通过。上游队列绑定原测试缺少 @cindy/maker-shared/host-ipc-registry，改用上游原函数与本地结果对照，477 项一致 | logs/attachref、settings/upstream.log、settings/upstream-service.log、queue/original.log、queue/compared.log |
| 本机进程与桌面回归 | 上述脚本 18 项通过。olumeAnalyticsDisabled 与 olumeTapdbDisabled 两项测试通过 | logs/smoke、logs/analytics |

未实测 Windows、Linux、整机重启、Electron 安装版、真实账号、真实资料交接或网络恢复。现有隔离子进程路径依赖 POSIX 管道与信号，Windows 可用性仍待单独验证。本批未打包。

## 2026-12-22 补验无参会话查询

v0.1.198 的 `hostChannelContract.ts` 第 63–69、90–105 行规定，会话列表未指定筛选参数、中断待处理和中断恢复候选三种查询传入 `null`。`host-delegation.ts` 第 91 行将它序列化为 JSON。原有 CLI 用 `{}` 调用，未覆盖桌面实际发送的请求体。

在 `6e7ff11c90` 的独立 Host 进程中，三条路由传入 `null` 均返回 HTTP 400。参照上游 `apps/host/src/server.mjs` 第 1364–1365 行，仅在现有 `/api/sessions/list`、`/api/sessions/interrupted-pending`、`/api/sessions/interrupted-candidates` 将 `null` 视为无参对象。三条路由的返回值均与传入 `{}` 时相同。缺少持有者或代次过期仍返回 409，数组请求、传入 `null` 的外观重置及个人资料读取仍返回 400。

本机复现命令为 `cd apps/host && node --import tsx --test --test-name-pattern="本机协议|无参会话|写入和其他" src/detached.test.ts`。修复后 5 项通过，含 4 项子测试。Host 全套测试 162 项通过，无跳过。Host typecheck、两个源文件的 ESLint（复用 maker-core 配置）、测试目录检查 362 项均通过。隔离日志见 `.codex-audit/hr198/logs/host20-*.log`。本次仅验证回环协议，未切换桌面入口或使用实际登录资料。
