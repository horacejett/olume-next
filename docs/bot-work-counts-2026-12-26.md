# 独立 BOT 的本机执行计数

2026-12-26。开发基线 `37cf462166982b709fd4e0d64df9bb96b5a48231`。仅在隔离环境验证，保留 0.1.55、SQLite 格式 1、现有导入、离线核验和回退命令。没有更改线上底本 `66dd629d0`、独立热修 `93837eb07c`、发布器、权限或运行中的服务。

后续[隔离排空演练](upstream-parity/cloud-v206/bot-heartbeat-drain.md)在新构建的同一写入进程中暂停签发并复用本页聚合。单独调用 CLI 的含义和旧版发布限制不变。

## 调用与解释

由有权访问合成目录的非 root 服务 UID 在本机执行。使用同一构建产物中的 `bot-storage.mjs` 及其模块。不要给其他用户授予执行任意存储命令的权限。生产安装的旧 CLI 未包含新增命令。以下仅为合成演练示例。

```sh
node --no-warnings "$probe/bot-storage.mjs" work-counts "$synthetic_bot_dir"
```

一次请求只在标准输出写一行 JSON，成功读取时包含以下七个非负整数，不含账户、房间、设备、任务、原文、标识、路径和时间。退出码 2 表示至少一项非零，0 表示此次观察全零，1 表示不可用且标准输出为空。外部超时、缺字段或异常退出均须视为未知。**零值不能单独放行切换。**

| 字段 | 观测口径 |
| --- | --- |
| `queued` | 排队中的执行，包含前序未完、权限或客户端能力可能阻止领取的执行 |
| `running` | 租约仍有效且没有收到停止请求 |
| `stopping` | 已请求停止，租约仍有效，等待执行端确认取消 |
| `expired` | 租约到期或超时，存储仍标记运行，尚未回收 |
| `expiredStopping` | 停止请求尚未确认且租约已到期 |
| `deferred` | 未取消、尚未到期的延期轮次 |
| `due` | 未取消、已到期但尚未处理的延期轮次 |

前五项以执行为单位、相互排斥。后两项按轮次计数，一个轮次可涉及多个伙伴。终态执行不计入。时间采用本机毫秒，租约或延期等于当前时刻即到期。未开工的计划、滞留在授权桥或网络队列中的请求、消息上传和 WS 会话不在计数范围内。

## 读取边界

- [CLI](../services/bot-storage-cli.ts) 和[既有目录校验](../services/companion-cloud/storage-migration.ts)共用私有目录、UID、单链接文件要求。原 `check` 会创建写锁、核验整库和对象，不能用于在线观察。新命令不绕过原离线命令的锁要求，也不调用迁移或模型 API。
- [只读实现](../services/companion-cloud/execution-preflight.ts) 仅访问固定 `state.sqlite`。在 SQLite 打开前核对回滚日志格式，拒绝 WAL。以只读、零等待、临时表仅用内存的单一读事务校验文件、应用标志、格式、初始化状态和表结构，在 SQLite 内按现有索引定位执行与轮次并聚合。无写锁、无媒体访问、无新增表或索引。未引入后台采样、HTTP 接口、网络监听或新的授权。
- 口径来自 [executionState](../services/companion-cloud/executionState.ts)、[实际领取与续租](../services/companion-cloud/model.ts)、[行编码](../services/companion-cloud/sqlite-state.ts)和[延期轮次](../services/companion-cloud/workNotifications.ts)。保留停止中的执行仍有租约的语义。遇到未知状态、无效期限、索引与租约冲突、独占锁、损坏或格式不符时停止并报告不可用。该检查不执行整库完整性审计，不能替代停写后的 `check`。
- DELETE 日志模式的短读事务仍会短暂占用共享读锁。只作按需单次检查，避免高频轮询。发布演练限定 2 秒并对失败关闭放行。不要用 `immutable` 忽略活动库上的锁。

## 预检与切换之间的竞态

[真实 HTTP 测试](../services/companion-cloud/execution-preflight.test.ts) 在领取请求等待授权响应时取得全零快照，随后另一请求发消息入队，原请求仍可领到任务。`BEGIN IMMEDIATE` 未提交时也只能观察到上一次提交状态。重复采样、只看连接数、查写锁或持有运维锁都不能消除这一窗口。原上线流程的管理锁仅串行化运维操作，既有代理排空工具等待的是旧进程代次退出。

需要无中断切换时，先让唯一的领取入口停止签发新租约，覆盖所有调用路径和在途授权回调。保留心跳、交付、停止及取消回执。等待已放行请求完成，并使可能新增排队任务的入口静默。再次确认执行与轮次清空、WS 和传输可安全退出、回退及备份有效。持续保持暂停直到新版本就绪或回退完成。原有发布器没有这套互锁，单次心跳失败可能令老客户端中止执行。本轮仅评估并复现缺口，不设置开关、不改代理、不调用安装器。

## 隔离验收

macOS arm64，Node 22.22.3，pnpm 10.33.2，冻结离线安装。类型检查通过。以下 70 个文件、592 项全部通过，无跳过，含新增六项。聚合测试使用真实回环 HTTP、临时 SQLite 与独立 CLI 进程。覆盖双账户、取消握手、临界时刻续租及过期回收、不可用输出、文件与写锁不变、未提交事务、WAL、错误格式、权限和链接。既有授权桥测试替身复现授权等待。

```sh
pnpm typecheck
OLUME_CLIENT_SOURCE="$desktop" OLUME_V180_SOURCE="$v180" OLUME_V192_SOURCE="$v192" \
  pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud \
  services/bot-worker.test.ts services/bot-auth-bridge.test.ts services/runtime.test.ts
```

另用仅模拟行布局的合成库量测，文件 110.51 MB，16 万条消息、1.6 万条终态执行、8000 轮。覆盖索引先筛房间，再用主键查执行和轮次，12 轮完整读取函数 24–27 ms，含打开和关闭，不含 Node 启动。这是本机样本，不能据此保证生产读锁时间或写入延迟。

[既有同库发布演练](../scripts/bot-sqlite-release-smoke.mjs) 的原四参数模式在 Ubuntu arm64 仅回环环境验证通过。可选第五、六参数指定独立预检包和其干净提交。续租和停止流程复用 `93837eb07cc4d0f991be341166e9d03f955037c5` 的 `scripts/bot-polling-release-smoke.mjs`。只用合成账户，将新工具用于两个旧版当前正在写入的库。刻意带租约切换只用于兼容性回归，不能在生产照做。下列命令仅在隔离 Linux 网络命名空间运行。

```sh
node scripts/bot-sqlite-release-smoke.mjs "$old" "$hotfix" \
  66dd629d0d5595d43170efc6369b413349464b55 93837eb07cc4d0f991be341166e9d03f955037c5 \
  "$probe" "$probe_commit"
```

六参数演练通过。旧版与热修版均从干净源码离线构建，清单与上次演练相同。新 CLI 依次观察到空闲、排队、运行、切换后运行、续租并请求停止后待取消、回退后待取消、确认取消后空闲。账户进程保持，合成消息与附件仍可读取。比对开发底本与候选的 205 个发布载荷，仅存储 CLI 和复用目录检查的全量备份程序变化，BOT 服务端字节一致。另行执行 `pnpm exec vitest run services/full-backup.test.ts --maxWorkers=1 --testTimeout=30000`，43 项全部通过，合计 635 项。

未验证真实数据、实际 systemd 切换、生产 x64 与业务负载。未编排或执行线上发布。
