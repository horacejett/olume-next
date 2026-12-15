# 同一设备上的伙伴接管与本机停用

2026-12-15，独立云仓起点 `eb42f0864a319013437fb57f58add33b4bdc5f3e`。**云侧可选合同已实现，跨端部分完成，未部署**。本批只验证合成数据和回环服务。既有[跨设备离线删除协议](companion-v180.md)保留。

## 锁定的公开基线与复现

[makecindy/cindy v0.1.184](https://github.com/makecindy/cindy/tree/5703027da876b87484cb7f8fc37086b9fae8e332) 正式 tag 和发行记录指向 `5703027da876b87484cb7f8fc37086b9fae8e332`。核验日为 2026-12-15，发布于当日 12:37:02 UTC。Apache-2.0，XD Inc.。[LICENSE](../../LICENSE) 和 [NOTICE](../../NOTICE) 与上游的 Git 对象 `d645695673349e3947e8e5ae42332d0ac3164cd7`、`8a0a725caa23a95d89f25fdd6475d847c12501f3` 一致。公开树未见对应云后端，不能推断私有服务是否复现这个问题。

[同机安装 #5899](https://github.com/makecindy/cindy/commit/f2d51c62def29008d1eb73eb8e44b1b682cbf3e0) 首次引入安装偏好。[整盘克隆 #18007](https://github.com/makecindy/cindy/commit/e3d94084c6024e1383ea7e2e37d06f4c91cab221) 要求先比设备。[离线删除 #18026](https://github.com/makecindy/cindy/commit/db28c1476b9506d26b5c3d19f00fcbb09d43eae0) 沿用安装检查，增加处置方式和重连收敛。下表桌面路径相对 `apps/desktop/src/main`，云路径相对 [services/companion-cloud](../../services/companion-cloud)。

| 行为 | v184 入口与测试 | 云仓对应与采用方式 |
| --- | --- | --- |
| 本地生成安装 ID，认领、显式接管、失去主力 | `companion-cloud/state.ts` 8–16、`runtime.ts` 669–724、1253–1340、`__tests__/control.test.ts` 1911–2057、`twoDevices.harness.test.ts` 353–382 | `index.ts` 认证和 `model.ts` 的伙伴偏好写入、`retirement.test.ts`。沿用安装 CAS，adapted-port |
| 本机已确认或后台重试，先写真人标记、后带主力条件停用 | `runtime.ts` 183–196、828–898、1582–1623、`control.test.ts` 1732–1843、1946–1974 | `retirement.ts`、`model.ts`。旧协议 adapted-port，新增安装条件 intentional-divergence |
| 账户显式删除离线伙伴，重连后检查处置 | `runtime.ts` 1532–1580、`control.test.ts` 2092–2318、`maker-ipc/__tests__/chatServerCompanion.test.ts` 734–754、`apps/mobile/src/chat/chatServerClient.ts` 1485–1520 及原测 2315–2408 | `retirement.test.ts`、`retirement-interop.test.ts` 保留旧行为，adapted-port |
| 真实桌面接线、冲突终止待重试及清理前复读 | OLUME 桌面工作副本 `companion-cloud/runtime.ts`、`retirement.ts`，核对时 blob `fb2e02e2483ca0d85bec7a1a99c497c56522489c`、`684a1f888011d7da0800011bd1883c656657350d` | not-started，本批仅云仓。正式协商 blocked |

合成 A 和 B 共用账户、会话、设备和伙伴。A 确认安装版本 1，B 通过原 `takeOver` 同机重申主力，再以原 `claimInstall` 认领到版本 2。分别在 A 命中安装缓存后、读安装后写标记前、写标记后 PATCH 前插入 B。原 A 的 PATCH 只有设备条件，三种时序在 JSON 和 SQLite 均返回 200，伙伴被误停用。另设备迁走会使主力条件不符，返回 409。冷启动已经读到 B 或 A 争领时输掉版本比较也能停止。原客户端没有同时比较安装与版本的停用协议。

## 0.1.53 桌面接入合同

**只保护主动携带条件的本机停用。** `GET /v1/me` 没有声明预留的 `capabilities.companionInstallRetirementVersion`。只有将来正式协商精确为 `1` 且桌面已支持两步冲突处理，才可接线。`companionHome`、`companionDeleteDisposition` 或服务版本号均不能替代该条件。隔离测试直接传入新字段，没有发布开关。

1. 先核对当前账户、真人、目标伙伴、本机主力、本地安装和会话。以伙伴身份 `X-Chat-Actor: <actorId>` 读取 `GET /v1/preferences?key=companion.install.v1`。原有认领仍用 `POST /v1/preferences`，发送 `operationId=cinstall:<actorId>:<installationId>:<oldRevision>`、该 key、`expectedRevision=oldRevision` 与 `value={installationId,deviceId}`。初次从 0 开始。认领回执可为旧操作的历史成功，不能替代复读。设备不符、安装已变、没有可信认领时，停止本机停用。仅在确认的认领操作下重新取得版本。
2. 在决定本机停用时冻结目标 actor、会话、设备、本地安装 ID 和同次确认的安装版本。**写标记和停用都用同一对顶层字段** `expectedInstallationId` 和 `expectedInstallRevision`。前者为非空、无首尾空白或控制字符的字符串，最长 200 个 UTF-16 码元，允许 `dev-` 等前缀。后者为正安全整数。标记的 `expectedRevision: 0` 仍是标记自己的版本。重试也必须携带原条件。不得读取新安装的值给旧意图补签。
3. 真人请求不使用伙伴身份。下例中的 `<actorId>` 和 `a` 分别代指已核对的伙伴和主力。第一步 `POST /v1/preferences` 写意图，只有第二步 `PATCH /v1/actors/<actorId>` 才停用。`deleteDisposition` 沿用独立协商。无处置、无标记的历史本机重试也可带条件，成功时不补造项目处置。

```json
{
  "key": "companion.deleted.v2:<actorId>",
  "operationId": "companion.deleted.v2:<actorId>",
  "expectedRevision": 0,
  "value": { "actorId": "<actorId>", "disposition": "keep_project" },
  "expectedInstallationId": "release-A",
  "expectedInstallRevision": 1
}
```

```json
{
  "disabled": true,
  "homeDeviceId": null,
  "expectedHomeDeviceId": "a",
  "deleteDisposition": "keep_project",
  "expectedInstallationId": "release-A",
  "expectedInstallRevision": 1
}
```

| 结果 | 桌面动作 |
| --- | --- |
| `409 INSTALLATION_CONFLICT` | 任一步均终止本次本机停用，按原 actor 清除对应 `retirePending`、`retireDisposition`，使安装缓存失效，刷新归属。保留本地项目，不重领、不改成云端显式删除。错误不返回新安装信息 |
| `409 HOME_DEVICE_CONFLICT` | PATCH 发现已换主力，按原流程刷新主力和副本。不能以旧请求撤销新主力的标记 |
| `409 REVISION_CONFLICT` | 安装 CAS 失败时停止认领。删除处置冲突保留原意图，不能跨安装借用相同标记 |
| `400 INVALID_INPUT` | 缺一项、类型错误、缺 PATCH 主力条件或夹带身份字段。不得去掉安装条件再试。旧服务不支持新字段时停止 |
| `401`、`403`、`404` | 失效会话、非本机、非真人或不存在的可见目标。重新核对账号和目标，不以失败推断删除已完成 |
| 成功或回执丢失 | 复读当前账户下 `/actors` 和处置，核对唯一 actor、已停用且无主力，再按客户端本地事务决定是否操作项目。不能凭单次事件或待定标记清理 |

### 云端事务与边界

- [index.ts](../../services/companion-cloud/index.ts) 保留读取请求前后的认证和身份一致性检查。独立 Worker 的授权快照完成后才进入 [model.ts](../../services/companion-cloud/model.ts) 的同步写事务。目标限定到当前账户真人拥有的伙伴。主力、会话和区域来自认证正本，请求自报的 owner、device、session 不会授予权限。
- 认领只有在主力已核验、操作未重放且偏好版本比较成功后才能提交。[retirement.ts](../../services/companion-cloud/retirement.ts) 的 `bindInstallation` 把区域、账户、会话、设备、actor、安装 ID 及新版本的摘要写进安装偏好私有字段 `installBinding`。不保存令牌，偏好响应和回执仍只含 `key/value/revision`。旧格式缺设备或设备与认证不符时保留原偏好，不能生成有效绑定。迁出后即使迁回原设备也要重新认领。
- `recordDeletion` 与 `retirement` 分别从本次事务读取当前安装偏好，比较设备、安装、版本及会话绑定，再检查真人标记。`pendingInstallRevision` 只存在于带条件的待定标记。接管只在新版本写入时撤销该类待定意图，不撤销旧协议的跨设备意图。受保护的标记不能被无条件重放或 PATCH 消费，混用会冲突。已停用重放仍需通过携带的条件。最终停用与主力清空、取消关联执行、写事件同事务提交。失败不发停用事件、不移动游标。
- [state.ts](../../services/companion-cloud/state.ts) 检查摘要格式、适用偏好、主力、待定版本和处置一致性。沿用 JSON 单写锁、SQLite 偏好行与原导入流程，无额外表。旧数据不自动补签，会话更换、缺证据或旧回执均不能续签。JSON 及 SQLite 都保留同一绑定，已完成标记清除待定字段。
- **保留差异与限制**。安装 ID 是客户端生成的可读状态。绑定可拒绝另一个登录会话照抄新记录。共享同一有效令牌的两个进程无法仅凭该协议证明物理安装身份。此扩展阻止过期状态提交，不能阻止持同一凭证的进程主动重新认领或另发合法的旧协议请求。两个步骤都不带条件的旧端在接管窗口仍可误停用。显式账户删除、手机离线删除、普通保留主力的禁用均维持原合同。若需强制隔离，需要另行协商可信的安装凭据和旧端迁移。
- **回退**。维持协商关闭即可停止新增接线。已发出的请求不能删字段重试。若测试数据中存在带条件标记，先暂停写入、保存同版冷备，再用理解该标记的兼容版本处置。旧服务忽略绑定，不能将含待定意图的目录直接交给旧版使用。未部署、未修改桌面或登录服务，TapDB 保持禁用。

## 验收记录

macOS，Node 22.22.3、pnpm 10.33.2。只使用临时合成账户、回环 HTTP/WS 和隔离目录。`OLUME_CLIENT_SOURCE` 只读指向含 v0.1.121 固定对象的本地 Git 仓，`OLUME_V180_SOURCE` 指向 v0.1.180 原始源码根，均为绝对路径。没有安装依赖。

```sh
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 services/companion-cloud/retirement.test.ts
GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0 pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud services/bot-worker.test.ts services/bot-auth-bridge.test.ts
git diff --check
```

- 类型检查及差异检查通过。完整专项 **64 文件 522/522**，零跳过，64.43 秒。独立 [retirement.test.ts](../../services/companion-cloud/retirement.test.ts) 16/16，Vitest 1.90 秒，命令墙钟 2.13 秒。新增 6 项属于 integration，使用真实 HTTP、授权桥等待、重启和 SQLite 导入。原换机测试改变设备，无法发现同设备版本变化。最小触发条件为 A 在版本 1 写标记或发 PATCH，B 在 A 的授权等待窗口写成版本 2。原云端拒绝新增条件，首批两项均报 400，加入协议后通过。
- 不依赖定时等待。在授权桥返回前提交另一请求，验证两种先后顺序。B 先提交时 A 冲突，旧回执不撤销 B 的标记，执行保持 running，冲突不产生新事件。A 先提交则 B 认领失败，执行按旧合同取消。覆盖同 ID 再认领、另一会话照抄、冒用账户或设备、撤权、字段不全、两种协议混用、迁出迁回、当前请求重放、旧库无绑定、损坏待定版本、JSON 与 SQLite 冷启动及迁移。
- 固定 v184 客户端的 `runtime.ts`、`state.ts`、`homes.ts`、`store.ts`、`uploader.ts`、`types.ts`、`__tests__/fakes.ts`、`__tests__/control.test.ts` 共 8 份 Git blob，核心分别为 `7dd00c8408ccad71c9bae007b3467f1f10875e08` 及测试 `41b8294974590dd473a47f3ab83e51889edf20e1`。原函数与 24 项选定原测为 direct-port，仅在临时验证中运行。复用原 `retire`、`takeOver`、安装读写和错误处理，隔离本地恢复、资料和镜像。另加的 16 项为两种存储的回环检查。
- 本机临时复跑入口为 `f=.codex-audit/v180-cloud/install-18026/fixture`。`sh "$f/run.sh"` 固定基线，`CURRENT_CLOUD=1 sh "$f/run.sh"` 读取当前云源码并沿用旧报文，两组各 40/40，均观察到 6 次旧请求误停用。`CURRENT_CLOUD=1 GUARDED=1 sh "$f/run.sh"` 仅在模拟 API 层给本机两步注入同一对条件。接入前 30/40，新字段触发 400。接入后 40/40，4 次标记冲突、2 次 PATCH 冲突，全部保留新安装且没有遗留标记。各组重复覆盖，不累加。临时夹具不入库，以上时序及同等协议回归留在跟踪测试中。
- **真实接线仍未验证**。6 次安装冲突中原运行时均保留 `retirePending`，需桌面处理新增错误后再联验，不能开启协商。未启动真实桌面、Host 或手机，未实测真实文件清理、跨进程多实例、Windows/Linux 或安装包。代码只涉及云端 TypeScript、既有 Node 文件和 SQLite 路径，不引入平台命令、图标或打包资源。
