# 飞书合并转发的桌面读取与撤销

基于 `cdf1a3ddf1` 已移植的 v0.1.206 #15079。保留原始外层消息资源键、现有来源标记、图片与文件处理。上游解析器不负责 OLUME 的群成员动态授权、连接代次和文件回收，以下适配只覆盖桌面引用及群历史路径。

## 入口与授权

- `buildFeishuAdapter.prepareAgentTurnText` 统一处理精确引用和 `buildFeishuGroupContext` 多批次下载。沿用 SDK 当前 BOT 的作用域，复核原消息许可、连接和账号。历史分页读取嵌套转发时也传递同一检查。
- 多份下载在派发前共享清理清单。失效时撤回本轮已下载的文件，后续下载中止。经 `channelToolScopeFor` 交给共享处理器，在输入判定和提供商启动前再次检查，接受后由 `commit` 交给本轮消息管理。
- 复核失败不触发常规的群历史读取失败通知。普通读取错误仍按原行为降级，并保留授权的其他附件。

## 可复验范围

```sh
pnpm --dir packages/lizi-im exec vitest run src/feishu/__tests__/{wsClientGroup,historyImages,outboundApi,outboundLane}.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir apps/desktop exec vitest run src/main/im/shared/__tests__/earlyUserMessagePersist.test.ts src/main/im/feishu/__tests__/{feishuAdapter,permissionPolicy,groupContextInjection}.test.ts --maxWorkers=1 --minWorkers=1
pnpm --dir packages/lizi-im exec tsc --noEmit
```

SDK 四个文件 182 项、桌面四个文件 76 项通过。两侧变更文件 ESLint 通过。沿桌面 tsconfig 对改动的三个文件分别检查语法和语义，均为零诊断。新测试覆盖多批次撤权、嵌套分页中止、接受后不误删，以及真实 `createMessageHandler` 经适配器调用替身 `runAgentTurn` 并在提供商启动前撤权。只使用合成事件与隔离资源，未运行 Electron、线上飞书或真实模型。群历史工具 `get_images` 和话题父视频分别验收。
