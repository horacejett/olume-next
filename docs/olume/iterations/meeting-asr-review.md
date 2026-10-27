# 会议统一文件转写候选：Host 交叉审查

日期：2026-10-28（Asia/Shanghai）。专项 A 对专项 D 候选进行只读审查；本报告不构成插件基座合入批准。

## 基线与结论

- 候选仓库：`horacejett/olume-next`；工作树：`/Users/horacejett/Documents/OLume-next-worktrees/feature-parity`；分支：`codex/meeting-asr-candidate`。
- 锁定提交：`0f1183144516328a9a1554d3cfbae8bf9f2e6819`。审查先记录未提交输入，再核对该提交；生产文件摘要一致。
- 报告工作树：`/Users/horacejett/Documents/OLume-next-worktrees/account-offline`，分支 `codex/bundle-acceptance-018`；本报告与构建报告 `50492d8920f25129112287330fe8f2e32b30b82b` 分开提交。
- 来源映射沿用 D 的 `meeting-asr-candidate.md` 与 [转写合同](meeting-transcription.md)：旧 OLume `26227bf615c7ec290e6e65731e0e91adb3d358db`，Cindy v0.1.115 `6e12261af3121a1fc8f56a23481f3b99bb32787c`，均记录为 Apache-2.0。本轮没有重跑上游或重新核验许可证全文。

**在下述源码路径和合成检查范围内，未发现新的可复现 Host 缺陷。** 8 项生产接线摘取检查与 11 项现有插件持久化检查通过。完整 Electron 主进程、真实账户切换/重装、真实凭据库与服务商没有运行，不能据此声明端到端验收完成。

收尾时 D 的 HEAD 已推进到 `eefd4ea92dc01f8498f139e87958aefdfb514fcd`，其已提交增量仅为技能共享目录测试。另有设置保存/断开/初始化竞态修复中的未提交 `settings-form.js`、预览测试和候选报告；这些增量不属于本报告基线。总控已交由 D 修复该设置页问题，本报告不重复计为新 Host 发现，也不覆盖其修复验收。下列六个核心源码摘要保持一致。

## 实际入口与源码映射

表内路径相对候选仓库；“静态”是实际源码检查，“摘取”是从生产 `index.ts` 解析函数/回调后连接真实类的合成执行，不是完整主进程启动。

| 行为与边界 | 实际链路 | 证据与结论 |
| --- | --- | --- |
| 插件入口和身份 | `plugins/olume-meetings/view.js` → `bridge.js` → `service.js` / `transcription.js` → `cindy.send`；`preload/ghostPreload.ts` → `cindy-brain/index.ts` 的 `ghost-pipe:send` → `GhostCindySlot` | 静态与摘取：IPC 仅使用发送方表中的物理插件实例，忽略 payload 自称身份；未知 sender 拒绝。实际 Electron sender 表由 `runtime/electronSandboxAdapter.ts` 在创建/销毁逻辑窗口时登记/清除，后者仅静态检查。 |
| owner 与批准版本 | `audioTranscription.ts` 的 job key / 检查；`index.ts` 的 `captureGhostNetworkRequestGuard`；`shared/pluginIdentity.ts` 的 `installedGhostMutationTargetToken` | 静态与摘取：绑定 owner、物理实例与安装批准 revision。媒体读取中切 owner 或改批准版本时，发送前拒绝；已发请求的切号迟到成功也拒绝。完整重装并发仅静态检查，未模拟安装器。 |
| 音频归属 | `index.ts` 的 `getGhostNetworkSlot.readGhostMedia` → `ledger.ghostCanRead(hash, physicalGhostId)` → blob 读取；`networkSlot.ts` 的 MIME/体积检查 | 摘取：不归属 hash 在文件读取和 HTTP 前拒绝。真实账本实现 `ledger.ts` 按 owner 数据库及物理实例解析媒体来源/授权；账本和 blob 存储在本轮 Host harness 中为合成替身，未实测真实媒体库。 |
| BYOK 与目标限制 | `settings-form.js` → `runtime/ghostConnectionsEndpoint.ts` → `ghostConnections.ts`；`index.ts` 网络工厂 → `networkSlot.ts` | 静态：新增 hostname 经可信 Host 确认，异步等待后重验 owner/安装目标，token 留在 Host。摘取：ASR 只注入指定连接的 token；其他连接的 hostname 和静态批准 host 均不能借用，零 HTTP。真实批准窗口与 vault 未执行。 |
| 启动、取消、迟到响应 | `transcription.js` 的 start/finish/cancel；`audioTranscription.ts`；`networkSlot.ts` 的 signal | 真实类合成执行：取消到达假 HTTP 的 AbortSignal；停止真实 `GhostRuntime` 实例，经摘取的实际状态回调中止请求，迟到成功返回 CANCELLED，busy 清除。插件 runId 与 tombstone 防止旧结果覆盖新状态或删除后的记录。 |
| 停用、切号、退出 | `index.ts` 的 `interruptGhostCallsForAccountBoundary`、`suspendAllGhosts`、`getGhostRuntime.onStateChange`、`setGhostEnabledForUser`、before-quit；`GhostRuntime.stop/destroyAll` | 静态确认中止发生在销毁/禁用链路中；仅 `stop()` 回调路径实测，其余完整应用入口未执行。安装更新 busy 判定包含 Cindy audio 工作。 |
| 重启与持久化 | `service.js` 初始化 schema 2；`transcription.js` 写入顺序、runId、取消；Library SQL | 11 项现有合成测试使用真实临时 Library SQLite：running/cancelling 重启变 interrupted，无自动重发；完成可读回；失败保留旧逐字稿；显式重试；取消/完成竞态、删除与写入失败边界通过。 |

