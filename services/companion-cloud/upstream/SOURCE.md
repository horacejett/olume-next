# 引用纯函数来源

- makecindy/cindy v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`，2026-11-02核验，Apache-2.0，许可证见同目录 LICENSE。
- `botGroupQuote.ts`：`packages/maker-shared/src/botGroupQuote.ts`，所有函数体保留；仅 import 路径和类型依赖改为本目录 `quoteTypes.ts`。
- `botGroupQuote.test.ts`：`packages/maker-shared/src/__tests__/botGroupQuote.test.ts`，全部断言保留，仅导入路径适配。
- `quoteTypes.ts`：仅保留被引用模块访问的UI字段；`botGroupMessageSummaryText` 函数体来自 `packages/maker-shared/src/botGroupTask.ts`。没有引入任务执行、React、SQLite或UI状态。

这部分为公开客户端纯函数的边界适配，不表示移植了私有 Chat Server。
