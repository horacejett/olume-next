# 引用纯函数来源

- makecindy/cindy v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`，2026-11-02核验，Apache-2.0，许可证见同目录 LICENSE。
- `botGroupQuote.ts`：`packages/maker-shared/src/botGroupQuote.ts`，所有函数体保留；仅 import 路径和类型依赖改为本目录 `quoteTypes.ts`。
- `botGroupQuote.test.ts`：`packages/maker-shared/src/__tests__/botGroupQuote.test.ts`，全部断言保留，仅导入路径适配。
- `quoteTypes.ts`：仅保留被引用模块访问的UI字段；`botGroupMessageSummaryText` 函数体来自 `packages/maker-shared/src/botGroupTask.ts`。没有引入任务执行、React、SQLite或UI状态。

这部分为公开客户端纯函数的边界适配，不表示移植了私有 Chat Server。

- `threadShare.ts`：同一固定commit的 `packages/maker-shared/src/botGroupChat.ts:218–262`，完整贴回常量、builder/parser/幂等operationId函数体；无外部依赖。
- `threadShare.test.ts`：原 `packages/maker-shared/src/__tests__/botGroupThreadShare.test.ts` 完整11项断言，仅改导入路径。
- `verify-upstream-threads.ts`另外按固定Git blob运行完整原 `chatServerThreads.test.ts`（35项），并打包原Thread投影与完整移动消费者做HTTP互操作；审计产物不提交。

## 个人列表投影（2026-11-02）

`chatConversationList.ts` 与完整6项原测试来自 makecindy/cindy v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998` 的 `packages/maker-shared/src/chatConversationList.ts` 与 `src/__tests__/chatConversationList.test.ts`；仅调整测试相对导入。Apache-2.0，沿用本目录 LICENSE。该公开消费者用于互操作验证，不宣称取得私有后端。

## 群昵称与头像验证（2026-11-03）

`verify-upstream-member-profile.ts` 从同一固定 `727afb1ad6902176e2ec55254154b900c489a998` Git tree读取完整profileEdit/ossPublicUpload原测试、HDR依赖及所需原图夹具，并提取完整chatServer.manage、完整手机chatServerClient/chatServerSubscription。原函数体/原测试断言保持，最小宿主注入API、图片解码和账号时效边界；产物只在ignored `.codex-audit`。Apache-2.0及原版权沿用本目录LICENSE；群后端为公开合同适配，详细来源和差异见 `docs/companion-member-profile-2026-11-02.md`。

## 默认资料投影验证（2026-11-03）

`verify-upstream-profile-projection.ts` 从相同固定Git tree提取完整 `chatServer.refreshProfile`、`publishActorProfile`，打包原 `ossPublicUpload` 和完整手机 `chatServerClient`/`chatServerSubscription`。最小宿主适配本地房间失效回调和图片读取，保留原函数体。详细行为与实际HTTP/WS证据见 `docs/companion-profile-projection-2026-11-03.md`。

## 群主转让验证（2026-11-03）

`verify-upstream-group-ownership.ts` 从固定v0.1.121 Git tree提取完整 `chatServer.manage`、`managementActor`，运行原五种目标/legacy场景；打包完整手机客户端/订阅器，并直接提取 `useChatServer.ts` 群焦点订阅的完整ready预检函数。原函数体保持，最小宿主注入API/视图引用及回调；原renderer和原生hook生命周期未运行，服务旧伙伴群主迁移未实现。映射、差异与真实HTTP/WS证据见 `docs/companion-group-ownership-2026-11-03.md`。

## 2026-11-03 外部伙伴普通执行与生命周期

固定同一v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998，Apache-2.0。
`verify-upstream-external-companions.ts`从Git tree提取chatServer完整manage、managementActor、setMembers、stopRound，构建完整手机chatServerClient/Subscription；复用verify-upstream-guest的完整执行授权及工具授权消费者，均通过真实HTTP。最小宿主不执行分工/真实引擎/SQLite；这些边界明确保留。服务按public contract改造JSON身份、执行与撤权，非私有后端direct-port。
源码映射与回退见 `docs/companion-external-companions-2026-11-03.md`；原additive测试场景chatServer.test.ts:501–511和普通成员invite不代演合同已重放。群主/主人在群约束来源docs/dev-rules/protocol-compatibility.md:37–47，停止范围来源chatServer.ts:3102–3142及bot-group-chat §4/§10。

## 2026-11-03 跨主人讨论与分工

固定同一makecindy/cindy v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998，Apache-2.0。
`verify-upstream-shared-plans.ts`从固定Git tree提取chatServer完整managementActor、planView、actPlan、openWrittenPlan、claim、updateExecution及runExecution内完整laneSetup异步块，并打包完整手机chatServerClient。原函数体保持；最小宿主注入合成目录/内存元数据，不能当作原生引擎验收。复用verify-upstream-plans的原botGroupsTx/botGroupDivision测试与verify-upstream-guest的完整实时执行授权和工具授权验证器，实际计划租约走真实HTTP。后端计划状态、授权快照和JSON存储属于公开合同adapted-port；映射/限制/回退见docs/companion-shared-plans-2026-11-03.md。

