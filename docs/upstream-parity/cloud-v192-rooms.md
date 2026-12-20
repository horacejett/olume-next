# #20305 单房间历史查询与旧服务回退

2026-12-20。基线 [Cindy v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)，[变更 7c38dde7ca16fbda657634994c711fe10bbafced](https://github.com/makecindy/cindy/commit/7c38dde7ca16fbda657634994c711fe10bbafced)，Apache-2.0，Copyright 2026 XD Inc.。已核对正式 tag、根 LICENSE / NOTICE、变更的 28 条路径和相关依赖的 Git blob。云仓从 `f763954bc42cb022f225b364e2009aa04a06b1dd` 接续。未部署、未修改打包树、桌面代码、线上账号或正式能力声明。

## 交接结论

**云端单房间查询已可联验，跨端专项仍部分完成。** 此批新增兼容 GET 入口，应用此版本后同现有 `/messages` 一样直接可达，要求有效账户授权来源。没有变更 `/me`、全局消息搜索、安装保护或通知开关。上游没有公开对应的服务端实现，使用 OLUME 的路由、授权桥、房间成员、公开消息投影和原有 JSON / SQLite 存储。无新表、索引、外部检索服务或后台任务。

| 行为和状态 | 公开源码 | 本仓证据 |
| --- | --- | --- |
| 单房间扫描、时间回填、跨页，adapted-port | `apps/desktop/src/main/companion-cloud/room.ts` 15–36、120–267，`runtime.ts` 1875–1919，`mirror.ts` 169–193 | `services/companion-cloud/model.ts`、`roomSearch.ts`、`modelStorage.ts`、`sqlite-store.ts`，`roomSearch.test.ts` 和 `cloud-v192/rooms.test.ts` |
| 旧群聊工具单群与线程，adapted-port | `maker-ipc/chatServerAgentTools.ts` 847–977，无高级搜索时依次对群发起请求 | `groups.ts`、`sharedGroups.ts`、`guestAccess.ts`、`model.ts`。返回可见线程回复，群聊工具自行筛选。未实现 `/messages/search` 的全局结构化结果 |
| 访客与本地范围，adapted-port | `apps/host/src/main.ts` 1775–1783，`apps/host/scripts/companion-runtime.integration.mjs` 563–605，桌面 `mcp-integrations/companionCloudHistory.ts` 378–505、508–658 | 上游阻断分支接入隔离测试。服务端按真实 token、当前 actor、设备、区域与成员关系校验。本人登录并代访客执行时，访客身份仅客户端可知，必须在 Host 阻断或重新验证群主授权 |
| 原扫描、历史合并、去重及游标，direct-port 原测，adapted-port 测试宿主 | `__tests__/room.test.ts`，`mcp-integrations/__tests__/companionCloudHistory.test.ts` 162–239，`localDb/chatHistoryReader.ts` 335–354，`historyPageBudget.ts` | [prepare.mjs](cloud-v192/prepare.mjs) 校验源文件再导入，保留原测试主体。真实房间回复进入原匹配与合并函数。未把本地数据库、会话授权或去重规则移到云端 |
| 桌面当前版本、独立同步 UI、完整数据库与 MCP 联验 | 冻结整合 `e3f701cb6a5f69e57a7ca61dd855c284217872b4` 的 runtime 尚缺这三个读取入口 | 本批 not-started，由桌面专项接入。不能把本报告的 7 个云端测试计成另一端此前的 7 个用例 |

## 请求与权限

`GET /v1/conversations/<roomId>/search?q=<关键词>&limit=50&before=<seq>` 返回标准消息数组。必填非空关键词，最长 200 个 UTF-16 码元，去首尾空白后大小写不敏感，按可见文本、附件标题与卡片回退文案逐块做字面子串匹配。不搜索作者、内部数据、已删与系统消息。未指定 limit 时为 50，范围 1–50。before 可省略，给出时为 1–16 位十进制序号，严格排除该序号及更晚写入。未知字段、重复参数与错误格式返回 400。结果不含内部导入来源、准入代次或反应人清单。

- 按序号倒序取命中项，客户端使用最后一项 seq 继续，扫描后再按时间排序。`readOwnRoomHistory` 继续使用 `/messages?limit=100`，首屏最高序号加一冻结快照。不得将云序号与本地 `room-order:` 游标混用。导入仍按原 sourceId 去重，查询不写事件、不推进读位、不注册订阅。
- 仅查询已加入的当前房间。群成员允许查询该群历史，不能借 guestAccess 或伪造请求参数读取宿主私聊。BOT 身份须为当前主力设备。跨账号共享群在授权桥同一快照中确认调用方与宿主，读取前再判断成员关系，离群、撤权、跨区域、缺失授权或代次损坏时不扫描。只传一个 HTTP 账户令牌时，服务器无法推断共享任务的本地发起人。
- intentional-divergence。上游没有给出服务端匹配、配额和报错实现。本候选复用已有话题限流器，查询单独计数，每进程每秒 40 次、每账户每 10 秒 30 次。超出返回 429 与 Retry-After。原客户端单房间最多 10 页，超过预算的并发房间可能部分失败。SQLite 按原 `room_rows_order` 逆序逐条读取，提前达到 limit 即结束。JSON 在已加载的本房间内逆序查找。未测生产容量、并行进程共享限流、中文分词及全文索引。

## 验证和回退

macOS arm64，Node 22.22.3，pnpm 10.33.2，临时目录、随机回环端口与合成身份。只使用云仓依赖。联验前 JSON、SQLite 均复现 `UNSUPPORTED_CAPABILITY`，17 项原房间单测通过。联验后结果如下。

| 复跑 | 结果 |
| --- | --- |
| `OLUME_V192_SOURCE=<v192绝对目录> node docs/upstream-parity/cloud-v192/prepare.mjs --rooms`，本地需保留上一提交 | 23/23。17 个原房间测试、3 个原去重与合并测试、JSON 和 SQLite 各一个 HTTP 全流程及 1 个访客阻断测试 |
| `pnpm exec vitest run services/companion-cloud/roomSearch.test.ts` | 7/7。断线撤权、成员变化、恶意参数、区域与设备、权限来源故障、冷恢复、翻页与限流 |
| `pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud services/bot-worker.test.ts services/bot-auth-bridge.test.ts services/hook-upload services/model-catalog`，按[前批](cloud-v192.md)提供三份源码路径 | 73 文件 640/640，含 BOT 宿主附件标题和旧消息合同，零跳过 |
| `pnpm typecheck` 和原 `prepare.mjs` 安装回归 | 通过，原安装对照与保护各 42/42。对照仍能重现未协商的旧风险 |

真实上游 runtime 通过 `ensureRoom` 找到房间，101 条消息分 3 页搜索。并发读复用一次扫描，关闭本地 BOT 同步后自查不发请求。第 102 条写入后，用旧快照仍读 101 条。用原版匹配器去掉本地已有记录后，混合排序游标分两页覆盖剩下 100 条。限时、取消和失败沿用客户端原测，未测网络代理断开时服务端即时中止同步扫描。

停止候选、释放写锁，在同一临时数据目录启动前一提交的真实服务模块。回退后新搜索明确返回不支持，原历史仍可读取 102 条，旧服务追加消息。再切回候选可检索这条消息且旧快照仍一致。**只验证了此相邻版本的源码回退**。本机 Docker 守护进程未运行，Linux 独立发布进程与 Windows 未实测。未借用真实部署或账户。完整应用、真实 Host 访客事件、桌面会话数据库及线上演练通过前不建议直接全量部署。
