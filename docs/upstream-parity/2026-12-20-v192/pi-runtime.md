# Pi 运行时与发行包校验

## 已接入

- 桌面原先使用 1.0.2。对照 v0.1.192 的 `1387bd356f1a`，同步 [Pi 1.10.0 官方运行包](https://github.com/earendil-works/pi/releases/tag/v1.10.0) 固定清单及准备脚本。原包声明 MIT，六平台归档均由 `earendil-works/pi` 发布。上游版本更新 #18430、Photon 校验 #17131、Windows tar 选择 #18284。保留 OLUME 自有下载策略，Pi 目录包不走单文件 CDN，解包工具本身不发请求。更新检查的请求标识改为 OLUME。
- 上游 Photon 校验覆盖缓存、解包、本机目录复用和最终文件。沿当前 OLUME 的 `forge-agent-runtimes.ts` → `bundled-runtime.ts`，将 `photon_rs_bg.wasm` 一并列为全平台随包资源。Windows 仅对无扩展名的执行文件追加 `.exe`。独立的上游 Linux 部署目录在本仓不存在，Linux 走同一套打包流程。
- 本仓原有 1.0.2 的 macOS ARM64 打包源包含 Photon。改动只要求完整的应用随包目录，不改用户数据中的手选版本、已验证内核及现有应用安装。旧版已选内核不强制切换，应用更新时不保证所有用户自动运行 1.10.0。

## 证据

- GitHub 公共 API 请求遇到 403 限流，通过[官方资产明细](https://github.com/earendil-works/pi/releases/expanded_assets/v1.10.0)逐项核对 macOS、Windows 和 Linux 两种架构共六个 SHA-256。实际下载并在独立临时目录验证 macOS ARM64 归档，48,220,918 字节，SHA-256 `f62b267c3f5a47b5cf2c560f883b599f530be1729e5a33b4df4769e9b32b1f8f`。解包后检查目录清单、Photon、三份主题文件和 `pi --version`，结果为 1.10.0。未写入工作台安装目录。
- 定向类型检查 3 个桌面文件通过，3 个准备脚本语法检查通过。准备、完整性、回退和跨工具兼容性测试 59 项通过，1 项 Windows ZIP 真解压按平台跳过。桌面 5 文件 66 项通过，包含手选旧版启动和重启、离线启动、六平台打包及缺少 Photon 时的阻断。
- Pi 实际子进程采用隔离 HOME 和临时工作目录，只接回环模拟网关。最初专项树没有随包 ripgrep 导致四条验证未能启动，借用主仓打包源的 ripgrep 后重跑四条均通过，覆盖流式回复与用量、上下文重载、Responses 和 Kimi Chat Completions。未调用真实模型或用户凭据，未证明线上模型、其他平台二进制及签名后运行效果。

## Pi 目录快照和消费端

- 对照 v0.1.192 的 `packages/model-providers/catalog/provider-models.json` 和 `tools/pi`。39 个供应商，1357 → 1803 条，原有条目没有删除，新增 446 条、修订 978 条。逐对象比较，全部 `providers` 与该版本相同。只将补充来源链接移到本报告，运行数据以 `upstream-issue-10269` 对应 [原问题记录](https://github.com/makecindy/cindy/issues/10269)。保留原始目录生成时间、来源版本及仓库 Apache-2.0 许可和出处。目录是上游维护的能力快照，本身不表示这些模型已获账号授权或在线。
- 复用目录转换、按字面量读取延迟加载的分片、仅导入 chat、Copilot 协议与努力程度修正、Hy4 档位、Cerebras 缓存价格、MiMo 2.6 开关、原测试和实际消费入口。内部转换函数改为不带产品前缀的名称，目录更新时间请求标识改为 OLUME。
- 兼容差异有两项。第一，静态目录按上游推荐值优先 high，不覆盖本地注册表或用户已显式保存的设置。试验全局改写默认值会影响无关自配通道，因而没有改 `effortResolution.ts` 和 `model-registry.json`。第二，现有 OLUME 授权模型仍由独立账号目录提供，本批未加账户、未更换 URL 或修改用户的连接配置。
- 导入新目录后，旧测试对新增型号、GPT 后继模型、缺省强度、DeepSeek 兼容位、Carbon 的输出上限与 Gemini 图片能力的预期已过期。按上游原测试并结合本地独立注册表更新，其中 Gemini 的传输测试保留显式禁图断言。核验包类型检查、桌面两个文件定向类型检查，model-providers 全部 58 文件 1367 项、桌面 Host 9 文件 391 项、桥接和诊断 5 文件 442 项均通过。测试仅使用本地夹具、隔离 Pi、模拟请求与回环网关。
