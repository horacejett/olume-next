# F01 B：统一文件转写独立候选

2026-10-28，Asia/Shanghai。状态：**候选实现、合成验证和完整 desktop typecheck 完成；未获准合入、安装或发布。** 完整会议仍为部分完成：录音、总结、豆包专用协议及真实 ASR 未完成。

## 授权与可复现基线

- 总控裁定不采用 A（插件直接使用 network 执行 ASR），允许准备 B 的独立、可审查代码及 DCO 提交/推送。授权不包含基座合入、上线、真实凭据/费用或 Electron 启动。
- 分支 `codex/meeting-asr-candidate` 从 `e8c3fcbe52e111889e1e007866832d53c6ed531d` 创建；合同探针 `4a0d73b2ef8b6d2de50465746be5572fdbaec7e9` 在本分支的 cherry-pick 为 `6d4664a9112d1fb4508eb2ed4ade04402648b418`。未改主线或旧工作树。
- 首个候选实现：`0f1183144516328a9a1554d3cfbae8bf9f2e6819`；技能测试路径修复独立提交 `eefd4ea92dc01f8498f139e87958aefdfb514fcd`（仅一个测试文件，便于单独挑取）；设置竞态修复为独立提交 `c6ec8a624`（仅设置组件与真实 DOM 预览测试）。本报告补充另成文档提交。
- 旧 OLume 固定 `26227bf615c7ec290e6e65731e0e91adb3d358db`，Apache-2.0；Cindy 固定 tag `v0.1.115`、commit `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。完整入口、IPC、服务、存储、生命周期与打包基线见 [前期核验](meeting-transcription.md)，该报告保留当时的 blocked 状态，不改写历史。
- 未安装依赖；使用现有 Node 22.22.3 / pnpm 10.33.2。仅合成 WAV、无效 token、`.invalid` 域名、fake HTTP、真实临时 Library SQLite、虚拟时间和组件 Chromium。没有读取旧用户数据或真实录音。

## 审查入口与精确影响面

| 文件（仓库相对路径） | 最终行为与边界 |
| --- | --- |
| `apps/desktop/src/shared/ghost.ts` | 增加 `GhostAudioTranscript`、`transcribe_audio` / `cancel_audio_transcription` 请求与结果联合类型。无 manifest/schema/receipt 变化 |
| `apps/desktop/src/main/cindy-brain/audioTranscription.ts` | 新统一 ASR 处理器：明确端点/模型/格式、真实分段解析、owner × 插件实例 × 安装批准版本 × runId 隔离、在途单飞、有限回执缓存、超时/取消 |
| `apps/desktop/src/main/cindy-brain/cindySlot.ts` | 既有 `cindy-request` 分派新 kind，新增可选传输依赖；在途工作参与既有忙状态，暴露生命周期中断入口。旧请求原路径保留 |
| `apps/desktop/src/main/cindy-brain/networkSlot.ts` | 仅 Host 内部第三参数可传 signal / connectionKey；选定连接独占域名/凭据，音频 MIME 收窄，AbortSignal 传至现有 HTTP；插件 payload 的 signal 仍无效，普通网络请求行为保留 |
| `apps/desktop/src/main/cindy-brain/index.ts` | 接现有网络槽、ledger 媒体读取和 connections；插件停止/崩溃、退出及账号边界中断 ASR。安装/凭据/出网守门未替换 |
| `plugins/olume-meetings/ghost.json`、`settings.html/js`、`settings-form.js` | 候选 `0.1.1-candidate.1`；设置页和会议内设置共用组件。一次性 token 只写 `/connections/asr`；非秘密端点、模型、语言、格式写 `/kv`。保存不发送音频 |
| `plugins/olume-meetings/transcription.js`、`service.js`、`.types/contracts.d.ts` | Library schema 1 → 2，新增转写表；开始前存运行状态，网络在 SQL 队列外等待；保留旧稿及其模型来源。重启 running/cancelling → interrupted；无自动重发；删除先写墓碑 |
| `plugins/olume-meetings/bridge.js`、`view.js`、`transcript-view.js`、`main-view.html`、`view.css`、`locale.js`、`asr-locale.js` | 可达的主动转写、取消、失败/中断、显式重试、真实时间戳 seek；纯全文明确无时间戳。状态刷新不重置正在播放的音频。五语、双主题和窄窗口 |
| `apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-runtime.md` | 作者合同新增“文件转写合同候选（未发布）”，仍由既有 `FORGE_GUIDE` raw import 和 Skill 同源分发 |
| `apps/desktop/src/main/maker-host/built-in-skills.ts` | 随包作者手册改变，bundle version 16 → 17。无路径/布局/receipt 变更 |
| `plugins/olume-meetings/NOTICE`、本报告、`.tests/`、`.preview/`、宿主对应测试 | 追溯、验证和交付证据；测试/预览不进入 `.cindy` 包 |

`packages/plugin-protocol`、能力说明 UI、manifest 校验、安装 receipt、语音输入 `LiteLlmTranscriptionProvider` / `transcribeVoiceInputAudioFile`、媒体 ledger/存储实现、原生打包配置均无改动。

## 为何复用已有授权

最初评估新 `cindy.audio` 能力后发现需要为旧未知字段新增显式批准事实，扩大 receipt 迁移和存量风险。最终候选复用 **已批准媒体寄存 + 已批准动态连接声明 + 用户在 Host 确认的具体域名/token**：原授权已能向该服务发送归属媒体；新增统一槽只收 hash、固定 multipart 字段与明确模型，不提供新的媒体/密钥读取权或托管额度。

插件产品代码仅调用 `cindy-request`，不调用 network 做 ASR。底层网络槽是 Host 内部传输复用，第三参数不出现在插件协议。指定 `connectionKey` 后不回落到其他连接、静态 host 或 Secret；实际接线按同 key 查询域名/token。没有新全局权限项、默认服务、通配域名或假 Agent callId。

**存量插件影响：Host 升级无需重新批准、重装或重填凭据。** 既有参数、receipt、manifest 和包格式不变；旧 DI 未提供 `fetchAudio` 时只拒绝新操作。原归档包不更新仍照旧运行。用户选择更新会议候选包时，新增的 `network.connections` 走现有权限差异确认，新域名仍走现有 Host 确认；不是绕过确认或静默扩权。

这是待审查的授权解释，不是替维护者作最终决定。[AGENTS](../../../AGENTS.md) 的门禁明确要求：“需放行人明确 Approve 才能合并”；[插件规则 §4/§5](../../dev-rules/plugin-security-and-authoring.md) 继续有效。本候选命中统一能力槽、共享协议与网络生命周期，所以即使复用原授权仍须审批确切补丁。

## 行为映射与实施状态

旧路径相对旧仓 `apps/electron/src/`，宿主新路径相对本仓 `apps/desktop/src/`。

| 上游行为 / 源码 | 本候选 / 测试 | 状态、差异与回退 |
| --- | --- | --- |
| `MeetingImportDialog` / `MeetingDetailView` → `meeting-ipc` → `meeting-service` 主动转写/重转写 | 插件设置 → view → bridge → `TranscriptionController` → `GhostCindySlot` → `GhostAudioTranscription`；组件预览、`transcription.test.ts` | `adapted-port`：改为导入后明确点击，不随导入收费。停用新增按钮可保留归档/阅读 |
| `meeting-settings` / `meeting-provider-catalog` / capabilities | `settings-form.js`，现有 connections 与 KV；预览证明保存零 ASR、密码框清空 | `intentional-divergence`：仅手动 OpenAI 兼容 BYOK，不带厂商预设/旧密钥迁移/托管默认 |
| `openai-transcription-url.ts`、`olume-asr-service.ts` 的端点和 multipart | `audioTranscription.ts` + 原 `networkSlot.buildUploadBody`；Host 和全链测试 | `adapted-port`：保留 file/model/response_format/language、路径前缀；不支持 prompt、自动格式回退或转码。超时 30 分钟 → 5 分钟，不改基座预算 |
| `olume-asr-service.ts`、`meeting-final-transcription` 的真实分段、说话人 | `parseAudioTranscript` 秒转毫秒、可选 speaker；`transcript-view` seek | `adapted-port`：保留供应商真实分段；不主动请求 diarization、不计算 logprob/confidence。非法/截断结果失败，不用旧宽松空响应语义 |
| `lib/meeting-transcript.ts` 纯文本按时长估算时间轴 | 全文 + `segments:[]` + 明确提示；纯文本组件截图 | `intentional-divergence`：不伪造时间戳；如需对齐工具应另立真实音频对齐能力 |
| `meeting-store.ts`、meeting-service 失败保留音频/旧稿、重启恢复 | schema 2 + 旧稿来源 + interrupted；真实 Library 升级/恢复测试 | `adapted-port`：沿用插件存储；没有数据库以外新存储。无自动重试，未知付费结果由用户确认后新 runId 重试 |
| 旧 ASR AbortSignal；旧 retranscribe 自身没有完整取消入口 | Host AbortController → network → HTTP；插件取消/删除竞态、Host 虚拟超时与停止测试 | `adapted-port`：补真实本机传输取消；已完成返回 cancelled:false，不撤回完成稿；不承诺供应商停止处理或免计费 |
| 旧录音全局状态、页面切换、后台执行 | 独立 main.js、BC 通知；SQL 队列与网络分开，页面可继续读/播放；重启不重发 | `adapted-port`：五分钟文件任务在途会纳入 Host 忙状态；无录音/胶囊 |
| `doubao-file-transcription-service/wire` 大 JSON 专用协议 | 未实现 | `blocked`：现有体积与协议不符，未放宽网络基座 |
| 会议录音、系统音频/麦克风、总结 | 未实现 | `not-started`：本候选只覆盖会后文件转写 |
| Electron/跨平台运行与打包 | 普通 TS/JS/HTML，既有主进程 import 和 Forge 打包；无新增 native、Shell 或平台分支 | 静态检查；macOS 仅 Chromium/Node 验证。Windows/Linux/Electron 和实际 ASR 均未实测 |

## 测试与可审查证据

所有命令从本分支工作树执行，PATH 使用既有 Node/pnpm 工具目录。各组统计有明确范围，不把同一用例多次运行累加为总数。

| 检查 | 命令 / 结果 |
| --- | --- |
| 插件全链与归档回归 | `pnpm exec vitest run --config plugins/olume-meetings/.tests/vitest.config.mts --maxWorkers=2`：**34/34**；含 11 转写、8 历史合同探针、10 归档、3 bridge、2 Forge/五语 |
| Host 与批准兼容 | 在 `apps/desktop` 执行下方命令：**323/323，8 文件**；新统一槽 16、Cindy 入口 132、网络 131、receipt/consent 44 |
| 插件类型 | `pnpm exec tsc -p plugins/olume-meetings/.tests/tsconfig.json`：通过；严格 JS/declarations 检查，不代替 desktop 全包类型 |
| 新增运行代码与测试 lint | `pnpm exec eslint --config plugins/olume-meetings/.tests/eslint.config.mjs ...`：通过；具体覆盖 Host audio 模块/测试、插件 JS、ASR fixture/测试、预览及 runner |
| 作者合同与技能升级回归 | 在 `apps/desktop`：`pnpm exec vitest run src/main/maker-host/__tests__/built-in-skills.test.ts --maxWorkers=2`：**44/44**；实际 materialization、全部 reference 与 FORGE_GUIDE 字节一致；旧测试路径修复及前后对照见下 |
| Chromium 可重复组件验收 | `node plugins/olume-meetings/.preview/run.mjs --engine chromium`：**1/1**；实际引擎 **Chromium 148.0.7778.96 / darwin**。五语 en/zh-CN/zh-TW/ja/ko × light/dark × 1280/520；共 25 张截图加 overview |
| 完整 desktop typecheck | 总控确认 A 构建退出后错峰运行 `pnpm --filter desktop typecheck`：**通过，退出码 0**（01:58 完成）。本次共享类型位于 desktop，`packages/plugin-protocol` 无改动；未运行候选源码 bundle |
| code-simplifier 复核 | 状态标签/错误与逐字稿展示拆入 `transcript-view.js`，设置页与主页面共用 `settings-form.js`；无顺带框架重构。复核修复完成与取消竞态、有限回执缓存满时的重复请求 |

## 交叉审查与设置竞态关闭

- 专项 A 锁定 `0f1183144516328a9a1554d3cfbae8bf9f2e6819` 的 Host 审查，正式证据提交 `34b2eac3ac75794f14fb83e2ca9151e8dca335a2`，路径 `docs/olume/iterations/meeting-asr-review.md`。8 项真实生产接线摘取检查 + 11 项插件持久化检查通过，在该范围未发现新增可复现 Host 缺陷；并非完整 Electron / 真实服务验收。后续设置修复不改这六个核心 Host/持久化文件。
- 专项 C 复现 P2：保存同域新 token 期间，`loadConnections` → `translate` 提前启用断开按钮；断开完成后在途保存可重新建连。总控补充初始 KV 慢响应无条件覆盖草稿的同组件边界。
- 修复使用单一 busy 状态覆盖初始化、保存、断开。所有输入与按钮都从该状态派生；翻译与回查只同步显示，不提前解锁。`onsubmit` / `disconnect.onclick` 各自检查操作闸，直接触发处理器也不能并发。初始化用 `Promise.allSettled` 等所有读取结束才回填并开放编辑；失败时也不会遗留一项晚到的初始化读取覆盖新草稿。没有新增框架、全局状态或宿主协议。
- 真实页面与 DOM 回归增加：延迟 KV 时提交零写入；初始和编辑后的语言刷新；保存中刷新语言并直接触发 submit/disconnect，零额外写入；断开中刷新语言并直接触发 submit/disconnect，零额外保存或重复断开；释放延迟请求后最终仍断开，之后用户明确重连才保存。异步操作以 gate 控制，不用随机等待猜测顺序。
- `node plugins/olume-meetings/.preview/run.mjs --engine chromium`：修复后 **1/1 通过**，Chromium 148.0.7778.96，原归档/播放/转写/取消/恢复和五语 × 双主题 × 双尺寸场景同轮通过。插件严格 JS 类型与设置组件/预览 ESLint 通过。按总控安排，纯 JS 修复未重复整桌面 typecheck；Host 与共享类型仍是此前已完整检查的版本。
- 专项 C 已按 `c6ec8a624081e23afcc5778f7ed9b4c4b4022524` 独立 DOM 复验并关闭两项 P2；正式报告提交 `09379b401d61d9088d917a53b9f84224058270eb`，路径 `docs/olume/iterations/meeting-asr-ui-review.md`，保留原始发现和修复后证据。两份交叉审查均不构成基座合入批准。

宿主命令（`apps/desktop`）：

```sh
pnpm exec vitest run \
  src/main/cindy-brain/__tests__/audioTranscription.test.ts \
  src/main/cindy-brain/__tests__/cindySlot.test.ts \
  src/main/cindy-brain/__tests__/networkSlot.test.ts \
  src/main/cindy-brain/__tests__/networkSlot.connection.test.ts \
  src/main/cindy-brain/__tests__/networkSlot.file.test.ts \
  src/main/cindy-brain/__tests__/networkSlot.oauth.test.ts \
  src/main/cindy-brain/__tests__/ghostInstallReceipt.test.ts \
  src/main/cindy-brain/__tests__/ghostInstallConsent.test.ts --maxWorkers=2
