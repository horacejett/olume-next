# 桌面浏览器配方与 OpenCLI 接线

截至 2026-12-27，本批以本地核验的 v0.1.206（ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87）为基准。仅覆盖桌面浏览器配方，独立 Host 的文件代理、权限策略与适配器分发仍需单独核对。

## 来源与范围

- 沿用上游 OpenCLI 2.0.2（[源码](https://github.com/jackwener/opencli/tree/fe5f1d96aff01c32fd84f86b52af922bfe6ca93f)，Apache-2.0）的快照、来源清单、许可证、适配层、目录筛选和原测。与 v0.1.206 逐文件比对，vendor 共 1,444 个文件，仅 README.md、cindy/host.ts 和 cindy/index.ts 做文案、临时路径与品牌适配。按 UPSTREAM.json 校验的 1,430 个来源文件全部一致，保留原文空白。
- 1,223 条来源命令按 selection.json 排除 139 条站点命令和 19 条直接写盘命令。保留 1,065 条命令、25 个别名。合并已有 ID 和内置配方后可检索 1,151 个 ID（918 读、233 写）、170 份站点指南。保留原示例文件，示例不进生产目录。
- 从桌面 mcp-providers 进入 getBrowserMcpDeps、createLiziMcpProviders、浏览器 MCP、runRecipe 和 OpenCliPage。复用专用浏览器的既有 recipeCommand，补齐内置网页后端的会话、标签、配置切换和销毁。经验仅存结构信息，完整结果按任务隔离，上传代理限定当前任务文件，沿用敏感路径、符号链接及文件身份检查。执行继续采用当前会话审批策略，读写标签不会授予权限。
- 将适配器和元数据分包。隔离构建发现 turndown 的 ESM 入口运行时要求额外加载 @mixmark-io/domino，桌面与验证脚本共同改用能打包完整依赖的 CJS 入口，并检查构建输出。保留内部兼容协议名和来源声明，处理直接展示的描述及错误信息。

## 离线验收

- Node 22.22.3、pnpm 10.33.2。独立临时目录下 45 个 workspace 的 frozen-lockfile 离线锁文件验证通过。lizi-mcps 类型检查通过，桌面专项 18 个文件的 TypeScript 与 ESLint 检查通过。
- Vitest 共 496 项通过。lizi-mcps 10 文件 291 项，桌面 8 文件 196 项，浏览器运行时 recipe-sessions 9 项。覆盖配方发现、执行、保存、修复、缓存隔离、上传、审批、后端切换与清理。MCP SDK 内存连接实跑内置网页调用链，WebContents、调试器和站点响应由夹具模拟。
- node scripts/check-opencli-recipes.mjs 完成来源摘要和目录检查。node scripts/check-opencli-bundle.mjs 在隔离构建中加载 1,065 个适配器，两个块共 5,593,831 字节，gzip 后 1,429,999 字节。体积仅指适配器构建，未计整个安装包。
- 两份分发声明按现有生成器的闭包与审计函数核对 OpenCLI 和 17 个生产依赖，各补 11 个条目。当前环境缺 Cargo，未运行跨平台全量许可证生成。未做全新全量依赖安装、完整安装包测试、外部网页或账号实测，未执行真实发布或写操作。后续单独核验独立 Host、最终打包和获授权的真实浏览器操作。
