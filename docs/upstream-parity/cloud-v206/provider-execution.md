# v0.1.206 分享任务的名额、委派与重连

2026-12-26，macOS arm64。**现有同区域 Device Link 中继已满足两项补丁使用的公开云端合同。** 属主分配执行电脑，来宾决定是否续租，属主 Host 在断线后中止来宾操作。云端只维护分享关系、限时委派和逐帧路由。未改服务、协议、配置、版本、登录入口或发布物。

此处的授权限于供应商分享 `providerShare`。同账号整机远控、`sharedTask` 单任务授权和跨机交接的 `taskActionLease` 各有独立边界。客户端完整运行入口仍 **部分完成**。上游 `HOST_PROVIDER_SHARE_TASK_EXECUTOR_NOTES` 明示执行器无生产导入者，OLume 候选也只提供显式装配。回环通过不能据此开放产品入口。

[整合验证](model-sharing-integration.md)在以下 8 项基础上增加失联重试、同会话重复交接、迟到回包三项。当前脚本共 11 项。

## 版本与来源

- [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 固定 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，本地引用 `olume-audit/v0.1.206`。版权归 2026 XD Inc.，Apache-2.0。运行时核对原版 LICENSE、NOTICE、锁文件、关键模块及原测的 Git 对象。保留仓库许可与来源说明。
- [#24978](https://github.com/makecindy/cindy/commit/8d552c98c3aca7323d8ece806760863e9a521cd1) `8d552c98c3aca7323d8ece806760863e9a521cd1`，父提交 `059f7ce07281677615398e160effadd50222f573`。改动执行器、链路类型、任务装配及三份测试共六个 Host 文件。
- [#24993](https://github.com/makecindy/cindy/commit/ec57ea1b16d449be6eef4bc6ede73cccafe141e4) `ec57ea1b16d449be6eef4bc6ede73cccafe141e4`，父提交 `a7bab0cd8774a2738dfa73640b1c5c46b2e31b75`。仅改重连核心与原测。两项均是正式版祖先，所改路径从相应补丁至正式版无后续差异。
- 云仓从 `codex/olume-cloud` 的 `d900407761a9c9db81c808b12d5005503c9f44e4` 切出。复核历史[分享关系](../../provider-sharing-service-2026-11-02.md)、[直接委派](../../provider-direct-service-2026-11-02.md)和[账户接线](../../provider-account-integration-2026-11-02.md)，未发现同一云端专项在做。独立 [Host 候选及差异](https://github.com/horacejett/olume-next/blob/4fa2aba8b4dc936a925fc0812a52ebf41eb886b1/docs/upstream-parity/2026-12-26-v206/host-guest-recovery.md) 固定 `4fa2aba8b4dc936a925fc0812a52ebf41eb886b1`。仅从本地 Git 对象导出，未切换或修改桌面工作树。

## 源码与行为

Host 路径相对 `apps/host/src`，核心位于 `agent/wave4`，装配位于 `assembly`。桌面路径相对 `apps/desktop/src`，云端路径相对 `services/device-link`。下表状态描述代码在本次隔离验收中的使用方式。公开客户端没有提供私有服务端源码。

| 用户动作或故障 | 上游入口、实现与原测 | OLume 对应代码与验证 | 状态 |
| --- | --- | --- | --- |
| 来宾查收、属主批准，名单变化使旧捕获失效 | `agent/provider-share-directory.ts`、`agent/provider-share-owned.ts` 及同名测试，桌面 `main/device-link/providerShareOwnedSnapshotCore.ts` | 候选同路径目录与快照。`provider-share-store.ts` 与 `provider-sharing.test.ts` 核对审批、暂停和恢复 | adapted-port |
| 来宾按会话申请，核验身份、连接代次、执行能力与到期时间 | `providerShareExecutorLinkContract.ts`、`providerShareTaskExecutorCore.ts` 及原测，`provider-share-task-executor.ts` 及原测，`provider-share-guest-outbound.test.ts` 验证默认关闭 | 运行原版执行器和原测。候选同路径装配对接本地目录和错误转换，复用相同回环 | direct-port 原测，adapted-port 装配 |
| 属主选机、预记、发放、确认、提交与按代释放 | `provider-share-{direct-allocation,direct-journal,delegation}.ts` 及同名原测，核心 `providerShare{DirectAllocation,DirectJournal,Delegation}Core.ts`，桌面 `main/device-link/providerShareUsageStore.ts` | 两组回环都运行原版属主分配、日志和委派模块。临时 `usage.json` 重开后检查已提交路由 | direct-port |
| 属主断线、中止失败、名单迟到 | `provider-share-command.ts` 167–179 行，`providerShareReconnectGateCore.ts` 及原测 | 原版和候选的重连核心均接收真实连接状态。合成中止动作可指定连续失败次数，验证四处准入和在途旧捕获 | adapted-port |
| 签发与回查委派、路由发送前复核 | `packages/device-link/src/{client,providerShareApi,providerSharePeer,providerShareEnvelope,remoteAgent}.ts`，桌面 `main/device-link/providerShareApi.ts` 209–319 行 | 复用 `provider-delegations.ts`、`provider-direct.ts`、`index.ts` 498–543 行和 `provider-{delegations,direct,account-integration}.test.ts`，用本仓 `provider-sharing-fixture.ts` 装配 HTTP 与 WS | adapted-port |
| 完整应用启动、真实任务控制器和模型执行 | 上游执行器保留默认关闭，候选 `assembly/provider-share-reconnect.ts` 的显式装配另见桌面记录 | 不在云端装配任务执行器，未做产品入口验收 | not-started |

## 三端如何协作

来宾 G、属主 O、同属主的另一台执行电脑 M 各自建立 `/api/device-link/ws` 连接。`services/runtime.ts` 仅在配置身份名片后装配分享，并检查名片可用性、账户状态及会话。回环通过 `sharingFixture(true)` 注入合成身份和临时签名，只监听 `127.0.0.1` 的随机端口。

1. O 创建邀请、G 申请、O 审批。目录读取使用 `GET /api/device-link/provider-shares` 与 `GET /api/device-link/provider-shares/received`。G 向 O 通过 `maker:remote-agent:v1` 发送 `allocate`，携带 `sessionId`、`model`、`agentKind`，续租时指定 `preferredExecutorDeviceId`。同一会话的路由名额由 O 管理。回环把上限设为 1，便于触发容量错误。
2. O 的日志预记后通过原版委派模块发起签发。验证和确认通过才提交。G 在待授权期仅向 M 发送 `caps`，M 核权并返回支持对应 Agent 的直接执行能力后才可交接。失败时 G 向 O 发送含 `sessionId`、`generation` 的 `direct-release`，O 按代撤销。
3. G 接受的 `leaseDurationMs` 如存在须大于零且至多 30 分钟。按剩余寿命的三分之二安排续租，最长等 20 分钟。无需求时每 60 秒复查一次，不能越过到期时间。暂时失败按 5 至 60 秒退避。释放须重新取得当前授权，限时 15 秒。不能发送释放时仍受原期限约束。
4. O 掉线立即关闭 `guestAccess`、`captureGuest`、`captureExecutionGuest` 和 `accessStamp`，断线前捕获永久失效。上游只中止来宾控制器。重连时补中止，失败后按 1、2、4、8、16、32、60、60 秒重试，之后每 300 秒一次，每个连接代次最多 512 轮。仅保留一个计时器，断线、再次重连或停止均清除。最新中止成功、无中止在途，且重连后发起的完整名单已应用，才能恢复准入。

### 云端持有的最小权限

以下三个 POST 路径相对 `/api/device-link/provider-shares`。共同请求字段仅为 `shareId`、`memberId`、`guestDeviceId`、`executorDeviceId`，地区来自认证身份。模型、任务会话、执行名额和重试次数均留在 Host。

| 请求 | 发起方与额外字段 | 结果 |
| --- | --- | --- |
| `/delegations` | O，无额外字段 | 返回 `generation` 和 `expiresAt`。同一地区、分享、成员和 G/M 设备对只有当前代次 |
| `/delegations/check` | M，无额外字段 | 无效时 `active: false`。有效时返回 `active: true`、`ownerDeviceId`、`generation`、`expiresAt`。预期代次由客户端比对 |
| `/delegations/revoke` | O，附加 `generation` | 返回 `{}`。迟到撤销不能删除新代次 |

委派只驻留内存，最长 30 分钟，同时受墙钟、单调钟、账户和会话有效性限制。云端每属主每分钟最多签发 60 次、最多保留 256 个活跃设备对。这些限制与来宾缓存上限 512、属主路由上限 4096 分别计数。中继检查两端会话和分享能力，投递前再查路由版本，按可信设备重写来源，并对发往主机的开链和调用检查远控开关。无有效路由返回 `DEVICE_OFFLINE`。没有新增名额、续租或中止接口。

## 隔离复验

使用 Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7 和已有依赖。`OLUME_CLIENT_SOURCE` 指向已安装依赖且持有上述 Git 对象的 OLume 桌面仓。`OLUME_V206_SOURCE` 指向可信的 v206 纯源码导出，含 `apps/host`、`apps/desktop` 的源码及迁移、`packages`、`scripts`、`tools`、`config`、根清单、锁文件与许可。保留 `node_modules/@cindy` 等工作区相对链接指向该导出本身的包，例如 `@cindy/device-link → ../../packages/device-link`。不要使用含用户资料或真实环境配置的目录。

在云仓根目录设置以上两个变量后运行下列命令。

```sh
env -u NODE_USE_ENV_PROXY node docs/upstream-parity/cloud-v206/provider-execution.mjs
env -u NODE_USE_ENV_PROXY node docs/upstream-parity/cloud-v206/provider-execution.mjs --loop-only --host
env -u NODE_USE_ENV_PROXY pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 \
  services/device-link/provider-direct.test.ts services/device-link/provider-delegations.test.ts \
  services/device-link/provider-sharing.test.ts services/device-link/provider-account-integration.test.ts
env -u NODE_USE_ENV_PROXY pnpm typecheck
```

[运行器](provider-execution.mjs) 复用 `automation.mjs` 的源码隔离方式，每次新建临时目录与 HOME，停止时删除副本。禁止 Git 自动补取对象。目录原测需要既有 sqlite-vec，先核对固定提交 LFS 指针的长度与 SHA-256，再复制到临时目录。静态 `?raw` 资源从同一提交取回。缺失或不符时停止。`--loop-only` 跳过原测与原测专用资源。

[三端回环](provider-execution-loopback.ts) 使用实际服务、HTTP、WebSocket、按代签发、上游日志存取和可推进的业务时钟。`--host` 仅将副本中的 Device Link 及协议包、来宾目录、执行器、名单、撤权、错误转换和重连核心替换为固定 OLume 提交。两组均由测试接线调用重连核心，保留 v206 属主直接分配、日志和委派实现。测试替身提供选机策略、模型能力、控制器中止结果与本地写入许可，未运行真实任务。

| 验收 | 结果 |
| --- | --- |
| 上游 Host 原测 9 个文件，`node --test --test-concurrency=1`，使用原版 region、tsx 与 raw 加载器 | 385/385，跳过 0 |
| v206 原版三端回环 | 8/8 |
| OLume 候选与 v206 属主混合回环 | 8/8 |
| 云仓直接路由、委派、分享关系、账户接线 | 33 + 34 + 27 + 12，共 106/106 |
| 云仓 `pnpm typecheck` | 通过 |
| 额外对导出源码执行 TypeScript 5.9.3 独立严格检查 | 未通过。仅导入原模块与加入回环各有 83 条诊断，按路径、行列、错误码比较一致，回环文件没有诊断。包括缺少 Vite `?raw` 环境声明、部分工具依赖及 `send_to_session.ts` 取消结果类型 |

两组回环分别核验以下行为。

1. 委派前直连被拒绝。获批后 M 先核权再答复能力，O 的路由已提交。释放后路由和同代委派消失。
2. 唯一名额用满时，第二个会话不会导致新签发。休眠时只复查需求，恢复后按原电脑续租。旧代次撤销不影响新代次。
3. 持续休眠直至到期，无续租。来宾捕获和云端委派均失效，旧链路再探测被拒绝。
4. 关闭并重建服务后，三端自动重连，完整成员名单可读，属主本地路由仍在。来宾旧捕获和云端临时委派均无效，不能据本地记录直接开链。
5. 暂停成员使来宾目录和云端同时撤权，恢复成员不会恢复旧代次。
6. 属主断线后连续三次中止失败，新名单先到也不能放行。申请到达属主但没有签发 HTTP 请求。按 1 秒、2 秒重试后才可申请，旧捕获仍无效。
7. M 不支持直接执行时，G 回滚申请，O 清理路由并撤销委派。
8. 中止先成功时，重连前发起、重连后返回的旧名单仍不足以放行，必须等新读取完成。

## 边界与回退

- `intentional-divergence` 只接同区域 `allowLegacy` 路径。私有传输、跨区、关联 Agent Net、待机切换与真实执行设备策略未联验。没有证据支持将会话调度、名额或中止计时器迁入登录服务。若后续变更公开合同，应重新核对两端调用与撤销路径。
- `not-started` 未启动完整 Host 或 Electron、真实模型、真实账号、多机网络或线上服务。没有验证操作者 UI、独立进程异常退出和安装包。未实测 Windows/Linux。静态核对两项补丁均无平台、Shell、图标、打包或服务迁移变更。复验脚本按平台与架构选取 `vec0.dylib`、`vec0.so` 或 `vec0.dll`，候选导出需有 `git` 与 `tar`。
- 仅增加验收脚本与证据。回退时撤回本次验收提交即可，不需要数据迁移、服务重启或回退已部署版本。
