# 个人 Discord 出站和授权复验

基线为 OLUME `4c171a00e9`。移植来源为上游 `v0.1.192`、提交 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036` 的 Apache-2.0 代码。保留仓库许可及来源记录。

## 已接通

- SDK 提交 `0e434b8acb` 包含 Discord 原实现和原测试。使用 `captureTools`、`createDiscordOperations` 校验登录账户、BOT 标识、投递代次、当前目标范围、授权快照、平台权限和话题父频道。共用类型增加可选字段，`createIM` 保留默认行为并引入上游显式严格关闭确认。
- 桌面沿用个人通道和现有 MCP 调用者授权。在已连接的个人 Discord 中，用 `list_targets` 指定 `channel=discord` 与 `transport=personal` 查询目标。默认只有绑定用户的私信，频道和话题仅返回已授权且可访问的目标。使用返回的 `target_id` 发送消息或文件。支持查询历史、回复、编辑、删除、表态、置顶和投票，操作范围受当前授权及平台权限约束。
- 个人授权存储按账户隔离，沿用上游的仅主人模式。桌面仍使用 OLUME 原有凭据文件格式，按上游兼容路径读取设备号、文件号及纳秒级修改时间生成代次，不读取明文或改写文件。未迁移其他通道的凭据格式，也未改变官方托管通道、BOT 自有连接配置或默认审批策略。

## 可复查证据

- 原版 `@discordjs/ws@1.2.3` 缺少上游工厂扩展，类型检查失败，并有 3 项断线恢复原测失败。独立树只在忽略的本地依赖目录应用已核对的 `dependency-patches/@discordjs__ws@1.2.3.patch` 后，SDK 编译及 Discord 全部 13 个文件、272 项测试通过。由整合线 `fe12957925` 管理正式依赖补丁和冻结锁。不要只挑选业务改动而遗漏该依赖。
- 桌面定向类型检查、改动文件 ESLint、差异检查通过。桌面 9 个测试文件、50 项通过。联测使用内存 MCP 客户端、真实授权存储和 SDK，只有网关、平台 HTTP 与账户环境使用合成数据。验证绑定用户私信、伪造他人目标拒发、已授权话题文本和 PDF、重复提交、撤权后重新授权、切换账户与凭据变化。后三种操作均在异步获取频道时发生，未产生额外投递。

```sh
pnpm --filter @cindy/im run build
pnpm --filter @cindy/im exec vitest run src/discord
XDT_ISOLATED=1 pnpm --filter desktop exec vitest run --maxWorkers=2 --minWorkers=1 \
  src/main/im/discord src/main/im/__tests__/ownerScopedStorage.test.ts \
  src/main/mcp-integrations/__tests__/imOutbound src/main/hook-control/__tests__/imOutbound.test.ts
```

## 边界与后续

本批不连接真实 Discord，不读取用户资料，未验证平台收件、真实权限或桌面安装包。当前桌面设置页尚无新版的频道授权配置入口，未授权的账户不开放频道。群入站编排、跨渠道访客上下文和最终答复队列的完整宿主接入仍需独立验收。SDK 具备对应模块不能代表上述入口已覆盖。
