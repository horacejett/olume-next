# 企业微信 SDK 按群准入

## 第 35 批范围

2026-12-26。桌面基线 `30bb5a1018`，上游 `v0.1.206`（`ac1bb38cef`）。对照 `packages/lizi-im/src/wecom/index.ts` 和 `__tests__/index.test.ts`，实际读取的源文件 Git 对象分别为 `643855cbcc` 和 `415fa9163c`，与上游标签一致。沿用仓库 Apache-2.0 许可及 NOTICE，未改企微依赖或调用方。

- 工厂 `createWecomIM(host, options)` 已将选项传给实例。复用上游 `WecomIMOptions.admitMember(chatId)`、`acceptSender`、群聊 `speaker.isOwner`、主人私聊 `verifiedOwnerRespondentId` 及相应测试。首次私聊绑定主人。绑定前群聊、非主人私聊均不可触发任务。宿主可明确批准指定群成员发言，未提供回调、未返回真值或抛出异常都不放行成员。
- `apps/desktop/src/main/im/host.ts` 的个人实例和 BOT 专属实例均未注入该回调。当前产品仍只接收主人消息。后续开放需由宿主提供实际群许可、成员任务权限和运行中撤销策略，不能将 SDK 合成验收当作生产群功能已上线。
- 与上游差异来自本地回调、文本审批和文件发送链。企微 SDK 重连复用同一客户端，在认证时建立新标识。排队、读取缓存、下载、暂存、交付和取用被动回调时复核当前认证、连接代次、账号、主人和按群准入。一旦发现失效，放弃待发送的事件并清理本次临时文件。混合消息逐项清理，不删除已存在的缓存。被动回调只在标准化完成后入队，原有效期从标准化前开始计算。
- 文本审批等待器 `im/wecom/textInteractions.ts` 按群会话匹配。仅主人消息进入审批拦截器，只有主人事件可从 `getInboundFileSendScope` 取得 PDF 工具范围。群成员事件携带 `assertCurrent` 供 `im/shared/messageHandler.ts` 在排队和进入任务前复核，已有 `isCommandAuthorized` 按发言人拒绝成员控制命令。保留原有 PDF、图片收发与主动回传逻辑。

## 验收与复查

移入上游测试先出现两处失败，分别为成员发言未送达和私聊主人标识缺失。接入原始准入后 76 项通过。追加本地权限和暂存场景时复现 8 个失败，涉及空发言人、文本审批、重连、群权限撤回、更换主人、混合图片回收、缓存复用和 PDF 清理。修复后又验证图片暂存期间主人回调可用，准入仍有效的图片完成后有独立回调。

```sh
pnpm --dir packages/lizi-im exec vitest run src/wecom/__tests__ --maxWorkers=1 --minWorkers=1
pnpm --dir packages/lizi-im exec tsc --noEmit
pnpm --dir packages/lizi-im exec eslint src/wecom/index.ts src/wecom/__tests__/index.test.ts
pnpm --dir apps/desktop exec vitest run src/main/im/wecom/__tests__ \
  src/main/im/shared/__tests__/stopCommandRouting.test.ts --maxWorkers=1 --minWorkers=1
```

- SDK 四个文件 113 项通过，含 88 项入口测试。包级类型检查和改动文件 ESLint 通过。桌面五个文件 81 项通过，覆盖控制命令、企微适配、PDF 工具、文本审批和文案。
- 临时合成联验另 1 项通过。以 SDK 原测试的 FakeClient 驱动实际 `WecomIM`、桌面 `WecomTextInteractions` 和 `isCommandAuthorized`，群成员回复“允许”未完成主人的待决审批，`!stop` 和 `/project` 不具备主人权限，三条成员消息均无 PDF 范围。主人回复“拒绝”才结束审批。联验使用内存替身和合成输入，未发送真实 IM 或接触真实账号、文件、云服务，也未启动 Electron。
