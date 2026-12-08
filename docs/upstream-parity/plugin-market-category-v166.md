# 插件市场用途分类

正式上游 v0.1.166 的 #16230 在插件目录和详情添加可选 `marketCategory`。云仓直接引入公开协议字段、解析代码、原测试和分类词表。桌面及移动消费者按该字段筛选，旧服务缺字段时仍可浏览。OLUME 自有投稿的分类由运营选择。 [正式版本](https://github.com/makecindy/cindy/releases/tag/v0.1.166) · [公开提交](https://github.com/makecindy/cindy/commit/7c05662ca881ae8a2023d4a0becb5c41f0cad357) · [分类词表](https://github.com/makecindy/cindy/blob/v0.1.166/packages/maker-shared/src/pluginMarketCategories.ts)

`GET /api/plugins` 与 `GET /api/plugins/:pluginId` 输出实际兼容版本的分类。只有已批准、上架且未撤销的版本可进入目录。旧投稿缺省省略字段，新的待审版本沿用当前上架版本的公开投影。投稿材料、包内自报字段和个人/组织清单均不授予公开分类。

已有同 UID 审核工具的 `list` 命令新增可选 `marketCategory`，值为 `productivity`、`communication`、`creative`、`knowledge`、`development`、`assistant`、`lifestyle` 或 `other`。`all` 是 UI 筛选项。沿用原 `pluginId`、`releaseId` 和 `reason`，同一事务上架当前审核通过的版本并记录分类。显式填写 `other` 可将该版本改为「其他」，省略时保留该版本已有的分类。已有九条受限命令不变，发布需按现行流程核对固定审核工具及批准发布包。

分类按版本保存在市场现有审核事件，沿用 schema 1 与冷备。合成验收用上一源码 `51be0acad59b06f62d76a62315efcd09e29f9e12` 构建旧市场服务与目录解析器，验证旧客户端读取新版列表、旧服务读取并写入同一数据目录、回到新版同时保留原分类与回退期间新投稿。另以真实 HTTP 和同 UID Unix socket 检查分类前后状态、历史兼容版本、撤回、重启及合成快照恢复。

Node 22.22.3 的全仓 typecheck 通过。市场和统一宿主通过 285 项测试，5 项依赖额外环境的用例跳过。本地运营包装器经已构建的 CLI 和审核 socket 通过 21 项测试。当前为源码候选，实际市场分类和固定审核工具发布待验收。
