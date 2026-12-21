# 本机普通任务的模型组派发

桌面基线 `4c171a00e970`，上游 v0.1.192 `1387bd356f1a`。

## 派发前换源

- 入口为本机普通任务选择模型组后发送，再次发送走 `makerSendTransaction → applyPendingAgentSwitch → runLocalGroupBeforeSend`。按顺序设置 A、B、C，停用 A，再令 B 在切换时失败，应只对 C 派发，不修改组顺序。
- 沿用上游 `model-groups/applyTurnRouting.ts` 的候选排除、触发条件和每轮最多四次切换尝试，适配本机现有发送锁和 `applySessionRouteUnderSendLock`。每次重选重新读取可用来源。切换失败时复核已落库的来源和原生会话，取消、已暂存或已换源时不再继续选取。仅对尚未派发的请求执行这一轮选取。
- 上游涵盖远端、订阅账号及独立 Host 的提交回执，本机入口只支持当前明确绑定的普通任务。所有备用切换都失败时保留本地原来的报错，避免向已不可用的来源发送。原来的手动换模、自动切换关闭、BOT、远端、协作、定时、重试和后台恢复入口未改变。
- 依据上游 `preSendFallback.test.ts` 的失败候选跳过、延期和被取代用例，在本机 IPC 的临时用户目录回归，另覆盖取消、重建 SDK 会话、人工换源和全部失败。定向 TypeScript 2 文件通过，Vitest 模型组及 `makerSendTransaction` 6 文件 384 项通过。供应商、发送和切换使用模拟数据，未连接实际服务。

## 已派发请求

上游另由 `createSessionRuntimeFallback`、`readModelGroupRecoveryOffer` 和恢复事件管理同一尝试的令牌。派发前的用例无法证明派发后自动重试安全。原桌面只有 BOT 和通用运行期候选，普通模型组的失败恢复需独立验收。
