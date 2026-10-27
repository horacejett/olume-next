# F01：会议 ASR 候选用户路径交叉审查

2026-10-28，Asia/Shanghai；客户端专项 C。**确认的 2 项 P2 设置竞态均已在 `c6ec8a624081e23afcc5778f7ed9b4c4b4022524` 修复，并经 C 独立 DOM 复验关闭；候选仍未获准合入。** 其余已审查的导入、主动转写、取消、失败保留旧稿、显式重试和时间戳跳转路径，在下述源码与合成证据范围内一致。该结论不代表真实 ASR 或完整会议能力已验收。

## 范围与版本

- 被审查工作树：`/Users/horacejett/Documents/OLume-next-worktrees/feature-parity`，分支 `codex/meeting-asr-candidate`；原候选 **`0f1183144516328a9a1554d3cfbae8bf9f2e6819`**；最终代码审查基准为设置修复 **`c6ec8a624081e23afcc5778f7ed9b4c4b4022524`**，插件版本 `0.1.1-candidate.1`。
- 开始阅读时为 `6d4664a9112d1fb4508eb2ed4ade04402648b418` 加未提交候选，D 随后提交为 `0f1183144`；本审查在该原候选上复跑 21 项定向测试，再独立核对后续设置修复。锁定时工作树干净；02:04 复核时仅 `apps/desktop/src/main/maker-host/__tests__/built-in-skills.test.ts` 存在 D 的后续未提交修改，不属于此次 UI 审查或 21 项测试的执行范围。该测试路径整理随后单独提交为 `eefd4ea92dc01f8498f139e87958aefdfb514fcd`。最终复验时 HEAD 为 `c6ec8a624`，两份设置/预览代码与该提交一致，仅 D 的候选报告仍在更新。
- 本报告写入 C 工作树 `/Users/horacejett/Documents/OLume-next-worktrees/cloud-capabilities`，分支 `codex/meeting-asr-ui-review`；仅交付报告，不修改 D 源码、根版本或状态正本，不合并、不推送。
- 来源沿用 D 的锁定基线：Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`、旧 OLume `26227bf615c7ec290e6e65731e0e91adb3d358db`，均 Apache-2.0。完整上游链路与差异见 [合同基线](meeting-transcription.md) 和 [候选实现报告](meeting-asr-candidate.md)。本次独立审查候选的用户可达性与行为，不重复进行整个上游移植审计。
- Host 权限、owner 和 receipt 由 A 单独复核；本报告仅核对前端调用能否进入既有连接授权路径，不替代 A 的结论或基座审批。

## P2-1（已关闭）：保存尚未结束时，“断开连接”会被重新启用

**原候选定位：** `plugins/olume-meetings/settings-form.js:48`；关联 `:57`、`:60`、`:86`、`:108`。

`onsubmit` 先通过 `setBusy(true)` 禁用按钮，但随后的 `loadConnections()` 调用 `translate()`。只要存在已保存连接，`translate()` 就直接把 `disconnect.disabled` 改回 `false`，忽略当前保存仍在进行。两个事件处理函数也没有共享的在途状态守卫；并发的断开操作结束后还会把保存按钮重新启用。

复现条件与步骤（全为合成数据）：

1. 已有 `asr.example.invalid` 的连接，在同域填写一个新 token 并保存。
2. 让 `POST /connections/asr` 保持等待；提交前的 `GET /connections` 已返回已有连接。
3. 此时“断开连接”实际可点击。点击并等待 `DELETE /connections/asr/synthetic` 完成，界面显示未连接。
4. 放行先前的 POST；保存继续写 KV、刷新连接，结果又变为已连接并显示 `Settings saved.`。

隔离 JSDOM 探针复现了以上顺序，最终 `connected=true`；同时确认断开完成时原保存仍在途，保存按钮已被提前启用。这里只模拟端点延迟和返回，不声称真实 Host 一定按该时序落盘；**按钮提前启用及两个处理函数可重入是原候选真实 DOM/代码中的确定缺陷**。即使 Host 将连接写入串行化，界面的互斥失效仍存在，保存/断开的结果和状态提示取决于完成顺序。

D 在 `c6ec8a624` 增加共享 busy 状态和 `syncControls()`，让翻译、连接刷新以及两项事件入口都遵守同一在途状态。C 对该已提交代码独立复验：“保存等待时不可断开/重复保存”“断开等待时不可保存”“语言刷新不解除禁用”均通过，直接调用事件处理函数也未产生额外写请求。预览回归源码另增加对应 Chromium 行为断言。**此项已关闭；修复由 D 完成，C 未修改候选。**

## P2-2（已关闭）：初始化完成前的用户草稿会被迟到的 KV 覆盖

**定位：** 原候选 `plugins/olume-meetings/settings-form.js:126`。总控提示后独立复现。

表单挂载时立即可编辑，而初始化的 `Promise.all([readTranscriptionConfig(), loadConnections()])` 完成后无条件给所有配置字段赋值。只要初次 KV 读取延迟，用户先输入的模型/端点会被已保存值覆盖；这不是用户点击了重置。

独立探针从 Git 读取 `0f1183144` 的 `settings-form.js` 和 `audio.js` 到 C 的临时目录，再挂载真实表单：保持 GET /kv 等待、让 GET /connections 返回；确认模型输入框可编辑并填写 `user-draft`；放行 KV 返回 `saved-model`。最终输入框被改为 `saved-model`，确认草稿丢失。未修改 D 工作树。

D 在同一 `c6ec8a624` 中让初始化共用 busy 状态，并等 `Promise.allSettled` 的两项读取均结算后填值、解除禁用。C 独立复验：保持 KV 等待时所有输入、选择和按钮均禁用；语言刷新与事件直接重入没有产生保存/断开；放行 KV 后显示保存值，用户再输入 `user-draft` 后刷新不会覆盖。**此项已关闭。**

## 用户路径与源码证据

下表路径均相对候选仓库；实施状态沿用候选矩阵，不将已实现但未集成验收的行为标成产品完成。

| 用户行为 | 实际入口与状态链 | 审查结果 / 实施状态 |
| --- | --- | --- |
| 找到转写设置 | `ghost.json.settingsHtml` → `GhostPluginDetailView.tsx` 的 `GhostSettingsWebview` → `settings.html` / `settings.js`；会议 `main-view.html` 另有设置折叠区，两处共用 `mountSettings` | 源码可达；独立设置页未单独做浏览器或真实宿主交互。`intentional-divergence`：手动配置兼容服务，无默认厂商 |
| 保存新 token 并确认连接 | `settings-form.js` → `POST /connections/asr`；既有 `ghostConnectionsEndpoint.ts` 的新域名受信确认和 upsert。非秘密参数另写 `/kv`，密码框提交后清空 | 调用合同一致、保存不调用 ASR；两项 P2 竞态已在 `c6ec8a624` 修复复验关闭。新域名受信弹窗未实测，预览的 connections 是替身 |
| 导入后播放、重复导入、导入失败恢复 | `view.js` → `audio.js` → bridge `import` → `service.js.importAudio`；先持久化 pending，再寄存媒体；删除先写 deleting，成功释放后才清记录 | 定向测试覆盖成功、重复、写入失败、寄存拒绝/回执丢失、取消清理失败与重启恢复；未发现此次新增的孤儿处理缺陷。未触发转写。沿用归档 `adapted-port` |
| 手动开始转写并显示运行态 | `view.js:254` → 读取 KV → bridge `transcribe` → `TranscriptionController.start` → `cindy-request/transcribe_audio` | `start` 先存运行状态与 runId，网络等待在 SQL 队列外；运行中禁用重新转写并可读列表。`adapted-port`，保存/导入不会自动转写 |
| 取消及晚到结果 | `view.js:269` → `cancel-transcription` → controller 的 cancelling → Host 取消 → HTTP AbortSignal；删除先写墓碑再取消 | 合成 HTTP 的 signal 收到 abort；完成先落盘时，取消不覆盖完成稿；删除后的晚到结果不重建记录。`adapted-port`，仅证明本机传输中止 |
| 失败、旧稿及再次提交 | controller 更新状态/错误但保留 `transcript` / `transcriptModel`；`transcript-view.js` 显示错误与旧正文；重新点击才创建新 runId | 401、取消与落盘失败均有保留/恢复证据；没有自动重试。旧模型来源保存在数据中，当前 UI 没有展示该字段。`adapted-port` |
| 重启后未知结果 | `service.js:40` 将 running/cancelling 更新为 interrupted；controller 对无活跃 job 的运行记录同样显示中断 | 测试覆盖未能写入完成稿后的重建与零重发；源码覆盖 running/cancelling。未做进程在 ASR 运行中退出、重新打开 UI 的实机验收。`adapted-port` |
| 点击时间戳定位音频 | Host 返回分段 → controller 持久化 → `transcript-view.js:60` 将真实 `startMs` 写入 `audio.currentTime` | 已有 Chromium 场景断言 `0.125s` 跳转；状态刷新只在 media URL 改变时重载 audio。`adapted-port` |
| 服务只返回全文 | `transcript-view.js:51` 显示无时间戳提示及全文，`segments:[]` 不生成 seek 按钮 | 源码、单测和已目视的 `plain-text.png` 一致。`intentional-divergence`：不按时长估算伪时间轴 |

提示文案中，“中止会结束本机请求，服务端可能已经处理”与重试可能再次计费的说明均可见，没有把本机取消表述为服务端一定停止或退款。保留旧稿时会显示重试提示；进一步明确标注“上次成功的逐字稿”可改善识别，但此次不另列为阻断缺陷。

## 独立验证与既有证据

本次没有安装依赖、启动 Electron/真实产品、安装插件或调用真实服务；只读取候选与已有 Chromium 截图，使用现有 Node 22.22.3 / pnpm 10.33.2 执行临时测试。没有真实 token、音频或用户数据。

**独立复跑**，在 D 工作树、原候选 `0f1183144` 下执行：

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
pnpm exec vitest run \
  --config plugins/olume-meetings/.tests/vitest.config.mts \
  plugins/olume-meetings/.tests/transcription.test.ts \
  plugins/olume-meetings/.tests/service.test.ts --maxWorkers=2
```

