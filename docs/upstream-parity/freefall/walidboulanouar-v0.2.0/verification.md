# 验证记录

> 本页保存立项调研时的结论。维护者已确定独立插件方向。当前实现、替代方案和验证范围以[0.1.0 交付记录](delivery.md)为准。

Mac arm64，Swift 6.4.2、Python 3.12.13、Node 22.23.4。使用独立临时目录、空 HOME、临时配置和现有工具链。只检查代码、模拟客户端和回环服务。未安装 Freefall、未启动真实 App 或 Electron、未采集画面或语音、未操作桌面、未调用付费模型。未改产品代码或市场。

## 可复核结果

| 入口和动作 | 结果 | 限制 |
| --- | --- | --- |
| Freefall v0.2.0，`swift test --package-path core-only/app --jobs 4` | 14 个原始测试文件，18 个套件，116 项通过 | 仅保留 FreefallCore 和测试目标，保留上游编译选项与协议文件。覆盖双 Esc、输入接管、私密捕获计划、动作解析、坐标、屏幕标注、协议。不含 FreefallApp 或真实设备 |
| OLUME Next 桌面副本，`node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=2`，文件见下 | 原有 336 项及临时 3 项均通过，总计 339 | 实测本机 HTTP 配置接受，设置层拒绝 stdio。两个插件协议都接受 CJS 入口，拒绝直接填原生路径。清单样例的最低版本只是测试数据 |
| `node --import tsx check-http.mts` | OLUME 的 `CustomMcpProvider` 和 `AppConnection` 连接本机模拟服务，无凭据返回 401，临时鉴权后初始化、枚举 9 个工具名和读取空任务列表成功 | 从 Freefall 源码读取工具名称。服务端为模拟实现，未验证完整参数、官方 Python SDK、真实模型和桌面联动 |
| `python3.12 -I simulate.py` | 11 组场景通过。原 `Bridge.call`、`Hub.control`、`Session.call` 和选定原函数经过临时 Unix 套接字交互 | AST 选取原始函数，替换采集、时钟、任务存储和客户端。无客户端时后台执行被拒，观察启动模拟抓屏。两个客户端冲突，未获同意的 Drive 被拒，Guide 不支持越级切换，停止作用于当前任务，断连后再观察回到模拟采集 |
| `python3.12 -I zh_check.py` | 5 组英文命中、对应中文未命中快捷解析，7 个中文风险词被识别 | 输入为滚动、标签切换、打开 Safari、放大、点击。未命中会转模型。发送、删除、付款、提交、转账、登录、密码命中 `risky`，只证明词表匹配，未测语音识别或真实操作拦截 |

原测试位于 `apps/desktop/src/main/` 下的 `maker-host/__tests__/custom-mcp-store.test.ts`（18）、`cindy-brain/__tests__/nodeRuntimeBroker.test.ts`（117）、`mcp-integrations/__tests__/computer.test.ts`（201）。模拟 Electron。临时的 `freefall-research.test.ts` 仅在副本的 `maker-host/__tests__/` 运行。补全副本缺少的端点清单、工作区描述和 v3 必填 `minCindyVersion` 后复跑。HTTP 失败检查以 SDK 的数值错误码为准。

## 证据与复验

插件工作树本地 `.codex-audit/freefall-v020/` 保存日志、临时测试脚本、核心测试清单与 SHA256SUMS，未纳入插件。70 个用于验证的源码和测试文件已对照 [Git 树](https://github.com/walidboulanouar/freefall/tree/e92774592e0f7502c630040acdf3fe2df6da1872) 校验 blob。复验 Python 时用独立目录放置 `upstream/src/freefall`，`tree.json` 采用固定提交 Git tree 的递归 API 结果，`HOME` 设为该目录下的空 `home`，不加载真实用户资料。Swift 目录同级放 `protocol`，保留上游 FreefallCore 源文件和所选原始测试文件。只运行临时测试，未改动项目清单与锁文件。

## 未验证项

- macOS 签名程序的录屏、辅助功能、输入监控、麦克风、目标锁定、中文语音和真实第三方服务。尚未在 0.0.63 或 0.0.64 上安装插件，也未验证与内置驱动同时使用。
- Windows 与 Linux 只核对预览版发布说明、Rust 入口和协议声明。未跑 CI、构建或系统交互。绘图等能力按上游各端声明，不承诺一致。
- 原生组件体积、最终签名和公证、插件打包升级与卸载、真实数据发送及费用均未验。调研阶段没有实现或上架。
