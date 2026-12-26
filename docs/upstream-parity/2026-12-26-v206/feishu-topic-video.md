# 飞书话题中直接引用的视频

上游 v0.1.206 中的 #24553（`ab28e00f4f`）。基于 `e1a945a5a2` 和 `c1d67fefa8` 合入后的 `d5acc01160`。本批只移植 SDK 与运行中的桌面适配器，沿用已有用户域设置服务。

## 实际路径

- SDK `processClaimedMessage` 只转交话题内有效且不等于本条消息的父消息 ID。单独发送视频不会额外触发群任务。
- `wireFeishuOrchestrator` 使用 `buildFeishuAdapter`。群内显式召唤、来源话题和群匹配、本群 `receiveTopicVideos` 已开启、当前应用匹配时才优先解析直接父视频。保留动态 BOT 路由判断、受保护内容和引用过滤。私聊、专属 BOT 连接和手动指定上下文不启用这个分支。
- `FeishuIM.resolveTopicVideo` 校验父消息、所属群和话题、删除状态与媒体类型。成功后只下载父消息的那一份资源，按上游原有 30 MB 视频上限在流读取中提前停止。无法下载和超限时提供可读提示。
- 保留已有普通群历史逻辑。关闭该开关仅停用父视频优先读取。解析中关闭开关时本轮不再通过历史重取同一视频，下载或派发前失效时清理未交付的缓存。沿用 `c1d67fefa8` 的连接、账号与群许可复核。

## 验收

```sh
pnpm --dir packages/lizi-im exec vitest run src/feishu/__tests__/{attachmentDownloader,wsClientGroup,historyImages,outboundApi,outboundLane}.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir apps/desktop exec vitest run src/main/im/shared/__tests__/{earlyUserMessagePersist,chatSettingsService}.test.ts src/main/im/feishu/__tests__/{feishuAdapter,permissionPolicy,groupContext,groupContextInjection,notificationOrigin}.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir packages/lizi-im exec tsc --noEmit
```

SDK 5 文件 215 项，桌面 7 文件 136 项通过。改动文件 ESLint、SDK 类型检查及两个桌面文件基于桌面 tsconfig 的定向语法与语义检查通过。用真实 SDK 实例、合成媒体流和临时设置验证精确父消息的接收、切号、撤销及清理。桌面设置服务使用内存 SQLite。真实网络、账号、文件内容和 Electron 未参与。

## 尚待集成

该基线的渲染端没有 `receiveTopicVideos` 开关，独立冷启动 Host 也缺少上游的 `apps/host/src/assembly/im-cold-settings.ts`。设置面板、五语文案、Host 能力协商和相应 UI 验收需要与设置专项合并。当前仅凭默认安装不能在界面启用这个开关。群历史工具 `get_images` 的宿主调用单独验收。
