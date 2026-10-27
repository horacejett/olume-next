# F01 会议音频归档首版

本批次只交付音频导入、历史、详情、播放、重启读取和删除；全部明确标为「未转写」。录音、ASR、说话人、摘要仍为 `not-started`，不能称会议能力全面补齐。

## 可复现基线与源码映射

- 旧 OLume：`26227bf615c7ec290e6e65731e0e91adb3d358db`（只读）。
- Cindy：`makecindy/cindy` v0.1.115，`6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。
- 当前承接分支起点：`64966a5bb9a26d65888a37933ccc67a09552dc97`。
- 核验日：2026-10-27。沿用现有源码与许可证声明；本批次没有复制 Meetily 的实现。

| 行为 | 旧 OLume 源码（apps/electron/src/） | 新入口与实现 | 状态与差异 |
| --- | --- | --- | --- |
| 选择、校验、取消 | main/lib/meeting/meeting-audio-import.ts、meeting-ipc.ts；renderer/components/meeting/MeetingImportDialog.tsx | plugins/olume-meetings/audio.js、service.js、view.js | `adapted-port`：保留用户选择、真实时长校验、取消清理语义；浏览器 File，不暴露绝对路径；上限从 2 GiB 收窄为宿主 50 MiB |
| 持久化与恢复 | main/lib/meeting/meeting-store.ts、meeting-service.ts | service.js → Library db.*；deposit_media / release_media | `intentional-divergence`：Library 保存元数据、媒体仓保存音频；不移植外部 meeting.json；失败保留 pending/deleting，明确手动重试 |
| 历史与详情、播放 | renderer/components/meeting/MeetingHistoryView.tsx、MeetingDetailView.tsx、MeetingAudioPlayer.tsx、MeetingRuntimeProvider.tsx；preload/index.ts | main-view.html、view.js → 同源 /media/ | `adapted-port`：列表、详情、原生播放器、删除；不复制旧 Jotai/IPC；不自动转写 |
| 去重和删除 | main/lib/meeting/meeting-service.ts | service.js 按 SHA-256 去重、删除墓碑 | `intentional-divergence`：同内容仅一条记录；删除自己的寄存引用，不删除共享字节或源文件 |
| 运行/权限/打包 | Cindy main/cindy-brain/{forge,librarySlot,cindySlot}.ts、runtime/{ghostFiles,electronSandboxAdapter}.ts、renderer/cindy-brain/ghostPanelTheme.ts | 既有 .cindy 包与沙箱、Library、media deposit、主题投影 | `adapted-port`：只消费现有合同，没有插件基座、注册列表或权限改动 |

## 入口和边界

源码位于 `plugins/olume-meetings/`。产物通过现有「插件 → 导入本地 .cindy → 批准能力 → 使用」打开，也声明 mainView 导航。它是本仓维护的插件源码，尚未发布/签名/内置播种，不能称已经成为默认内置插件。`main.js` 在插件沙箱运行；面板用同源 BroadcastChannel，经 `/wake` 唤醒后调用它。单一逻辑实例串行持久化，不申请 Node、网络、麦克风或模型能力。

入口源码证据：`renderer/cindy-brain/installFlow.tsx` 在导入后处理 tab panel；`renderer/features/plugin/lib/ghostPluginViewModel.ts::ghostPrimaryAction` 优先把 tabPanel 映射为 panel，所以不需要伪造 Agent 指令或工具来启用「使用」。实际包由 Forge 打包并由 GhostManager.inspect 校验。没有执行真实安装或批准授权。

`minCindyVersion` 为 `0.1.64`：mainView、Library 在 v0.1.60 已存在，50 MiB deposit 在 v0.1.22 已存在；v0.1.61 的运行时仍为 schemaVersion 2，v0.1.64 的 `packages/plugin-protocol/src/manifest.ts` 已支持 v3 顶层 library/mainView/cindy 与独立版本字段（`6f9bf9e99043cb01ddb7485ced0db8b451504bf5`）。这记录合同出现的正式版本，不代表本次实测旧版本。本次源码和测试基线仍锁定 v0.1.115。

只接受 WAV、MP3、M4A、Ogg、WebM；先检查大小/浏览器音频元数据，WAV 额外检查完整 RIFF 边界，再由宿主核验魔数和配额。浏览器元数据成功不保证每一帧都能解码，播放器错误必须可见。MP4 视频提取、2 GiB 文件、流式媒体导入不在此批次。

寄存和 Library 不能跨系统原子提交：pending 记录先落盘，寄存回执确认后才 ready。中断后重新选择相同内容可继续；删除先写 deleting，再释放 hash 引用，最后删记录。库不可用显示错误，不回退空列表或重建库。卸载会按现有宿主合同释放媒体引用，Library 元数据保留；本批次只承诺应用重启，不承诺卸载后的音频恢复。

插件宿主语言合同仍为 zh-CN/en/ja/ko；zh-TW 被宿主映射为 en。准备第五语资源及预览不等于生产可自动切到繁体中文，此项 `blocked`，不绕过宿主来源读取浏览器语言。

迁移/回退：没有导入旧生产数据，没有改 Core schema 或存量插件。删除此新插件源码或回退本批代码即可撤回开发改动；已安装用户应先保留原始音频再卸载，不能把卸载视为无损数据回退。插件内部元数据 schema v1 通过 Library `db.migrate` 初始化；未来演进需追加版本，不能修改已发行迁移。

取消边界：选择器取消无操作；解码取消不写存储；请求已发送后必须等逻辑页 ACK 再发送取消，取消到达并释放引用后才显示「已取消」。若完成先于取消，则显示实际归档成功。超时或清理失败保留错误和 pending/deleting，不能以停止等待冒充撤销成功。

与旧版的其余分歧：不保留一次性 native 路径选择 token（浏览器仅交付用户选择的 File 字节）；不移植录音、Jotai 状态和 Electron IPC 私有桥；不保留可编辑标题、全文搜索、独立 10 秒跳转按钮、摘要/逐字稿操作。播放使用浏览器原生 controls。新实现保留归档行为并适配插件边界；成熟 Library、媒体账本、权限及打包实现均直接复用宿主，未另造存储后端。

## 验证记录

所有新运行时、测试和预览均在 `plugins/olume-meetings/` 内。测试使用临时目录、合成 WAV、真实 GhostLibrarySlot / LibrarySqlService / SQLite；媒体宿主为隔离桩并复用真实 sniffMediaMime。没有访问麦克风、ASR、付费模型、真实 IM 或用户数据。

本次环境：Node 22.22.3、pnpm 10.33.2，使用已有依赖。本机命令将 `~/.cache/olume-next-tools/bin` 放在 PATH 首位；跨机器复现使用已按仓库配置准备的同版本工具链。浏览器预览使用已存在的 Playwright Chromium，不执行下载或安装。

```sh
# 在新仓根目录；使用已有 Node/pnpm，不安装依赖
pnpm exec vitest run --config plugins/olume-meetings/.tests/vitest.config.mts --maxWorkers=2
# 15 通过：10 行为 + 3 唤醒/取消协议 + 2 包与五语资源校验
# package.test.ts 调用真实 Forge，并输出 plugins/olume-meetings/olume-meetings-0.1.0.cindy

