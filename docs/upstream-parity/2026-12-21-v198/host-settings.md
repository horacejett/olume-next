# v198 独立 Host 设置交接与隔离任务

2026-12-21，macOS arm64。**隔离 CLI 验收通过，正式 Host 部分完成。** 同一次 CLI 会话里可重启独立 Host，保留本地设置、暂缓标记和未完成预览。CLI 退出清理临时资料。正式桌面与真实资料尚未接入。

## 整合依据

- 分支 `codex/v198-host-settings` 从 `codex/olume-foundation` 的 `a2e9cea67fb842f426e0cee961cfa47b9310548b` 切出，包含[上轮纯文本队列](../2026-12-20-v192/host-lifecycle-next.md) `0a8a73b028`。仅改 `apps/host` 和本记录，主线负责统一交接、变更记录及发版。
- 基线从 [v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) 到 [makecindy/cindy v0.1.198](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623)。核对本地 `refs/olume-audit/v0.1.198` 对应 `23943ceee2a77fbf81c8e54632be8f6198dde623`，`apps/host` 树 `514019df89734c0ec3a9ff97f0ca3f79b273efdd`，`src` 下 2,155 项。整批取回对象时连接中断，改为按 Git 对象补取所需源码。Apache-2.0，Copyright 2026 XD Inc.。根 [LICENSE](../../../LICENSE) 与 [NOTICE](../../../NOTICE) 的 Git 对象均与上游相同，移植文件保留来源。
- Node 22.22.3、pnpm 10.33.2、better-sqlite3 12.11.1。核对现有清单及锁文件后执行 `pnpm install --frozen-lockfile --offline --ignore-scripts`，下载 0。复用先前隔离树同版本 Node ABI 的 SQLite 原生模块。没有增改依赖、数据库迁移、共享协议、安装入口或根版本。测试用独立 HOME、TMPDIR、CODEX_HOME 和合成数据。

## 行为与源码

下表 Host 文件相对 `apps/host/src/`，桌面文件相对 `apps/desktop/src/`，共享包相对 `packages/maker-shared/src/`。

| 行为 | v198 入口及依据 | OLUME 落点与测试 | 状态 |
| --- | --- | --- | --- |
| 独立进程读写、重置外观和布局 | `service.mjs:180`、`main.ts:3482,4438`、`profile-settings.mjs`、`appearanceSettingsCore.ts`、`agent/async-json-settings.ts`，桌面 `main/attachedAppearanceCore.ts`、`main/appearance/definition.ts`、`shared/appearanceSettings.ts`、`shared/layoutTree.ts` | `cli.ts → server.mjs → serve.ts → profile-settings.ts`、`appearanceSettingsCore.ts` 复用桌面标准化和布局校验，`profile-settings.test.ts`、`cli.test.ts` 覆盖部分合并、分组复位与跨进程重读 | adapted-port |
| 等待在途写入、撤权、辨别过期交接、重读失败继续禁写 | `assembly/settings-observation.ts`、`device-link/settingsOwnershipCore.ts` 与同名测试 | `device-link/settingsOwnershipCore.ts` 复用状态机，`settingsOwnershipCore.test.ts` 保留原 7 个情形。`test-support/control-scope.ts`、`test-support/detached.ts`、`lifecycle.ts`、`detached.test.ts` 补控制端身份、强制退出与改目录 | adapted-port |
| 关闭自动接续、重启后人工重试或取消 | 桌面 `main/maker-host/interruptedTurnAutoResumeSettingsCore.ts`，Host `agent/startupResumeCore.ts`、`agent/startupResumeCore.test.ts:393,699,725` | `profile-settings.ts → lifecycle.ts → agent/resident-tasks.ts` 接既有启动开关。`startupResumeCore.test.ts` 覆盖批次中关闭和同一身份不重启，`cli.test.ts` 实测手动领取、取消、下一次启动恢复 | adapted-port |
| 暂缓单条输入、定向解除及全部解除 | `agent/input-queue.mjs:2474`、`agent/input-queue.test.mjs:3203`，桌面 `main/maker-ipc/agent-input-coordinator.ts:3767,3798` 和 `inputQueueEditCore.ts`，共享 `messageSource.ts:241`、`queue.ts:107` | `cli.ts → serve.ts → isolated-task-service.ts → agent/paused-input.ts`，`agent-input.test.ts`、`cli.test.ts` 覆盖编辑、幂等重试、事务回滚、跨重启与旧编号 | adapted-port |
| 保留工具诊断的投影和 BOT 上下文边界 | 共享 `toolResultCompaction.ts`，桌面 `shared/toolResultPersistCap.ts`、`main/localDb/worker/opHandlers/toolResultCompactionTx.ts` | 将诊断提取、`compactToolCardResultWithProjection`、`compactStoredToolResult` 及边界 SQL 移至 `agent/wave4/toolResultDiagnostics.ts` 和 `toolResultProjection.ts`，沿用仓内 `projectToolResultPresentation`，原函数比对 10/10 | direct-port |
| 只读预览附加可回收空间 | `agent/wave4/databaseScanCore.ts`、`agent/wave4/databaseScanGrants.test.ts:758` | `agent/wave4/databaseScanCore.ts`、`database-preview.test.ts`。同一只读事务计算，检查表与列，排除重复、富内容及仍需保留的结果。有估值才附加 `auxReclaimableCount` 和 `auxReclaimableBytes` | adapted-port |