```

截图/过程日志位于 `.codex-audit/meeting-asr-candidate/`，不入 Git。已目视核对中文主页面、英文设置页，布局、内容与时间戳可读；截图不代表宿主协议或真实服务实测。正式证据是本报告及可重复测试源码。

额外运行 `built-in-skills.test.ts` 全部 44 项时，首次有 27 项失败：1 项为新增独立参考页未进入旧 Forge guide 的本次问题，已将合同并入既有 runtime 章节并单独复验通过；其余 26 项是测试硬编码 `appData/Cindy/shared-system-skills`，现有产品路径为 `appData/OLUMENext/shared-system-skills`。测试文件与路径实现相对基线 e8 未改，候选 `built-in-skills.ts` 仅改 bundle version；**这是静态归因，未运行完整基线副本对照**。不把这组失败忽略或算成通过，路径断言整理由主线处理。

02:04 后续对照：在上述候选上完整重跑技能测试，确认 **18 pass / 26 fail**；再仅替换测试文件内 20 处 `'Cindy'` 目录字面量为现有生产代码 `sharedBuiltInSkillsRoot()` 使用的 `'OLUMENext'`，完整重跑得到 **44 pass / 0 fail**。补丁只改测试断言/fixture 路径，没有改产品目录、迁移、链接、批准记录或技能投影；单独 DCO 提交，供总控独立审阅/挑取。JSON 前后结果留于 `.codex-audit/meeting-asr-candidate/skills-before.json` / `skills-after.json`。先前静态归因现已有最小补丁的行为对照证据；完整基线副本仍未另跑。

扩展到所有触及宿主文件的 ESLint 未全绿：`cindySlot.test.ts` 6 项、`index.ts` 13 项、`built-in-skills.ts` 1 项，共 20 项。用 ESLint API 对 `git show e8c3fcbe52e111889e1e007866832d53c6ed531d:<file>` 的源码执行相同配置 `lintText`，并与当前 `lintFiles` 比较，三文件的错误数量及 `ruleId + message` 集合完全相同；没有新增 lint 错误。候选新增模块、插件与新测试的定向 lint 已通过，不把存量错误顺带改成框架修复。

## 保留风险、回退和合入前条件

1. **基座审批仍待办。** 本分支可审查、可复现，但不合并、不安装、不发布。根版本、CHANGELOG、PROJECT-STATE 正本由总控在获批整合批次统一更新；本报告是独立候选交接。
2. **版本元数据尚不可用于发行。** 候选标记 `0.1.1-candidate.1`；`minCindyVersion:0.1.64` 是原归档包留下的声明，并不证明 ASR 可用。新合同尚无正式 Host 版本，不能编造“最早支持版本”；合入与发布时必须分配准确 Host 版本、同步该字段和作者手册，再做发现/安装兼容验收。旧 Host 新 kind 会显示不支持，归档原功能保留。
3. **数据回退不是直接降级插件。** schema 2 增表不改旧归档列，现有 Library 在迁移前自动备份；测试证实旧 schema 1 migrate 会拒绝更高版本。首选回退 Host/关闭转写入口并保留 schema 2 读取；不能删库或把旧插件直接覆盖升级后状态。若恢复升级前备份，须先另存新增会议和逐字稿并单独确认数据影响。
4. **取消边界。** 本机 HTTP AbortSignal 已实测；远端是否已处理/计费未知。5 分钟预算、每插件单飞、缓存最多 64 条/15 分钟仅进程内，不提供跨重启或供应商端收费幂等保证。
5. **实际集成未验收。** 主进程 Electron sender/owner 分区、系统受信弹窗、真实 safeStorage/媒体 ledger、退出/崩溃实机事件、代理与供应商限额/响应、非 WAV 编解码、Windows/Linux 原生运行、安装包均未测。相关连接/媒体边界使用真实网络槽和 DI 合成 fixture；不以 fake HTTP 证明真实 ASR。
6. **F01 缺口继续保留。** 豆包专用协议、录音、总结、主动说话人分离与置信度、服务端取消/退款、长音频异步任务均未实现。此候选完整覆盖的是一个受限 OpenAI 兼容文件转写路径。
