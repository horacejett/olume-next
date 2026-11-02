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
