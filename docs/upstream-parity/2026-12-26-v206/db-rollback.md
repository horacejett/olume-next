# 数据库瘦身回滚和只读启动故障注入

基于桌面 `890da81ba0b7bc684aae5bc0d57ff6d6880e6aef` 与上游 v0.1.206 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。本次仅修正两个测试文件。生产读写、恢复判定、旧库迁移、数据格式和协议保持原样。

## 故障复现与修正

空白 HOME 的隔离临时目录内，修改前四项均失败。旧夹具在 `fs.writeFileSync` 的第一个参数里找临时文件路径，而 `maintenanceStore.ts` 通过 `atomicWriteFileSync` 先独占打开临时文件，再按数字文件描述符写入。旧夹具没有注入预期的 EACCES，应用实际走了成功路径。品牌名称与此故障无关。

直接同步上游三个测试片段，保留 OLUME 自有 `drizzleDir` 参数和全部断言。

| 上游来源 | 同步处 | 验证内容 |
| --- | --- | --- |
| #18440 `70e9b651b7` | `dbSlimmingMaintenance.test.ts` 按数字文件描述符和 `displacedRollbackVerified` 内容定位 | 有无默认备份两种场景，检查点写入首次失败均阻止启动、保留原请求，重试恢复原库且不覆盖旧备份 |
| #16131 `9a47cfe437` | 同文件按描述符和 `rollback-completed` 内容定位 | 物理回滚完成但状态未持久化时仍拒绝就绪，下一次重试可安全恢复 |
| #15874 `5ce6f8411f` | `dbSlimmingStartup.test.ts` 在 `fs.openSync` 按结果临时文件路径定位 | 读租约不能执行维护，写结果失败后保留预约，未发布成功结果 |

## 验收

- 同四项定向复测 4/4。瘦身维护、启动、启动状态、扫描、升级时序、Worker、开发重启和原子写共 8 文件 162 项通过，包含上述四项。
- 单独使用临时 SQLite 库跑 `migrationReplay.test.ts`，20/20 通过。`pnpm --dir apps/desktop db:validate` 六步通过，137 个 SQL、137 个快照与 49 个配套脚本一致。
- 桌面 tsconfig 下两个改动文件的 TypeScript 语法及语义诊断均为零。品牌术语检查、测试规范与暂存差异检查通过。整仓类型检查由总控统一执行。
- macOS arm64、Node 22.22.3、Vitest 3.2.7，测试进程使用空白 HOME、独立 TMPDIR 和单个工作进程。仅使用合成夹具，未打开任何真实数据库、账号或 Electron，未实测 Windows 实机。
