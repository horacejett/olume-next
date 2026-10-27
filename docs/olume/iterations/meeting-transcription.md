# F01 会后转写：协议复用与宿主边界核验

状态：**部分完成，用户主动转写入口仍为 `blocked`**。本批完成源码映射和离线合同验证，不把 fake HTTP 返回值当成真实 ASR，也不把可上传音频等同于已接通转写。音频归档首版继续按 [meeting-library.md](meeting-library.md) 工作。

总控接续决定（2026-10-28）：不采用下文 A 的通用网络绕行，继续保持统一模型通道。下文 B 在独立 `codex/meeting-asr-candidate` 准备可审查实现、插件入口和合成兼容证据；允许提交与同步候选，但基座改动仍待维护者针对具体补丁批准后合入。主线当前仅收录本报告与探针，不含 ASR 运行实现。

## 固定基线与范围

- 核验日期：2026-10-28，Asia/Shanghai。
- 旧 OLume：只读工作区 `/Users/horacejett/Documents/OLume开发`，固定 commit `26227bf615c7ec290e6e65731e0e91adb3d358db`，Apache-2.0；只读源码和运行纯函数测试，不读旧会议或凭证。
- 上游 Cindy：[makecindy/cindy](https://github.com/makecindy/cindy)，tag `v0.1.115`，commit `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。
- 新版 OLUME：`codex/meeting-transcription`，起点 `d018c10a2db4b90947a9ca727a2e4aa5bc65ab14`；会议插件 `0.1.0`。根与插件版本由总控统一处理。
- 本批只修改本报告及 `plugins/olume-meetings/` 内测试。没有改宿主、沙箱、manifest、能力白名单或数据 schema，没有新增依赖、安装插件、启用托管服务或复制旧密钥。根及插件 LICENSE / NOTICE 保留。

源码一致性复验：旧仓上述会议/ASR/IPC/打包链相对固定 HEAD 无未提交差异。Cindy 固定 commit 与新版起点之间，所核对的 `networkSlot`、`cindySlot`、`shared/ghost`、ledger、两个 voice-input 文件及 manifest 正本均无差异；`cindy-brain/index.ts` 只有导入文件选择框标签从 Cindy Ghost 改为 OLUME Ghost，媒体读取接线未变。比较使用 `GIT_NO_LAZY_FETCH=1`，未拉取或修补上游仓。

## 完整链路映射

表中旧路径均相对旧仓 `apps/electron/src/`，新宿主路径均相对新仓 `apps/desktop/src/`。`blocked` / `not-started` 表示尚无用户可用实现，不以测试替代产品入口。

| 行为 | 旧 OLume 源码 / 测试 | 新版现状 / 可复用位置 | 实施状态 |
| --- | --- | --- | --- |
| 导入后主动转写、历史重新转写 | `renderer/components/meeting/MeetingImportDialog.tsx`、`MeetingDetailView.tsx` → `preload/index.ts` → `main/lib/meeting/meeting-ipc.ts` → `meeting-service.ts` | 插件 `view.js` → `bridge.js` → `service.js` 仅导入、列表、详情、删除；没有 ASR 操作 | `blocked`：不能把存在旧入口或底层 HTTP 当成新入口已实现 |
| 设置与供应商可用性 | `meeting-settings.ts`、`meeting-provider-catalog.ts`、`meeting-transcription-capabilities.ts`；settings / capabilities 测试 | 插件尚无 ASR 设置；现有 `/connections` 或 `/secrets` 可保存用户新填凭据，`/kv` 可保存模型、语言等非秘密配置 | `blocked`：先确定合法调用合同；不默认启用任何 ASR，不复制旧渠道 |
| OpenAI 兼容文件协议 | `main/lib/olume-asr-service.ts` 的 `transcribeAudioBlob` / `transcribeAudioFileWithOpenAiCompatible`；`openai-transcription-url.ts` | `main/cindy-brain/networkSlot.ts` 的 `upload.hashes` 可由 Host 组 multipart；可复用 file / model / language / response_format / prompt 字段 | `blocked`：字节传输可行不代表模型通道获准；见下文实证 |
| 凭据和网络 | `channel-manager.ts` 加密密钥、`proxy-fetch`、`proxy-settings-service`；旧 ASR 请求使用 AbortSignal | 新 Host `networkSlot.ts`、`index.ts`、connections / Secret vault；仅 Host 注入 Authorization，插件不可读回 | 既有 Host 能力沿用；会议联网尚未声明或接线，不新增明文存储 |
| 豆包文件适配器 | `doubao-file-transcription-service.ts` / `doubao-file-transcription-wire.ts` 及 wire 测试：JSON 内 Base64、专用请求头、响应头状态码、utterances | 通用 `body` 仅 256 KiB 文本；`upload` 只组 multipart，不能转换为豆包 JSON 协议 | `blocked`：不能直接复用长录音请求；不放宽基座体积或另造文件出口 |
| 真实时间戳和说话人 | `olume-asr-service.ts` 秒转毫秒、logprob→confidence；`meeting-final-transcription.ts`；`MeetingTranscriptList.tsx` 点击 seek | 现有 `<audio>` 播放可继续复用；插件尚无逐字稿模型和呈现 | `not-started`：以后保留真实时间戳；纯文本结果不能伪装精确时间轴 |
| 旧版纯文本兜底 | `meeting-final-transcription.ts` → `lib/meeting-transcript.ts` 按时长估算句段 | 候选只显示全文并标明没有时间戳；禁止自动生成看似真实的时间点 | `not-started`：拟议差异，尚未实施 |
| 音频、记录持久化 | `meeting-store.ts` 原子 JSON 写入 / 索引；`meeting-settings.ts` v2 归一化；store / settings 测试 | 既有插件 Library `meetings.sqlite` v1 + `deposit_media`，音频由媒体仓保管，`ghostCanRead` 包含 `ghost-deposit` | 归档为既有 `intentional-divergence`；新增转写 schema / 恢复为 `not-started`，不另建仓 |
| 错误、重试、取消与恢复 | `meeting-service.ts`：导入失败保留音频、重新转写失败保留旧稿；导入 AbortController；重启 reconcile | 插件导入已有 pending / deleting 恢复；网络槽只有 Host 超时 AbortController，管子无调用方取消字段/操作 | ASR 为 `blocked`；不能声称取消插件等待即已中止上游收费 |
| 后台与页面切换 | 旧 `MeetingRuntimeProvider.tsx`、`meeting-atoms.ts` 管理录音运行态；main 执行文件转写 | 插件 main.js 独立逻辑页 + BroadcastChannel；当前 bridge 单次等待 120 秒 | `not-started`：ASR 不能塞入现有串行归档队列并锁住列表/删除；不能用 120 秒 UI 超时触发重复提交 |
| 当前统一模型能力 | Cindy `cindySlot.ts` / `shared/ghost.ts` | oneshot_text / embed_text / search_web / 图像视频 / deposit / release / query_job；没有音频转写 kind | `blocked`：不存在可直接调用的统一 ASR 槽 |
| 当前语音输入的文件 ASR | 新 Host `main/voice-input/LiteLlmTranscriptionProvider.ts`、`index.ts:transcribeVoiceInputAudioFile`；`main/device-link/voiceTranscribe.ts` | 已有 Main 文件转写函数，但返回纯文本，走现有语音路由；未暴露为插件合同，也未接收调用方 signal | `blocked`：不能借 device-link、Node Worker 或伪造 Agent callId 绕过插件边界 |
| 跨平台与打包 | 旧 `apps/electron/package.json` esbuild 打包 main，`electron-builder.yml` 分发；ASR 文件路径使用 Node path / Blob，不需要专用 native ASR binary | 插件仍按 Forge `.cindy` 本地导入，HTML / JS 与受管媒体协议；无原生 ASR 依赖 | 本批无运行时代码改动；macOS 仅纯测试，三平台实际 ASR / 安装包均未验证 |

旧链本身也存在限制：`retranscribeMeeting` 不接收取消 signal；重启 reconcile 依据会议总状态，而重新转写只更新 transcriptStatus，不能宣称它覆盖所有重新转写中断。移植前应补齐这些行为测试，不机械复制缺陷。

## 已确定的合同边界

1. **音频上传无需扩充文件能力。** Host `index.ts:readGhostMedia` 先 `ledger.ghostCanRead` 再读 blob；ledger 包含本插件 deposit 引用。`networkSlot` 代组 multipart，插件只传 hash。归档限额 50 MiB 小于上传单文件 64 MiB，但供应商自身限额仍需单独验证。
2. **BYOK 自建地址已有通道。** `network.connections` 支持用户显式添加 HTTPS 默认端口的裸域及 token，宿主确认后保存；模型名、路径前缀、语言可放 `/kv`。无需通配域名、放宽白名单或读取凭据。连接授权仍不能替代模型推理的产品规则。
3. **推理规则是真正阻点。** [插件工程规则](../../dev-rules/plugin-security-and-authoring.md) §4 明确：“模型调用一律走 Cindy 统一通道，不允许插件自建绕过通道的推理请求。”当前统一槽没有 ASR。原调度要求复用 network/secret 与这条规则存在需要总控裁定的边界；本批不能自行把“技术上可代发”解释为该规则已被豁免。
4. **同步长音频与取消不等价。** 旧文件 ASR 预算 30 分钟，Host 上传最多 300 秒；普通 JSON 请求最多 60 秒。`GhostPipeFetchRequest` 没有 signal / requestId / cancel 操作，未知 signal 被忽略。插件可停止采用结果并保留音频，但不能保证中止已发送请求，不能立即重试并宣称上一单已经取消。
5. **只接受可验证响应。** 网络 `ok:true` 表示代发成功，包含 HTTP 4xx/5xx；`truncated` 也必须拒绝解析为完成。旧解析器宽松接受空/异常响应，新链应区分合法静音空文本、损坏 JSON、错误响应、非法或不有限时间戳，不能拿畸形响应写出“完成”。

## 最小候选补丁与影响（尚未应用）

### A. 若总控明确允许显式 BYOK 文件 ASR 使用既有 network 通道

这是无需宿主修改的最小候选。授权范围只含用户主动添加连接并点击转写，不含默认托管、任意模型网络或后台自动提交。需要总控明确确认此路径对上述模型规则的适用解释；不为这次插件新增全局例外代码。

候选 manifest 增量使用已有字段（不能直接安装，settings.html 尚未实现）：

```diff
  "library": true,
+ "settingsHtml": "settings.html",
+ "network": {
+   "connections": [{
+     "key": "asr",
+     "label": "用户配置的文件转写服务",
+     "inject": { "header": "Authorization", "format": "Bearer {value}" },
+     "maxConnections": 1
+   }]
+ },
```

最小调用形态只依赖已有 `GhostPipeFetchRequest`，不传 key 或文件路径：

```js
cindy.fetch({
  url: approvedEndpoint, // 必须匹配用户已在宿主确认的连接域名
  method: 'POST',
  upload: {
    hashes: [meeting.hash],
    field: 'file',
    fields: { model: selectedModel, response_format: selectedFormat },
  },
  timeoutMs: 300000,
});
```

插件内后续增量：`settings.html/js` 一次性交 token 给 `/connections`；`transcription.js` 改造旧协议纯函数；`service.js` 通过现有 Library migration 增加转写记录（运行 id、状态、旧稿、时间戳、失败码）；`bridge.js` 增加 start/status/cancel；`view.js` 和五语呈现详情、重试与时间戳 seek。开始前持久化状态，结果落库前核对运行 id 与 tombstone；持久化失败或重启均不自动重发，保留旧稿与音频，提示用户明确重试可能再次收费。取消仅定义为“停止采用这次结果，上游请求可能仍在处理”，等待原请求终结再允许重试。打包前必须重新锁定 connections / upload 实际支持的最早宿主版本，不能沿用归档插件的 `minCindyVersion: 0.1.64` 而不核验。

采用前还需明确接受：最多 5 分钟的同步预算、调用方不能真正中断 HTTP，以及第三方自己负责模型/时长/费用。若这些不符合目标，A 不成立，应走 B，不能伪称原语义已补齐。回退只禁用新增入口并保留归档与逐字稿，能力更新使用现有插件更新批准流程；不能要求老归档用户重装或清库。

### B. 若必须遵循统一 ASR 通道并支持真实中断

需要总控单独批准宿主合同改动；本工作区不应用共享补丁。最小能力是：按插件归属的音频 hash、显式选定的用户服务/模型、语言、每次运行 id → 宿主转写；返回全文、供应商真实时间戳和稳定错误码；另有同 owner × 插件 × 运行 id 的取消操作。没有默认路由或隐式托管 fallback。

具体受影响面：

| 候选文件 | 必需增量 / 不变量 |
| --- | --- |
| `packages/plugin-protocol/src/manifest.ts`、desktop `shared/ghost.ts` | 同步可选音频转写能力与请求/响应/取消合同；不扩大旧能力，旧清单与 receipt 保持可用 |
| desktop `main/cindy-brain/cindySlot.ts` | 仅在新能力获批后接收 hash；按 owner/插件隔离运行和 AbortController；取消晚到不能覆盖已提交结果 |
| desktop `main/cindy-brain/index.ts` | 复用现有 ledger/blob、凭据与出网边界；不让沙箱读 key / 路径，不默认访问托管地址 |
| desktop `main/voice-input/LiteLlmTranscriptionProvider.ts` 或紧邻适配器 | 复用 multipart 出网代码，增加可选 signal 和结构化结果适配；保留旧语音输入返回 string 的合同与既有路由行为；不能只挂现有函数，因为它丢弃 segments |
| 插件能力展示及作者手册 | 新能力真实显示、安装/更新获批；未知字段兼容、版本边界、取消语义与全文无时间戳差异必须同步 |

这不是“改一行放行”的补丁：会触及插件基座白名单审批、作者合同同步、升级无感回归和三平台宿主类型检查。应由总控先决定采用的调用合同，再独立立项。禁止以 Node、直接 fetch、额外 IPC、非 HTTPS localhost 或假 callId 规避。

## 验证记录

所有测试仅用合成 WAV、`.invalid` 保留域名、明显无效的假 token、fake HTTP 和虚拟时间，不访问真实 ASR。网络探针调用生产 `GhostNetworkSlot`；凭据/已批准连接/媒体读取是 DI 假实现，不宣称实际保险库、系统批准弹窗或 Electron 出网已验收。首项复用真实 `MeetingService` 和 Library SQLite 实现，重建服务后上传之前保存的合成音频。

| 检查 | 命令与结果 |
| --- | --- |
| 新增 Host 合同探针 | `pnpm exec vitest run --config plugins/olume-meetings/.tests/vitest.config.mts transcription-contract.test.ts --maxWorkers=2`：8/8 通过 |
| 会议插件完整定向回归 | `pnpm exec vitest run --config plugins/olume-meetings/.tests/vitest.config.mts --maxWorkers=2`：23/23 通过（8 合同 + 10 归档 + 3 bridge + 2 打包/五语）；Forge 实际打包并由安装端 inspect，不安装；测试仍不进入 `.cindy` |
| 插件运行时类型 | `pnpm exec tsc -p plugins/olume-meetings/.tests/tsconfig.json`：通过；此配置只检查插件 JS 与 declarations，不含测试 TS |
| 新增测试静态检查 | `pnpm exec eslint --config plugins/olume-meetings/.tests/eslint.config.mjs plugins/olume-meetings/.tests/transcription-contract.test.ts`：通过 |
| 新增测试类型 | TypeScript API 按 desktop compilerOptions 仅检查新增测试文件：0 诊断；补齐合成安装记录 approval，并将上传 bytes 复制为确定的 ArrayBuffer 后交给 Response。此结果不代表宿主全量 types 通过，复现脚本见下 |
| 旧版原始测试 | 在固定旧仓运行下列 Bun 命令：26/26 通过，6 文件、46 断言；只有 store 测试使用独立临时目录，测试后清理 |

```sh
bun --no-env-file test \
  apps/electron/src/main/lib/meeting/meeting-final-transcription.test.ts \
  apps/electron/src/main/lib/meeting/meeting-transcription-capabilities.test.ts \
  apps/electron/src/main/lib/meeting/doubao-file-transcription-wire.test.ts \
  apps/electron/src/main/lib/openai-transcription-url.test.ts \
  apps/electron/src/main/lib/meeting/meeting-store.test.ts \
  apps/electron/src/renderer/lib/meeting-transcript.test.ts
```

8 项合同探针逐项覆盖：归档后重建服务、按 hash multipart 上传与凭据注入；越权音频拒绝；缺 token 拒绝；未确认域名拒绝；当前无 network 声明的归档插件拒绝；HTTP 401 仍为代发成功；长 JSON 音频超过 256 KiB 拒绝；30 分钟预算钳制到 5 分钟且未知 AbortSignal 不生效。后两项记录真实能力边界，不是希望长期固化的产品语义。

新增测试文件定向类型检查（新版仓根目录）：

```sh
node <<'JS'
const ts = require('typescript');
const path = require('node:path');
const target = path.resolve('plugins/olume-meetings/.tests/transcription-contract.test.ts');
const configPath = path.resolve('apps/desktop/tsconfig.json');
const config = ts.readConfigFile(configPath, ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath));
const program = ts.createProgram([target], {
  ...parsed.options, noEmit: true, allowJs: true, checkJs: false,
});
const source = program.getSourceFile(target);
const diagnostics = [
  ...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source),
];
if (diagnostics.length) console.log(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: ts.sys.getCurrentDirectory,
  getCanonicalFileName: p => p, getNewLine: () => '\n',
}));
console.log(`新增测试类型诊断：${diagnostics.length}`);
process.exitCode = diagnostics.length ? 1 : 0;
JS
```

按 code-simplifier 复核：复用原归档 fixture / WAV 生成器，探针只保留一套可注入 network 工厂；未把未获准的 ASR 控制器、空入口或假数据写进运行时。没有新增 UI，沿用既有页面而不重复生成相同截图。宿主全量 types 和汇总由总控集中执行。

## 保留缺口

- 本次仍未提供真实可用转写入口、转写设置、逐字稿、说话人、摘要或录音功能。
- 先完成调用合同裁定，再实施插件 UI / 状态 / 持久化；不要将本报告或通过的 fake HTTP 探针算作 ASR 验收。
- 未启动 Electron、麦克风或录音；未读取真实会议；未运行付费模型、实机 ASR、Windows/Linux 应用或安装包；无新 UI，因此没有本批转写页面截图。
