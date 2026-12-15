# OLUME 官方插件候选验收与主线交接

插件分支 `codex/legacy-plugin-workflows`，起点 `937ee84d636c27c805ce2a57cebcbbf27db2fa20`。本批只交付连接器和外部知识库的业务修复与证据。会议仍为 `0.2.0-candidate.5`，未重打。宿主、市场及生产环境没有变更。新版本尚未上架。

## 与老版界面的区别

[旧 OLume 0.13.274](../../../plugins/olume-connectors/LEGACY-PARITY.md) 的 `ac41af3ca6d6631bcc9843f85f64b451c5ee6ded` 由 `ConnectorsView.tsx` 打开 `NativeConnectors.tsx` 管理数据源，另有 `EmbeddedConsole.tsx`。截图中的旧宿主兼容包 0.1.2 由 [package-compat.mjs](../../../plugins/olume-connectors/scripts/package-compat.mjs) 在固定的 0.1.1 上增加唤醒、重试和中文显示。包内 `view.js` 逐条列出 Hacker News 和 Abstract 的操作。重复刷新无法增加平台。[原发行证据](../../olume/iterations/legacy-plugin-workflows-2026-12-10.md#连接器-012-独立发行复核)

0.2.7 在兼容环境恢复平台目录、分类搜索、授权与多账号管理、试运行和历史记录。简版保留为单独入口。原 Web 控制台、网关令牌管理及浏览器登录、验证码工作台仍有差异。1,735 是内置目录的平台数，不代表已完成对应的线上授权。插件详情旁遗留会议面板由桌面的详情与侧栏状态管理，见[上轮定位与兼容合同](../2026-12-15-v180/plugin.md)，本批未改宿主。

## 上游与采用范围

2026-12-15 按总控锁定的 [Cindy 正式 v0.1.184](https://github.com/makecindy/cindy/releases/tag/v0.1.184) 核对 [5703027da876b87484cb7f8fc37086b9fae8e332](https://github.com/makecindy/cindy/tree/5703027da876b87484cb7f8fc37086b9fae8e332)。与 v0.1.180 `21acff9a35e687a93d02b7a228807e8199fbf7a2` 间有 417 个提交，按 Git 不折叠重命名共 2,951 条路径。两版均为 Apache-2.0，[LICENSE](https://github.com/makecindy/cindy/blob/v0.1.184/LICENSE) 对象 `d645695673349e3947e8e5ae42332d0ac3164cd7` 与 [NOTICE](https://github.com/makecindy/cindy/blob/v0.1.184/NOTICE) 对象 `8a0a725caa23a95d89f25fdd6475d847c12501f3` 未变。预发行 v0.1.182-beta `dbee1ec3cac7ba667706140623e4f1f52cebef16`、当时 main `10ab86df235079a96d959f646bdebb33a58706ed` 未作基线。v0.1.184-beta 与本次正式 tag 指向同一提交。

上游没有 OLUME 的独立业务包。本批核对了相关路径。输入框入口排序（#19988）、搜索和取消（#18515）、子进程工作目录（#19336）、Forge 预检（#19301）和项目知识维护（#19188、#19586）变化均未提供本批两项修复。未改变桌面整体对齐结论。

| 行为 | 固定来源与原测试 | OLUME 实现及验证 | 状态 |
| --- | --- | --- | --- |
| 平台目录与执行 | [OpenConnector v1.11.0](https://github.com/oomol-lab/open-connector/tree/3d673b103d5c14b4ade6b8fc4802fcbdafe62091) 的运行时、catalog、cast 与 json-schema 原测试 | [来源、修改版 Apache 许可和 NOTICE](../../../plugins/olume-connectors/vendor/open-connector/) 原样保留，42 项原测试包含在本轮插件套件内 | direct-port |
| 任务来源同步 | Cindy [ghostKvStore.ts](https://github.com/makecindy/cindy/blob/v0.1.184/apps/desktop/src/main/cindy-brain/ghostKvStore.ts) 与 [ghostKvEndpoint.ts](https://github.com/makecindy/cindy/blob/v0.1.184/apps/desktop/src/main/cindy-brain/runtime/ghostKvEndpoint.ts) 两版未变，原测试分别为 15 和 18 项 | [主视图](../../../plugins/olume-connectors/main-view.html) → [platform-ui.js](../../../plugins/olume-connectors/platform-ui.js) → 既有 /kv → [宿主任务来源](../../../apps/desktop/src/main/cindy-brain/connectorTaskSources.ts)。[页面回归](../../../plugins/olume-connectors/tests/catalog-startup.test.ts) | adapted-port |
| 新旧授权共存 | 原 OpenConnector 连接状态和指定连接执行。简版密钥与宿主任务选择为 OLUME 专有 | [main.js](../../../plugins/olume-connectors/main.js) → [worker.ts](../../../plugins/olume-connectors/src/worker.ts) → [platform.ts](../../../plugins/olume-connectors/src/platform.ts)。[工具与取消](../../../plugins/olume-connectors/tests/connector.test.ts)、[安装和升级](../../../plugins/olume-connectors/tests/install.test.ts) | intentional-divergence |
| 知识库网络依赖 | 两版及专项树的 [undici-runtime.ts](../../../packages/browser-control-runtime/src/_generated/leaf/src/infra/net/undici-runtime.ts) 同为 `3264cc42ba6612ae7f49bdce676989c5def8efff` | [build.mjs](../../../plugins/olume-knowledge/build.mjs) → [worker.ts](../../../plugins/olume-knowledge/node/worker.ts) → 既有宿主按来源提供授权。[打包与实包上传](../../../plugins/olume-knowledge/tests/package.test.ts) | adapted-port |
| 宿主选源及正式发布 | OLUME 自有合同 | [宿主读取逻辑](../../../apps/desktop/src/shared/connectorTaskSources.ts) 仍只取前 256 条。宿主修复、能力分流及签名版联验待主线整合 | blocked |

## 复现和修复

- 连接器原先在任务列表写入前截取前 100 个账号。新实现只传 ID、展示名称、平台及状态，过滤虚拟和未授权连接。对整份 KV 按 UTF-8 计算，保留原配置与简版密钥保存和断开所需空间，一次覆盖写入。超出 64 KiB 时，先保留已同步的可用账号，再排新可用账号和过期账号。页面显示本次未同步数，缩减后刷新自动恢复。完整平台账号不删除。
- 原先隐式使用 Abstract 时，列表遗漏或过期可能选到简版密钥。已启用完整工作台且简版密钥就绪时，改用已有的 `connector-platform/connections` 查询当前授权。只在确认没有完整授权时使用简版。读取失败、只有过期授权或任务取消时拒绝调用。显式选择只交给指定连接，失败不换身份。凭据代次校验、宿主权限和绑定方法保持原样。
- 旧知识库脚本用工作区路径直接比较 esbuild 的真实路径，符号链接环境下安装能成功，探测返回 `connectionFailed`。改用真实路径并匹配两类路径分隔符，保留原有三处按需加载的内联策略。运行时漏打时在写包前中文报错，既有制品字节不动。正常及符号链接两种布局实测探测、分片导入和回环响应通过。仅递增知识库发行清单，沿用私有构建包版本。

## 制品和升级

本地保留历史制品和新候选。Git 只提交源码与证据，制品位于工作树忽略目录。以下摘要针对本轮实际使用的包。

| 插件 | 字节 | SHA-256 |
| --- | ---: | --- |
| 连接器 0.2.6 | 15135270 | `8976fca916547b2f56896c834478d26c13199253afe347c649715017a7238817` |
| 连接器 0.2.7 | 15136022 | `61bc7acf71f0e245d9b188807c9b7d2edb47c32aa4ca9cccc61af1730307e8e0` |
| 知识库 0.2.8 | 1619484 | `69db0ea13abbc7da4eff28375aa30f7677909b76b489cf0c23c925c264194eba` |
| 知识库 0.2.9 | 1619515 | `8d61a7f1aec723cc6589fdce5c41795d5ff7cce0ed654bee63708ef22b7983c4` |

使用专项树的 GhostManager、临时目录和合成配置。连接器 0.2.6 → 0.2.7、知识库 0.2.8 → 0.2.9 均模拟提交中断，核查恢复旧实例、批准与启用状态后重试。连接器保留任务列表及简版配置，知识库恢复旧 Worker 字节。另用原 0.1.2 发行摘要 `432f266440d4e34103749e81d55ff6d049677e9db46e4bdcc9ff2f0d5f6b12fa` 做本地同源升级演练。0.2.7 新增工作台所需的绑定，原 Abstract 键、方法、URL 保留，显示标签变为中文。用隔离重建的知识库 0.1.0 升级，两项包测试通过。未替用户在正式客户端批准新增权限。

## 验收与复现

在插件工作树的 macOS 隔离目录执行。连接器用 Node 24.23.0，其他项目用 Node 22.23.4。命令中的历史包仅作升级输入。临时脚本、日志和截图在 `.codex-audit/plugin-v184/`。

```sh
audit="$PWD/.codex-audit/plugin-v184"
export HOME="$audit/home" TMPDIR="$audit/tmp"
(
  cd plugins/olume-connectors
  node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
  OLUME_CONNECTOR_UPGRADE_PACKAGE="$audit/input/olume-connectors-0.2.6.olume" node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts
)
node node_modules/typescript/bin/tsc --noEmit --strict --allowJs --skipLibCheck --target ESNext --module preserve --moduleResolution bundler --esModuleInterop --types vite/client,node plugins/olume-knowledge/node/worker.ts plugins/olume-knowledge/tests/*.test.ts
OLUME_KNOWLEDGE_UPGRADE_PACKAGE="$audit/input/olume-knowledge-0.2.8.olume" node --import tsx --test plugins/olume-knowledge/tests/*.test.ts
node plugins/olume-knowledge/build.mjs "$audit/knowledge/rebuild.olume"
(
  cd apps/desktop
  node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=2 src/main/cindy-brain/__tests__/ghostKvStore.test.ts src/main/cindy-brain/runtime/__tests__/ghostKvEndpoint.test.ts
  node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=2 src/renderer/__tests__/tapdbConsentGate.test.ts src/renderer/__tests__/tapdbRegionProject.test.ts src/main/__tests__/analyticsSettingsService.test.ts
)
git diff --check
```

- 连接器 89 项通过。仅跳过独立的 0.1.1 → 0.1.2 历史包用例。知识库 41 项通过。两项插件类型检查通过。额外严格检查三个连接器测试文件时，原工作区缺少 jsdom 类型声明。隔离目录用 SHA-512 校验过的 `@types/jsdom` 28.0.3 和 30.0.0 分别映射后均通过，未变更项目依赖。
- 专项分支原 KV 回归 32 项通过，桌面统计与同意开关 58 项通过。上游固定提交的 170 个原始源码文件逐一核对 Git 对象，在 `upstream/kv-original` 使用 Vitest 3.2.7 执行 `run --config vitest.config.mjs`，33 项通过。验证恰好 64 KiB、超出 1 字节、HTTP 413 和无长度请求的流取消。
- Chromium 148 读取实际包内页面、Worker、运行时及目录文件。冷启动首屏 75 张卡片，搜索 GitHub 可展开 OAuth 表单。模拟旧运行时后可用中文提示进入简版。用回环服务完成 101 个合成 Abstract 账号的创建与验证。实际页面同步 101 个独立 ID，取第 101 行执行一次，回环收到的身份与该行匹配。知识库在英文浏览器和中文宿主上下文下验证中文标题、失败重试和设置页。
- 另用模拟目录、包内页面、真实 KV 和选源代码，分别在 1016 × 800 与 360 × 740、明暗两种主题、减少动态效果下检查键盘刷新。300 个账号写入成功，宿主读取 256 个，第 101 个可选择，过期后拒绝并能恢复。第 257 个在当前宿主仍无法选择。500 个长中文名称的样例中可写 176 个，提示 324 个未同步。页面未横向溢出。

## 主线交接与剩余风险

P22、K19 可记录两款候选的插件侧修复。请整合者将本批证据串行回写统一交接。原有三组宿主补丁沿主线独立审阅。插件没有提高任何宿主限制。节点进程单次结果仍为 512 KiB，未引入分页，极大目录可能先在传输阶段失败。建议在宿主整合后重复第 257 个账号选择和执行，并按真实能力验证列表、详情和下载的版本分流。

截图所用 0.0.63 的内置 Node 24.19.0 不满足工作台 24.x 的最低 24.22.1。新包还要求已批准实例的隔离目录、密钥及任务来源接线。继续向未具备能力的旧桌面保留原兼容发行。知识库多来源需要对应宿主支持。若联验失败，保留已有版本和授权数据，使用同一来源的已批准制品及配套备份恢复。不要把旧端无法展示的新增来源当成可以清除的数据。

本批未启动签名 Electron、未访问线上市场和真实供应商、未读写真实账户和凭据、未在 Windows 或 Linux 实机验收。正式 OAuth、知识库实服务、签名安装与跨端分流仍待联验。
