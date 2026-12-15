# 第二批上游对照与跨项目联验

后续进展见[第三批 v0.1.184 核验记录](../2026-12-15-v184/README.md)。下文保留第二批当时的结果。

2026-12-15 在工作台主线 `1a99c50485` 上继续[第一轮复核](README.md)。重新查询 GitHub 正式发布，仍为 [v0.1.180](https://github.com/makecindy/cindy/releases/tag/v0.1.180)（`21acff9a35e687a93d02b7a228807e8199fbf7a2`）。保留 LICENSE、NOTICE。未将主分支或预发布版当作已验收基线。以下记录按开发提交与验收范围区分，已发的 0.0.64 没有变化。

## 并行分工

维护者授权将成组工作直接转给已有开发会话。以下五个会话均已接收并开始执行。独立仓自己提交，工作台候选交主线复核后串行合入。会话号供交接时定位。

| 会话 | 范围 | 本轮启动时的交接要求 |
|---|---|---|
| 下一代 OLUME 在线服务迁移 `01a17ba4-5673-7f63-a969-69817327597e` | #18026、#18005、#18007、#18071、群任务补扫 | 云侧验证离线删除的权限、版本、重放和重连顺序。桌面负责历史可读、主力迁移、停用镜像和迁回刷新。不得将删除请求等同于清理用户文件 |
| 下一代 OLUME 客户端云能力边界 `01a17d77-379a-7362-85f6-3c38805214a3` | 独立 H5 的 #18951、#15312、#17825、#18537 | 验 product 与 pilot 两条实际生成链。话题要核对能力、所属主会话、发件箱持久化及重连。旧桌面不显示不支持的入口 |
| OLUME 官方插件开发 `01a262e3-87fc-7121-9818-a30bc2ecd647` | 会议、知识库、连接器与宿主，#18936 | 插件线实测安装与兼容性。桌面负责宿主、模型代理、权限和能力声明。旧端继续匹配原有包 |
| 旧版 OLUME 数据迁移方案 `01a17ba4-59a9-7cb2-9266-5c526a5f72a1` | #18440、0130 编号冲突 | 独立副本模拟中断和恢复。逐项比对结构及历史，禁止按编号覆盖旧迁移 |
| 新旧 OLUME 大功能对齐 `01a17ba4-582e-7941-8d88-e22d5f761b55` | #17348 失效待答卡片与重启恢复 | 本机重启、补答、换号、只读、失败重试一起验。保留已有输入队列，独立 Host 与移动配置分开记录 |

## 工作台第一组

| 上游 | 实际改动与证据 | 仍需区分 |
|---|---|---|
| [#17961](https://github.com/makecindy/cindy/pull/17961)、[#18385](https://github.com/makecindy/cindy/pull/18385) | `index.ts → bootstrapElectron → singleInstanceStartupGate`。获锁进程注册启动诊断、协议、退出及唤起流程。等候 ready 与迟到导入均只启动一次。版本切换监听仍在抢锁前。保留独立资料目录和 OLUME 协议 | 隔离验证运行顺序、失败退出、重复启动、URL 与文件唤起。未做 Finder、Windows 或真实安装升级 |
| [#18551](https://github.com/makecindy/cindy/pull/18551) | Claude 会话恢复、分叉修复、桌面锚点、技能用量索引按块读取。原测试复现备份、替换失败和取消处理缺口。新增四个并发回归，覆盖最后一遍扫描后追加、Windows 首次替换失败后追加及备份时追加。复核文件标识和版本，工具 ID 备份核对摘要，取消先删原件再替换 | 当前 SDK 无 `profile-session-store.ts` 使用方。单行大小与索引规模仍影响内存。最后一次状态校验到系统替换之间仍有极短的外部并发窗口 |
| [#18488](https://github.com/makecindy/cindy/pull/18488) 后续飞书发送链 | `streamingText.ts` 串行提交进度和最终卡片，长回复在原话题继续，保留 OLUME 图片与附件处理。验证连续空白、卡片边界、图片与收尾 | SDK 模拟发送，真实租户和弱网仍待验 |
| [#15312](https://github.com/makecindy/cindy/pull/15312) 桌面侧 | 复用 `readRemoteBotProfile` 的 `dmThreadsSupported`、`threadRoot` 和远程名单。`dm-thread:list/ensure` 只允许同账号授权设备访问可见 BOT 的当前主会话。SQLite 落库复核，标题取自本机实际消息，旧话题可重复打开。覆盖撤权、共享任务隔离、切号、背压重放、已清空消息及跨 BOT 访问 | 沿用本地写入与文本上下文。图片根消息携图、独立 Host 写入和手机联机另验 |

### 验证记录

- 桌面 65 个文件 1,431 项，设备互联全包 55 个文件 1,138 项，IM 全包 55 个文件 915 项，Maker Core 8 个文件 197 项。以上为本组的 3,681 项测试，前序和隔离复跑不叠加。覆盖禁用统计、启动、设备目录、弱网重放、BOT SQLite、Claude 和 Codex 回归。
- 扩大桌面检查时 4 个旧断言失败。对照现有 `deviceLinkApiFetch`、两处 `WiredSession`、`BRAND_NAME` 修正精确预期，保留对调用次序、重试令牌和拒绝跨实例控制的断言。旧系统协议、应用身份和 Codex 品牌断言已按 OLUME 修正。
- 用 `node --max-old-space-size=64 --import tsx scripts/claude-jsonl-low-heap-smoke.mjs` 生成 134,429,106 字节、1,030 行会话。V8 报告总堆限额 117,440,512 字节。验证两份原件备份、重复执行、分叉锚点。64 MiB 是老生代预算。该用例不涉及真实会话或云服务。
- Node 22.22.3。`pnpm --filter desktop typecheck`、三个共享包的 `build` 类型检查、`check:brand-terminology`、`check:endpoints` 和 `check:dev-docs`。改动文件 ESLint 前后比较，桌面 28 条存量提示不变，Maker Core 由 4 条降至 0。设备互联借用共享层规则。
- 独立 H5 [fdfa9b2](https://github.com/horacejett/olume-mobile/commit/fdfa9b2e071023a3044e1c9009f8dbb76d442c68) 修复 #18951。专项回报修前 3/27 失败，修后两条生成链各 27/27，另验订阅 17 项、移动仓 43 项、品牌 2 项、类型与导出。未部署。
- 插件专项初查发现 0.0.64 和桌面主线使用 Electron 42.11.12 / Node 24.19.0。连接器候选还要求更高运行时、独立资料目录和选源凭据。会议依赖录音授权和资料库，知识库依赖按来源保管密钥。市场的最低版本字段无法证明具备这些能力，尚未改变分发。

## 工作台第二组

第一组提交为 [b12d46d9e2](https://github.com/horacejett/olume-next/commit/b12d46d9e25dd3670aeac2b373d70b66db9f25f1)。下列改动叠加在该提交上，IM 和设备互联都重新全包验收，前后批次数不能相加。

| 范围 | 实现及验证 | 边界 |
|---|---|---|
| [#17348](https://github.com/makecindy/cindy/commit/9e78ed68a5a013f929329c7677308a4fdd6d26da) 重启待答 | 从本地库筛出待答卡，走正式 preload 到提醒、恢复弹窗、消息流及补答队列。已答、撤回、异步问答和普通中断分流。回执不确定保留用户输入。重启读取和直发回执两处重验账号，后者补测复现了旧回执误消新账号错误的情况 | 桌面受信窗口。未扩大设备白名单。专项另以 Chromium 离线检查中文与英文、窄屏、重试和键盘选择。未验证真实进程崩溃后的整机恢复 |
| [#18179](https://github.com/makecindy/cindy/commit/0defa931aa66d322d1619ba78f2307cb46af815b)、[#18440](https://github.com/makecindy/cindy/pull/18440) 数据库维护 | `localDb/index.ts → dbSlimmingStartup → Worker → dbSlimmingMaintenance`。区分已提交和清理中断，核对回滚库、临时库与 WAL。只有写入方可以恢复。恢复期间禁止取消也保留工作进程就绪超时。主库缺失、标记损坏、尚有备份或替换文件的三项模拟均从允许新建空库改为中止打开并保留现场。五种语言直接移植失败文案，移除无依据的恢复成功提示 | 原补丁对伴随文件、备份卷离线及完成标记有数据覆盖风险，按复现保留本地保护。真实断电、原生目录授权 #17895、Windows 文件锁待验。未改 SQL、journal 或历史身份 |
| [#18669](https://github.com/makecindy/cindy/pull/18669) 飞书与 Lark | 个人与每条 BOT 连接可以分别设置表情回应和工作进度卡。默认沿用原行为。关闭进度卡仍发送最终结果和附件，不禁用显式表情操作。验证设置、旧 preload、切号、话题锚点、进度更新与发送结果 | 复用现有宿主与分账号设置。未连真实飞书或 Lark，不能据此确认现场撤回提示已完全消失 |
| [#17829](https://github.com/makecindy/cindy/commit/c21f6284e18b689f2940f8ec3e09475c9c3762d6) 共享任务 | 复用退避模块、原测试和共享任务可见性逻辑。真实 Hook、模拟 IPC 和时钟下，单个对端持续失联 10 分钟，连接尝试从 121 次降至 4 次，健康对端读取 21 次。主动重试、加入退出和连接恢复仍能刷新 | 未引入上游预热窗口分配、服务端会话来源补充和旧版已读标记清理 |

### 数据恢复与升级

- 专项在隔离库复放两条真实历史。已发 0.0.64 的迁移截至 0129。工作台 0130 是 `sessions.plugin_engine_approval_key`，上游同号由脚本增加 `schedules.agent_device_id`。已用 WAL 和 DELETE 各测两条历史的写入失败、回滚、重试、重开。交叉切换报告历史不匹配。保留本地 0130，调度需要从本地链尾增加迁移并接入任务读写。不能删除 manifest 迫使通过。
- 已对合成库运行 Vite 构建的维护 Worker，验证恢复、可取消复制、不可取消替换及清理，活动消息和插件授权保持。未决维护期间回退必须保全主库、回滚库、工作库、伴随文件和请求与结果两份标记。旧版本遇到替换结束、结果已消费且数据已落盘的历史歧义时，单靠遗留文件无法确定哪份最新。
- 扩展检查曾发现共享任务菜单测试缺少真实 preload 已有的在线状态订阅，已补齐设备目录与事件接口后复验。启动静态契约已移至独立 guard，真实 gate 和 ready 行为仍跑单测。移除飞书 Hook 不再需要的 `resetModules` 存量豁免，未放宽任何测试门槛。

## 接续中的成组工作

1. 云端会话已用 JSON 与 SQLite 验证两阶段停用、旧注册回执、主力切换、群消息编辑及补扫。桌面 #18026 涉及 101 条上游路径。现有删除流程只解绑并保留任务，不能据此保证项目目录和计划绑定都可保留。#18007 也不能只改设备 ID 比较，否则旧机可能再次认领。下一组由大功能会话验证 #18005、#18007、#18071、#18026 的主力归属、迁出只读、迟到回执、迁回刷新、保留项目及重试。未开放新的云删除动作。
2. 数据迁移会话已接续调度归属的向前迁移，分别以 0129 和本地 0130 验收，不能启动真实定时任务。官方插件已同步[937ee84d63](https://github.com/horacejett/olume-next/commit/937ee84d636c27c805ce2a57cebcbbf27db2fa20)，候选为连接器 0.2.6、会议 0.2.0-candidate.5、知识库 0.2.8。18 次离线安装重开通过，仍需新版宿主配套。插件会话分组提取宿主候选，工作台负责审查和接入。市场未变。
3. 以上三个会话的下一批独立产物约定交至工作台本机 `.codex-audit/v180-grouped/` 下的 `bot-ownership`、`schedule-migration` 和 `plugin-host`。收到后检查基线、实际调用与回归，再将结果回写本页。隔离补丁本身不等于主线提交。
4. 移动仓已接续核对 #15312 图片根消息、附件授权及 Expo 全量生成树的类型差异。云仓继续核对任务通知与漏收补扫，验证旧端降级、跨设备重连、重复交付和撤权。两组均以新一轮回传和复验为准，未启用通知能力。
5. 保留第一轮的未验项，包括自动选模、模型用量、独立 Host 生命周期与引擎切换、跨端图片上下文、Orca 和实际发行环境。以现有 OLUME 主线增量接入，未切换登录、旧更新源、在用 IM 或客户数据。

## 跨仓核验

以下三条分支的 GitHub 引用已由总控另行查询，与交付提交一致。所有结果均为开发验收。正式服务、市场、H5 和已签名客户端未切换。

| 分支 | 交付 | 验收结果 |
|---|---|---|
| `codex/olume-cloud` | [4afd6cd385 · 云 0.1.50](https://github.com/horacejett/olume-next/blob/4afd6cd3857cd35b1984c829409ff37d387bdd99/docs/upstream-parity/companion-v180.md) | 专项回报云仓类型检查通过，BOT、Worker 与授权桥 60 个文件 457 项通过，无跳过。对照旧消费者和独立进程，未部署。编辑仅限群内本人正文，不替换引用和附件 |
| 移动仓 `main` | [5466d85 · H5 0.1.33](https://github.com/horacejett/olume-mobile/blob/5466d8595b27289ea91d9d5e149888d5008d82b3/docs/upstream-parity/2026-12-15-v180/mobile.md) | 话题双根标识、发件箱恢复、电脑名称、键盘避让与旧缓存清理。移动仓类型、51 项回归、2 项品牌检查通过。两条生成链各 720、725 项，存在重叠。Chromium 和 WebKit 使用实际网页与同源代理、合成桌面，重试只入队一次。生成树变动文件检查通过，额外 Expo 整树类型检查仍有共享包、模块、测试声明及页面错误。正式 H5 仍为 0.1.31 |
| `codex/legacy-plugin-workflows` | [937ee84d63 · 插件兼容报告](https://github.com/horacejett/olume-next/blob/937ee84d636c27c805ce2a57cebcbbf27db2fa20/docs/upstream-parity/2026-12-15-v180/plugin.md) | 连接器本地候选读出 1,735 个平台。目录数量不代表逐一完成外部授权。另在工作台复现从会议切换详情后旧侧栏残留，两项用例修前失败。按实例和市场来源匹配面板，补同实例、换详情、直接打开与卸载重装用例。导航和详情在主仓 127 项通过，原有 React act 警告待处理 |

### 合并后复验

- 按最终版本去重，工作台仓共 5,343 项。桌面 116 个测试文件在同次执行中 3,039 项通过，设备互联全包 1,173 项、IM 全包 934 项、Maker Core 定向 197 项通过。第一组数字已被覆盖。云、移动、插件专项和工具测试均另列。
- `pnpm --filter desktop typecheck` 与 Maker Core、设备互联、IM 包的 TypeScript 检查均通过。测试规则检查通过，移除一条过时豁免。工作区和测试规范检查脚本 93 项通过。桌面本组改动文件 ESLint 对比为 13 → 10，未新增错误。品牌用词、端点、开发文档和数据库迁移检查通过。Windows 专用原子替换检查在 macOS 跳过。
- 复跑本批桌面验证可在仓库根目录执行以下命令。使用 Node 22 与项目锁定依赖，无需真实账号。测试路径单独保留，避免后续源码变动导致用例清单漂移。

```bash
pnpm --filter desktop exec vitest run --maxWorkers=6 --minWorkers=1 $(cat docs/upstream-parity/2026-12-15-v180/wave-2-desktop-tests.txt)
pnpm --filter @cindy/im exec vitest run
pnpm --filter ./packages/device-link test
pnpm --filter @cindy/maker-core exec vitest run src/agents/claude-code/__tests__/{fork-jsonl-repair,jsonl-tool-id-normalize,jsonl-file-stream,invalid-resume,invalid-resume-recovery,fork-sdk-session,jsonl-concurrency}.test.ts src/agents/codex/translator.test.ts
node --max-old-space-size=64 --import tsx scripts/claude-jsonl-low-heap-smoke.mjs
```
