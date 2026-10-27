# 0.0.18 桌面源码构建验收

核验日期：2026-10-28。负责人：专项 A。基线为 `6524a8364d5b4a04ed4dbe248fdfc539082a396f`，分支 `codex/bundle-acceptance-018`，工作树 `/Users/horacejett/Documents/OLume-next-worktrees/account-offline`。根版本 0.0.18、Desktop 0.0.12、account-service 0.0.5。

**结果：一次 `pnpm build:bundles` 成功，退出码 0，耗时 43.63 秒；4 个远程 bundle 重新构建并暂存，29 个 Forge 生产 Vite 目标全部完成。** 日志末尾为 `OLUME_BUNDLES_BUILD=passed`，逐目标有 29 条 `✓ built in`。这是源码编译证据，不是应用启动、原生安装包或发布验收。

## 执行范围与命令

执行前阅读 [BUILD-VALIDATION](../BUILD-VALIDATION.md)、根工作约定、项目状态及桌面开发规则，并核对以下实际入口：

| 入口 | 本次执行行为 |
| --- | --- |
| [根脚本](../../../package.json) 的 `build:bundles` | 先调用 Desktop 远程 bundle 脚本，再以 12 GiB Node 堆上限运行源码构建器 |
| [build-remote-bundles.mjs](../../../apps/desktop/scripts/build-remote-bundles.mjs) | 按输入与输出内容摘要判断重建；调用四个包的 `build.mjs`，将文件复制到本工作树 `apps/desktop/resources/` |
| 四个包的 `build.mjs` | 使用 esbuild 编译本地入口；本次四个目标均实际重建，未命中跳过 |
| [build-desktop-bundles.mjs](../../../scripts/build-desktop-bundles.mjs) | 读取 Forge Vite 配置，以 production 模式逐目标调用 `vite.build()` |
| [forge.config.ts](../../../apps/desktop/forge.config.ts) | 仅消费 Vite 目标清单；未调用 Forge prePackage/postPackage、原生重编译、签名、make 或 publish 钩子 |

从本工作树根目录执行：

```sh
PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" pnpm build:bundles
```

宿主 macOS arm64；Node.js 22.22.3、pnpm 10.33.2、Vite 6.4.3、esbuild 0.28.1、Forge Vite 插件 7.11.2。沿用本工作树已有独立 `node_modules`，未安装依赖、调整锁文件或切换 ABI。执行时 tracked 工作树干净，主进程构建注入的源码身份为上述 commit、`dirty: false`。

日志捕获只将命令 stdout/stderr 写到 `.codex-audit/bundle-acceptance-018/build.log`，没有导出环境变量或读取用户凭据。构建前后的根/桌面 package.json、锁文件、两个构建入口及 `better_sqlite3.node` SHA-256 一致；构建后 `git status --short` 为空。

## 实际目标

| 目标组 | 数量 | 实际范围 |
| --- | ---: | --- |
| 远程 bundle | 4 | `maker-cc-manager`、`anthropic-compat-proxy`、`remote-file-service`、`maker-pi-manager` |
| Vite 主进程与独立 worker/process | 20 | 主进程、DB/DB slimming/Library、Silk、speaker gate、联系人编码、OpenClaw cron、恢复归档、进程扫描、图标转换、PDF、文档输出、定制扫描、watcher、WorkLouder、Pi subagent、Node runtime、Forge scaffold、ghost snapshot |
| Vite preload | 7 | 主窗口、桌面捕获、资源用量、远程桌面、侧栏窗口、浏览器评论、ghost |
| Vite renderer | 2 | `desktop_capture`、`main_window` |

29 个 Vite 目标均来自 Forge 现有清单，没有维护第二套构建列表。Linux/Windows 命名的 JS 入口参与编译，不意味着相应平台的原生程序已编译或运行。

四个已暂存远程产物：

| `apps/desktop/resources/` 下的文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `cc-manager/cc-mgr.mjs` | 1,693,208 | `d0f15fb7e28665cbbea048363921496dfa0f721e2aa1266528b0b31fc2b5d9b7` |
| `anthropic-compat-proxy/proxy.mjs` | 135,374 | `69872cabd4d20c3050d65c0330dc35a5e3716b37017cdcd71f4efb8040a4e22f` |
| `remote-file-service/file-service.mjs` | 60,113 | `93ae50f19654e2dd60ca811942e8dc6461227fa43d6772bdefa6a413bbfe8857` |
| `pi-manager/pi-manager.mjs` | 51,074 | `1c424e1bc3f7162b34dcf90bba4f2baf826a33c2a6cd2b9ccd25c7b4d00273c5` |

## 警告

按诊断正文计数，不重复计算 Vite reporter 标题；本次没有为了消除警告修改源码。

| 类别 | 次数 | 位置与影响 |
| --- | ---: | --- |
| `??` 左操作数恒非空 | 1 | `runtimeVersion.ts` 的构建身份常量替换后成为对象字面量；编译成功，保留该警告 |
| `eval` 提示 | 6 | `image-resizer.ts`、`mediaFetch.ts`、`outboundImageCompress.ts`、`inlineImageCompressor.ts`、`thumbnail.ts`，以及依赖 `gray-matter/lib/engines.js`；提示潜在压缩/安全影响，本轮未进行运行时风险评估 |
| 动态与静态导入同一模块 | 33 | 主进程目标 29 次、主 renderer 4 次；动态导入不会使这些模块移入独立 chunk |
| 压缩后 chunk 超过 500 kB | 2 | PDF utility process 与主 renderer；本轮未验证加载性能或调整拆包策略 |

本次未重建旧基线作差分，因此不将这些诊断标为“全部既有”或“没有新增警告”。另在切分支时 Git LFS post-checkout hook 提示 PATH 中缺少 `git-lfs`；分支切换及本次源码构建成功，未安装工具或拉取 LFS 对象。

## 证据与交接边界

临时证据位于本工作树 `.codex-audit/bundle-acceptance-018/`：`build.log` 保留完整输出，`metadata.json` 记录基线、工具版本、退出码、耗时和前后摘要，`summary.json` 记录完整目标列表、警告位置和远程产物摘要。日志 SHA-256：`f21fa404f1deb14f7aab5afd9c055f70a56249fa0a5d1d347b51ecaf0055492a`。关键结论与命令已在本报告留存，临时日志和产物不提交。

文档收尾执行 `pnpm check:dev-docs`，10/10 通过，日志为同目录 `docs-check.log`；提交前检查 diff 空白与文件范围。

本次未启动 Electron、桌面或远程 daemon，未访问生产服务、模型、真实旧数据或用户配置；未执行安装、打包、签名、部署或发布。未验证 Windows/Linux 运行、原生依赖装载、安装资源完整性、远程 SSH 部署及真实交互。没有重复执行集中 typecheck 或全量测试。

本批只提交此验收文档；源码、依赖、版本及共享状态文件不变。按 code-simplifier 的改动范围原则复核，没有新增产品代码需要简化。下一步由统筹将此结果合入集中验收台账；额外真实应用、安装包与在线联调继续遵守已有授权边界。
