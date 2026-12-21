# BOT 本机云同步开关

2026-12-21 核验。分支 `codex/v192-room-settings` 从桌面整合基线 `4f5f12e52e5087272e7bc43e77310a95a8f60aa6` 切出。[开关代码](https://github.com/horacejett/olume-next/commit/c61b7344911ad26df93aef9f1238f334917f9100)与[群聊限制](https://github.com/horacejett/olume-next/commit/ee6d4a18d7485d16abc7e7c24323bc31d561965d)接续[房间历史](room-history.md)。本机开关和群聊新增成员限制已接通，上游云端暂停与清理流程仍有缺口，整体对标部分完成。本次未变更主线、总版本、交接正本、打包或云服务。

## 固定来源与预验

- [makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) 对应 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`。从 [#16584](https://github.com/makecindy/cindy/commit/28bccbdae39d92ba70962f240a256d8dc5ecd0bc) 的变更路径追至正式版，使用正式版的命令校验、主力电脑设置、开关、测试与组件场景。未用主线或预发布替代正式版。
- XD Inc.，Apache-2.0。根 [LICENSE](../../../LICENSE) 与 [NOTICE](../../../NOTICE) 保留，和上游的 Git 对象一致，分别为 `d645695673349e3947e8e5ae42332d0ac3164cd7` 和 `8a0a725caa23a95d89f25fdd6475d847c12501f3`。未改依赖和锁文件。
- 先将原版 `BotCloudSyncRow` 与其原测放到 OLUME 桌面隔离环境，4 条中 3 条通过。原测勾选清空云端的复选框失败，现有确认框没有该选项。云端的停用也无法按原协议恢复，故未增加清空操作。未启动完整上游应用。

## 入口与行为对应

路径相对 `apps/desktop/src/`，组件场景相对 `apps/desktop/scripts/fixtures/`。

| 用户操作及预期 | 上游实现与原测 | OLUME 入口、适配与证据 | 状态 |
| --- | --- | --- | --- |
| 打开本机 BOT 设置，主力电脑下显示同步开关。关闭后仍能找到恢复入口 | `renderer/features/bots/{BotsHomeView,BotHomeComputerSetting,BotCloudSyncRow}.tsx`、`BotCloudSyncRow.test.tsx` | 同名入口复用开关、原生焦点与双向确认。远程设置、未启用服务和降级副本无开关。测 `companionCloudUi`、`BotCloudSyncRow` 和 `companion-cloud-sync` 场景 | adapted-port |
| 取消保持原值，确认只允许可信桌面窗口切换 | `preload/preload.ts`、`main/maker-ipc/{channels,register}.ts`、`main/companion-cloud/commandCore.ts` | 原通道 `maker:companion-cloud:set-sync` 与原命令校验。拒绝非布尔、空主体和清空选项。无运行时返回 NOT_ENABLED。不暴露给设备远控。测 `control` | adapted-port |
| 独立保存，普通资料编辑或旧表单无法改回 | `hostCore.ts`、`main/localDb/ipc/botProfileWriterCore.ts`、`botCanonicalSession.test.ts` | `main/companion-cloud/host.ts` 经 `bots.ts` 与 `botProfileVersioning.ts` 在现有档案版本事务内保存。建档移除普通表单注入的同步字段。复用原测及 `botProfileVersioning` | adapted-port |
| 关闭阻止新同步，保留本机 BOT。恢复跳过暂停期间的消息 | `shared/companionCloudSync.ts`、`main/companion-cloud/{runtime,mirror,homes}.ts`、`main/maker-ipc/chatServer.ts`、`localOnly.test.ts` | 沿用基线的偏好字段和镜像时间过滤，接通切换、等待登记和上传完成、房间缓存失效、主力与安装复核、状态推送。关闭时阻止新认领、资料上传、云端房间读取、合并和移交。移植 `chatServerCompanion` 在途资料发布用例，等在途写完，拦住后续发布，不发退役请求。另测 `control`、`mirror` 和 `twoDevices.harness` | adapted-port |
| 群聊候选不包含已停同步的 BOT | `companionCloudPresentation.ts` 的 `isKeptLocal` 和 `BotGroupSettingsDrawer.tsx` 候选过滤 | 两处沿用上游条件。既有成员关系保持不变 | direct-port |
| 预选项和旧窗口不能绕过群聊限制 | 上述候选过滤与 `chatServer.ts` 工作主体筛选 | OLUME 保留本地群聊创建器和既有服务。同步过滤 `BotGroupCreateDialog` 预选项，建群、批量成员变更和按主体邀请在主进程复核。测 `BotGroupCreateDialog`、`BotGroupSettingsDrawer`、`chatServerCompanion` | adapted-port |
| 保留云端已有内容 | 上游 `runtime.ts`、`localOnly.ts`、`state.ts` 支持停用、重开与清空 | OLUME 云 [29033b6fd9](https://github.com/horacejett/olume-next/commit/29033b6fd9463a671812dcc080756c422713c924) 的 `services/companion-cloud/model.ts` 在主体 PATCH 中仅接受 disabled 为 true 并执行退役。此开关只停本机，不发送停用、复活、删消息或清空资料指令。其他设备仍可看到已有云端内容 | intentional-divergence |
| 远端可逆暂停、清空与断点续清 | 上游 `localOnly.test.ts` 相关场景 | 需服务端提供区分暂停与退役的协议和确认机制，未接入 | blocked |
| 独立 Host、移动端和真机联验 | `apps/host/src/ipc-bindings/companion-cloud.ts` 等 | 本专项仅覆盖桌面，未新增远端配置接口 | not-started |

### 偏好与恢复边界

已有 `cloudSync: false` 继续生效。无独立偏好的档案保留基线行为，仍受原有服务能力、主力电脑和状态限制。设置页展示和取消都不写配置。用户确认恢复才更新 `cloudSyncSince`，自该时间起同步消息。恢复会按已有规则同步当前资料、记忆、技能、待办等，时间限制只适用于对话消息。主力变化、账号切换、安装不匹配、无法确认归属或写入前失败时不开放同步，可重新确认后再试。已有云端主体被退役、缺失或缺少可核实的安装记录时不自动重建或抢占。正在传输的请求无法撤回，切换会等待正在运行的同步轮次结束。

## 验证

macOS，Node 22.22.3，pnpm 10.33.2。复用隔离工作树已有依赖。云端使用固定提交的 `git archive` 源码，服务仅监听随机的 127.0.0.1 端口。临时身份与临时存储在测试后清理。未接入生产账号、真实消息或用户数据。

```sh
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/companion-cloud/__tests__/ src/main/maker-ipc/__tests__/chatServer*.test.ts src/main/localDb/ipc/__tests__/{botCanonicalSession,botProfileVersioning}.test.ts src/renderer/features/bots/__tests__/{BotCloudSyncRow,companionCloudUi,BotGroupSettingsDrawer,BotGroupCreateDialog,ChatGroupSettings}.test.tsx)
pnpm --filter desktop run --if-present typecheck
GITHUB_BASE_REF=codex/v192-desktop-integration pnpm check:test-hygiene
pnpm ui:check --page companion-cloud-sync --theme all --case all --locale all --engine chromium
pnpm ui:check --changed=4f5f12e52e --theme all --engine chromium
node --experimental-transform-types scripts/companion-loopback-smoke.mjs "$CLOUD_SNAPSHOT" --install-retirement --room-history
node --experimental-transform-types scripts/companion-loopback-smoke.mjs "$CLOUD_SNAPSHOT" --install-retirement --room-history --sqlite
git diff --cached --check
node scripts/check-dco.mjs --base 4f5f12e52e --head HEAD
```

- 桌面 32 个文件 1,622 项通过。普通测试跳过的 8 项回环已单独运行。除 `29033b6fd9463a671812dcc080756c422713c924` 以外，还复测了 `c908ff569e19eaca7abbb55e61ad80d18751d9f8` 和 `f763954bc42cb022f225b364e2009aa04a06b1dd` 的本地源码快照，最后一版对应旧查询协议，将命令中的 `--room-history` 替换为 `--legacy-room-history`。每个版本分别跑 JSON 与 SQLite，各 8/8，共 48 次用例执行通过。新增用例重启主力电脑运行时并从另一台设备读对话，仅看到关闭前和恢复后的消息。重启用例用内存偏好模拟宿主，实际档案版本持久化由 SQLite 的 `botCanonicalSession` 另测。
- 开关组件 448 × 360，简中、繁中、英语、日语、韩语，各检查浅色和深色下的开启、关闭、两种确认。Chromium 40/40 通过。开启减少动态效果后以空格打开、Esc 取消，验证状态不变，再点击打开并截图。检查了总览和中英文对话框。截图与日志仅保存在本地忽略目录。
- 执行偏差。最初两次组件检查漏写 `--engine chromium`，默认启动了隔离 Electron 组件预览，未事先取得该进程的启动授权。首次因翻译未写入失败，补齐文案后 40/40 通过，预览已退出。后续显式选用 Chromium。未启动完整桌面应用。
- 二次检查用临时入口和模拟资料加载真实 `BotHomeComputerSetting`、`BotGroupCreateDialog`、`BotGroupSettingsDrawer`。首次群抽屉截图为空，补齐 `startBotGroupSync` 后重跑。Chromium 720 × 860 双主题 8/8 通过。目检确认关闭后无主力电脑行，群里原有两名成员保留，候选只剩可邀请的 BOT。两个主题均报告“关闭”提示横向裁切，截图显示文字完整。临时入口未提交，相关功能断言均已写入仓库测试。
- 桌面类型检查、测试卫生检查（362 个文件在基线内）和差异空白检查均通过。使用 `code-simplifier` 复核命令参数、身份校验、状态重复写入与邀请分支，复用既有偏好和版本事务。
- 从整合基线运行 Chromium 双主题检查 542/542 通过。翻译文件被多个页面共享，以上数字包含其他页面。工具标明 `BotsHomeView.tsx` 在群能力场景中被替换，`vite-env.d.ts` 无渲染覆盖。声明文件通过桌面类型检查。
- 另用临时入口加载真实 `BotSettingsDrawer → BotsHomeView.BotSettings → BotHomeComputerSetting → BotCloudSyncRow`。初次缺少认证上下文，补齐后曾因资料加载顺序得到空图，随后补齐模拟设备订阅，等待认证初始化再加载模拟档案。Chromium 880 × 1000，开启和关闭双主题 4/4 通过。截图可见开关与恢复入口。工具标记的“返回对话”是原有 `sr-only` 隐藏按钮。仅替代宿主接口，未连接真实账号或设备。

Windows 和 Linux 仅复核共享 TS、主进程、预加载与渲染入口。未改平台分支、路径处理、Shell、进程回收、图标或打包配置。未实测两平台、安装包、真实多机和真实 IM。回退时按相反顺序撤销本专项代码，保留原有档案偏好和 [房间历史](room-history.md) 的读取与过滤逻辑。既有关闭状态不会因回退自动打开。
