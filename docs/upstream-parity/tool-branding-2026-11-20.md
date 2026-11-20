# OLUME 工具身份与执行记录品牌修复

核验日期：2026-11-20。正式分支 `codex/olume-foundation`，修复基点 `6b6b7a1bf3`；根版本 0.0.68，Desktop 0.0.51，maker-core 0.0.8，maker-shared 0.0.11，mcps 0.0.3。monorepo mobile JS 源码 1.0.2 不等于独立 H5 发布。

## 原因与结论范围

用户截图中的 `cindy_scheduler` 与 `cindy ask user question` 是此前验收的实际漏项。旧版术语脚本主要覆盖 locale 和更早的工具别名，不能证明工具注册、MCP 描述、执行摘要、提示词、授权以及产出元数据全部通过。此前总括性结论的证据不足，本次不再沿用。

本批从运行时注册和调用链修复。第一阶段工具链之后再次扩大扫描，另外发现并修正主进程 127 个文案文件的 366 条人类/模型文案，以及相关兼容与更新代码（主进程共 132 文件），以及共享、Renderer、IM、SSH 和其他运行时包的产品文案。扫描也覆盖大模板与复数 Cindys，不能把仅首批工具链通过当作全面验收。新问答工具以 OLUME 注册；旧线程继续接受历史身份；第一方工具卡片、悬停、旧消息、授权提示共用精确映射。第三方身份、用户输入、授权载荷和执行结果匹配不改写。没有批量修改历史数据库。

## 上游身份与差异

