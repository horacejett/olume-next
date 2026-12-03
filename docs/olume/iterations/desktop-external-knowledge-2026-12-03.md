# 桌面外部知识库 0.1.0 候选

基线 `de9e89bcb2`。在项目的 `plugins/olume-knowledge` 提供独立桌面插件源码、包构建和合成验收。沿用旧 OLume `ac41af3ca` 中两套读取适配器及响应类型，对照 [毕昇 v3.0.2](https://github.com/dataelement/bisheng/releases/tag/v3.0.2) 的 REST v1 和 [GBrain v0.60.794.0](https://github.com/garrytan/gbrain/releases/tag/v0.60.794.0) 的 Streamable HTTP MCP。两项目的服务端代码均未打包。插件使用旧适配器的目录投影、搜索、分块和 MCP 握手，沿用工作区已锁定的 MCP SDK 与公网 DNS 钉选策略。打包附带对应许可和第三方声明。

## 桌面入口

- 候选包安装后在插件页打开「知识库」，可在同一页面保存毕昇地址、用户名和密码，或保存 GBrain 地址及访问令牌。支持每种服务一个连接，限经本机访问的公网 HTTPS 地址与默认端口。保存后独立验证访问权限，也可重新检查并移除连接。持久化复用宿主按账号和插件隔离的凭据保险库。
- 可在桌面浏览目录、按关键词搜索以及读取带来源的文档节选。节选最多 12,000 字符，并标示是否截断。桌面 Agent 和由已授权桌面主机执行的 BOT 任务通过既有工具入口使用 `search_knowledge`、`read_knowledge`，其业务参数仅有已配置的服务标识、搜索词和文档 ID。工具合同明确将正文标记为外部参考资料。
- H5 无新增入口，原生移动端无改动。插件详情设置区域只有前往桌面知识库的提示。凭据只由桌面知识库表单录入，由宿主按固定方法传给受信 Worker，业务请求与工具返回不携带凭据。受控网络请求禁止重定向，绑定预先保存的服务源并钉选公网 DNS 结果，调用设有字节和时间上限。

## 验证和发布边界

在专项 worktree 的 Node 22、pnpm 10 环境执行下列命令。包构建不触发安装、市场提审或上线。

```sh
node --import tsx --test plugins/olume-knowledge/tests/*.test.ts
pnpm exec tsc --noEmit --strict --skipLibCheck --target ES2023 --module preserve --moduleResolution bundler --esModuleInterop plugins/olume-knowledge/node/worker.ts plugins/olume-knowledge/tests/*.test.ts
pnpm --filter desktop typecheck
mkdir -p .codex-audit
node plugins/olume-knowledge/build.mjs .codex-audit/olume-knowledge-0.1.0.olume
unzip -t .codex-audit/olume-knowledge-0.1.0.olume
```

6 项合成测试、Worker 严格类型检查和桌面 typecheck 通过。测试覆盖两套连接到引用的成功链、无配置与未知方法拒绝、桌面清单、宿主工具行为和删除连接后的结果丢弃。候选归档通过 ZIP 完整性校验，解出的工作进程离开仓库后可用 JSON-RPC 启动，并拒绝非公网测试端点。实际安装、升级、真实企业权限及从已授权远程任务调用，仍需使用独立测试账号和两个真实测试实例验证。读写权限取决于外部服务账号。公网线路首次验证不等于企业内网可用。

后续接 GBrain 图谱页、导入旧版来源的非秘密元数据、用户确认后新增文档、毕昇索引状态和 GBrain 并发重名策略。企业内网连接如需支持，要先核对经宿主明确批准的精确目标与本机路由，不能更改默认公网策略。连接移除后新请求失效，应用在交付前复核保险库状态；已发出的网络字节无法追回。宿主即时取消及对配置代次的强校验仍需单独核对。