结果：**21/21，通过 2 个文件**；02:04:48 开始，1.93 秒，退出码 0。11 项转写与 10 项归档测试；多次复跑不累加统计。这些测试不覆盖设置表单并发，因此与 P2 探针结果不矛盾。日志保存在 C 的 `.codex-audit/meeting-asr-ui-review/final-tests.log`。

**独立新增探针**：以 JSDOM 挂载候选真实 `mountSettings`，fetch 仅使用内存返回和等待门，无网络请求；结果为 P2 稳定复现。命令 `node .codex-audit/meeting-asr-ui-review/settings-race.mjs`，可重建脚本见附录。该结果是缺陷复现成功，不算通过的产品回归测试。另以 `settings-initial-load.mjs <候选绝对路径> --original` 使用隔离的原候选源码确认第二项慢 KV 覆盖草稿。均位于 C 的同一临时目录；上述发现、步骤和结果在本报告留档。

**最终修复复验**：确认 D 的设置/预览文件与 `c6ec8a624` 无未提交差异后，在 C 工作树运行以下两份探针，退出码均为 0。`settings-mutex.mjs` 覆盖三类互斥场景以及直接事件重入，最终只有一次 POST、一次 DELETE，保持未连接；`settings-initial-load.mjs` 覆盖慢 KV 加载、刷新与放行后草稿保留。临时日志为 `fixed-mutex.log` / `fixed-initial-load.log`，正式可重复的 Chromium 回归源码位于 D 提交的 `.preview/preview.test.ts`（初始化门、保存门和断开门）。C 未重复跑该 Chromium 整组；此处通过结论来自独立 DOM 探针。