## 2026-12-15 群消息编辑与伙伴删除消费端

[makecindy/cindy v0.1.180](https://github.com/makecindy/cindy/tree/21acff9a35e687a93d02b7a228807e8199fbf7a2) 固定 `21acff9a35e687a93d02b7a228807e8199fbf7a2`，Apache-2.0，Copyright 2026 XD Inc.。根目录保留原 LICENSE 和 NOTICE。

| 上游文件 | Git blob | 本目录采用范围 |
| --- | --- | --- |
| `packages/maker-shared/src/botGroupMessageEdit.ts` | `6c4e266da7baa015a40c21729de3a22041767c1a` | `botGroupMessageEdit.ts`，第 4–49、82–138 行的正文重建及依赖 |
| `packages/maker-shared/src/__tests__/botGroupMessageEdit.test.ts` | `3385ad512b9520c1ccbd0d55b55ff6ea092800ff` | `botGroupMessageEdit.test.ts`，第 48–120 行两项原测 |

正文算法与两项断言为 direct-port。模块入口为 adapted-port，改用云仓已有的 `./botGroupQuote.ts`，去掉展示层类型、编辑资格和活动任务分类函数。云端另行检查当前成员、真人作者、版本和执行撤销。`../retirement-interop.test.ts` 按 Git blob 核对移动消费者、共享名单和原测，运行时才读取上游源码。云服务按公开契约适配。[行为、命令与保留差异](../../../docs/upstream-parity/companion-v180.md)。

## 2026-12-15 工作提示和漏收补扫

[makecindy/cindy v0.1.180](https://github.com/makecindy/cindy/tree/21acff9a35e687a93d02b7a228807e8199fbf7a2/apps/desktop/src/main/maker-ipc)，XD Inc.，Apache-2.0。沿用仓库 LICENSE 和 NOTICE。`../workPolling-interop.test.ts` 在运行测试时从 `OLUME_V180_SOURCE` 读以下文件并逐一验证 Git blob。未配置时跳过互操作，内容不一致直接失败。正式服务不加载桌面代码。

| maker-ipc 下的路径 | Git blob | 采用范围 |
| --- | --- | --- |
| `chatTransportRecovery.ts` | `bb94c670e7fa674c58a4c289268c66e21c34c815` | 完整模块 |
| `chatWorkPolling.ts` | `d3bd67cd576209ab2d9afe6cd4ac113ca0609a45` | 第 2 行至末尾，恢复函数同模块引入 |
| `__tests__/chatWorkPolling.test.ts` | `6f760be5437f326d19042f390ff756a0058d71b6` | 第 3 行至末尾，注入原 Vitest 入口，保留 18 项测试正文 |
| `chatServer.ts` | `957449b2c0014bc3a495ba389720280b6484d731` | 548–549、1335–1338、1698–1713、3017–3018、3052–3055 |

原轮询、恢复、测试正文和事件分支为 direct-port。事务、账户桥、WS 定向投递及最小消费者宿主为 adapted-port。未获得私有 Chat Server 源码。[历史补丁、移动端对照、客户端差异与复验](../../../docs/upstream-parity/work-notifications-v180.md)。

### 0.1.52 增验 v0.1.184

[makecindy/cindy v0.1.184](https://github.com/makecindy/cindy/tree/5703027da876b87484cb7f8fc37086b9fae8e332/apps/desktop/src/main/maker-ipc) 固定 `5703027da876b87484cb7f8fc37086b9fae8e332`，2026-12-15 复核，Apache-2.0，XD Inc.。与上表的轮询、传输恢复及原轮询测试三个 Git 对象完全一致。`chatServer.ts` 变为 `8c7470d28ff29fcbaa53c9be013363bdc3df5175`，对应行段为 552–553、1348–1351、1712–1727、3084–3085、3119–3122，五段内容逐字相同。`../workPolling-interop.test.ts` 单独运行时使用 `OLUME_V184_SOURCE` 选择新版原件，优先于 `OLUME_V180_SOURCE`，按各自对象严格验证。两版各跑一次，原测结果不累加。

隔离联验还加载了原 `chatExecutionCore.ts`（`79f74dcfa6602be90351716c0456937dee3705d7`）及 `chatExecutionRequests.ts`（`bfd3e7c2df1721aa42fc4481c9bd54fb94957ef2`）。两版移动 `chatServerSubscription.ts` 和原测对象也一致。桌面与移动源码均只供测试，授权、租约及定时投递由云仓按公开合同实现。[操作边界和复测](../../../docs/upstream-parity/work-notifications-v180.md)。
