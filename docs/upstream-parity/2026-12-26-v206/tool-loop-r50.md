# 工具循环复核与重复错误处理

复用 [上游 v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)（XD Inc.，Apache 2.0）中 #15691、#24296 和对应测试。另取 `d76931ac2e` 中工具结果被省略时的判定规则。本批从桌面辅助模型、Claude 主／子任务、Codex 翻译器、Session 到共享循环判断，不涉及服务部署或真实账户。

## 查到的两类问题

- 原始提交 `026c7de4ed` 的 Session 用例有 20 项失败，Claude 看门狗另有 14 项失败。原测把没有复核模型和模型明确要求停止混在一起。遵循上游，要求模型判停的场景显式模拟 STOP。同时测试无模型、无效输出、超时、复核预算耗尽、继续执行和结束后迟到的决定。
- 实际桌面入口把缺少复核候选或输出不可解析直接当成停止。另一方面，完全没有模型时连续相同的失败请求可能一直重试。现区分复核失败与明确决定，保留已有最终熔断。对四次连续相同的明确错误，以及调度工具持续重复的同一参数拒绝，复核不可用时也可停止。临时调度失败、正常等待和持续变化的结果单独判定。Claude 的子任务按各自作用域传递公开说明，用户目标与说明经过脱敏、截断和分隔符处理。辅助请求仅附加输出校验失败标记，不传回模型原文。

## 验证

先行移植原测时，核心三文件 28 项失败，桌面复核 6 项失败。接入实现后，Node 22.22.3 临时 HOME、TMPDIR 下核心 13 文件 677 项和桌面 2 文件 240 项通过。maker-core 包类型检查、5 个桌面改动文件的定向语义检查和 14 个改动源码文件的 ESLint 通过。

```sh
(cd packages/maker-core && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/session*.test.ts src/agents/shared/{loop-guard,tool-loop-review}.test.ts src/agents/claude-code/__tests__/upstream-idle-watchdog.test.ts src/agents/codex/translator.test.ts src/agents/pi/__tests__/pi-translator.test.ts)
(cd packages/maker-core && pnpm exec tsc --noEmit --pretty false)
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/maker-host/__tests__/tool-loop-reviewer.test.ts src/main/utility-model/__tests__/oneShotCandidates.test.ts)
```

本批用合成事件验证同一占位文本出现 35 次也不当作相同的完整结果。Codex 超大帧产生与传输需要在后续批次从 app-server 实际入口验证。桌面辅助模型保留现有调用合同，未引入上游额外的来源统计。未调用在线模型、真实 IM 或 Electron，未验收独立 Host 整体能力。
