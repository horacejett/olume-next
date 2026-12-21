# 桌面 0.0.65 封包后的模块联验

2026-12-20，`codex/v192-desktop-integration` 从主线 `ffdde7d0a0` 整合至 `bac19b3ee3`，共 19 个 DCO 提交，涉及 308 个文件。对照[正式上游 v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)。本批保留已有许可、归属和兼容协议，未改发行版本。下载的 0.0.65 只含 [756e9dc19a 的内容](README.md)。

| 功能 | 本分支接入范围 | 仍需验证或接线 |
| --- | --- | --- |
| BOT 模型组 | 在「设置 → BOT → 默认模型」或「BOT → 设置 → 模型」选择首选和备用模型，可保存为组、在本机其他 BOT 中选用、改名、确认删除。发送时按可用性和组内顺序换源。补测同名模型，来源掉线后应尝试另一明确来源，已访问过的来源不重复。 | 普通任务、跨设备、订阅账号池、实时额度和轮转。未用付费模型。 |
| 房间历史 | [查询与分页](room-history.md)复用 #20305、#21032，合并已允许的本地和云端记录，去重并保留游标。原先 7 项中失败的 6 项已修，现为 7 项通过。 | 读取已有同步偏好。仍缺开关界面、独立 Host 和真实设备。 |
| 访客消息 | [对话收件箱](../../olume/peer-inbox-v192/README.md)加入账户请求、离线交接、回执、访客入队和权限校验。处理合并冲突时保留私聊图片隔离及访客身份，补撤权用例。 | 已接入侧栏、列表、联系人、设置、返回任务和可信 IPC。正式宿主未注入授权、任务管理与发信工具，不显示入口。生产 Worker 和真实双账号待验证。 |
| 飞书和 Discord | #21777 复用官方会话的协议、通道绑定、分块附件和旧服务内联回退，使用本地 WebSocket 验证撤销绑定。既有自建机器人继续独立工作。 | 官方会话服务地址保持空值，未使用真实 IM。 |
| Pi、听写和调度 | [运行时报告](../v192-runtime.md)记录 #21674 特殊路径修复、语音核心及 #20959 休眠观测。 | 混合语音配置、跨平台电源行为、独立 Host。 |
| 设备传输 | [上游 Agent Net](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/packages/agent-net)的便携协议、分流和会话。仅明确支持的本地传输对换线丢失的建链请求重发一次，保留原请求号和期限。 | 原生驱动、签发与中继、桌面和 H5 协商。旧 WebSocket、自建签名和跨账号分享仍走原路径。 |
| 独立 Host | [存储专项](../v192-host-storage-2026-12-20.md)只在临时目录运行。已复用桌面扫描逻辑，核验冷启动、只读预览、关闭与断连回收。 | 未切换用户数据，身份交接、多窗口权限与生产写入待接。 |

## 复核结果

- 桌面、maker-shared 和 MCP 类型检查通过。共享库 102 个文件 1,830 项通过。品牌用词及端点守卫通过。
- [桌面回归清单](integration-tests.txt)首轮 286 个文件、8,051 项通过。补入收件箱页面、同名换源和设备传输后共 290 个文件，8,083 项通过、8 项跳过。7 项双设备用例需本地云，随后分别在 JSON 与 SQLite 上通过。剩余 1 项仅 Windows 执行，覆盖 taskkill 回退。
- [本地云源码](https://github.com/horacejett/olume-next/commit/c908ff569e19eaca7abbb55e61ad80d18751d9f8)配合合成身份验证，另有 4 项收件箱 HTTP 回环和 33 项房间工具测试通过。各组有重叠，不累计为产品覆盖率。
- 首轮关联内容测试暴露调用上下文校验方法名漂移。修正后补了权限变更用例。另一次 Pi 模型探测失败源于测试目录只复制了可执行文件，缺少 providers.md。恢复签名包对应的整个 Pi 目录后 138 项通过，完整回归也通过。两项旧品牌断言在分支基线复现后已随产品名修正。

- 设备连接全包首次 1,174 项通过，1 项发现浏览器直连生成文件落后。用仓库脚本重建并核验后 1,175 项全通过。Agent Net 与协议分别通过 107 和 9 项。四包类型检查通过。device-link-protocol 没有独立用例，另行运行其构建类型检查。Host 通过类型检查、23 项存储测试。根目录三个工作区命令均通过。
- 根脚本最初遗漏新包、远程会话及收件箱路由。按固定上游版本补工作区登记、懒加载识别、页面清单、对应原测和韩语 Turn 的多义词说明。移除测试命令外部注入的 XDT_ISOLATED 后，默认参数和显式隔离均通过。仓库脚本 604 项通过，2 项跳过，分别依赖 Android 工具文件和 Windows 环境。另有仅 Windows 跑的原子重命名检查未执行。
- [云兼容分支](https://github.com/horacejett/olume-next/blob/29033b6fd9463a671812dcc080756c422713c924/docs/upstream-parity/cloud-v192-desktop.md)单独使用 0.0.64、0.0.65 和房间查询开发版验证接管，68 项混合测试通过。保留旧端无安装记录时会遇到冲突的说明。未部署。
- [插件宿主分支](https://github.com/horacejett/olume-next/blob/c189156899cb1d0904111d823501966429518651/docs/upstream-parity/v192-plugin-host-contract.md)独立验收授权和事件，未合入此整合树。

## 复跑

使用项目锁定依赖、Node 22 和匹配平台的完整 Pi 目录。在仓库根执行，最后两行的参数为检出上述版本的独立云仓路径。所有回环使用临时数据。

```sh
pnpm --filter desktop typecheck
node scripts/direct-link-runtime.mjs --check
node scripts/test-workspaces.mjs --tier unit --workspace packages/agent-net-protocol
node scripts/test-workspaces.mjs --tier unit --workspace packages/agent-net
node scripts/test-workspaces.mjs --tier db --workspace apps/host
env -u XDT_ISOLATED pnpm test:runner
pnpm --filter desktop exec vitest run --maxWorkers=3 --minWorkers=1 $(cat docs/upstream-parity/2026-12-20-v192/integration-tests.txt)
node --experimental-transform-types scripts/companion-loopback-smoke.mjs ../OLume-cloud --install-retirement --room-history
node --experimental-transform-types scripts/companion-loopback-smoke.mjs ../OLume-cloud --install-retirement --room-history --sqlite
```

优先把宿主授权与收件箱接通，再做撤权、换号、只读与混合版本复验。服务、移动网页和插件维持独立发布。此次没有更新用户安装、生产路由或自动更新源。