```sh
node .codex-audit/meeting-asr-ui-review/settings-mutex.mjs /Users/horacejett/Documents/OLume-next-worktrees/feature-parity
node .codex-audit/meeting-asr-ui-review/settings-initial-load.mjs /Users/horacejett/Documents/OLume-next-worktrees/feature-parity
```

**已检查的 D 证据**：阅读 `.preview/preview.test.ts`、runner 和 `summary.json`，其引擎为 Chromium `148.0.7778.96` / darwin，记录 25 张截图。独立目视了 `settings.png`、`zh-CN-light-520.png`、`zh-CN-dark-520.png`、`auth-error.png`、`plain-text.png`；所见表单、错误、全文/时间戳与窄屏布局可读。本次没有重跑该整组预览；D 报告的其他 Host 单测和完整 desktop typecheck 也未重复执行，结果归属于 D 的候选报告。

特别区分两处证据边界：`settings.png` 实际是会议主页面内的设置区，不是 `settings.html` 独立宿主页面；Chromium 的重启场景在完成稿落盘后执行，`interrupted-import.png` 是导入中断，不是 ASR 运行期间退出后恢复的截图。

## 仍需验证与下一步

1. 真实宿主的新域名批准/拒绝、独立设置页、账号/owner 切换及退出/崩溃恢复仍未交互验证；A 的权限审查独立进行。
2. 实际 ASR 识别质量、代理/供应商限制、服务端取消及计费、非 WAV 编解码、Windows/Linux 和安装包未测。fake HTTP 的合成文字不是模型识别结果。
3. 候选的 `minCindyVersion:0.1.64` 仍是归档包旧值；D 已明确记录发行前必须分配真实 Host 版本并更新声明，不能据此宣称旧 Host 支持 ASR。这是已知发布条件，不作为此次新增发现重复计数。
4. 基座审批仍待明确批准；录音、总结、豆包专用协议与完整会议交付仍未完成。总控按各专项修复和审批结果统一整合版本/状态，本报告不代作合入决定。

