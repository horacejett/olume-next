# 飞书与 Lark 在线群历史图片

基线 `d40295d48d`。参考上游 v0.1.206 的 `26532017cf`、`200473937a` 与 `c348b216f3`。直接复用在线取图、媒体核验、MCP 返回格式、`fitInlineImages` 及对应测试，保留本地逐轮授权和 SDK 多轮撤销检查。

## 调用路径和边界

1. `buildFeishuAdapter.groupHistoryAccessFor` 从当前群消息的真实来源取得应用、群与话题。在 `messageHandler`、`turnRunner` 的现有流程中，由模型启动前的调用登记当前会话实例授权，任务结束后释放。重新登记同一对象也会使旧读取失效。
2. 桌面 `mcp-providers.ts` 已注册群历史服务。新增 `get_images` 只读入口，接收飞书原生消息 ID。未授权、私聊、其他平台、跨群、跨话题、实例替换时均不允许取图。原文字检索不借用新权限。
3. `FeishuIM.readHistoryImages` 校验消息 ID，沿用同群和话题匹配及合并转发资源解析。回收句柄持续到 MCP 返回前。账号、连接、群授权变动或未返回可用图片时清理本轮暂存。
4. 按本轮 SDK 返回的托管媒体引用在当前账号账本中核验，读取真实字节并核对类型。沿用上游每次最多 4 图、单图读取 20 MiB、内联共享 140000 字节的预算。不发送缓存路径、下载地址、令牌或原始文件名。返回内容标注为不可信群聊数据。
5. 没有修改审批策略、BOT 挂载清单或 Codex 的受限 BOT 配置。上游及本地 `packages/maker-core/src/agents/codex/capability-routing.ts` 都在明确启用 BOT 白名单时禁用群历史服务。此类会话不能使用该工具。本批没有引入上游 #20213 免确认规则。

## 隔离复验

```sh
pnpm --dir packages/lizi-im exec vitest run src/feishu/__tests__/{wsClientGroup,historyImages,outboundApi,outboundLane}.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir apps/desktop exec vitest run src/main/mcp-integrations/__tests__/groupHistoryMcpServer.test.ts src/main/im/shared/__tests__/{earlyUserMessagePersist,turnRunnerSendOutcome,groupHistorySearch,groupHistoryImages}.test.ts src/main/im/feishu/__tests__/{feishuAdapter,permissionPolicy,groupContextInjection}.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir packages/lizi-im exec tsc --noEmit
pnpm --dir packages/lizi-mcps exec tsc --noEmit
pnpm --dir packages/lizi-mcps exec eslint --config ../lizi-im/eslint.config.mjs src/shared/inlineImages.ts
```

新增回归先在旧入口失败。接入后 SDK 4 文件 191 项、桌面 8 文件 267 项通过。两包 tsc、改动的 7 个桌面文件语法与语义检查及 ESLint 通过。MCP 包无本包 ESLint 配置，新文件借用同仓 IM 包的 TypeScript ESLint 规则检查。另用 esbuild 从桌面解析实际子路径，运行两图共享预算用例。

测试覆盖 SDK 资源定位与缓存清理、真实消息处理器传递授权、任务租约释放、MCP 内存传输、内存 SQLite 媒体账本和临时文件读取。平台响应为替身，没有运行 Electron、接入真实 IM、模型或生产数据。

## 后续离线检索

上游 `0136_bizarre_pet_avengers.sql` 只增加 `hook_group_messages.image_refs`。本仓同号已用于 `0136_task_inbox_state.sql`，现有 `file_names` 只能显示文件名，不足以恢复可信媒体引用。在线飞书路径不需要这项变更，本批未改数据库或保存额外票据。

后续在独立批次为离线来源分配新的迁移编号，增加可空的图片引用列，配套核对消息写入、来源作用域、保留期、清理以及各平台读取授权。旧行空值按没有可用引用处理，不从文件名猜路径。上线前以临时旧库验证原有全文检索和新增列兼容。回退先停止新列的读写并恢复旧处理器，保留增量列和原有记录，不覆盖已发布迁移。
