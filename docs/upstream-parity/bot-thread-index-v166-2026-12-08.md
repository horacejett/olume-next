# BOT 群话题分页

对照上游正式 `v0.1.166`，固定 commit `2a2451a9c597d63e103ba15025ddc2d1e80a471f`。本批沿用公开的桌面和移动消费合同，针对现有 BOT 存储实现服务端读接口。上游托管服务实现未随该版本公开。 [原消费端变更 #15099](https://github.com/makecindy/cindy/commit/535eb7cde613)

## 接口

- `GET /v1/me` 声明 `groupThreadIndex: 1`。既有会话快照、消息页、回复页及 WebSocket 变更不需要新请求字段，旧客户端继续读取原端点。
- `GET /v1/conversations/:room/threads` 接受 `scope=all|mine`、`q`、`limit`（默认 20、最大 50）和排他的十进制 `before` 游标。结果为 `threads`、`hasMore`、`nextBefore`。游标按该话题最后一条回复的序号倒序排列，只有关注且无回复时以根消息序号排序。搜索匹配根消息、有效回复及其作者名，支持中文和大小写归一。帖子及回复中的 GitHub/GitLab 引用由上游原解析器提取。
- 每行包括根消息、最新回复、当前身份的关注、参与、提及、最近回应者和未读边界。自己的回复不加未读，单独保留较早未读提及。新回复、读位和关注沿用已有消息与读位事件。删除标记在投影时过滤。当前 BOT 服务不提供消息编辑或删除接口，因此无需生成这些操作对应的历史标记，已有消费者对 `historicalMutationCursor`、`historicalTailCursor`、`deletedRootIds` 的兼容能力可在后续接入写路径时复用。
- 请求先按现有调用者、群成员和区域边界授权。读取走既有 SQLite owner 和 room 索引，只有成功授权才顺序读目标房间消息和当前身份的读位。原 JSON 存储走相同投影。数据库结构及既有数据无迁移。

## 验收

- 全类型检查通过。 122 个测试文件、1,531 项通过，既有 23 个文件中的 106 项可选集成测试按默认配置跳过。
- 合成 HTTP 同时覆盖 JSON 与 SQLite。创建超过 100 条普通消息，检查最新快照之外的话题可分页检索。测试较早提及、自发回复不计未读、跨账号读位、刷新旧话题、重启、离群、冒用成员和跨区拒绝。投影另有删除根和删除回复的输入测试。
- 本次为源码候选。待独立 BOT 发布包演练与桌面、H5 实际入口联调后再部署。账户、模型和旧端点无需配套切换。

## 公开源码

群话题引用解析器及类型直接提取自正式上游 `packages/maker-shared/src/botGroupPresentation.ts`、`botGroupChat.ts` 与 `sessionPrRefs.ts`，保留 Apache-2.0。 [上游许可证](https://github.com/makecindy/cindy/blob/2a2451a9c597d63e103ba15025ddc2d1e80a471f/LICENSE) · [本仓切片](../../services/companion-cloud/upstream/threadCodeRefs.ts)