## 附录：P2 最小复现

下列探针针对原候选 `0f1183144`；应使用该提交的隔离副本，不回退 D 的工作树。将代码保存为临时 `.mjs`，用既有 Node 运行 `node <脚本> <候选工作树绝对路径>`。脚本使用候选已有 jsdom；所有 token、域名与连接均为内存合成值。它断言当前缺陷存在，修复后应改为断言按钮一直禁用、没有 DELETE 请求。

```js
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const root = process.argv[2];
const require = createRequire(`${root}/apps/desktop/package.json`);
const { JSDOM } = require('jsdom');
const { mountSettings } = await import(pathToFileURL(`${root}/plugins/olume-meetings/settings-form.js`));
const { words } = await import(pathToFileURL(`${root}/plugins/olume-meetings/locale.js`));
const dom = new JSDOM('<div id="settings"></div>');
globalThis.document = dom.window.document;
let connected = true;
let resumePost;
let enteredPost;
const entered = new Promise(resolve => { enteredPost = resolve; });
const postGate = new Promise(resolve => { resumePost = resolve; });
const reply = value => ({ ok: true, json: async () => value });
globalThis.fetch = async (url, init = {}) => {
  if (url === '/kv') return reply({ endpoint: 'https://asr.example.invalid/v1', model: 'synthetic', format: 'json', language: '' });
  if (url === '/connections') return reply([{ key: 'asr', connections: connected ? [{ id: 'synthetic', host: 'asr.example.invalid' }] : [] }]);
  if (init.method === 'POST') { enteredPost(); await postGate; connected = true; return reply({ ok: true }); }
  if (init.method === 'DELETE') { connected = false; return reply({ ok: true }); }
  throw new Error('未预期的合成请求');
};
try {
  mountSettings(document.querySelector('#settings'), () => words('en'));
  await new Promise(resolve => setImmediate(resolve));
  const form = document.querySelector('form');
  form.elements.namedItem('token').value = 'synthetic-invalid-token';
  const saving = form.onsubmit(new dom.window.Event('submit', { cancelable: true }));
  await entered;
  const disconnect = form.querySelector('.disconnect');
  assert.equal(disconnect.disabled, false);
  await disconnect.onclick();
  assert.equal(connected, false);
  assert.equal(form.querySelector('[type="submit"]').disabled, false);
  resumePost();
  await saving;
  assert.equal(connected, true);
  assert.equal(document.querySelector('.settings-status').textContent, 'Settings saved.');
  console.log('已复现：断开完成后，在途保存重新建立连接。');
} finally { dom.window.close(); }
```
