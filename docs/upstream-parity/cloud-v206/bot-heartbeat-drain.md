# 群聊 WebSocket 心跳与独立 BOT 排空演练

2026-12-26。仅限隔离验证，未部署。云开发线基于本机预检 `452b4eedadbcb0591056cd4e1e0821e37fd05630`。心跳和排空分为独立 DCO 提交，整合时可以单独取心跳。根包沿用云整合者维护的 0.1.55，没有依赖、数据库格式、正式部署单元或权限变化。

|范围|提交|结论|
|---|---|---|
|心跳|`7956fd5542dfd30747235f8a7db5379f0f75e7c7`|新服务可走原版客户端存活检测，旧服务仍需桌面兼容逻辑|
|进程内排空与同库交接|`f2710ab4e554559bc2540c40f3e8c314451947ba`|仅显式启动的 Linux 隔离进程接受父进程指令|
|带 WS 的发布演练|`5eb76b7b0c331321820abd956adc9057f846cb0e`|干净构建的 205 个文件与上一提交全部同散列，清单 SHA-256 `a77e4256c74bedd2760f1f3f67342fea3b4911b3d2fb49bf0f74a0e2b22e38a2`|

## 合同与来源

核验 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，本地 `olume-audit/v0.1.206` 指向 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。Apache-2.0，Copyright 2026 XD Inc.，保留 LICENSE、NOTICE 及既有来源。桌面 0.0.66 冻结版 `633e93c6fe78e95b2a87c9e932b8a173053a460e` 的 `chatSocketLiveness.ts` 与上游为相同 blob `6dc9eb3ee277b8c20765fbc1691a2554ab4f6a45`。公开仓只有客户端和可复用的保活实现，无法核实其私有服务器的内部策略。

|状态|可观察行为与上游文件|云端实现和验证|
|---|---|---|
|`adapted-port`|`apps/desktop/src/main/maker-ipc/chatServer.ts` 第 1642、1709、1970 行创建监听器、读取 ready、网络变化主动探测。`chatSocketLiveness.ts` 规定默认 20 秒、静默两倍间隔加 5 秒，收到 message、ping 或 pong 均重置。`__tests__/chatServer.test.ts` 第 8413–8474 行覆盖持续心跳、未 ready 及探测超时。|[realtime.ts](../../../services/companion-cloud/realtime.ts) 鉴权、设备和并发检查通过且 ready 发送成功后才开始原生 ping。复用现成 [keepAlive](../../../services/speech-cloud/upstream/keepAlive.ts) 及其[来源记录](../../../services/speech-cloud/upstream/transport-source.json)，来自 v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998` 两个 ASR Provider。只引入独立传输函数，间隔按群聊改为 20 秒。|
|`direct-port`|原版监听器和手机 `apps/mobile/src/chat/chatServerSubscription.ts`。手机从 ready 读取 actorId，订阅后处理 changes，再 ACK。|[心跳测试](../../../services/companion-cloud/realtime-heartbeat.test.ts) 校验 blob 后原样加载监听器，五次真实控制帧后屏蔽客户端 ping 事件，44,999 ms 仍正常，45,000 ms 判定静默。通过本地夹具另跑旧手机和冻结版订阅源码。|
|`intentional-divergence`|公开合同没有给出服务端等待 pong 的期限。桌面主动探测的 5 秒仅对客户端生效。|服务端沿用保活函数的 8 秒。无响应从 ready 计约 28 秒回收。认证截止 10 秒、每秒复核会话、游标和 ACK 不变。关闭时清除 interval、未决 deadline 和 pong 监听器。变更不涉及独立设备中继、消息落库或能力协商。|
|`intentional-divergence`|公开客户端没有运维排空实现，现有代理排空只等待代理代次。|复用[七项只读聚合](../../bot-work-counts-2026-12-26.md)、单写锁与独立宿主，新增[隔离控制](../../../services/bot-worker-drain.ts)和[父子进程演练](../../../scripts/bot-sqlite-release-smoke.mjs)。|
|`blocked`|旧版与生产切换|旧底本 `66dd629d0d` 和轮询热修 `93837eb07c` 不含该控制，无法用新 CLI 取得两者的暂停确认。未接生产发布器、系统服务或代理。|

冻结版 `chatServer.ts` 第 938–949 行仅在 `heartbeatSeconds` 为空时创建本地补偿定时器。新握手返回 `{type:"ready", actorId, heartbeatSeconds:20}`，旧设备能忽略新增字段，服务端仍自动回应客户端 ping。回退到未发心跳的旧服务时应保留缺字段兼容路径。上游原版在旧服务上仍会静默失联，不可据此提前删除补偿。

## 回环数据与开销

macOS arm64，Node 22.22.3，pnpm 10.33.2，锁定 ws 8.21.1。合成会话、随机端口、真实 WS，无应用订阅的 16 个账户各 8 个设备。相同身份上限第 9 个返回 `TOO_MANY_CONNECTIONS`，全局第 129 个 HTTP 503。

|实际观察 46 秒|预检基线|心跳候选|
|---|---:|---:|
|存活连接|0/128，约 45 秒全部被原版判为 silent|128/128|
|原生 ping|0|256|
|应用层帧|128 个 ready|128 个 ready|
|同进程 CPU 时间|204.802 ms|198.014 ms|

单个样本包含客户端、合成授权和计时观测，约占单核 0.45% 和 0.43%，不能推断上线性能改进。额外开销为每条已认证连接一个 unref interval，以及仅待 pong 时存在的一个 unref timeout。128 条连接稳态平均 6.4 次 ping/秒，同步建连时可能成批触发。实测 256 个等待期限全部清除，关服后跟踪计时器归零。心跳不走每秒授权任务队列，也不触发额外业务查询。关自动 pong 后第 28.02 秒断开。旧手机 v0.1.121 与冻结版订阅函数使用 Node ws 各开一次，两端静默 29.2 秒后从真实 HTTP 写入消息，各收到并确认，未触发重连。

## 如何判定可交接

1. 仅在无外部网卡的 Linux 网络命名空间以普通用户启动 SQLite BOT，显式传入 `--isolated-drain` 和 Node 父子进程 IPC。常规启动不开此入口。启动为 held，`/healthz` 可用，`/readyz`、业务、WS 升级返回 503。激活先检查授权桥和本代空闲条件。held 仍会执行原有对象启动清理，不能当作只读校验。
2. 父进程串行发 `status`、`activate`、`pause`、`resume` 或 `commit`。状态变化更新随机代次，重启、并发过期回执、旧确认均不能授权下一次提交。`pause` 最多 30 秒。主动撤销、断开控制或超时恢复领取。未激活时断开则退出。切换前不关闭现有 WS、上传下载或空闲连接。
3. [模型领取](../../../services/companion-cloud/model.ts)在异步授权完成后、同步事务回放和过期维护后、签发新租约前检查暂停。空结果不记幂等回执。已经签发的相同请求仍可重放，续租、交付、停止及取消照常校验成员和授权。暂停期间新消息仍可排队，遇到积压时放弃本轮并恢复，避免等待一条无法领取的任务。
4. `commit` 让事件循环处理待接收连接，再同步核对已接收的 TCP、断连后仍在执行的 HTTP 处理、有效对象票据及传输、两个目录和数据库身份、服务 UID 与写锁 PID，以及 `work-counts` 七项全零。拒绝原因只有 `traffic`、`work`、`unavailable`。检查后再次核对单调时钟和代次，同一同步段封闭入口并停止监听。等关闭完成、进程正常退出并通过离线 `check` 后才允许演练启动下一代。旧发布器的强制停机路径没有改动。
5. 存量连接或最长五分钟的有效对象票据可使交接持续失败。检查只能覆盖进程已接收的连接和已提交任务，无法承诺操作系统等待队列、代理重试和进程切换窗口无丢包。真实入口仍需代理先停止接入、运维互锁覆盖重启和失败回退、可恢复备份与两端支持。普通信号退出不代表排空成功。不可用重复读零、强关连接或手工删锁代替这些条件。

## 复验

固定版本源码目录见[预检命令](../../bot-work-counts-2026-12-26.md)。`desktop` 的心跳源码必须与上述 Git blob 相同，`v180`、`v192` 分别来自两个同名正式标签。云服务只使用本仓 pnpm 锁文件。

```sh
pnpm install --offline --frozen-lockfile
pnpm typecheck
OLUME_CLIENT_SOURCE="$desktop" OLUME_V180_SOURCE="$v180" OLUME_V192_SOURCE="$v192" \
OLUME_V206_SOURCE="$desktop" pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 \
  services/companion-cloud services/bot-worker.test.ts services/bot-auth-bridge.test.ts \
  services/runtime.test.ts services/bot-worker-drain.test.ts \
  services/speech-cloud/transport.test.ts services/full-backup.test.ts
