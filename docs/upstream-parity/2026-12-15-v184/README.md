# OLUME 工作台第三批上游复核

2026-12-15 北京时间。接续[第二批](../2026-12-15-v180/wave-2.md)。本批进入桌面开发分支。签名发行树仍是 0.0.64，未触发自动更新、部署、新账号接入或生产迁移。

## 核验方法和边界

- GitHub 最新正式发布 [v0.1.184](https://github.com/makecindy/cindy/releases/tag/v0.1.184)（`5703027da876b87484cb7f8fc37086b9fae8e332`，20:37 发布），不取预发布 v0.1.182-beta 或查询时 main `10ab86df23`。与 v0.1.180 的 Apache-2.0 LICENSE、NOTICE Git 对象一致，分别为 `d64569567334`、`8a0a725caa23`。
- [v0.1.180 到 v0.1.184](https://github.com/makecindy/cindy/compare/v0.1.180...v0.1.184) 的 Git 与 GitHub Compare 五页提交 ID 排序逐字节一致。共 [417 条](recent.tsv)，其中 238 条 fix、116 条 feat、26 条 perf，净变化 2,951 个路径。分类依据提交标题，逐文件相等并不能证明调用方已接入。
- [32 个发布点](stable-refs.tsv)从 v0.1.115 到 v0.1.184。回放 18,693 个提交中的 [6,750 个第一父链变更](patches.tsv.gz)，核对末版 29,932 个路径。[路径表](paths.tsv.gz)包含期间出现过的及 OLUME 特有的 32,535 条。[汇总](summary.json)和[快照](versions.tsv)中的三棵目标树固定为初始主线 `fd4657b00c`、发行树 `9d35f070a2`、本批合入**前**主线 `e922f9a729`。表中“复核后主线”沿用脚本列名，后续集成结果按下表另计。
- 在 recent.tsv 按“类型 = fix，仍为补丁前源码 > 0”选出五项高置信线索。以下还包括不满足此条件、经跟踪入口确认有关的修复。未逐条完成 417 项行为验收。

| 来源 | 在本批主线中的实际范围 | 未覆盖或依赖 |
|---|---|---|
| [#19165](https://github.com/makecindy/cindy/pull/19165) | 原样接入 Orca 启动顺序修复与原测试。迟到的启动事件不再把结束的 Worker 改回运行。先复现两项失败，再通过 6 项 | 无真实供应商任务 |
| [#19188](https://github.com/makecindy/cindy/pull/19188) | project-context 的 update、refresh 预览不迁目录、不落文件、不取写锁。新旧布局四项先失败，接入后全包 5 项通过 | 保留历史目录兼容 |
| [#19148](https://github.com/makecindy/cindy/pull/19148) | 按原版接入 connectionRetry.ts（Git 对象 `a099793b6abe`）与守卫测试。在 BOT 的构造、初始化、飞书保存凭据时绑定账号代次、归属和实例。模拟退出等待中 Discord 连接数从 2 回到 1，飞书惰性重试回调从 2 降至 0，新实例仍可重试 | 区域交接锁、在途设置排空、飞书 socket 关闭确认和全局个人连接不在本批。与已发钉钉心跳异常分别处理 |
| [#19556](https://github.com/makecindy/cindy/pull/19556) | 清理预览隔离及超时原因已交数据迁移会话，独立验证运行器及取消行为 | 本批的启动前迁移身份检查不涵盖预览 |
| [#19733](https://github.com/makecindy/cindy/pull/19733) | 当前没有上游首进程正常退出即报错的启动观察器。模拟接管发现首 PID 可能失效或让底层运行状态提前清空。未移植 | 24 个文件中 17 个不能直接套用。须成组核实启动守卫、端口归属、配方同步和宿主二次回收，待 Windows 实测 |
| [#19877](https://github.com/makecindy/cindy/pull/19877) | 备用模型快速完成后的同会话及替换会话收尾，保留四条原用例，适配现有队列。先出现 6 条失败，合入后整文件 122 项通过 | 当前无独立 Host 的共享重连标记 |

## 两组成套迁移

### 定时任务与数据库

- 对照 #6832、#9904，保存任务的电脑与新任务运行位置分开。模型选择、IPC、SQLite、运行队列与 MCP 一起接入。`schedule_list_models` 列出可用位置，`schedule_create` 和 `schedule_update` 以 `agentDeviceId` 选择。已绑定的持续任务沿用原设备，原会话消失或被归档后编辑名称不会改回本机。旧版任务重建仅在本机选择，不启用旧任务。
- 上游 0130 在本地顺延为 `0131_schedule_agent_device`。保留 OLUME 原 0130 插件授权列。核对启动恢复、清理和写入顺序，清单缺失时仍核对已提交历史的文件名、SQL 摘要和实际列。拒绝同号异义库。旧项目计划解析失败时保留任务、历史及后续重试机会。
- 已回放 0129、0130 升级及中断恢复，专项合成启动 10/10。用户库未访问。发布须另验备份恢复，旧二进制不可直接打开升级后的库。外部写入与文件替换之间仍有很短的并发窗口。未来上游 0131 会话活动时间须另编序号。#6830、#11689、#19695、#19803 还需模型归属、宿主租约、休眠和解绑恢复联合验证。

### BOT 归属与历史

- #18005、#18007、#18071 通过主会话、明确的历史链接、设备分发、自动重放及镜像路径核对。主力迁出后保留可读历史。重启未确认时已降级副本保持只读，普通离线主力单独处理。旧回执、上传和过期恢复不得改写新主力状态。定向检查覆盖相同毫秒下的迟到回复和迁回重试。
- #18026 的处置合同与保留项目预检只验证计划。按 #18421 的数据目录重定位情况核验实际目录及身份变更。未启用云端清除、目录移动、真实任务重绑。工作树注册、跨盘恢复、回执与写事务仍需联验。停用前刷新安装记录可以拦截过期缓存，但同机新安装在最后读取和写入之间接管仍需云端原子校验，已交云会话。#19355 与 #19856 的配置复制和不可读技能占位尚未接入。
- 原双设备测试要求非主力领取为空，自有云明确返回 403 NOT_HOME。只改拒绝断言后，旧测试又因缺少私聊协商超时。新增[可复跑的回环入口](../../../scripts/companion-loopback-smoke.mjs)，从实际服务读取能力、按客户端方式发送 directRoomVersion，并分别对自有云与上游测试服务作精确断言。使用云仓 `eb42f0864a` 的真实 HTTP 处理代码、合成身份、独立临时目录，三轮均通过注册、领取、移交、同机双安装、同安装标识跨机往返及重启。未调用正式服务。旧回放测试另修正了历史不可用提示及项目深链夹具，保留完整文本与路径断言。
- 未证明无来源标识的同毫秒同文、首次同步前的迟到写入、状态文件损坏和全部独立宿主场景。旧主机本地隐藏与新主机拥有写权是两项判定。

## 交接和验证

[五个会话及范围](../2026-12-15-v180/wave-2.md#并行分工)沿用。云服务负责停用竞态和工作通知。移动仓负责托管页面和生成树。大功能会话接续 #15312 桌面图片授权、模型附图与受管图片读取。迁移会话接续数据库清理预览。官方插件独立维护候选，受保护的自研宿主权限、内置运行时及市场版本分流另行验收。

- 开发主线按最终文件去重，桌面 [146 个文件](desktop-tests.txt) 3,950 项，另验 IM 生命周期 33 项、双设备回环 3 项。IM 传输包 935 项、调度包 288 项、MCP 96 项、Maker Core 86 项、Maker Shared 15 项、project-context 5 项。合计 **5,411 项**。红灯复现、隔离副本、重复回放和其他仓测试不叠加。
- Desktop、maker-scheduler、maker-shared、lizi-mcps、project-context 类型检查和 IM 包 tsc 通过。数据库 132 份 SQL 与快照、46 个配套脚本通过，已发行迁移保持冻结。品牌和端点检查、TapDB 禁用回归、文档入口检查通过。开发文档检查按根文件实际链接读取专项索引，兼容未拆分版本。五种语言 14,035 个键一致，已有 1,390 条非阻断提示。
- Chromium 39 页 534/534 个变体通过，164 条非阻断提示。主布局、三种 BOT 会话视图、CCAgentSessionView、SessionRouteOriginGate 和 router 不计为该轮覆盖。独立专项补测 BOT 窄窗、离线和历史 24/24，520px 横幅按钮移至文字下方，1040px 原图保持一致。调度表单另验窄窗、浅深色及五种语言。没有真机双端、Electron、真实模型、真实 IM、生产升级或签名安装验证。

在仓库根目录运行以下主要回归，云仓路径指向本机可信开发副本并完成依赖安装。不要传入生产服务。

```sh
dir=docs/upstream-parity/2026-12-15-v184
XDT_ISOLATED=1 pnpm --filter desktop exec vitest run --minWorkers=1 --maxWorkers=4 $(cat "$dir/desktop-tests.txt")
XDT_ISOLATED=1 pnpm --filter desktop exec vitest run src/main/im/shared/__tests__/botImConnectionRuntime.test.ts src/main/im/__tests__/accountBoundary.test.ts src/main/im/__tests__/connectionLifecycle.test.ts
node --experimental-transform-types scripts/companion-loopback-smoke.mjs ../OLume-cloud
pnpm --filter ./packages/lizi-im exec vitest run
pnpm --filter desktop db:validate
node scripts/audit-upstream-patches.mjs "$UPSTREAM" "$dir/stable-refs.tsv"   fd4657b00c13d3036bed71464bb6346013746a7a 9d35f070a25ea7f3f408b469e82a5ef79d48bd59   e922f9a72965e770a5e37ab9d5c909543a7684ac "$OUT"
```

`UPSTREAM` 为包含所列正式标签和历史对象的上游 Git 仓，`OUT` 为新建输出目录。各次发包以相同提交的制品、升级及回退证据为准。

## 追加复核与下一组

首批整合提交 [50dceeebc6](https://github.com/horacejett/olume-next/commit/50dceeebc691ec0e0d5f52309ed368c57b820277) 已核实本地与远端 SHA。复查 GitHub 正式发布仍为 v0.1.184。

### 工作树引用检查

复核 #19556 的扩展测试时，在未套用该补丁的主线上也复现 6 项失败。另加 3 条 OLUME 库名回归后合计 9 项失败。根因分两处。

- `worktreeReferences.ts` 和备用内联 Worker 都只匹配历史库名前缀，正常的 `olume-*.db` 会触发 `unknown task database layout`，阻断工作树引用核对。统一使用产品身份中的前缀与原有历史格式，扫描前后都使用同一个模式。内联代码直接序列化正则源，避免点号被模板字符串错误转义。仅查当前应用目录及引用信息，保留只读打开、目录变更、未知结构和文件类型校验。
- Drizzle 代理测试的简化表缺 `plugin_engine_approval_key`，导致 5 项映射失败。只更新合成表，未修改 0130 或真实数据库。

加测真实构建的 Worker，连同内联及进程内备用路径、只读句柄、目录新增和工作树回收回归，共 7 个文件 **115 项通过**。本批与前面的 5,411 项独立计数。没有运行真实清理、迁移或用户数据库扫描。

```sh
XDT_ISOLATED=1 pnpm --filter desktop exec vitest run --minWorkers=1 --maxWorkers=2   src/main/localDb/client/__tests__/{drizzleProxy,DbClient.inproc,WorkerThreadTransport}.test.ts   src/main/localDb/worker/__tests__/worktreeReferences.test.ts   src/main/__tests__/{worktreeRecycleMaintenance,managedWorktreeRecycle,worktreePoolSafety}.test.ts
```

### 对应会话交付与待核验项

| 专项 | 已核验 | 下一步 |
|---|---|---|
| [云 0.1.52](https://github.com/horacejett/olume-next/commit/eb42f0864a319013437fb57f58add33b4bdc5f3e) | 516 项专项通过。JSON 与 SQLite 都复现同设备旧安装读完后，新安装接管仍可能被旧请求停用 | 原子校验两次写入的归属、版本和现有授权，保留旧端协商。桌面工作通知未启用 |
| [H5 0.1.35](https://github.com/horacejett/olume-mobile/blob/8e55b92fc354163e6bd3edcb9e6a67c45e8bbca0/docs/upstream-parity/2026-12-15-v184/mobile.md) | 图片引用定位及翻页，product 与 pilot 项目类型检查通过，Chromium 和 WebKit 回环通过 | 额外依赖声明检查各 97 条诊断，pilot 扩展回归 47 项既有失败，继续复核 |
| 桌面大功能 | BOT 主力候选已合入，独立 18 个增量文件核过内容 | #15312 桌面依消息归属查原图，不能让客户端自报的文件路径直接交给模型 |
| 数据迁移 | #19556 预览只读和进程互斥已独立演练，未合入 | 预览期间同路径换库，损坏回调可能误停原健康库。副窗口可能把已损坏客户端报为就绪。两处已交回专项做失败复现和修复。清理子进程未确认退出不能解除占用 |
| [官方插件](https://github.com/horacejett/olume-next/blob/cf50aeaf0570179c341cf6e8d56cbe9031a73a97/docs/upstream-parity/2026-12-15-v184/plugin.md) | 连接器 0.2.7、知识库 0.2.9 源码已推送，89 和 41 项通过。早期 0.1.1 到 0.1.2 升级跳过。会议为 0.2.0-candidate.5 | 继续核对宿主账号容量及版本分流。另核对 11 处旧进程展示名与内部协议的边界。未发市场、未合入自研插件宿主 |
