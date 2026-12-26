# 5 万条消息的桌面投影

2026-12-26。在桌面主线 `832b37befd80bdede5c5784ae2fd296cf3cd010b` 上核对上游 v0.1.206（`ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`）。第三十六至三十八批实测既有 11.75 ms，也有 23.27 ms。原门槛仍为 13 ms × 1.2，未改压力测试与渲染窗口大小。

## 原因和复用范围

- 用 V8 Inspector 采样 `MessageStream.buildRenderItems`。原版 4,232 个 CPU 样本中，垃圾回收占 17.8%，工具结果元数据读取占 8.7%，任务计划查找占 7.6%，Orca 工具名转换占 4.9%。大部分工具结果没有媒体标记，仍反复进入元数据缓存。堆采样中仅两处缓存命中后删除再插入就分配约 6.52 MB/次。
- 复用上游 #14851（`7a8842729a`）的 `AgentActionRow.tsx` 和原测。无 `xdt_` 的普通文本绕过缓存，元数据缓存按 128 项及 4 Mi 字符双重限制。复用该补丁的 `markdownImageTargets.ts`、投影和相关原测，纯文不缓存，随消息离开窗口清除图片键。生成文件与图片解析缓存按会话、账号代际隔离。此处未引入独立回复图库或更改聊天数据库。
- 复用上游 #13494（`ec4ba2213c`）及乱序测试。历史文件时间戳在本轮构建中仅解析一次，按二分区间查找，保留原始顺序、未标日期条目及跨轮边界。
- 仅合入上述上游代码后，重负载下两次仍为 18.16、22.94 ms；原版为 52.36、23.09 ms。第二次热点核对仍可见计划结果重复建索引和每次工具调用的名称转换。对本地 `MessageStream.tsx` 作小范围调整，在同一趟工具结果遍历中收集正文图片及计划标记，存在计划工具行时才走原计划派生。无目录、无变更且无潜在跨机回信或隐藏子代理时跳过空产物收集。Orca 短名直接匹配，MCP 仍按原规则归一。既有消息过滤、通话卡、跨机回信、同轮媒体去重和账号权限规则不变。未缓存整个输入或按消息 ID 复用输出。
- 采样包含已回收对象，每批 16 次构建，单次分配估计从 29.37 MB 降到 22.85 MB，再降到 14.55 MB。这是分配量，不代表进程驻留内存。

## 同机交替实测

Apple M5 Pro、Node 22.22.3、Vitest 3.2.7。上游与本机的样本构造、轮次和门槛一致。每个数值为独立 Vitest 单 worker 执行原 50k 用例，3 次预热后计 5 次取中位数，单位 ms。A 使用起点三份源文件及原测试的副本，仅将相互导入指向同目录副本。B 使用候选真实路径。先验证未改动时副本和原路径均能按相同输入运行，再交替测量。

| 执行顺序 | 系统一分钟负载范围 | A 原版 | B 候选 |
| --- | --- | --- | --- |
| B A A B B A | 11.90–13.25 | 17.12、18.17、14.62 | 9.15、7.69、9.96 |
| A B B A A B | 9.45–11.46 | 13.78、12.76、16.51 | 7.81、7.24、6.89 |

候选 6 轮均通过。移走临时副本后，原用例独跑另三次为 11.18、11.48、10.74 ms。同一进程、同一份输入交替调用两版本 6 组，候选中位耗时分布 8.40–9.28 ms，原版 14.16–18.84 ms。完整输出深比较包括 5 万条和固定种子 123456 生成的 180 组混合样本（乱序、重复或缺失 ID、子代理、计划、回信、媒体、时间空洞和生成文件），两版一致。临时对照文件和分析器输出未提交。

新增回归在修复前复现普通输出挤掉卡片、300 条纯文全部进缓存、单一产物日期被解析 12 次。修复后 24 文件 541 项通过，默认略过的 50k 另按原筛选执行。5,000 条中位数 0.54 ms。保留 12 Mi 字符普通输出压力并复测三文件 136 项。5 个修改的 TypeScript 文件按桌面 tsconfig 语法和语义诊断 0 错。未使用在用消息、生产账号或 Electron。以上仅覆盖本机投影，极端并行构建、整机滚动和跨机交互仍须分别验收。

```sh
cd apps/desktop
pnpm exec vitest run src/renderer/__tests__/messageStreamRenderWindowIntegration.test.ts -t 50k --maxWorkers=1
pnpm exec vitest run --maxWorkers=1 src/renderer/__tests__/{buildRenderItemsKeyStability,taskSwitchProjectionCache,extractToolResultMedia,ghostCardRenderItems,remoteHistoryHandoff,streamingProjectionPerformance,messageStreamRenderWindowIntegration}.test.ts src/renderer/components/chat/__tests__/{markdownImageTargets.test.ts,replyAccessNotice.test.tsx}
```
