# 2026-11-03 技能与插件市场审查基线

本批是源码调查及可重复的原测试基线，**没有市场后端上线，也没有把空目录当作市场完成**。C在独立分支 `codex/cloud-market-baseline` 工作，基于共享计划候选 `6376e4c80f28864e8bb5a5c560a15243025d910d`；只新增services/plugin-market下的验证工具与本报告，根宿主、账户UI、版本、依赖和端点均未修改。

## 身份与可复用来源

2026-11-03重新读取官方GitHub仓库、latest release和tag ref：[makecindy/cindy](https://github.com/makecindy/cindy)未归档，最新正式[版本v0.1.121](https://github.com/makecindy/cindy/releases/tag/v0.1.121)，tag直接指向 `727afb1ad6902176e2ec55254154b900c489a998`，发布日期2026-10-30。Apache-2.0许可证与本地完整LICENSE核对，SHA-256为 `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`。不采用未发布main。

官方组织公开仓库清单只有cindy、已归档cindy-protocol、cindy-official-plugins、.github、eval-bank，本次未取得plugin-server或独立cindy-skill-hub-server后端源码；这是公开可见性结果，不推断其不存在。服务端只能按公开客户端/共享合同做adapted-port；不能将客户端验证器称作私有后端直接移植。cindy-official-plugins是另外的内容来源，未默认导入其包、签名身份或官方称谓；新市场没有自有内容时目录可以为空。

## 真实产品入口与行为矩阵

以下路径均相对于固定上游Git tree。当前“实施状态”指OLume服务，不以原客户端存在功能作为已实现。

| 行为链 | 固定上游文件/原测试 | 可复用方式及当前实施状态 |
| --- | --- | --- |
| 插件市场公开/组织目录、详情、下载，schemaVersion=2 | packages/plugin-protocol/src/delivery.ts、deliveryObjectUrl.ts及完整原测试；main/plugin-market/api.ts、api.test.ts | parser/校验器可direct-port；服务列表分页、下载授权、撤架为not-started |
| 新版“发布插件”UI→Host→普通Access Token | renderer/features/plugin/PluginPublishDialog.tsx、lib/useContributionPreview.ts；main/plugin-contributions/registerIpc.ts、api.ts；shared/pluginContributionContract.ts | 新版主入口是社区投稿，不是旧plugin-publisher文件上传；原API/IPC已跑，服务not-started |
| 当前本人subject与发布资格，受信issuer发现 | plugin-contributions/api.ts完整ContributionApi；api.test.ts 9项 | 当前owner/A→B→A、issuer/ctx/subject核对原测试通过；服务须使用验签后的主体，不信包author或解码JWT；not-started |
| 实际已批准安装包→快照→预检，防改包/换来源 | plugin-contributions/prepared.ts、prepared.test.ts 17项；cindy-brain/exportGhostPackage.ts、pluginPublishingSource.ts | Host按instanceId解析，不接受源路径；原prepared测试通过，实际端到端上传/安装字节链not-started |
| 预检→prepare→PUT→commit→不可变提审回执 | plugin-contributions/host.ts完整流程、shared/pluginContributionContract.ts；docs/plugin-community-contribution-contract.md v2 | 原Host 48项通过；请求/回执schema可direct-port，私有状态事务adapted-port待实现 |
| 幂等键、未知commit结果、停止上传、切号与恢复 | host.ts pending-账户hash.v1.json、assertCurrent/verifyOperation、submit；prepared TTL/退出清理 | 原Host已覆盖未知结果恢复同操作、不再prepare/PUT；服务原子持久化、重启恢复not-started |
| 提审成功、pending、人工审核、上架彼此分离 | 共享合同§2–§6、pluginContributionContract、host.releaseView/pluginView；reviewUpdates.ts | succeeded只说明成功提审；批准≠上架。人工审核后端/Web/CLI未公开，blocked于直接移植；可实现本地审核适配但必须明确记录差异 |
| 版本不可重用、一个实际pending、取消审核CAS | 共享合同§3–§4、ContributionApi.cancelReview、Host.cancelPluginReview、registerIpc | 成功提审才占版本；取消/退回不释放；取消不下架现行包；服务not-started |
| 本人插件/版本/历史、作者隐私与精确ACL | api.list/detail/releases/history/submission/setAnonymity、Host视图、共享合同作者段 | 组织管理员不自动获他人投稿管理权；个人展示作者目前统一null，不把包author当可信昵称；not-started |
| 包下载校验→真实inspect→确认→原子落位→账本 | plugin-market/service.ts:2490–2830、download.ts、ledger.ts；GhostManager.inspect/parse | 原下载器限大小/SHA、禁止重定向，安装身份/批准/来源全程复核；实际服务字节消费者not-started；不以mock包证明可安装 |
| 本地安装来源恢复、namespace迁移、撤架清理 | plugin-market/service.ts:2900–3440、ledger.ts journal/main/custom/ns文件 | 原客户端职责；已读路径与恢复依据，本批未运行完整service/ledger套件，不声称完整迁移已验收 |
| 插件公共分享、一次性本地包分享 | plugin-market/sharing.ts、localSharing.ts，plugin-protocol/localSharing.ts、publicPresentation.ts | 分享独立Share Server；不可拿“已有群分享”替代；服务not-started |
| 组织成员旧发布通道 | plugin-publisher/api.ts、host.ts、orchestrator.ts、registerIpc.ts、memberUpload.ts | 专用orgSlug:cindy-publisher Connection JWT；当前云个人会话合同不足。组织合同blocked；旧renderer任意路径start IPC已明确关闭，不应重新开放 |
| SkillHub目录/本人管理/版本/文件/可见范围 | skillhub/marketService.ts、hubApi.ts、identityPolicy.ts；shared/skillhubCatalog、SkillhubMarketListView/DetailView | 独立cindySkillHubApiBaseUrl，不能回退旧组织服务；来源已定位并读核心服务，服务not-started |
| SkillHub打包、init、PUT、commit、扫描/人工审核 | skillhub/publishService.ts、zipPacker.ts、registerIpc.ts；renderer/features/skillhub/PublishDialog.tsx及publish状态辅助函数 | 普通身份；个人public/private、组织public/shared；commit后不能误报取消；public扫描pending停止轮询等待人工。原SkillHub整套尚未执行，not-started |
| SkillHub实际下载、校验、备份切换、取消、恢复 | installService.ts:525–940、registry/registryService.ts、migrations.ts、uninstallJournal.ts | URL/fileSize/zipSha256→下载器→staging→registry；迁移旧安装catalogScope为team。原SkillHub安装套件尚未运行，not-started |
| 后台、跨平台与打包 | 投稿Host持久记录/本机任务；GhostManager大小写折叠、非法路径；Node路径/API | 未启动Electron/手机，Windows/Linux未实跑；服务不能代替原生安装/权限/运行。后端独立bundle接线须由总控完成，not-started |

所有上表原路径的完整Git内容均可重新提取到ignored .codex-audit。审查期间识别了三个必须分开的发布入口：新版个人社区投稿、组织成员上传、SkillHub技能发布。正式端点不能因其中一个链路存在而统一宣称全部市场可用。

## 首个可执行批次与复用约束

首个实施批次选择**个人社区插件投稿→人工审核记录→公开目录→真实包下载消费者→冷恢复**。按顺序保留完整行为，不先上线只有空列表的假市场：

1. 直接复用plugin-protocol解析/命名空间/manifest及原测试，沿固定社区schema保存subject、request、receipt、revision和history；后台为JSON文件原子事务适配，不伪造上游数据库迁移。
2. 真实读取.cindy ZIP；128MiB包、256MiB解包总量、2048条目、原manifest限额与路径/大小写/链接检查须复用已读GhostManager成熟实现或原共享验证函数。包内代码不执行，原始包字节保留，哈希/大小必须来自真实流。JSZip及原验证依赖版本需单独核验后再决定引入，当前未安装新依赖。
3. 预检不占号；prepare同键绑定完整规范请求；PUT仅写该操作对象；commit同操作恢复，只有成功事务创建审核回执才消耗版本。持久处理中不得在重启后伪造succeeded；账号/授权失效不能继续旧操作。
4. 未有实际审核证据保持pending，未经审核不得进公开目录；审批与当前上架Release分离。私有Platform审核API未公开，拟采用维护者本地受控审核接口作为明确适配，真实运营审核仍是交付前依赖，不自动批准。
5. 使用固定原ContributionApi/Host、PluginMarketApi、下载验证器接合成HTTP及真实临时ZIP，验正常路径、错误、SHA/大小、撤权、重试、取消审核与冷恢复。原生UI/模型不因此算通过。

根侧待接线说明：新服务需要现有CloudAuthenticate（实际验签/当前会话）以及可信issuer/authority配置；不能把region字符串当issuer。作者昵称快照可复用现有只读CloudReadAccountProfile，但须核对当前本人。C不扩写账户UI、CloudPrincipal或root宿主；具体最小接线补丁随服务候选交总控。组织专用Connection JWT/成员关系、官方GitHub OIDC和真实Platform管理接口单列，不假造个人凭据为这些身份。

## 原测试与证据

新增可复跑工具：services/plugin-market/verify-upstream.ts、upstream/source-suite.config.mjs。固定Git提取完整原文件，Vite只改加载环境：默认Electron app.isPackaged=true，原测试自带vi.mock保持；用现有客户端node_modules解析zod/parse5等传递依赖，无依赖安装。测试数据均为合成临时文件；测试中已有mock不能算真实后端或真实可安装包证据。

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/plugin-market/verify-upstream.ts
pnpm exec vitest run --config .codex-audit/market-upstream.config.mjs --maxWorkers=2
pnpm exec tsc --noEmit -p tsconfig.json
```

首轮原协议14文件203项通过；原API/Host/prepared/IPC消费者5文件96项通过。可重放配置合并运行 **19文件299项通过**（market-upstream-baseline.log，4.68秒）。所有原断言保持；没有把现有mock换成服务成功假响应。已有插件统计合同仅用于原parser测试，不新增TapDB或统计上报服务，不伪造下载/使用数量。

本批没有生产状态改动，无服务数据迁移或回退操作。后续真实包/操作/审核状态必须纳入完整备份，不能只备目录元数据。尚无源码/原测试可移植的服务部分会逐项记录intentional-divergence或blocked；当前矩阵所有服务行为保留not-started，不以调查或单测基线替代实施验收。

## CHANGELOG

- 锁定v121仓库/tag/commit/LICENSE，区分实际新版社区投稿、组织旧通道和SkillHub，找到只看plugin-publisher会漏掉的正式UI入口。
- 复跑完整plugin-protocol及社区投稿核心原测试，形成后续改造前的可审查基线。
- 未接root端点、未安装依赖、未改账户UI、未申请或调用真实模型/外部审核/生产服务。
- 验证工具补齐Git路径分隔符规范化及绝对导入固定源码检查；类型检查通过，**19文件299项再次通过**（market-upstream-final.log）。Windows/Linux仅静态检查，未写为实跑。
- 独立code-simplifier复核：将包exports解析从Vite resolveId分支抽成短函数，固定源码及平台路径行为不变。类型检查通过，原 **19文件299项再次通过**（market-upstream-simplified.log）。基线提交 `40049b5e7e4ec70e8bc6973d55a1d96199263a48`。