沿用此前源码核验基线 `makecindy/cindy v0.1.137` / `2bd4acad80376fd06e33b0b6fd12efe7733042bb`，Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。2026-11-20 查询 GitHub 官方 release，当前正式版为 `v0.1.141` / `4584f410b7fad38514842d90a45b6112c6e67d61`。**本批没有合并完整 v141**，其增量仍须独立建立行为映射。 [v137 固定源码](https://github.com/makecindy/cindy/tree/2bd4acad80376fd06e33b0b6fd12efe7733042bb) · [v141 正式版](https://github.com/makecindy/cindy/releases/tag/v0.1.141)

本批状态为 `intentional-divergence`：产品品牌适配，沿用原有工具执行、授权和历史恢复机制。上游同路径对应下表文件；不声称重新实现其调度器或 Agent。

| 行为链路 | OLUME 实现与既有回归 | 状态/证据 |
| --- | --- | --- |
| Codex 动态问答注册、code-mode 示例、调用处理与旧线程恢复 | `packages/maker-core/src/agents/codex/index.ts`、`index.test.ts` | 新注册 `olume__ask_user_question`；六种新旧命名空间/扁平调用均实际进入问题解析器并返回答案；后代调用的原拒绝规则保留 |
| MCP、Pi、动态工具的实时摘要与持久记录 | `packages/maker-shared/src/toolUseDescriptor.ts`、`messagePresentation.ts` 及对应既有测试 | 精确第一方映射；真实 toolName/server/tool 保留；未知第三方、歧义双下划线、模型自填说明不冒认或重写 |
| 授权标题、会话允许按钮、卡片和悬停 | shared `interaction.ts`；desktop `PermissionPrompt.tsx`、`permissionSuggestionScope.ts`、`ToolCallCard.tsx`、`actionPresentation.ts` | 行为回归检查显示文本与原始权限请求分别保持正确，不用替换后的名字执行授权 |
| BOT 系统说明、私信来源、Pi/Claude/Codex 错误及审批拒绝 | desktop `maker-ipc/botSystemPrompt.ts`、`botDirectMessageService.ts`；core `agents/*` 与 `contacts/system-prompt-disabled.md` | 仅改产品用语，保持来源、权限及拒绝分类；用户文本测试夹具不作全局替换 |
| 定时工具与辅助服务描述、浏览器、SSH、文档和能力说明 | `packages/lizi-mcps/src/cindy_schedulerMcpServer.ts`、`xdt-helper/*`、browser/computer/ssh 等 | 描述使用共享 BRAND_NAME；能力说明按当前部署与授权返回，不承诺未验证功能 |
| 实际生成 Office 文件的作者字段 | `cindy-docs/make_pptx.ts`、`make_xlsx.ts`、`read_sheet.ts` 与 `cindyDocsMcpServer.test.ts` | 重开 XLSX 校验 creator；解包 PPTX 校验 core.xml；独立表格 worker 错误提示使用 OLUME |
| monorepo mobile 审批页显示 | `apps/mobile/src/session/InteractionPanel.tsx` | 同一显示函数。类型检查发现旧 `localApp` 来源 ID 缺项，补齐五语和既有行为回归；不修改原生身份/依赖/配置 |

## 扩大扫描后的实际修正

- 主进程：媒体、登录及代理、任务/定时、远程设备、IM 八类通知、授权、启动故障和 CLI 提示改用 OLUME；不更改对应错误码或访问权限。
- 共享与 Renderer：BOT 引用标记、完整富答复说明、移动首页和主题显示名统一，八处英文复数 Cindys 按含义改 BOTs；主题 ID、Token 值和用户覆盖保留。
- 插件当前指令使用 OLUME 总机用语，旧版完整指令模板仍能拆分，旧子代理启动回执仍能识别；不对用户正文做泛化替换。
- Linux 更新实际缺陷：`updateScriptLinux.ts` 原本启动 `/current/Cindy`，与 Forge / 安装器的 `OLUMENext`、`OLUMENextCN` 不符；现按已有区域身份函数重启。macOS 上生成脚本行为测试覆盖两区，Linux 本机执行未验。
- 版本切换的文件入口原仅接受 `.cindy` / `.cshare`，现复用共享格式表接受 `.olume` / `.olumeshare` 和三种旧格式，仍要求绝对路径，不透传调试参数。7 项行为测试通过。
- Make 保持现有关闭状态。代码中的新生成版本标签、提交主题、Git 作者与虚拟邮箱使用 OLUME，已有历史解析同时接受两代产品值；旧提交和用户作者不重写。合成 Git 测试验证回放和幂等性。
- 其他 8 包：插件注册说明、两条远程 CLI 帮助、飞书错误与截断消息、SSH 诊断、分享匿名占位、自有 User-Agent 等同步修正。分享隐私过滤同时覆盖两代官方通道标签。
- 纠正法务索引中已更名 Skill 的两个许可证链接，实际许可证与版权不改。

## 复验

使用 Node 22 与锁定 pnpm，所有命令从新仓执行。原始日志位于忽略目录 `.codex-audit/tool-brand-20261120/`，无凭据或真实用户数据。

- `pnpm --filter desktop typecheck`、`pnpm --filter @cindy/maker-core exec tsc --noEmit`、`pnpm --filter @cindy/maker-shared exec tsc --noEmit`、`pnpm --filter @cindy/mcps build`（tsc）、`pnpm --filter mobile typecheck` 均通过。
- shared：`vitest run src/__tests__/toolUseDescriptor.test.ts src/__tests__/messagePresentation.test.ts src/__tests__/interaction.test.ts`，3 文件 **130 项通过**。
- core：`vitest run src/agents/codex/index.test.ts src/agents/shared/auto-review-decision.test.ts src/agents/codex/retry-escalation.test.ts src/agents/codex/sandbox-init-failure.test.ts src/agents/codex/history-recovery.test.ts src/agents/pi/__tests__/managed-command.test.ts src/agents/pi/__tests__/cindyBridgeSource.test.ts src/agents/pi/__tests__/pi-auto-review-dispatch.test.ts src/contacts/__tests__/system-prompt.test.ts`。八个文件 416 项通过；修正文案断言后单独复跑 Codex 完整文件 1031 项通过，合计 **1447 通过、12 项既有跳过**，不重复累计复跑项。
- desktop：BOT 系统提示、私信、创建项目、代理检索、权限组件及 i18n、旧版导入、Pi 身份环境共 8 文件 **196 项通过**。另有显示消费端既有回归（权限建议与卡片等），只作补充，不重复累加。
- mobile JS：`vitest run src/__tests__/messageSourceLabels.test.ts src/__tests__/i18nCatalogParity.test.ts`，2 文件 **36 项通过**。
- MCPS：18 文件 508 项通过，包含工具实际注册、调度/SSH/浏览器/电脑工具及 Office 路径。加入 Office 元数据断言后，113 项文档用例重跑通过；整合者另复跑文档/能力/Helper 3 文件 156 项通过，不重复累加。
- 扩展共享：mobileHome、agentInputProjection、agentTask、richAnswer 4 文件 134 项通过；Renderer 插件指令与主题 4 文件 112 项通过。原 agentInputProjection 正常路径测试错误地用已被现有构建身份拒绝的 `cindy://`，现改用实际 `olume-next://`，补两例旧/第三方协议拒绝，不扩大生产允许列表。
- 扩展 Core：Maker、远程能力、子代理与翻译 4 文件 301 项通过；Claude Auto Review 45 项通过。Review 元数据与旧 BOT 指纹 2 文件 8 项通过；Review 旧/新错误均映射同一稳定失败码。
- 其他运行时 8 包：`pnpm --filter cindy-tools --filter @cindy/maker-remote-ssh --filter @cindy/device-link --filter @cindy/im --filter @cindy/maker-cc-manager --filter @cindy/maker-pi-manager --filter @cindy/responses-chat-bridge --filter @cindy/wechat-ilink -r --workspace-concurrency=3 run build` 通过。14 文件 391 项通过，范围为插件 MCP 注册、分享/邀请/中继、SSH 认证与配置、飞书文本投递、微信协议、自有 bridge 请求及 Pi CLI。
- 主进程扩展回归：首轮 30 文件遇旧提示断言失败，修正后对应 6 文件 298 项通过；Pi 诊断 199 项通过。Make 扩展回归初轮 macOS `/var` 与 `/private/var` 测试临时目录不同导致 realpath 安全拒绝，使用实际 `TMPDIR` 后复跑失败文件，不改生产安全守卫；83 文件中无失败的 73 文件 1642 项沿用，环境复跑 10 文件仅一条旧签名期待，最终 Git 4 文件 54 项关闭该失败。以上集合存在重叠，不加成总通过数。原始完整命令与日志为 `/tmp/olume-main-brand-{tests,retry-tests,make-tests,make-retry-tests,git-final-tests,pi-diagnostic-tests}.log`，现场命令记录在忽略的 `main-audit-summary.json`。
- `pnpm ui:check --page client-brand --case stored-tools --theme all --engine chromium`：真实 AgentActionRow 经生产持久化投影验证 3 类旧工具记录，双主题 2/2 通过并目检。截图在 `artifacts/ui-check/client-brand-9e43cF/overview.png`，原始 toolName 逐字不变。
- 首次 `ui:check --changed=HEAD --theme all` 共 274 个组件组合，266 通过，8 个订阅用例因为测试壳无 viewportSize 而失败；改用真实 `window.innerWidth` 保持同一边界断言，单独重跑 8/8 通过。首次预览默认用了 Electron 壳，见下方真实边界；不能将其写成 Chromium 或完整应用验收。

修复前的动态问答注册断言失败，修复后通过。Pi 桥接原测试在修复基点即因提取到更早的一行事件处理器而有两项 VM 语法失败，已将两处提取定位为实际异步权限处理器，完整文件 52 项通过、1 项原跳过；没有删除或弱化权限断言。

原生指纹按同一 `ci-fingerprint.mjs compute` 对比 mobile 原 package.json 与本批 package.json：iOS `cbd7dab63397fd688c06ad3d849cc79b0ffe853b`、Android `17976d2e9e3cb9e542821cb7c4101bf9a8fa83ba` 前后相同。仅改 JS、显示映射及版本，无原生冷更。

最终整合结果：Desktop 全量 typecheck 在发现并补回默认 BOT 创建路径缺少的 `BRAND_NAME` 导入后通过；core/shared/mcps 与 mobile 再次统一类型通过，其余八包构建类型通过。手机最终原生指纹仍与上述 base 完全相同。品牌术语门禁、测试质量门禁（363 文件在原基线内）、开发文档合同 11 项以及 `git diff --check` 均通过。测试门禁本地以实际 `origin/codex/olume-foundation` 为可信基点（`GITHUB_BASE_REF=codex/olume-foundation`），不修改原有测试债务基线。

附加包版本：cindy-tools 0.0.2、device-link 0.0.5、im 0.0.3，其余五个受影响运行时包从 0.0.0 递增至 0.0.1。无新依赖、无锁文件安装变更。最终合入后再次统一检查全部受影响类型，并核对手机原生指纹仍与本节基点一致。

## 保留项、未验收与下一步

1. MCP/Pi 真实 ID、包作用域、HTTP/中继鉴权头、媒体/脚本/fence 协议、Git trailer、持久路径/Keychain 旧值、插件签名发行者和历史精确解析仍含旧名字；各自参与已存权限、签名或兼容，不能当纯文案重命名。语音目录的 Cindy 是第三方音色人名；BOT 模板中的旧文本是精确识别指纹，新默认值已使用 OLUME。开源版权、NOTICE 和上游源码注释保留。不能声称所有源码搜索命中都已消失。

   `@askmycindy` 是真实外部句柄，未虚构 OLUME 句柄。`config/endpoint.json`、`endpoint.global.json` 的 `xHookWsUrl` 为空，UI 按端点空值隐藏 X 卡（`HookConnectionsSection.test.tsx` 有对应断言），Main 动态取同一端点。这里只核对仓库配置和门禁，未核验运行时 manifest 覆盖或线上 X 部署。要提供自有 X 能力仍须承接实际服务并配置自己的句柄，不能把本次品牌修复当作该云功能已完成。Make 的 `/cindy-make`、`cindy-personal` 等是关闭功能的真实指令/分支身份，不虚构替换。
2. 历史用户消息和模型曾写出的自由文本不回写。已保存的结构化工具记录走统一显示层，原始诊断参数保持真实值。
3. 独立 `OLume-mobile` H5 与本仓 mobile 是不同源码和发布线，本次没有向 `m.olume.cn` 发布此改动；需在其固定基线核对、移植并验证实际审批入口后单独发布。
4. 当前安装包仍是已公证 Desktop 0.0.50。本批 0.0.51 是源码候选，尚未构建、签名、公证或安装启动验收；没有用单元测试代替实际包验收。
5. 本轮没有启动完整 Desktop、访问真实旧数据或改变云服务/两个旧 New API 站点。组件预览首次未显式指定 engine，运行器选择了隔离 Electron 壳（42.11.12），不符合此仓要求，运行已结束。此事实保留，后续预览显式使用 Chromium，不把壳预览算作完整应用或安装包验收。Windows/Linux 原生界面和新包均未实测。
6. 下一步按固定提交制作候选后复核工具卡片、问题、审批、取消与旧线程恢复，再进入发行；v141 增量另按上游门禁推进。本批结果不能扩大成全产品、全云服务验收。
