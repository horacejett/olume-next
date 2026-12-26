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

## 壁纸与会话切换

隔离窗口中从长会话切到双栏协作，再切回短会话，旧 CSS 误将 64 px 的底部渐变也施加给嵌套的滚动区。按 #21617 `f35b74a47c` 与 v0.1.206 接入 `CCAgentSessionView → MessageStream` 的 `wallpaperViewport`，仅主滚动容器带 `data-wallpaper-scroll`。高度取同一个底部留白，CSS 属性不再继承。保留已发布的布局、数据读取、壁纸和头像资产。只补本次实测缺失的遮罩路径，未迁移 #21617 的全部渲染调度。

```sh
pnpm ui:check --engine electron --page session-switch --theme all --locale zh-CN
pnpm --dir apps/desktop exec vitest run scripts/__tests__/benchmark-electron-memory.test.mjs src/renderer/__tests__/messageStreamRenderWindowIntegration.test.ts src/renderer/__tests__/messageViewportVirtualization.test.tsx src/renderer/hooks/__tests__/olumeWallpaperOffline.test.tsx src/renderer/features/cc-agent/__tests__/{SplitGroup,OrcaWorkerPanel,RemoteWorkerSessionPane}.test.tsx --maxWorkers=1 --minWorkers=1
pnpm --dir apps/desktop exec vitest run src/renderer/__tests__/messageStreamRenderWindowIntegration.test.ts -t 50k
```

原断言保留，并补充无背景下两个容器均无渐变。1280 × 800 简中浅色、深色通过 2/2。动态壁纸、模糊壁纸与桌面背景下仅主滚动区有渐变。短会话、长会话和协作双栏均能看到最后一条，连续快速切换只留下最终目标。检查了两种主题的截图。七个文件常规 144 项通过，默认跳过的 5 万条压力用例单跑通过，五轮中位数 10.17 ms。两个夹具和两个生产入口定向类型检查通过，品牌和测试规范通过。

样式接入后按相同短时参数重跑完整基准，源码摘要 `5b22dc68a98646b448a203bd89adf107e23ffc6ed20c63fd2cae4037e64553a4`。71.243 秒，时序合格，17 阶段 207 样本，100 次切换，五次参考页一致。渲染器工作集基线 326.45 MiB、空闲 552.44 MiB，主动 GC 后堆分别 29.83 和 28.49 MiB。工作集滞留仍需更长空闲和无图片对照，不把短时实测视作内存优化达标。
