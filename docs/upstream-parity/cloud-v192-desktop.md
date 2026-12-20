# v192 伙伴安装冲突与桌面回环

2026-12-20，云基线 `d16c0638ee227410a7513439244eed4f33c7fdc8`。仅限隔离联验，**不批准全局启用或线上部署**。正式宿主仍不协商。未修改客户端、打包树、账号或线上环境。

## 来源及行为映射

- [Cindy v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) 的 [#20188](https://github.com/makecindy/cindy/commit/3740548818d015f91bb876ccf33191874e01c4d9)，Apache-2.0，Copyright 2026 XD Inc.，LICENSE、NOTICE 同根目录。沿用[上游原测与映射](cloud-v192.md)。官方未公开相应云服务。安装条件是 OLUME 扩展。
- OLUME 桌面 `3ddec5a6f3b27534cb19607804241bb8d5e7b858` 与整合 `e3f701cb6a5f69e57a7ca61dd855c284217872b4` 的 `apps/desktop/src/main/companion-cloud` 与回环脚本无差异。`maker-ipc/chatServer.ts` 766–844 协商，`runtime.ts` 478–530、626–766、1000–1030、1220–1240 确认归属、冻结版本、处置冲突及重连，`retirement.ts` 读取明示处置或回查真人偏好，`state.ts` 保存意图。云端 `model.ts`、`retirement.ts` 和 `state.ts` 对应两步写事务与冷恢复。adapted-port。
- 旧桌面 `a71ee1df0a2ba348a49309421f5bdd9832693d7a` 的 `runtime.ts` 473–505、582–610 复读安装后仅带设备条件，走普通 PATCH 分支。真实 A 发出停用前，B 在相同账号、会话、设备接管。原云在 JSON、SQLite 都回 200 并误停 B。互换版本时原新端能阻止该误停。原始回环未覆盖旧端在先的时序。

## 限制与回退

1. `bot-worker.ts` 仍需临时端口 0、显式开关和可信授权来源，无正式环境入口。直接嵌入 `createCompanionCloud` 由调用方约束监听地址。打开时只认当前有效代次，缺失正本不协商，当前账户失效或代次无效拒绝请求。
2. intentional-divergence。开启保护且已有安装记录时，单凭设备无法区别同机的旧副本与当前安装。旧端本机停用收到带真实设备 ID 的 `409 HOME_DEVICE_CONFLICT`，停止重试并刷新，**旧端即使是合法主力也受此限制**。未曾启用的旧库和无安装记录的单端仍用原流程。显式账户删除保留独立的真人标记与无主力条件 PATCH，不能借用受保护标记。
3. 新认领内部附带授权代次，公开偏好不回传代次或绑定。已启用时两步必须匹配原设备、会话、安装、版本和当前代次。旧库没有代次的认领不会自动补签，需显式接管。撤权恢复后旧回执与意图失效。不同安装条件优先返回 `INSTALLATION_CONFLICT`，避免误走处置冲突重试。
4. 演练在第一次写后断网，停止两端并在同一临时数据目录关开协商。关闭期间客户端保留原意图且没有补发，旧请求不能消费受保护认领。恢复后仅用原证明完成。提交后丢回执，`ECONNRESET` 触发复读唯一停用 actor 与内含处置，普通 `fetch failed` 先保留意图，重连读取终态后清除。独立断言真人标记，客户端有 actor 处置时不会再请求偏好。
5. 回退先停写、冷备、关闭协商，使用理解代次与待定标记的同版服务。不要删字段重试或让旧二进制直接写新数据。关开关不能替代回退演练，关闭后新认领仍可能回到原有未保护流程。未协商旧协议同机风险仍可复现。正式分批准入、真实登录及注销、客户端完整 UI、清理文件、生产规模、Linux 和 Windows 未实测，部署 blocked。

## 复跑

macOS arm64，Node 22.22.3，pnpm 10.33.2。`node docs/upstream-parity/cloud-v192-desktop/verify.mjs <包含两份提交的本地桌面仓>`。临时 Git 导出，不加载真实配置。使用云仓 Vitest 与最小 Node 测试项目、原桌面双设备测试和脚本。新增混合测试仅导出两版设备工厂并统一合成账号，真实 HTTP 走 127.0.0.1 动态端口。没有启动 Electron。

| 命令或模式 | 结果 |
| --- | --- |
| 原新端 JSON / SQLite，开 | 各 7/7 |
| 原新端 JSON / SQLite，关 | 各 3 通过，按原条件各跳过 4 个开启专用例 |
| 原旧端两种存储 × 两种开关 | 各 3/3 |
| `mixed.ts` 双向接管、断网、回退和两种丢回执 | 10/10 |
| `node docs/upstream-parity/cloud-v192/prepare.mjs`，指定上游源码根 | 开和关各 42/42，关的对照包含成功复现旧风险 |
| `pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud services/bot-worker.test.ts services/bot-auth-bridge.test.ts services/hook-upload services/model-catalog`，按前批配置三份源码路径 | 72 文件 633 通过，复核后停用与宿主 32/32 再通过 |
| `pnpm typecheck` | 通过 |