pnpm exec vitest run --config plugins/olume-meetings/.preview/vitest.config.mts preview.test.ts --maxWorkers=1
# 1 通过：实际 HTML/JS + 独立逻辑页/BroadcastChannel + 隔离 Library

pnpm exec tsc -p plugins/olume-meetings/.tests/tsconfig.json
pnpm exec eslint --config plugins/olume-meetings/.tests/eslint.config.mjs \
  'plugins/olume-meetings/*.js' 'plugins/olume-meetings/.tests/*.ts' 'plugins/olume-meetings/.preview/*.ts'
# 均通过；仅本插件静态检查，不运行 Desktop 全量 typecheck

pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/cindySlot.test.ts \
  -t '寄存|release_media' --maxWorkers=1
# 15 通过、116 不在本次筛选内：宿主寄存能力、限额、释放、在途记账

# 在只读旧 OLume 根目录，仅该文件使用 tmpdir 合成音频
bun --no-env-file test apps/electron/src/main/lib/meeting/meeting-audio-import.test.ts
# 5 通过、11 断言；禁用 .env 自动加载，没有改旧仓
```

复现打包只需在新仓根目录执行上述 `.tests/vitest.config.mts` 命令，`package.test.ts` 会调用真实 `packGhostDir`，随后用 `GhostManager.inspect` 验证生成包，不安装插件、不写用户配置。每次生成同名包会覆盖上次产物；Forge 排除 `.*` 目录和 `.cindy` 文件，因此源码内的 `.tests`、`.types`、`.preview` 受 Git 管理但不进入分发包。只有应用运行文件、四语 manifest 文案、五语面板文案、LICENSE/NOTICE 进入包。

本次最终包：`/Users/horacejett/Documents/OLume-next-worktrees/feature-parity/plugins/olume-meetings/olume-meetings-0.1.0.cindy`；SHA-256：`63b9cf862bd551e6d5bea842b3a2abbfe98c85c4e0d1d070120992c4e636e3e3`。ZIP 的生成时间可能使重新打包后的 hash 不同，验收以重新运行 Forge/inspect 和包内文件为准。生成包由插件目录 `.gitignore` 排除。

新增测试另经现有 `scripts/check-test-hygiene.mjs::scanTestSource` 定向检查：4 个测试文件的 resetModules / realWaits / sourceReads 均为 0。根扫描只覆盖 apps/packages/scripts，因此没有把根门禁通过冒充已覆盖 plugins。执行 code-simplifier 复核，保留服务、桥、音频验证、文案、面板职责分离；清理了无副作用的条件表达式，并确认没有顺带改动宿主。

| 验收行为 | 新测试证据 | 结果 |
| --- | --- | --- |
| 用户选择 → 归档 → 历史/详情/播放/seek | service.test.ts；preview.test.ts 原生 filechooser、真实页面、audio.play/currentTime | 通过，合成 WAV |
| 重复与并发同内容 | service.test.ts；preview.test.ts | 单记录、单插件引用，保留原文件名 |
| 损坏/空文件/不支持/超限/无效时长 | service.test.ts、preview.test.ts | 拒绝；媒体仓无新增副本 |
| 取消选择、寄存在途取消、唤醒未完成取消、消息重发 | service.test.ts、bridge.test.ts、preview.test.ts | 已取消后无残留；清理失败保留墓碑 |
| 写入失败、寄存拒绝/回执丢失、库不可用 | service.test.ts、preview.test.ts | pending 可重新选择恢复；不可用不当作空库 |
| 重启/删除释放失败/元数据删除失败 | service.test.ts 关闭 Library SQL 会话重开；preview 重建逻辑页 | 记录可读；删除幂等重试，原文件不变；桩中其他引用保留 |
| 打包与安装端校验 | package.test.ts → packGhostDir / GhostManager.inspect | 通过，无 Node/network 能力，不含隐藏测试/预览目录 |

组件预览在 macOS、Chromium 148.0.7778.96 执行：五语 × light/dark × 1280/520 px = 20 张，另有导入中断图，共 21 张。均无水平溢出，已人工查看总览与窄屏、失败状态；截图和 `summary.json` 保存在 `.codex-audit/meeting-library/`，不提交图片。繁体中文预览由测试宿主提供五语上下文，真实宿主仍回退英文。没有运行会启动 Electron 的 `ui:check`；独立插件 HTML 不在现有 renderer 场景注册表中，本批采用直接渲染真实页面的隔离 Chromium 预览。

## 未验证和后续

- `blocked`：真实宿主 zh-TW 自动跟随。需另行扩展插件公开语言合同；本批不修改共享基座。若另开此改动，按 `docs/dev-rules/plugin-security-and-authoring.md` §5「插件基座改动一律走白名单确认门」进行单独审查。
- `not-started`：正式官方签名/发布/随包注册；默认安装中没有自动出现本插件。当前交付为源码和本地可导入包。
- `not-started`：录音、ASR、说话人、摘要、旧会议数据迁移、音频导出和 >50 MiB 导入；不作全面会议对齐声明。
- 未启动真实 Electron 桌面，未验证系统选择器、真实媒体账本/GC、所有者切换和长录音高内存峰值；隔离宿主测试不等于这些链路实测。
- 只实播合成 WAV。MP3/M4A/Ogg/WebM 依赖浏览器解码及宿主魔数，未逐格式实播。
- Windows/Linux 无运行环境；已检查插件不调用 Shell/Node、无平台路径或二进制、静态文件全部进包、类型和合同校验通过；这不是平台真机/安装包验收。未新增原生图标，使用宿主允许的 calendar-days 和默认插件图标。
- 一次上游深历史 `git log -S` 查询遇到 promisor 缺失对象并停止，未尝试修复或重取整个仓库；当前锁定基线、v0.1.61/v0.1.64 清单源码和本批测试均可读取，版本核验未依赖失败查询。

本批范围内归档闭环代码和隔离验证完成；F01 完整会议能力仍为部分完成。根文档、版本与 CHANGELOG 由集成者协调，本工作分支不更改这些文件、不推送。