## 隔离边界和差异

- **intentional-divergence**　只开放已鉴权的本机 `/control/isolated-task`。由实例、身份代次、租约和创建者管道约束，控制目录与设置目录分开。上游桌面锁涉及 Electron 和正式资料，隔离入口只有一位 Host 写者，沿用排他租约。交接时只记录创建者 PID 与版本，获得租约后先恢复交接状态再启动任务。手动交还前重读所有域，失败保留禁写和原文件。临时文件按 0600 独占创建、同步并在替换前复核文件身份与写权限。拒绝链接、目录更换和异常内容。未验证真实桌面并发锁、断电耐久性或同权限恶意进程。
- **intentional-divergence**　只读写 `appearance-settings.json`、`layout.v1.json`、`interrupted-turn-auto-resume-settings.json` 和内部交接记录。保留 OLUME 内置背景与字体，过滤派生媒体字段。外观文件沿用上游 16 KiB，其他 JSON 沿用本机控制请求 1 MiB。复审时取消布局 256 KiB 与偏好 4 KiB 的临时限制，补入含扩展数据的测试。自动恢复默认开启，设置损坏时保留原文件并停用自动执行，避免无意启动。未接通知总线或桌面设置页。
- **intentional-divergence**　`hold`、`release` 要求可定向识别的编号，无参数 `release-all` 才全部解除。保留旧编号的编辑与移除能力。整队仍暂停，daemon 不接受这些新控制操作。仅执行既有合成只读预览，无模型调用、消息派发、数据库清理或远程能力。
- **not-started**　正式桌面接管、通用账号和其他设置域、真实模型任务、打包与服务安装。`chat_cache_messages` 和 `subagent_transcript_entries` 在当前库缺失，仅用上游形状的临时表验证估值。Windows 沿用入口禁用分支，Linux 未实机测试。未启动 Electron，未访问真实凭据、外部账号、生产数据或在用服务。未签名、发版、部署或运行 GitHub Actions。
- 回退时结束隔离 CLI 并回退本批提交即可。没有需要逆迁移的正式资料。正式接入前需接入桌面写锁与通知，验证两个写者、异常断开及生产构建入口。

## 可复验结果

1. 在忽略目录的固定上游副本运行 `node --import ./register.mjs --test apps/host/src/{profile-settings.test.mjs,device-link/settingsOwnershipCore.test.ts}`，4 + 7 项通过。保留原外观、文件锁和设置覆盖逻辑，用夹具代替 Electron 日志、部分 IPC 依赖、语音、快捷键、平台维护与媒体环境。`node --import tsx --test upstream-hold.test.ts` 摘取单条暂缓原例 1/1，SDK、账号、持久化和派发通知使用内存夹具。`node --import tsx --test apps/host/src/agent/wave4/aux.test.ts compare.test.ts` 原扫描示例 1/1、投影对照 10/10，使用临时 SQLite 和只读子进程。未运行完整上游应用。临时入口和日志留在 `.codex-audit/host198/`，对应 OLUME 测试已入库。
2. `pnpm --filter @olume/host-storage-probe typecheck` 通过。`pnpm --filter @olume/host-storage-probe test` 135/135，跳过 0。`node scripts/test-workspaces.mjs --tier db --workspace apps/host` 通过，复跑同一套 Host 测试。`GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene` 通过，362 个文件在基线内。初次类型检查发现交接凭据误传了数字，已按上游结构传入创建隔离资料的进程 PID 对象，补验旧实例失效、交接记录不匹配和提交前撤权。
3. 在 `apps/desktop` 运行 `pnpm exec vitest run src/main/__tests__/olumeAnalyticsDisabled.test.ts src/renderer/__tests__/olumeTapdbDisabled.test.ts`，2/2。在 `apps/mobile` 运行 `pnpm exec vitest run src/__tests__/olumeTapdbDisabled.test.ts`，1/1。统计保持关闭。
4. 以下 19 条命令逐行返回 `ok=true`。三次 Host PID 各异，首次重启后字号仍为 18，单条暂缓保留，运行任务为空且待恢复 1。再次重启只接手原任务，待恢复 0，领取返回 `completed`。

```sh
pnpm --silent --filter @olume/host-storage-probe run cli tasks <<'JSON'
{"op":"settings","section":"appearance"}
{"op":"settings-set","section":"appearance","value":{"uiSize":18,"motion":0,"wallpaperId":"olume-business"}}
{"op":"settings-pause"}
{"op":"settings-resume"}
{"op":"settings-set","section":"autoResume","value":false}
{"op":"create","title":"隔离验证"}
{"op":"enqueue","clientId":"a","text":"暂缓"}
{"op":"hold","clientId":"a"}
{"op":"preview"}
{"op":"restart"}
{"op":"settings","section":"appearance"}
{"op":"jobs"}
{"op":"queue"}
{"op":"release","clientId":"a"}
{"op":"settings-reset","section":"appearance","fields":["uiFont"]}
{"op":"settings-reset","section":"autoResume"}
{"op":"restart"}
{"op":"jobs"}
{"op":"collect"}
JSON
```
