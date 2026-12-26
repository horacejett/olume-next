# 飞书群成员准入和在途撤权

桌面基线 `32131d6472`，上游 `v0.1.206`（`ac1bb38cef`），核验日期 2026-12-26。

## 对照结果

- `e7b91752b2` 已包含上游的主人私聊、按群许可和群成员身份标记。企微使用 `admitMember`，飞书沿用原来的 `FeishuIMOptions.guests`。飞书 `moduleScope.ts` 的 `guestsFor` 支持布尔值和按群回调，未授权或回调报错时不放行。群内需已绑定主人且明确提及 BOT，群成员不能借群许可私聊或获得主人控制权限。
- `apps/desktop/src/main/im/host.ts` 个人实例未开访客，BOT 专属实例保留 `guests: true`。本次没有改生产调用方、群默认值或任务权限，没有新增逐群设置界面。
- 上游 `wsClient.ts` 第 945 行在接收时检查群许可，第 1062 行在交付前检查连接代次。原始实现与本地都未在附件暂存、引用解析和交付之间复查群许可。用原始测试中的模拟飞书 SDK 延迟引用返回，在等待期间撤回群许可，下一条消息被拒，先前在途消息仍生成了一个事件和一个回复锚点。
- 因上游也有这一缺口，保留原准入、双投和媒体实现，在本地加复核。绑定原 BOT 作用域，复查账号、连接代次、主人和成员许可。未交付时不提交失效消息的回复锚点，沿用已有回滚句柄清理本批临时文件，保留已有缓存。已交付的成员事件通过既有 `IMMessageEvent.assertCurrent` 接到桌面 `im/shared/messageHandler.ts` 的任务排队和模型启动前检查。已经观察到撤权的事件不会因为再次放开而恢复。
- 范围限于 SDK 入站和既有检查点。布尔许可没有历史版本，若两个检查点间收回后立即重新授予，无法知道这段变更。已开始执行的模型、工具和外部操作不由本补丁强制停止。收回特定群的权限仍需宿主提供按群规则。

## 实测

五个新增回归在原实现上均失败，修复后通过。群图片与 PDF 在暂存后等候引用期间撤权，均未交付且只清理一次。缓存读取期间撤权不固定缓存，不再下载原图或下一项。第二个 PDF 写入期间撤权，两份暂存都回滚。跨作用域消费时使用原实例准入，已撤权事件保持无效。

```sh
pnpm --dir packages/lizi-im exec vitest run \
  src/feishu/__tests__/{wsClientGroup,wsClientGroupThreadRouting,dualDelivery,wsClientConflict,wsClientLiveness,wsClientInboundDedupe,wsClientCardAction,attachmentDownloader,outboundFile,ipcAccountScope,fileDeliveryLedger,fileRecoveryLifecycle}.test.ts \
  --maxWorkers=1 --minWorkers=1
pnpm --dir apps/desktop exec vitest run \
  src/main/im/feishu/__tests__/{feishuAdapter,permissionPolicy,groupContextInjection}.test.ts \
  --maxWorkers=1 --minWorkers=1
pnpm --dir packages/lizi-im exec tsc --noEmit
pnpm --dir packages/lizi-im exec eslint src/feishu/{wsClient,attachmentDownloader}.ts \
  src/feishu/__tests__/{wsClientGroup,attachmentDownloader}.test.ts
```

SDK 12 个文件 262 项及桌面 3 个文件 55 项通过，包类型检查、改动文件 ESLint 通过。另用临时纯文本引用回环复测，撤权后事件和锚点都从 1 个降至 0 个。使用合成报文和临时目录，未启用真实飞书通道、读取用户资料或启动 Electron。
