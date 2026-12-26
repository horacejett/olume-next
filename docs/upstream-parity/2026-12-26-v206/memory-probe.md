# 离线会话切换与内存基准

基于 `378ab54673`，用上游 v0.1.206 `ac1bb38cef`（Apache-2.0，Copyright 2026 XD Inc.）的 #22585 `d2e4ba5dba` 工具、报告函数、五项原测及 #21617 的会话切换夹具。仓内没有该夹具时，原启动脚本报找不到模块。补上原文件，打包仍报告没有导出 `SessionMessageStream`。

本地 `CCAgentSessionView` 直接传入历史和流式消息给 `MessageStream`。两个夹具复用该实际渲染器。内存夹具按 `useCCAgentChat` 的实时路径订阅 `makerChatStore`，前置合成历史和当前消息合并，不接宿主历史或真实数据库。继续用仓内 `ui-page/electron.cjs`，由 `ui-page/run.mjs` 传入本地协议地址。用独立临时 HOME、profile 和合成图片，拦截其他网络请求。没有启动正式应用，不含真实模型、主进程业务、完整侧栏、云同步或代理开销。

```sh
pnpm --dir apps/desktop exec vitest run scripts/__tests__/benchmark-electron-memory.test.mjs --maxWorkers=1 --minWorkers=1
node apps/desktop/scripts/benchmark-electron-memory.mjs --active-seconds 3 --paused-seconds 2 --idle-seconds 3
```

本机 darwin-arm64，按依赖包校验缓存的 Electron 42.11.12。五项测试通过，单文件 162 ms。两份夹具定向 TypeScript 检查、测试规范及品牌检查通过。实际隐藏窗口首轮 71.221 秒，执行 100 次切换，500 轮长文本和三批各 8 张 1536² 图片解码，9 路流式更新及暂停、结束。共 17 个阶段 207 个样本，时序检查通过。五次返回参考页的内容、48 项、视口和滚动位置一致，空闲时无活动流。

| 阶段 | 渲染器工作集五次采样中位数 MiB | 主动 GC 后渲染器堆 MiB |
| --- | ---: | ---: |
| 基线 | 325.84 | 29.82 |
| 100 次切换后 | 534.03 | 31.31 |
| 第三批图片退出后 | 560.56 | 29.21 |
| 空闲结束 | 548.31 | 28.49 |

空闲工作集仍比基线高 222.47 MiB，V8 已用堆回落。此轮只验证测量、视图内容和流式状态，空闲仅 3 秒，不能据此判定长期泄漏或整机内存稳定。数据来自本地，未移用上游结果。原会话切换验收另发现嵌套滚动区的壁纸遮罩错误，需要跟进 #21617。
