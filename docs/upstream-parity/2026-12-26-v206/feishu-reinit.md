# 飞书同实例恢复连接

桌面基线 `2a27bbe284`，上游 `v0.1.206`（`ac1bb38cef`），核验日期 2026-12-26。

## 实际影响

个人飞书通道在 `apps/desktop/src/main/im/host.ts` 创建一次。`im/index.ts` 的个人绑定转移、连接生命周期会在同一实例上依次调用 `dispose()`、`init()`。原有 WebSocket 能重新建立连接，宿主独立的状态订阅也会收到事件。问题出在 SDK 自己的连接就绪和撤权监听。原实现只在构造时注册，停用后不再恢复，导致重连空窗的暂存卡不能主动收口，退避重试和撤权断开也失效。

## 与上游的差异

- v206 同样只在构造时挂接监听。保留上游连接状态机和开场卡排空逻辑，将监听恢复提取为幂等操作。关闭或撤权释放本轮监听和重试定时器，已撤权实例不能重新启动。上轮捕获的监听与旧账号定时器不能处理新队列。
- 非默认 BOT 退订消息、卡片和状态曾经从调用环境重新获取总线，可能删除个人实例的同名回调。订阅与退订现在都指向原实例。
- 上游与原桌面按应用标识和服务类型判断是否复用回复锚点。现在沿用桌面已有的 `accountScope` 检查登录代次，保留同账号断线重连的暂存卡，切换登录后即使使用同一飞书应用也清空旧卡和锚点。未提供该接口的宿主保留原判定。另为四处既有容错分支补充注释，无行为改动。
- 原 SDK 的连接代次判断能挡住替换应用后迟到的就绪、重连和冲突回调。增加回归用例，未修改 WebSocket 协议。

## 定向验收

五个新场景在修改前失败，修复后通过。旧 WebSocket 的迟到回调测试在修改前后均通过。以下 SDK 测试共 15 个文件、419 项通过，包类型检查、改动文件 ESLint 和差异空白检查通过。使用合成账户、模拟 SDK 和本地回环，未接真实飞书、用户数据或 Electron。嵌套合并转发另行验证。

```sh
pnpm --dir packages/lizi-im exec vitest run src/feishu/__tests__/{restHttp,feishuOpenerConsume,wsClientConflict,lazySdkGuard,wsClientLiveness,outboundLane,wsClientGroup,wsClientGroupThreadRouting,wsClientInboundDedupe,wsClientCardAction,attachmentDownloader,outboundFile,ipcAccountScope,fileDeliveryLedger,fileRecoveryLifecycle}.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir packages/lizi-im exec tsc --noEmit
pnpm --dir packages/lizi-im exec eslint src/feishu/{index,outbound}.ts src/feishu/__tests__/{feishuOpenerConsume,wsClientConflict,outboundLane}.test.ts
```