候选的复用关系是：插件归档和既有媒体/连接/Library 路径为边界适配（`adapted-port`）；新增统一 `transcribe_audio` 是 Host 能力扩展，保留旧 OLume 的文件转写意图，但不声称直接移植完整上游会议实现。专用云协议、录音和总结等未实现范围仍保持 `not-started`，本报告不替 D 关闭行为矩阵。

## 对“没有新增 manifest 权限”的核对

候选仍声明既有 `cindy.media: [deposit]` 和动态 `network.connections` 的 `asr` 槽。`transcribe_audio` 检查插件已批准/启用、媒体能力和连接声明；其 multipart 只能带归属 hash、model、格式及语言，不能携带自选认证头或借用普通网络的静态 hosts。Host 通过第三参数传入连接范围与取消 signal，插件 payload 不能自行构造该参数。凭据注入和每次异步边界后的 owner/安装目标检查继续走原网络槽。

技术判断：对已获对应媒体与连接授权的插件，这条新入口未显示出超越原媒体上传/连接授权的新目的地权限；没有观察到 token 返回插件。新增统一能力及运行时修改仍属于插件基座，**“复用授权”不能替代项目规定的具体补丁批准**。本轮未执行真实批准 UI，也未评估外部服务商的数据处理行为。

## 合成检查与可复核证据

从 D 工作树执行（只读生产文件，临时配置与缓存写在 A 工作树）：

```sh
PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" \
pnpm exec vitest run \
  --config /Users/horacejett/Documents/OLume-next-worktrees/account-offline/.codex-audit/meeting-asr-review/vitest.config.mts
```

Vitest 3.2.7；2 个文件、19 项通过，退出 0，总耗时 2.64 秒。其中 Host 摘取 8 项（213 ms），插件现有测试 `plugins/olume-meetings/.tests/transcription.test.ts` 11 项（438 ms）。首次跨工作树收集因 Vite root 访问配置失败，调整临时配置 `server.fs.allow` 并从 D 工作树执行后通过；没有为通过检查修改候选源码。

Host harness 使用 TypeScript AST 从生产 `index.ts` 提取 `captureGhostNetworkRequestGuard`、`getGhostNetworkSlot`、`fetchAudio`、IPC callback 和 `getGhostRuntime`，导入真实 `GhostCindySlot`、`GhostNetworkSlot`、`GhostRuntime`。外部 sender 表、账户状态、批准投影、ledger/blob、连接管理器和 HTTP 为合成替身。它验证这些真实接线与真实类组合的行为，**没有加载完整 `index.ts`、启动 Electron、执行真实 outboundFetch、vault 或批准窗口**。插件测试运行真实临时 SQLite，但媒体、凭据、网络也是合成输入。

临时材料在 A 工作树 `.codex-audit/meeting-asr-review/`，没有凭据或生产数据；不提交这些过程文件。正式结论、命令、结果及限制保存在本报告，避免只靠临时目录交接。快照 `candidate-final.json` 包含 35 个输入文件摘要，SHA-256 为 `43f54fe08d8fb2cc260d7d0c1f95cc91152b8291f49104e6b2593c41957017d5`；harness 为 `35ee1dbc721ce3714fee1fecdfec44a15592607f9a23d86882e7e18d434c3ec0`，日志为 `fd6da46b1c4d6f1542ccac7be449b5e96b277f5b9640b03fe5c927f6a4246a23`。

| 核心文件 | SHA-256 |
| --- | --- |
| `apps/desktop/src/main/cindy-brain/audioTranscription.ts` | `e823ef60fa4b57f0e20566527590b2f43b34eb8c860f0b3651535094751617d5` |
| `apps/desktop/src/main/cindy-brain/cindySlot.ts` | `8d98d0d7cf56a3188018c977c5227ac7ab1124f7a93566130699a4d439a7779e` |
| `apps/desktop/src/main/cindy-brain/index.ts` | `74ad586e3f29a7ff01d0848be43e34cf71b4772d06454abe7564765c01d24566` |
| `apps/desktop/src/main/cindy-brain/networkSlot.ts` | `bb9a1f6979128f08e7b5badbc8521d86371517e60fe9fd895232d1388602c8ca` |
| `plugins/olume-meetings/service.js` | `12bd000791a643855edd6fb721d8ec1630997c2978ef81e8c3f0688935de867f` |
| `plugins/olume-meetings/transcription.js` | `ae9eaff880f625c89027a9fce4e19cd5c61368e1b7f0a31ab8beb290ff0b91d3` |

## 保留范围与下一步

D 已记录的协议/体积/超时限制、进程内幂等缓存、schema 2 降级拒绝与备份恢复要求、最低 Host 版本尚待分配、非完整会议功能，不作为本轮新缺陷。取消不能保证服务商不计费；重启只标中断，必须用户显式重试。本轮没有完整 typecheck/build、真实 ASR、用户数据、代理、安装包或 Windows/Linux 实机证据；D 的独立类型检查结果不能冒充本审查执行结果。

本报告只新增文档，`pnpm check:dev-docs` 10/10 通过，`git diff --check` 通过。合入前由总控核验 D 设置页修复后的准确提交与其证据，并走基座补丁批准；之后再按已授权范围补完整 Electron 身份/重装/批准窗口及真实服务集成验收。未经真实验收不得将本轮 19 项描述为完整运行或发布证明。
