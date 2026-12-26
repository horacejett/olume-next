# 工具历史与 ACP 子任务

基于 `4bae2238a996f8b77554da78bf8718768f914d5c`，上游 v0.1.206 `ac1bb38cef`（Apache-2.0，Copyright 2026 XD Inc.）。只用合成历史、临时文件与内存代理。测试使用工作区外的临时 HOME、TMPDIR 和独立配置目录。没有加载真实凭据、个人会话或在用服务。

| 上游 | 实际入口、失败条件与变更 |
| --- | --- |
| #23460 `b608376dc3` | ClaudeCodeAgent 恢复旧会话时在启动 CLI 之前调用 `normalizeClaudeSessionJsonlToolIds`。相同调用 ID 在压缩边界前后出现时按 `sourceToolAssistantUUID`、批次与结果行标识复用对应结果，避免错配其他尚未完成的调用。保留原本机并发写入保护、备份与替换逻辑。来源缺失时沿用父级和位置回退。 |
| #24220 `081c5eed14` | `@cindy/model-compat` 的 Responses 历史函数按调用类型、结果顺序检查重复 ID。普通函数与自定义工具回执错序、缺失或存在歧义时返回 null 并保留输入字节。能确认对应关系时沿用既有兼容 ID 生成规则。只更新包不会主动触发桌面重试。 |
| #24534 `c56a4f93ea` | `AcpSession` 把子任务通知交给 `AcpSubagents.announce/handle`。原树尚无 `Child.summary` 与最终回复提取，单独应用 #24534 首轮会得到空结果。本次复用同文件 #24212 `0bc9943a12`、#24526 `b53675e37e` 及 v206 原件。首轮输出最后答复，恢复时清除已结束轮次的摘要和分段，再次完成但无新正文时不会把旧答案当作新结果。测试另覆盖延迟描述、失败、取消、无正文和恢复后再发新内容。 |

## 包级验证

原测先行，旧实现的 Claude 转录、混合回执、ACP 各失败 6、3、1 项。补齐后下列四个文件共 357 项通过。原本将临时目录设在工作树的 `.codex` 目录内会触发 ACP 敏感路径拦截。改用独立系统临时目录后完整 ACP 套件通过，未改变防护。7 个变更 TS 文件定向语法与类型检查通过。新建上游 ACP 单元测试文件单跑 166 ms。模拟代理覆盖任务事件交付，不表示桌面及移动端所有历史展示已完成。

```sh
pnpm --dir packages/maker-core exec vitest run src/agents/claude-code/__tests__/jsonl-tool-id-normalize.test.ts src/agents/acp/subagents.test.ts src/agents/acp/acp-session.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir packages/model-compat exec vitest run src/__tests__/providers/history.test.ts --maxWorkers=1 --minWorkers=1
```
