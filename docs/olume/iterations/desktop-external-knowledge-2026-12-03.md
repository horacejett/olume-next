# 桌面外部知识库 0.1.0 候选

基线 `de9e89bcb2`。在项目的 `plugins/olume-knowledge` 提供独立桌面插件源码、包构建和合成验收。沿用旧 OLume `ac41af3ca` 中两套读取适配器及响应类型，对照 [毕昇 v3.0.2](https://github.com/dataelement/bisheng/releases/tag/v3.0.2) 的 REST v1 和 [GBrain v0.60.794.0](https://github.com/garrytan/gbrain/releases/tag/v0.60.794.0) 的 Streamable HTTP MCP。两项目的服务端代码均未打包。插件使用旧适配器的目录投影、搜索、分块和 MCP 握手，沿用工作区已锁定的 MCP SDK 与公网 DNS 钉选策略。打包附带对应许可和第三方声明。

## 桌面入口

- 候选包安装后在插件页打开「知识库」，可在同一页面保存毕昇地址、用户名和密码，或保存 GBrain 地址及访问令牌。支持每种服务一个连接，限经本机访问的公网 HTTPS 地址与默认端口。保存后独立验证访问权限，也可重新检查并移除连接。持久化复用宿主按账号和插件隔离的凭据保险库。
- 可在桌面浏览目录、按关键词搜索以及读取带来源的文档节选。节选最多 12,000 字符，并标示是否截断。桌面 Agent 和由已授权桌面主机执行的 BOT 任务通过既有工具入口使用 `search_knowledge`、`read_knowledge`，其业务参数仅有已配置的服务标识、搜索词和文档 ID。工具合同明确将正文标记为外部参考资料。
- H5 无新增入口，原生移动端无改动。插件详情设置区域只有前往桌面知识库的提示。凭据只由桌面知识库表单录入，由宿主按固定方法传给受信 Worker，业务请求与工具返回不携带凭据。受控网络请求禁止重定向，绑定预先保存的服务源并钉选公网 DNS 结果，调用设有字节和时间上限。
- 桌面在同源 Web Locks 下保存或断开连接。先将非秘密连接代次标记为变更中，再更新保险库，最后发布可用或断开状态。Worker 只接受与保险库完全匹配的代次。工具在同一把锁下复核当前代次，再向工具总机或桌面页面提交结果。

## 验证和发布边界

在专项 worktree 的 Node 22、pnpm 10 环境执行下列命令。包构建不触发安装、市场提审或上线。

```sh
node --import tsx --test plugins/olume-knowledge/tests/*.test.ts
pnpm exec tsc --noEmit --strict --skipLibCheck --target ESNext --module preserve --moduleResolution bundler --esModuleInterop --types vite/client,node plugins/olume-knowledge/node/worker.ts plugins/olume-knowledge/tests/*.test.ts
pnpm --filter desktop typecheck
mkdir -p .codex-audit
node plugins/olume-knowledge/build.mjs .codex-audit/olume-knowledge-0.1.0.olume
unzip -t .codex-audit/olume-knowledge-0.1.0.olume
```

9 项定向测试、Worker 严格类型检查和桌面 typecheck 通过。测试覆盖两个模拟服务从连接到引用、未配置与过时代次拒绝、桌面清单、宿主工具行为、相同尾号替换、删除进行中丢弃旧结果及保险库写失败。真实 GhostManager 在临时目录检查并按包 SHA 安装。从安装位置启动工作进程，验证 JSON-RPC 和公网策略。签名桌面实机安装、升级、真实企业权限及已授权远程任务调用，仍需使用独立测试账号和两个真实测试实例验证。读写权限取决于外部服务账号。公网线路首次验证不等于企业内网可用。

后续接 GBrain 图谱页、导入旧版来源的非秘密元数据、用户确认后新增文档、毕昇索引状态和 GBrain 并发重名策略。企业内网连接如需支持，要先核对经宿主明确批准的精确目标与本机路由，不能更改默认公网策略。应用内连接移除后会丢弃旧请求结果，已发出的网络字节无法追回。宿主即时取消、绕开本插件配置页面的外部变更与桌面 WebView 的锁调度需单独实测。

## 2026-12-10 旧版能力迁移候选 0.2.0

- 桌面「知识库」恢复命名、切换、测试、停用、恢复和移除来源。保留已发布 0.1.0 的两个固定保险库键，再增加两个可选服务类型的来源，适配当前宿主四个凭据绑定的上限。旧主程序中独立存放的知识源需要重新授权连接。已保存的 0.1.0 插件实例及两套凭据键继续使用。
- 目录、搜索命中、文档正文分块和属性位于同一个页面。可以复制带来源和代次的引用，通过桌面 Agent/BOT 读取检索结果。GBrain 图谱可点选和展开展示关系。旧会话输入框的 `@` 选择器、毕昇原件预览和旧图谱的完整交互仍待实现。
- 桌面宿主确认后可往当前目录添加文档。毕昇沿用旧 REST 上传和解析入口，显示索引状态。GBrain 文档采用唯一 ID，避免并发重名覆盖，并复用旧版纯文本解析兼容层。已用 Office、RTF、含文字层 PDF 和普通文本验证解析。扫描件 OCR 未接入。
- 私有连接必须由使用者在宿主确认精确协议、域名和端口。本机只连接同源且解析结果全部是允许地址的回环或企业内网；禁止重定向、链路本地、云元数据和公私混合解析。默认公网 HTTPS 策略继续适用。
- 已核对 [毕昇 v3.1.0](https://github.com/dataelement/bisheng/releases/tag/v3.1.0) 与 [GBrain v0.60.826.0](https://github.com/garrytan/gbrain/releases/tag/v0.60.826.0) 的正式发布。保留旧版 REST 和 MCP 客户端合同，企业实例的权限、索引和会话检索仍需用独立测试实例验收。

插件首次打包先运行 `npm ci --prefix plugins/olume-knowledge`，按插件锁文件安装文档解析依赖。16 项定向测试及严格 TypeScript 检查通过。Chromium 使用合成服务打开插件页面并验证切换来源、目录、详情、图谱、确认上传和检索。真实 GhostManager 在临时目录从 0.1.0 升级，核对插件实例和凭据绑定，并启动已安装的工作进程。BISHENG 合成服务经回环收到了超过 128 KiB 的实际 multipart 请求，在未批准目标和批准目标分别验证拒绝和连通。候选仍待桌面实机、真实外部知识库和插件市场验收。

## 2026-12-10 旧版来源导入与原件预览 0.2.1

- 「管理知识源 → 导入旧版知识来源」接受用户选取的旧版 `knowledge-sources.json`。导入名称、服务类型、地址、毕昇用户名及启停状态，保存为待授权草稿。当前连接和草稿保留，重复、非法和超出四个槽位的项目跳过。用户重新填写凭据后才完成配置，旧凭据字段不会读取到新配置。
- 毕昇「打开原件」在用户点击时向 `file_share` 接口读取预览地址或原件地址。Worker 先复核库和文件对应，签名地址只返回当前页面。HTTPS 交由现有桌面外链确认及系统浏览器。经批准的同源 HTTP 内网地址复制到剪贴板。会话工具仍只返回文档节选和引用。 [毕昇 v3.1.0 原件接口](https://github.com/dataelement/bisheng/blob/v3.1.0/src/backend/bisheng/knowledge/api/endpoints/knowledge.py#L701-L708)
- 18 项定向测试及严格 TypeScript 检查通过。Chromium 合成验收覆盖选择旧文件、保留停用草稿、凭据为空和打开原件目标。桌面宿主真实确认、真实毕昇权限、原生 `@` 引用、旧图谱完整交互及跨设备 BOT 实机待验。