node --check scripts/bot-sqlite-release-smoke.mjs
node scripts/build-release.mjs "$release"
```

类型检查通过，Vitest 74 个文件 657 项全部通过，含 43 项备份和 13 项保活传输。心跳与排空两个文件共 8 项另连续通过 6 轮。独立临时夹具 28 项存活检测、订阅原测及加字段变体和 1 项手机双端订阅实测通过。非整套上游客户端测试。原[预检竞态](../../../services/companion-cloud/execution-preflight.test.ts)保留，[独立入口测试](../../../services/bot-worker-drain.test.ts)复现同一授权窗口并验证不再签发新租约。[群授权测试](../../../services/companion-cloud/authorizationScope.test.ts)覆盖群内结果交付、访客或伙伴主人撤权。

以下只在 Ubuntu arm64 隔离网络中执行，均使用合成账户和临时数据。`release` 是相同的干净构建目录，`sha` 为上表演练提交。重复传同一产物是为了复用现有演练参数并强制检查版本身份。

```sh
node scripts/bot-sqlite-release-smoke.mjs "$release" "$release" "$sha" "$sha" \
  "$release" "$sha" --isolated-drain
```

最终脚本三种模式均通过。原四参数 `f787524baf` → `66dd629d0d` 和六参数 `66dd629d0d` → `93837eb07c` 加本次只读 CLI 均可回退并继续写入，消息、附件可读，未改变两个 SQLite 文件身份。六参数中故意跨版本保留在途租约，只证明同库兼容性。新模式使用同一构建，排队时返回空领取，提交拒绝后原操作可重试。保留在途续租、停止和取消，遇到在线 WS 拒绝交接，29 秒后原连接仍可订阅并发送 ACK。确认自然关闭后，放行同库交接。新进程拒绝旧代次，模拟授权桥配置错误的候选始终未激活，回退实例能看到已提交的写入并继续写入。账户进程保持，账户健康和身份检查各 1,517 次成功。

未测试真实账户、真实代理和 systemd 交接、生产 x64 负载、Windows、iOS、Android 或完整 Electron 应用。没有发布、改线上账户或接触在用 IM。
