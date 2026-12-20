# 桌面 0.0.65 封包后的模块联验

2026-12-20，`codex/v192-desktop-integration` 从主线 `ffdde7d0a0` 整合到 `6b1e24e1e0`，含 12 个签署 DCO 的提交，涉及 227 个文件。对照[正式上游 v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)。本批保留已有许可、归属和兼容协议，未改发行版本。下载的 0.0.65 只含 [756e9dc19a 的内容](README.md)。

| 功能 | 本分支接入范围 | 仍需验证或接线 |
| --- | --- | --- |
| BOT 模型组 | 在「设置 → BOT → 默认模型」或「BOT → 设置 → 模型」选择首选和备用模型，可保存为组、在本机其他 BOT 中选用、改名、确认删除。发送时按可用性和组内顺序换源。 | 普通任务、跨设备、订阅账号池、实时额度和轮转。未用付费模型。 |
| 房间历史 | [查询与分页](room-history.md)复用 #20305、#21032，合并已允许的本地和云端记录，去重并保留游标。原先 7 项中失败的 6 项已修，现为 7 项通过。 | 读取已有同步偏好。仍缺开关界面、独立 Host 和真实设备。 |
| 访客消息 | [对话收件箱](../../olume/peer-inbox-v192/README.md)加入账户请求、离线交接、回执、访客入队和权限校验。处理合并冲突时保留私聊图片隔离及访客身份，补撤权用例。 | 此提交尚未连通桌面入口、宿主授权和生产云。不能据此向用户开放。 |
| 飞书和 Discord | #21777 复用官方会话的协议、通道绑定、分块附件和旧服务内联回退，使用本地 WebSocket 验证撤销绑定。既有自建机器人继续独立工作。 | 官方会话服务地址保持空值，未使用真实 IM。 |
| Pi、听写和调度 | [运行时报告](../v192-runtime.md)记录 #21674 特殊路径修复、语音核心及 #20959 休眠观测。 | 混合语音配置、跨平台电源行为、独立 Host。 |

## 复核结果

- 桌面、maker-shared 和 MCP 类型检查通过。共享库 102 个文件 1,830 项通过。品牌用词及端点守卫通过。
- [桌面回归清单](integration-tests.txt)共 286 个文件，8,051 项通过、8 项跳过。7 项双设备用例需本地云，随后分别在 JSON 与 SQLite 上通过。剩余 1 项仅 Windows 执行，覆盖 taskkill 回退。
- [本地云源码](https://github.com/horacejett/olume-next/commit/c908ff569e19eaca7abbb55e61ad80d18751d9f8)配合合成身份验证，另有 4 项收件箱 HTTP 回环和 33 项房间工具测试通过。各组有重叠，不累计为产品覆盖率。
- 首轮关联内容测试暴露调用上下文校验方法名漂移。修正后补了权限变更用例。另一次 Pi 模型探测失败源于测试目录只复制了可执行文件，缺少 providers.md。恢复签名包对应的整个 Pi 目录后 138 项通过，完整回归也通过。两项旧品牌断言在分支基线复现后已随产品名修正。

## 复跑

使用项目锁定依赖、Node 22 和匹配平台的完整 Pi 目录。在仓库根执行，最后两行的参数为检出上述版本的独立云仓路径。所有回环使用临时数据。

```sh
pnpm --filter desktop typecheck
pnpm --filter desktop exec vitest run --maxWorkers=3 --minWorkers=1 $(cat docs/upstream-parity/2026-12-20-v192/integration-tests.txt)
node --experimental-transform-types scripts/companion-loopback-smoke.mjs ../OLume-cloud --install-retirement --room-history
node --experimental-transform-types scripts/companion-loopback-smoke.mjs ../OLume-cloud --install-retirement --room-history --sqlite
```

优先把宿主授权与收件箱接通，再做撤权、换号、只读与混合版本复验。服务、移动网页和插件维持独立发布。此次没有更新用户安装、生产路由或自动更新源。
