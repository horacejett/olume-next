# 飞书合并转发图片和文件

桌面基线 `497390c2f1`，上游 `v0.1.206`（`ac1bb38cef`），核验日期 2026-12-26。

## 上游复用和入口

- 直接移植 `c348b216f3`（#15079）的转发树遍历、补读嵌套消息、资源归属、通用 API 二进制响应拒绝与原测。原有引用解析用子消息 ID 下载资源，子消息来自其他群时会失败。保留来源校验，只遍历指定外层消息的后代，附件统一沿外层消息 ID 读取，排除已删除和不相关消息。
- `packages/lizi-im/src/feishu/wsClient.ts` 直接收合并转发和引用父消息时走 `resolveReplyMessage`，并传入现有的群许可检查。群历史读取通过 `fetchChatHistoryPage` 走同一解析器。桌面 `apps/desktop/src/main/im/feishu/adapter.ts` 第 491、524–525 行原有调用可直接消费这些资源引用。
- 按消息 ID 取图的 SDK 入口 `FeishuIM.readHistoryImages(messageId, chatId, threadId, isCurrent?)` 复用 v206 实现，限定原群和话题。按单条消息取图时沿用上游四张限制，原有回复和历史上下文的配额未变。拒绝二进制响应的错误信息不再指向尚未接入的工具。
- 必要适配包括逐次复核连接、登录代次、撤权和原消息许可，在下载或暂存期间失效时回收本批写入。未修改在用 IM、宿主授权、数据库或公共注册。

## 集成待办

1. 切换桌面路由的专项合入后，给 `im/feishu/adapter.ts` 的引用和群历史下载传入 `downloadMessageAttachments(messageId, refs, isCurrent?)` 第三个参数，沿原事件的 `assertCurrent` 和连接检查生成许可回调。跨多个下载批次时收集返回的 `discard`，交付前失效需回收早先批次，避免将撤权误报为普通下载失败。当前桌面原调用仍使用两个参数，SDK 已做连接和账号复核，桌面尚未传递下载中的群许可。
2. 上游 `26532017cf` 的跨通道按 ID 取图需整体对照 `im/shared/groupHistoryImages.ts`、`hook-control/groupImageBridge.ts`、`mcp-integrations/groupHistoryMcpServer.ts` 的 `get_images` 注册、群窗口存储和其他通道的权限来源。SDK 实现不等于桌面已向模型提供这一工具。
3. 上游 `ab28e00f4f`（#24553）按群优先读取话题父视频另涉桌面配置与宿主，未混入本次转发补丁。

## 验收

上游三份目标测试在旧实现上共 16 项未通过，含 11 项缺少历史取图入口。移植后补合成 SDK 资源流回环，核验跨群嵌套图片、PDF 的下载请求都使用外层 ID，群撤权时停止深读，写入期间切号、撤权或权限检查抛错时回收图片和文件。

```sh
pnpm --dir packages/lizi-im exec vitest run src/feishu/__tests__/{dualDelivery,historyImages,outboundApi,restHttp,feishuOpenerConsume,wsClientConflict,lazySdkGuard,wsClientLiveness,outboundLane,wsClientGroup,wsClientGroupThreadRouting,wsClientInboundDedupe,wsClientCardAction,attachmentDownloader,outboundFile,ipcAccountScope,fileDeliveryLedger,fileRecoveryLifecycle}.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir apps/desktop exec vitest run src/main/im/feishu/__tests__/{feishuAdapter,permissionPolicy,groupContextInjection}.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir packages/lizi-im exec tsc --noEmit
pnpm --dir packages/lizi-im exec eslint src/feishu/{index,outbound,wsClient}.ts src/feishu/__tests__/{attachmentDownloader,historyImages,wsClientGroup,outboundApi,outboundLane}.test.ts
```

SDK 18 文件 465 项、桌面 3 文件 55 项、包类型检查和改动文件 ESLint 通过。使用模拟平台、本地回环与临时样本，未连接真实飞书，未启动 Electron 或使用生产数据。
