# 2026-11-03 SkillHub 独立服务审查基线

当前独立候选已覆盖个人发布、scope 目录、签名对象、人工审核、资料/可见性/下架/删除，以及严格备份恢复校验；当前状态与差异见文末「个人管理增量与当前收口矩阵」。分支 `codex/cloud-skillhub-baseline`，净范围基于 `cf07ec61427b3fbb6902f7417bb9bef4daee7d20`，仅本服务与本报告。根正在独立接统一宿主，本文不声称已经部署。插件市场、根宿主/依赖/版本/公共文档不在本专项写入范围。原发布器丢 commit 回执仍有客户端恢复缺口。

## 固定来源与复用边界

上游 makecindy/cindy v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`；沿 2026-11-03 已核验的仓库/tag/Apache-2.0 身份，不切到浮动 main。完整 LICENSE 在 services/skillhub-cloud/upstream/LICENSE，SHA-256 `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`。原文件索引和 SHA 在 services/skillhub-cloud/upstream/source-manifest.json；源码由固定 Git 对象提取，不把本地 OLume-next checkout 当固定版本。

没有取得私有 cindy-skill-hub-server 源码。可直接复用公开 DTO、纯校验器、打包/目录 hash/版本选择函数、原消费端和原测试；云端事务、审核与对象交付只能按公开合同做 adapted-port。未取得的机器扫描/Platform 管理后台不能声称已移植或自动通过。独立服务使用当前真实个人会员，不创建组织成员关系或冒用官方内容身份。

## 初始链路映射（历史基线）

路径相对固定上游 tree；下表保留实施前状态，当前逐项结果见文末收口矩阵。

| 行为及上游源码/测试 | 已读约束及拟采用方式 | OLume 状态 |
| --- | --- | --- |
| SkillhubHomeView、SkillhubMarketListView/DetailView、hooks/useMarketList/useSkillhub/useSkillSync | 本地安装与远端目录分开；每次 owner generation 变化使在飞响应失效；scope、mine、available、分页各自保留；useMarketList/同步与详情映射不能折成单一列表 | 服务 not-started；UI 只读映射，不在本专项移植 |
| PublishDialog.tsx、lib/publishForm、versionUtils、publishedStatus | 默认 PUBLIC；当前 membership 固定归属；首发才传 visibility/tags，发新版本不能隐式改范围；拒绝版本可重用；发布成功进入 scanning/pending，关闭对话框不撤销服务事实 | 原纯规则测试通过；服务 not-started |
| preload/preload.ts:3363 起、main/skillhub/registerIpc.ts:632–1163 | scan/read/list/管理/发布/install 独立 IPC；发布必须有真实扫描 grant，内置 Skill 不许发布；安装参数白名单，进度沿原事件 | 原主进程测试通过；真实 Electron/IPC UI 未运行 |
| hubApi.ts、identityPolicy.ts、shared/skillhubIdentityPolicy | 仅 cindySkillHubApiBaseUrl，绝不回落旧组织 SkillHub；普通 Access Token；个人 public/private，组织 public/shared；客户端只投影，最终授权属服务 | 原 API/身份测试通过；服务 not-started，组织 blocked |
| marketService.ts、infoMapping/syncMapping、shared/skillhubCatalog | page/pageSize；native 本人管理、market 公共目录、team 团队目录三套视图；文件/版本/scan/download follow-up 必须带原 catalogScope；batch-detail 每批 100 | 原市场/映射测试通过；服务 not-started |
| publishService.ts:315–610、zipPacker.ts、folderHash/packageIgnore、frontmatterValidation | folderHash 与 ZIP SHA 是不同算法；确定性 ZIP（固定 UTC 日期、无隐含目录）；init 只发 slug/version，PUT 原字节，commit 用 ossKey/slug/nextVersion；不接受自报作者 | 原发布/打包/hash测试通过；完整函数复用候选，服务 not-started |
| publishService.ts 的 pack/init 缓存、VERSION_RACE、cancel/owner scope | PUT 失败可复用缓存；403/过期清掉缓存；VERSION_RACE 最多两次重新 init；commit 成功后不能报 CANCELLED，snapshot/registry 失败只作后续修复；账号切换抑制旧进度 | 原发布 56 项及 owner 17 项通过；云幂等/恢复 not-started |
| publishService.ts:670–725、scanStatus/scanResultPresentation | pass/approved/published 与 rejected/blocked 等终态；pending 表示等待人工，停止本轮轮询；不伪造 scorecard、机器扫描或已公开状态 | 原展示/轮询测试通过；私有扫描后台 blocked，明确人工审核适配待实现 |
| installService.ts:525–940、downloader、skillPathPolicy/installLock/sharedMutationLease | 按 url/fileSize/zipSha256 实际校验；staging 完成才 final switch；覆盖前备份，失败回滚文件/registry/启用偏好；owner 改变、取消、远端 guard 再验 | 原安装 82 项通过；云真实字节消费者 not-started；不等同原生安装验收 |
| registry/manifestIO/registryService/migrations、snapshot.ts、uninstallJournal | 本地 manifests JSON 原子 rename、发布 snapshot、卸载 journal；旧记录 catalogScope 迁到 team，不能悄悄指向新公共市场；发布后 snapshot 失败不回滚 commit | 原 registry/snapshot/卸载测试通过；这些是客户端持久化，云存储另行适配 |
| autoSyncService、autoSyncPreferences、organizationAutoInstall、docs/skillhub-organization-distribution.md | 产品默认列表为空；组织 auto-install 候选来自受信 membership 与两类 audience，最多 100/页；策略移除不自动删除本地文件；404/暂态故障不清偏好；取消清理需持久恢复 | 原自动同步/组织消费者测试通过；真实组织分发 blocked，不伪造候选 |
| remoteManagement/remoteCatalog/remoteManagementHost | remote resource identity、精确 revision、控制者专属回执、确认/取消；服务端市场与设备远端管理分层 | 原远端管理/目录测试通过；手机实机未验收 |
| Windows/Linux/macOS、打包与依赖 | POSIX 相对路径及 SHA 无换行转换；Windows junction/大小写/锁测试有平台分支；当前只跑 macOS Node 合成文件测试；后端将独立 bundle 接线 | Windows/Linux/完整发布产物未验收；新服务 not-started |

重要差异不能从插件社区服务照搬：

- 插件社区提审成功后版本永久消耗；SkillHub versionUtils 明确将 rejected/failed/fail/blocked 版本视为可重用。后端若复用插件唯一版本约束，会破坏原客户端重发流程。重发应保留历史审核事实，不能覆盖旧审核证据。
- 同名 slug 必须结合 native/market/team 视图；最新本人待审版本不能遮蔽已批准公共版本，私有内容不能被 public file/scan/download 入口间接读出。
- folderHash 是排序后的 `relativePath:fileSHA256` 行再 SHA256；fileHash/zipSha256 是压缩包字节，不得混用。
- zipPacker 注释写“小于 10 MB”，但该函数没有相应执行上限；实际 installer 常量为 ZIP 200 MiB、解压 500 MiB、10,000 条目。不能仅凭旧注释将后端限额定为 10 MiB，也不能声称这些客户端常量证明私有服务器全部配额。实施上限及必要差异须单独记录、验真实边界。

## 新模块与根接线边界

拟新增 `services/skillhub-cloud/**` 独立服务，状态与 ZIP 放独立 dataDir，JSON/对象文件、单写锁、临时文件、审核记录分别管理；不复用 plugin-market state.json 的模型或票据，不修改其既有源码。依赖优先沿根已核验 JSZip/gray-matter/Zod，未安装新依赖。

服务入口限定 `/api/skills-hub/*`；上传/对象路径、Nginx 上限、配置键、启动/关闭、审核 CLI 与完整备份接线由根在下一批串行处理，不能混进正在发布的 cloud25。原客户端只把独立 cindySkillHubApiBaseUrl 当 SkillHub 目标；初期与统一宿主同 origin 可以，但不得回退旧组织端点。

所需可信注入：authenticate、readAccountProfile、issuer/region/publicBaseUrl、**readMembership(principal) 返回当前 membership.id 与 kind**。现有根 readIdentityCardProfile 只提供 subject/displayName，不能从 membershipId 文本、包作者或 accountId 猜 kind。新模块将仅接受已核验 personal；组织 kinds 及 team/dept/audience 写入返回明确不支持。根可后续提供最小只读 membership 适配，本专项不扩 CloudPrincipal 或改账户接口。

首个实施批次目标：个人 private/public 发布 init→真实 PUT→commit→本人版本/文件/审核状态→受控人工审核公共目录→实际原安装消费者下载校验→停机恢复；未知/失败扫描不进公共目录。结构/路径/大小/SHA/敏感文件检查可复用公开实现，不能把它包装成未执行的 AI 安全审计。分类未配置时可为空，不捏造平台推荐、热度、下载数或组织关系。所有未实施行为仍在上表保留 not-started/blocked。

## 原测试验证及范围

工具 `verify-upstream.ts` 生成 ignored 配置；source-suite.config.mjs 每个模块从固定 Git tree 提取，完整原测试/断言保留。主进程 40 文件 694 项通过，补版本选择、发布表单、审核状态等 9 个纯规则文件后 **49 文件 775 项通过**（skillhub-source-final.log）。

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/skillhub-cloud/verify-upstream.ts
pnpm exec vitest run --config .codex-audit/skillhub-upstream.config.mjs --maxWorkers=2
pnpm exec tsc --noEmit
```

环境适配记录：复用上游完整 Electron test stub，仅将默认临时目录加 PID 隔离；真实登录边界替换为无账号/无 Access Token 的合成模块，原测试自己已有 vi.mock 仍优先。防止无关 authManager 导入当前未安装的旧模型传输包，也避免读取真实账号；这不是实际签发器验收。补原 `@/` alias、original-fs→node:fs 和 ?raw 资源加载。没有修改 SkillhubMarketService、publish/install 或原断言来让测试通过。早期 263/657 项运行的失败来自测试加载环境（缺 raw、Electron getPath、旧模型依赖、首次变换超时），相应日志保留；最终结果不重复累加。

没有启动 Electron/手机，没有真实模型、付费服务、IM、生产账户或真实组织。原测试的 mock 后端不证明云后端已存在；UI截图、原安装器对新云真实对象的互操作、完整发布宿主和 Linux/Windows 均待实施验收。

code-simplifier 复核限定本批验证工具：保留固定 Git 提取、资源解析与外部登录隔离的独立职责，没有为减少行数合并错误分支或改动原测试；无需额外重构。`pnpm exec tsc --noEmit` 与 `git diff --check` 通过。

## 独立包校验增量（未接线）

基线提交 `502484632dba3a44406131833283646776d82cd1` 已同步 GitHub，远端与本地 commit/tree 相同。后续实现限定新目录，旧市场源码未变。

| 行为 | OLume 文件与测试 | 状态 |
| --- | --- | --- |
| 原敏感路径、packageIgnore 规则 | upstream/security/sensitivePath.ts、upstream/skillhub/packageIgnore.ts；原 packageIgnore 4 项 | direct-port 敏感规则、adapted-port 导入路径；公共包若仍含应排除条目，拒绝整包 |
| 原 folderHash、确定性打包与测试 | upstream/skillhub/folderHash.ts、zipPacker.ts；原 11 + 15 项；package.test.ts 原 pack→新校验→原 hash 互操作 | adapted-port 导入及合成日志边界；原函数/断言保留，不替代原生安装验证 |
| SKILL.md 必填字段 | upstream/skillhub/frontmatterValidation.ts、yamlMatter.ts、package.ts；字段缺失/类型、损坏 YAML、JS 引擎和非法 UTF-8 用例 | adapted-port 原规则；上传与本地编辑器的损坏 YAML 语义有意不同 |
| 原包字节、目录/本地头、大小、CRC、SHA、folderHash | zipDirectory.ts、packageLimits.ts、package.ts、package.test.ts | adapted-port 公共安装合同；公共云边界加固见下 |
| 发布、对象持久化、审核、原真实下载消费者、全冷恢复 | 尚无服务入口 | not-started；不得把上述纯模块标为云可用 |

校验保留原 ZIP 字节，逐条流式计算真实大小、CRC 与 SHA；仅根 SKILL.md 保留文本。目录 hash 按原 `relativePath:fileSHA` 排序换行算法，不能拿压缩包 SHA 代替。取消时销毁当前流，绝不返回半成品。

有依据的边界差异：

- ZIP 总量 200 MiB、展开总量 500 MiB、10,000 条目沿固定安装器常量；这不是对私有服务器配额的推断。新增根 SKILL.md 1 MiB 限额，避免把大型二进制作为元数据处理；超限明确失败，不截断。可向下配置，不可越过硬上限；如需扩大须更新包边界及测试。
- 上游编辑器遇到损坏 YAML 返回空问题，允许用户继续编辑；上传必须先成功解析再用同一字段规则。JavaScript frontmatter 永不执行。未知 YAML 字段、数字/缺省版本保持允许。
- 上游打包器自动跳过敏感/生成路径；云端收到这些路径时拒绝整包，不能静默删文件后造成原字节、SHA 与 folderHash 不一致。
- 原安装器路径检查之外，公共上传拒绝同名/大小写/NFC 碰撞、Windows 保留名、非普通 Unix 文件、歧义目录/本地头、ZIP64/多卷。当前 200 MiB/10,000 预算不需要 ZIP64。保持包字节且跨平台可一致安装；不做危险路径重写。回退应为客户端重打包修正，而非关闭校验。

验证：`pnpm exec vitest run services/skillhub-cloud --maxWorkers=2` **4 文件 / 67 项通过**（37 新 BDD、30 原断言）；`pnpm exec tsc --noEmit` 通过。日志 `.codex-audit/skillhub-package-{tests,typecheck}.log`。原 pack→新校验→原 hash 是合成文件互操作，未启动 Electron、手机、真实组织或生产账号。依赖复用市场批次已核验的 JSZip 3.10.2 / gray-matter 4.0.3 与 js-yaml 3.15.2 override；没有安装依赖或改根锁文件。

code-simplifier 复核：将限额、原始 ZIP 目录核对、逐条流式内容检查、原规则分别保留为职责清楚的小模块；没有创建通用框架。当前原始目录函数较长但按 ZIP 字段读取顺序直行，暂不为缩行拆散验证先后关系。没有修改原测试断言。

## 发布持久化事务增量（尚无 HTTP / 宿主入口）

包校验提交 `b02e70ec214e35493faaff1649f34a1adc566b92` 已同步 GitHub，commit/tree 一致。本增量继续只改 SkillHub 新目录和本报告，根版本/依赖/宿主仍由总控接线。

| 行为 → 原来源 | OLume 实现/验证 | 状态 |
| --- | --- | --- |
| 发布 init/commit、本人归属 → publishService.ts、identityPolicy.ts、公开 membership 合同 | identity.ts、repository.ts；可信 authenticate + readAccountProfile + readMembership 重新验会话；accountId 与 membership.id 分开绑定 | adapted-port 个人事务；当前只有合成回调，根真实身份适配待接 |
| 原始 ZIP PUT、丢回执重试 → publishService initCache/packCache | objects.ts；临时文件 0600、刷盘、最后异步身份复核后同步过期门禁、原子 rename；同上传 ID 只接受相同字节重放 | adapted-port；HTTP 签名票据 not-started，内部方法不可直接暴露给请求 |
| 被拒版本可用、占用版本 bump → renderer/versionUtils.ts | 完整原 versionUtils + 原 9 项；独立 releaseId 保留每次拒绝与对象；两个会话竞争同版本仅一个 commit 成功，其余 VERSION_RACE | direct-port 纯版本函数 / adapted-port 事务 |
| commit 成功即服务事实，恢复回执 → publishService.ts:540 后 | store.ts、state.ts、repository.ts；JSON 临时文件 fsync/rename、单写锁、引用和审核链校验；重启复读 ossKey 返回原提审记录 | adapted-port；已知 ossKey 的恢复通过，完整原发布器冷恢复互操作仍待做 |
| pending 人工审核、私有/公开、后续版本 → publishService/marketService/infoMapping | pending 不进入公共版本；本地内部审核函数按精确 revision approve/reject/revoke；私有批准仍私有，较旧版本晚批准不降级公共当前版本 | adapted-port 明确人工审核；审核 CLI、scope HTTP、用户可达性 not-started |
| 重启/对象完整性与双写 → 原 JSON manifest 原子路径 + OLume 既有持久化边界 | 载入时全引用校验、实际对象 SHA/大小核验；缺失/错摘要拒绝启动，失败释放本次锁；临时/过期未提交对象启动回收 | adapted-port；完整根加密备份/恢复接线 not-started |

本批没有将 91/93 项合成测试称为真实登录验收。`readMembership` 必须由根账户服务重验会话并返回正本 id/kind；org 明确 UNSUPPORTED_CAPABILITY。上传签名 URL 尚未实现，`repository.upload` 的 actor 只能由可信宿主提供；审核方法只能接本地受控入口，不能注册为普通 HTTP 管理接口。

保留差异和待处理项：

- 私有与公开首发都先记录 pending，由实际人工决定；没有私有扫描后端，因此不自动给私有包伪造机器通过。审核响应仍需在 HTTP 层准确声明人工，不提供虚构 gates/scorecard。
- 本实例个人 slug 统一占用，错误沿 NAME_TAKEN；不创建组织 namespace、团队 membership 或跨 authority 合并。不同 catalogScope 的读授权仍待实现，不能用这层存储代替目录权限。
- 未配置平台 tags/categories 时只接受空 tags；不自动造分类。首发不传 visibility 时先私有，实际 v121 UI 会明确传所选范围。新版本不得借 commit 改已有范围；专用 set-visibility API 待实现。
- 上传初始化没有上游预声明 SHA/大小字段，首次收到的原始对象固定后才提交；重复 PUT 不许换内容。重启保留未到期上传对象以补 commit，不保留 Access Token。HTTP 层还需签名 URL 的 boot 绑定、过期、撤销、来源与限流/总容量控制。
- 服务关闭会拒绝正在处理操作的最终写入，并等待操作结束；HTTP 宿主接线时必须中断未结束的请求流，不能仅等待恶意客户端自行结束。当前没有启动网络监听。

本次命令 `pnpm exec vitest run services/skillhub-cloud --maxWorkers=2` **6 文件 / 93 项通过**（包校验 37、发布事务 17、原规则 39）；`pnpm exec tsc --noEmit` 通过。日志 `.codex-audit/skillhub-repository-{tests,typecheck}.log`。code-simplifier 已复核职责：身份、对象、状态校验、原子 store 各自独立；审核动作还能从 repository 独立抽出，将另作纯重构提交并保持这些断言不变。

独立 code-simplifier 增量：`review.ts` 抽出完整审核 schema、动作和回执投影，repository 仅组合。TypeScript AST printer 去注释比较审核/回执函数主体完全相同；没有修改测试断言。重跑 6 文件 / 93 项及 tsc 均通过，日志 `skillhub-simplify-{tests,typecheck}.log`。

## 目录读取与后续资源隔离增量（尚无 HTTP 接线）

`catalog.ts` 将 native（省略 scope 的本人管理）、market（已批准公共目录）与 team 分开选版本；`infoMapping.ts` 和原 7 项断言完整复用，只改相对导入。9 项 BDD 覆盖真实发布对象下的目录、列表/分页/搜索、批量、版本、文件清单/正文、scan 状态与读期间撤销。

- **adapted-port**：每次读取都走可信身份；native 只允许实际提交会员，market 只允许当前公开 Skill 中 approved 的版本。本人新待审/拒绝版本不进入公共文件、版本、详情、scan 或后续下载选择；不因同名或缺 scope 回退另一个目录。私有包即使人工批准仍不可公共读取。
- **direct-port / adapted-port**：完整原 shared/skillhubCatalog、infoMapping DTO/映射与原测试，固定来源/哈希新增于 package-source.json；生成 DTO 直接交原 mapHubSkillInfoToDesktopInfo 验证会员作者、scope 与 folderHash/ZIP SHA。
- **adapted-port**：actual ZIP 的正文只收集前 256 KiB，显示 truncated 和原大小，原包字节不变；异步读取后再次鉴权、重新选 scope/version，若版本变化或被撤销则拒绝旧结果。
- **intentional-divergence**：当前没有真实下载量/热度记录，因此不编造 stats。trending/downloads 请求暂按更新时间稳定排序；分类未配置时无匹配条目；文件语法 language 暂为 plaintext。均待后续能力接线，不声称完整搜索/排名或语言检测。
- **blocked / not-started**：个人没有团队结果，不构造 team membership；组织身份仍明确不支持。真实 HTTP、签名下载、下载计数、原安装器对云对象互操作、set-visibility/unpublish/delete/PATCH、审核 CLI 与完整备份恢复仍未完成。

独立夹具重构 `ebbe31a30` 先于目录增量提交，仅移动合成身份和临时目录工厂；17 项原事务断言未改且通过。目录增量验证 `pnpm exec vitest run services/skillhub-cloud --maxWorkers=2` **8 文件 / 109 项通过**，`pnpm exec tsc --noEmit` 通过，日志 `skillhub-catalog-{tests,typecheck}.log`。code-simplifier 复核保留一个集中 selectSkill 授权函数和独立 DTO 投影，全部后续入口沿同一 scope 规则；没有为不同接口重复写另一套权限条件。

## HTTP 暴露前的存储预算

`storageBudget.ts` 为当前实例加独立预算（intentional-divergence：公开客户端未提供私有后端配额，不能伪称上游固定值）：默认每会员 2 GiB、总对象 10 GiB、同时上传 2 个，支持可信宿主显式配置。上传的在途字节也计入剩余量；同对象重试仅流式重算 hash，不另写一份临时包。包校验 commit 同时最多 2 个；未完成 init 默认每会员 128、全局 4096，避免只建操作耗尽索引。

冷启动按实际文件大小恢复预算；新 init 在没有对象读写/commit 时回收过期未提交对象和临时文件，已经提交的版本与审核证据保留。总量/会员量耗尽返回原错误映射可识别的 STORAGE_UNAVAILABLE，并保留原对象；并发与操作数门禁返回 RATE_LIMITED。缩小预算不会删除已有对象，但会拒绝新增超额数据。

6 项新增 BDD 覆盖会员/全局/在途配额、重启计费、过期回收、同对象无额外临时空间重试、读取正文前并发拒绝与失败清理。定向 **9 文件 / 115 项通过**，tsc 通过，日志 `skillhub-budget-{tests,typecheck}.log`。code-simplifier 复核：预算只管理对象计量，文件写入与身份/版本事务仍留原模块；没有引入数据库或额外依赖。HTTP 的总请求限流、连接超时与停机中断仍待接线。

## 根预审发现的元数据隔离缺陷与修复

根只读审查 `ab82f0080` 指出公共旧版本仍投影最新 skill 元数据。已通过实际 loopback HTTP init→PUT→commit→本地批准 v1→提审 v2→另一会员 list/info/search 复现：版本号仍为 1.0.0，但 displayName/summary/description/updatedAt 已变为 v2 的待审私有字段。保留 `.codex-audit/skillhub-metadata-red.log`，没有改旧失败证据。

固定 v121 `SkillhubMarketDetailView.test.tsx:125` 明确 scoped catalog 不公开 unapproved versions；`marketService.ts` 与其原测试单独定义 PATCH updatePublished，和 publishService 的新版本 commit 是不同动作。私有服务源码未公开，未找到允许“提审顺带提前公开元数据”的源码依据，不能借独立 PATCH 的存在豁免发布链路隔离。

修复采用每个 release 的 `presentation` 快照；market 详情、列表、批量、搜索词与更新时间/排序只从已批准 release 读取。native 仍显示本人当前提审资料。pending/rejected 的新字段不再影响公共旧版本。独立 PATCH 的公开语义后续单独实现和验证，不与提审混合。

状态 schema 升为 **2**。此前 schema 1 都是未部署候选；字段已被覆盖时无法可靠还原旧审核版本，故拒绝自动迁移，不能把最新 private 元数据回填为旧 approved 快照。任何 schema 1 演练数据须明确重建/人工迁移，根不能把它作为已支持恢复格式。

固定层 BDD 与 HTTP 原型反例修复后通过；当前完整工作区 **10 文件 / 117 项通过**及 tsc 通过，其中 HTTP 原型 1 项随后续接线提交，已提交模块自身为 9 文件 / 116 项。日志 `skillhub-metadata-green.log`、`skillhub-metadata-typecheck.log`。code-simplifier 复核：同一 selection 决定内容、元数据与检索投影，避免各端点分别补丁；未改原测试断言。

## 独立 HTTP 与签名对象入口（尚未接统一宿主）

`createSkillHub(options)` 返回 handle/close，配置继承个人可信身份合同并要求 publicBaseUrl；生产只接受 HTTPS origin，合成验证须显式 allowLoopbackHttp 且仅 127.0.0.1/::1。所有路径固定在 `/api/skills-hub/`，不读请求 Host 生成票据。

| 入口 | 权限/行为 | 错误或保留状态 |
| --- | --- | --- |
| POST skills/publish/init、commit | 每次验证当前会员，init 只返回原 nextVersion/ossKey/uploadUrl；真实 PUT 后才 commit | AUTH_REQUIRED、NAME_TAKEN、VERSION_RACE、MANIFEST_INVALID、OSS_OBJECT_NOT_FOUND、RATE_LIMITED |
| PUT uploads/{id}?ticket | 每进程随机 HMAC key，绑定操作/会员/会话/过期；实际流大小/配额/最后异步身份校验后原子落盘 | OSS_PUT_EXPIRED、CHECKSUM_MISMATCH、STORAGE_UNAVAILABLE；过期/撤销不会落盘 |
| GET skills、users/published；POST skills/list、batch-detail | 原分页/search/scope 请求；native 本人，market 已批准版本；available 排除本人及本机已装 slug | 未知/越界参数 INVALID_PARAMS；无权资源 NOT_FOUND |
| GET skills/{slug}[ /files /file /versions /scan /download ] | scope 跟随，签名下载参数保留原 fileSize/zipSha256/fileHash；scan 只声明 manual，未发明 gates/scorecard | 待审/私有不可 market 读取；未配分类/个人团队为空 |
| GET objects/{releaseId}?ticket | 当前签名票据 + 会话 + fresh scope/releaseId + 实际 SHA/大小；最后 await 后再核对过期和可见性，立刻写响应 | 旧进程票据 403；撤销会话/发布 401/404；同版本不同 attempt 的旧票据 403 |
| 普通 HTTP 的审核、auto-install 与管理写入 | 没有授予普通 Access Token 管理权限 | 当前 NOT_FOUND；不能宣称完整管理端点已实现 |

HTTP 连接空闲 30 秒超时；JSON 正文 256 KiB；会员 API 每分钟 240 请求（签名对象仍受独立并发、字节和有效期控制）。同时最多 2 个 ZIP 下载，名额保持到响应 finish/close，避免慢消费者无限占据 Buffer。停机主动销毁未完成请求流，等待本模块操作完成再释放 writer lock。

本批实际 HTTP 7 项覆盖原字节下载、旧 PUT/GET 重启失效、新票据、篡改/跨资源/到期/撤销、同版本新旧 attempt、commit 丢回执后用持久 ossKey 冷重启重放、停机中断上传、普通 HTTP 不能审核、元数据私密反例。**10 文件 / 123 项通过**，tsc 通过，日志 `skillhub-http-full.log` / `skillhub-http-typecheck.log`。这些是合成账户回调与真实 HTTP，不等同根真实签发器或原消费者；原发布器/安装器互操作、审核 CLI、备份 validator、管理写入仍在后续批次。

code-simplifier 复核限定新 HTTP：JSON/令牌/query 与票据解析独立，路由仅编排原仓储/目录方法；没有另写一套业务权限判断。根接线仍需配置专用数据目录、cindySkillHubApiBaseUrl、路由顺序、200 MiB 原包上传反代上限、停机调用、构建和完整备份。

## 根完整备份/恢复接线合同

`backup.ts` 的以下导出已同时从 index.ts 导出，根可直接从独立 bundle 调用：

- `skillHubBackupContract(snapshot, {authority, region})` → schemaVersion 2、required/optional **POSIX 相对路径白名单**。state.json 和所有已提交对象必需，未提交对象可选；旧审核版本对象仍需保存。
- `isSkillHubTransientPath(relative)` 仅辨识 `.writer.lock`、`review.sock`、`state.json.{uuid}.tmp` 和 `objects/{uuid}.tmp`。返回 false 不等于允许备份；最终必须按白名单收集。
- `validateSkillHubBackupInventory(snapshot, identity, actualPaths)` 验根实际归档清单，缺必需文件、重复路径、未知/孤立对象、跨目录路径及误夹瞬时文件均拒绝。
- `validateSkillHubBackupEntries(snapshot, identity, readMetadata)` 接受 `{sizeBytes, sha256}|null`；**只可来自根已经认证解密并实际验 hash 的清单**。不能将归档里自报 hash 直接传入。逐项校验身份/引用、必需对象/大小/hash；可选未提交 ZIP 不冒称已经业务校验。
- `await validateSkillHubBackup(snapshot, identity, readObject)` 为严格入口，逐包读取真实 Buffer（回调也可异步），重验 ZIP、CRC/展开大小/敏感路径/清单和 folderHash，完整比对已提交 package 元数据。根正式恢复建议使用此入口；每次只保留一个包，不将整批字节驻留内存。
- `assertSkillHubRestorePreservesSecurity(current|undefined, restored, identity)`：已有目标的会员绑定、私密/公共、删除/下架、当前公开版本、版本内容/展示快照、审核状态和审计链必须相同，否则明确拒绝；不按随机 ID 猜先后，不自动拼合。

根应在停机并完成实例锁检查后收集；恢复先验证路径清单、认证后的真实字节与目标安全决策，再原子切换整套根数据。不能复制活跃锁，也不能因排除了锁文件而忽略目标仍被持有。需同时清空账户会话；SkillHub 的 HMAC key 完全在进程内，无 secret 文件，重启/恢复使旧 PUT/GET 票据失效。

**空目标限制**：validator 无法推断快照之后在旧机器发生的撤回/撤权。因此空目录可以恢复快照中的 approved 事实，新的有效登录也可能重新看到该快照公开内容；旧 URL 失效不等于抹掉快照的公开决策。不能将此写成已阻止未知历史复活，根需按已有恢复政策核对决策。本批有明确的 existing-target 拒绝与 empty-target 接受用例。

新增 6 项 backup BDD，以及 1 项实际 HTTP 全冷复制：按合同从停止服务的数据目录复制到另一空目录，严格字节校验、换新会话再启动，旧 URL 403，新签名下载与原包完全一致；持锁、缺对象、错摘要、被篡改 folderHash/清单、错 identity/schema、回滚 revoke 均有拒绝证据。**11 文件 / 130 项通过**，tsc 通过；日志 `skillhub-backup-full.log` / `skillhub-backup-typecheck.log`。没有替代根加密归档或阿里云实测。

code-simplifier 复核：身份/引用沿单一 state validator；清单元数据与实际字节入口明确分层，公用最终对象关联校验，不重复写安全投影或静默恢复分支。

## 固定原发布器与安装器的真实 HTTP 互操作

`verify-consumer.ts` 从固定 v121 Git tree 完整打包 46 个原模块，实际加载清单与 SHA256 在 `upstream/consumer-source.json`。包括 publishService、marketService、hubApi/serverApiClient、zipPacker/folderHash、snapshot、全部 registry、共享下载器、安装器、共享锁及偏好写入。未替换业务函数或网络请求：原函数通过真实 loopback HTTP 与新服务交互。

外部环境限定合成 Electron（net.fetch/Node HTTP、隔离 appData/userData）、签名 JWT 的当前账户、独立 endpoint，以及全局链接/原生生命周期边界；实际身份签名、issuer/audience、session/device/member 撤销均由合成服务器核验。所有路径位于临时目录，安装明确指定 custom installPath；未运行真实 Electron、用户全局链接或真实登录。全局技能链接适配不能算原生跨平台验收。

3 项实际消费者 BDD 通过：原 publish 打包→init→PUT→commit→pending 不公开→人工批准→原 market/files/file→原 downloader 大小/SHA→原 installer staging/final switch→真实文件及原 registry/folderHash；新待审版本不覆盖公共旧字段/正文；撤销会话拒绝后续安装。原 infoMapping 输出名为 latestVersion，原 installer 把服务 401 映射 DOWNLOAD_FAILED（本地无身份才 AUTH_REQUIRED），测试遵守这些原语义，未改原代码。

**发现并保留上游恢复缺口**：commit 已成功但 HTTP 回执丢失，服务持久记录仍为 pending。原 publisher 的 initCache/packCache 属一次 publish 内部状态，finally 清 current；再次调用（包括服务重启后）同版本在 init 得 VERSION_RACE，原客户端不能自动找回原 ossKey。测试复现此行为并保留一个 release、一次 PUT；使用已知 ossKey 调原 HTTP commit 则返回同一 releaseId。服务幂等不等于原 UI 冷恢复闭环，需由客户端专项补持久操作恢复，不能以自动 bump 或另一份发布遮掩缺口。

验证命令：`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run services/skillhub-cloud/consumer-interop.test.ts --maxWorkers=1` 3/3，`pnpm exec tsc --noEmit` 通过；日志 `skillhub-consumer-tests.log` / `skillhub-consumer-typecheck.log`。code-simplifier 复核保持一个独立环境构建器和端到端夹具，不拆改固定原函数；未引入依赖。

## 私有 Unix socket 审核控制面与独立 CLI

新增 `review-control.ts` / `review-cli.ts`，IO 边界适配自本仓已冻结 `cf07ec61427b3fbb6902f7417bb9bef4daee7d20:services/plugin-market/review-control.ts`，没有改旧市场。SkillHub 命令独立：pending（默认只读、最多 50 条）、inspect（精确 releaseId、实际 ZIP 摘要复核、文件清单分页最多 100）、review（approved/rejected/revoked、精确 expectedRevision、必填 actor/reason）。只展示静态清单，不运行包内容。

根可从 index 导入 `startSkillHubReviewControl(dataDir, createSkillHubReviewController(service.repository))`，关闭时先 close 控制面再 close 服务。独立 CLI 入口 `services/skillhub-cloud/review-cli.ts` 可 bundle 为 ESM，用法 `node skillhub-review-cli.mjs /绝对SkillHub目录 [命令.json]`；省略命令只列待审，不自动批准。人工读完整静态包后才显式提交审批；无 HTTP 管理 API。

目录必须是当前服务 UID 的非符号链接私有目录（0700），socket 0600，仅 Unix；Windows 控制面明确 LOCAL_REVIEW_UNSUPPORTED，不冒称已验 Named Pipe。listen/connect 前按 UTF-8 验 macOS 103 / Linux 107 字节上限，避免 Node 静默截断。输入 64 KiB、响应 4 MiB、5 秒超时，错误只有 code；actor 前缀记录 local-uid。平台权限限制的是同 UID 信任边界，不是跨操作者账号鉴权。

7 项 BDD 实测独立编译 CLI 的默认待审、inspect、approve/revoke、审核链落盘、陈旧修订/重复动作拒绝、分页、损坏对象、目录权限、关闭/重启以及长 ASCII/UTF-8 路径。完整 `OLUME_CLIENT_SOURCE=... pnpm exec vitest run services/skillhub-cloud --maxWorkers=2` **13 文件 / 140 项通过**，tsc 通过；日志 `skillhub-review-full.log` / `skillhub-review-typecheck.log`。code-simplifier 复核：复用成熟 socket IO、SkillHub 审阅投影独立，没有创建通用审核框架；未改原函数断言。

当前剩余：PATCH 资料、set-visibility、unpublish、delete 尚未实现；原 publisher 丢 commit 回执的自动恢复为已确认上游缺口；真实根身份注入、统一宿主/全加密恢复、完整部署产物与 Linux/Windows 验收由根接线。个人首发/更新、人工审核、市场目录、原安装消费者和独立完整恢复 validator 已有证据，不能概括成全部 SkillHub 已完成。

独立开发源兼容修复：根账户配置支持 `http://localhost`，SkillHub `allowLoopbackHttp` 现同时允许 URL 规范化后的精确 localhost、127.0.0.1、[::1]，仍须显式开启。15 项独立用例覆盖默认拒绝、大小写规范化、IPv4/IPv6、正式 HTTPS，以及拒绝子域/后缀/公网或 LAN HTTP、userinfo、路径、query/hash。没有把 localhost 后缀或任意 HTTP 放行；不包含进行中的 schema 3 管理增量。定向 `pnpm exec vitest run services/skillhub-cloud/tickets.test.ts --maxWorkers=1` 15/15。

## 个人管理增量与当前收口矩阵

固定上游仍为 v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`。本批完整读取 `main/skillhub/marketService.ts`、`__tests__/marketService.test.ts`，以及 `renderer/features/skillhub/components/MarketInfoEditDialog.tsx`、`VisibilityEditorDialog.tsx`、`hooks/useMarketManagement.tsx`。原资料窗口实际传 displayName/summary/description/contentLocale/tags；可见性窗口由当前 membership 固定归属，public 响应允许 private+requestedVisibility+pending；删除详情允许 `{deleted:true}`。没有私有后端源码，以下服务器实现均为 adapted-port，具体差异明列。

| 公开行为/来源 | 当前 OLume 实现与证据 | 状态 |
| --- | --- | --- |
| publishService 原 pack/init/PUT/commit，拒绝重发 | repository/objects/package；原完整 publisher 对真实 HTTP，取消 PUT 后不 commit、同操作重试只建一份 release | adapted-port 服务；原消费者不改业务 |
| marketService/infoMapping 的 scope/list/info/files/scan/download | catalog/index/tickets；全部 follow-up 继续 scope，pending/rejected 元数据隔离；原 downloader/installer 验 SHA、落盘、原 registry | adapted-port；缺热度/统计，分类为空、language plaintext |
| updatePublished 的 PATCH | management.update；显式字段覆写、记录审计与 locale，原 release.presentation 不修改；待审新版本不能顺带公开其他字段 | adapted-port；明示 PATCH 字段立即影响公共资料，保留版包快照；后续新版本获批时清旧覆写 |
| setPublishedVisibility / visibility | management.changeVisibility/visibility；个人 public/private，GET 空团队/部门；public 请求固定版本及资料快照，独立本机决定 | adapted-port；shared/团队写入 UNSUPPORTED_CAPABILITY |
| unpublish/deletePublished | management.hide、native info tombstone；立即撤销旧公共 URL，用户列表移除删除项，晚审批不复活 | adapted-port；删除为保留审计/对象的 tombstone，slug 不复用，不自动释放对象配额；不是物理擦除 |
| 私有包公开审核 | visibilityRequests + managementAudit；pending、拒绝、取消与重提均保存；版本批准不能绕过公开拒绝 | adapted-port；个人手工审核，不伪造机器扫描 |
| 固定源纯函数/测试 | upstream 原规则、49 文件 775 项原测试、46 模块原消费者哈希 | direct-port / 导入适配 adapted-port，详见原来源清单 |
| 状态恢复与完整对象 | state schema 3、backup 严格 ZIP/摘要/清单、全部管理安全状态；实际 HTTP 冷复制与新会话下载 | adapted-port；根加密归档/实际签发器由根接线，不能替代其验收 |
| 原 publisher commit 丢回执自动恢复 | 原完整函数实际失败、服务已持久 pending；手工已知 ossKey 重放只证明服务幂等 | **blocked 客户端缺口**，未修原 UI，不称已恢复 |
| 组织、auto-install、原生 UI/手机、Linux/Windows 原生安装 | 无真实组织或扫描后台，未启动用户原生应用 | blocked / 未验证；不创建假身份或成功状态 |

新增 HTTP 全部复验当前签名身份与会员：`PATCH /api/skills-hub/skills/{slug}`、`DELETE .../{slug}`、`POST .../{slug}/unpublish`、`POST .../{slug}/set-visibility`、`GET .../{slug}/visibility`。跨会员资源统一 NOT_FOUND；失效会话 AUTH_REQUIRED；未知字段 INVALID_PARAMS；非空未配 tags 为 INVALID_TAGS；无可发布版本 NO_PUBLISHABLE_VERSION；公开审批先要求版本 approved，否则 VERSION_NOT_APPROVED；陈旧审核修订或已取消请求 REVIEW_CONFLICT。普通 HTTP 不提供审核路由。

有意保留的管理语义：

- PATCH 仅合并本次明确提交的资料字段，不将其他 native 待审字段复制到市场；显式用户编辑与新版本 publication 分开记账。市场搜索与更新时间同样使用这一投影。contentLocale 持久记录，当前无翻译服务；tags 仍仅接受空数组。
- public 请求记录当时的 releaseId 和资料快照；资料更改、改私有、下架或删除会取消旧请求，须重新申请。已有公开申请被拒后，后续版本批准不能旁路拒绝。新版本发布不自动改可见性。
- 下架保留本人管理读取；用户可显式改私有继续管理，或重提公开审核。删除保留对象和审计，不重用 slug；之后 init 返回 SKILL_DELETED。公开票据每次读取都复验，因此改变可见性后即失效。
- 原发布器 PUT 没有传其 AbortSignal；实际取消会在 PUT 返回后停止 commit，临时未提交对象按既有 TTL 回收，不声称网络传输立即中断。实际重试复用同一上传，避免重复提审。

### schema 3 与根接线合同

**schema 2 未部署候选数据明确拒绝，不自动迁移。** schema 3 增加 skill.publicMetadata/contentLocale、visibilityRequests、managementAudit；只恢复明确的 schema 3 完整快照，不能把旧数据猜成已审核管理事实。备份路径集合仍为 state.json、已提交 objects/{id}.zip 必需及未提交对象可选，瞬时排除规则未变。

根已有调用无需改函数签名：`skillHubBackupContract`、`validateSkillHubBackupInventory`、`validateSkillHubBackupEntries`、`validateSkillHubBackup`、`assertSkillHubRestorePreservesSecurity` 与 `isSkillHubTransientPath` 保留原参数，contract.schemaVersion 现为 3。安全投影包含完整 skills、可见性请求、管理审计和原 release/audit；不能用恢复撤销私有、删除、公开拒绝或显式资料覆写。已有目标拒绝不同安全事实；空目标未知快照后历史的限制仍适用。

审核 socket/CLI 增加精确动作：

- `{"action":"pending-visibility","after":"可选request UUID","limit":20}`（after 可省略、limit 1–50）。默认 pending 仍列版本待审，另给 pendingVisibilityCount 提示；不会默认批准。
- `{"action":"inspect-visibility","requestId":"UUID"}` → revision、完整 request 资料快照、release 的 id/version/status/zipSha256/sizeBytes；文件内容清单仍用原 inspect releaseId 分页读取。
- `{"action":"review-visibility","requestId":"UUID","expectedRevision":123,"decision":"approved","actor":"审核员标签","reason":"明确审核理由"}`。decision 仅 approved/rejected；服务加真实 local-uid 前缀。取消由用户管理动作产生，CLI 不可强行批准已取消请求。
- 原 pending/inspect/review 不改入参；inspect 增加 publication（当前 visibility/requestedVisibility、删除/下架、当前公开版本），让操作者看到批准后的范围。

验证：完整 `OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run services/skillhub-cloud --maxWorkers=2` **15 文件 / 167 项通过**，其中原消费者真实 HTTP 6 项（包括独立 CLI 公开审核、取消、损坏下载和丢回执缺口）；9 项新管理 BDD，原规则 46 项保持。最后仅增加 CLI 只读范围投影，定向 7 项复验通过；`pnpm exec tsc --noEmit`、`git diff --check` 通过。日志 `skillhub-management-{full,typecheck}.log`、`skillhub-management-consumer.log`、`skillhub-management-review-final.log`。

完整回归发现原停机测试在服务 close 后立即查看客户端 destroyed 有 TCP 事件竞态：现等待实际未完成临时对象出现、服务关闭及客户端 close 事件，保持销毁断言并新增临时对象确实清空断言，去掉任意 20ms sleep。未放宽服务行为。审核时间也固定为同一事件时间，新增递增时钟测试防跨毫秒导致状态校验误拒绝。

独立 Node 22 ESM 服务/CLI 构建通过，服务 bundle 的 createRequire banner 与根既有构建一致（gray-matter 的 CommonJS fs 依赖需要）；实际 import、合成 init、schema 3 备份合同、关闭和 JSON 落盘通过。产物仅放 .codex-audit，正式发布、根真实身份、全加密恢复与 Linux 部署由根执行。macOS 已测 Node 文件/HTTP/Unix socket；Windows 本机审核明确 unsupported，未声称其他平台实测。

code-simplifier 复核：管理操作集中到独立 management.ts；发布、资料覆写和可见性请求分别保留，不复用一枚状态隐藏差异。共同 owner 校验、事务和审计入口明确，保留必要错误分支；没有新依赖、数据库、通用框架或原业务函数改写。净路径仍限定 `services/skillhub-cloud/**` 与本报告。
