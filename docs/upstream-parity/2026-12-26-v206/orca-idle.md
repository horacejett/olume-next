# 协同主会话恢复空闲时接收 Worker 回报

桌面基线 `e1483a5ffb`。本次变更直接依赖 `b3f74a7888` 的接收前忙碌标记、报告 ID 和在途授权复核。对应上游 v0.1.206 `ac1bb38cef` 的 `orcaTeamService.bridgeWorkerCompletion`、`sendAutoBridgeToLead`、`orcaInterAgentDispatcher`。

## 原因与范围

原有待回报标记需要 Worker 再发一次终态才有重试机会。复现时 Worker 只结束一次，主会话繁忙期间拒收，随后连续两次通知空闲仍只有一次投递尝试。终态没有自动重放。

上游复用输入队列并透传报告 ID。当前内置引擎队列不能恢复已批准的本机 ACP 插件会话。本次沿用原 Worker 状态、串行转换、ID 透传和接收判定，只为已挂载的本机 ACP 主会话补充以下行为。

- 只有分发器确认接收前明确忙碌，才保留原回报正文、团队、账号、会话实例和报告 ID。主会话终态、空闲校准、队列解除阻塞或发送锁释放时唤醒。若首次拒收返回时已空闲，立即复核一次。无计时轮询。
- 重试继续经过外部输入审查、队列恢复检查、当前 Worker 归属核对以及原有插件授权和落库流程。弹窗已读确认不会取消回报。重复终态不替换原文，已接收或结果不明时不自动重发。
- 切换账号、实例关闭、团队解散、手动停止或撤权均不能借此次唤醒发送旧报告。内置引擎和普通排队入口沿用既有路径。
- 此项仅处理同一次本机运行内的忙碌回报。进程退出、远端重连和已被新派工取代的回报不新增持久化或跨实例重放。

## 验收

- 增量 TypeScript 5.9.3 严格检查覆盖改动的 3 个文件，0 错误。
- `pnpm --filter desktop exec vitest run --maxWorkers=1 src/main/maker-ipc/__tests__/orca src/main/maker-ipc/__tests__/sessionEvent src/main/maker-ipc/__tests__/sessionTurnActivityTracker.test.ts`，28 文件 1,375 项通过。其中新增 14 项，含编译实际注册回调的授权、锁和空闲事件验证。
- 单独用已有 `orcaMountedAcpLead.test.ts` 内存协议对端与 `orcaTeamService.test.ts` 注册夹具临时联测 4 项。真实 AcpAgent、Session 和分发器收到挂起的 session/prompt 后，Worker 回报先确认零落库。释放后重复通知空闲，原会话只新增一条回报，一次建立，零次恢复。换账号、解散、撤回插件授权三个分支均零新增。协议对端和消息库为合成样本。未启动 Electron，未接真实插件、外部模型或生产用户。
