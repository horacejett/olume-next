# 技能发布回执恢复整合

状态：client47已完成主线验收；正式SkillHub端点仍为空，实际云服务为26，不称已线上可发布。Electron/手机原生、真实账号与模型、Windows/Linux原生运行未验。

产品提交`dad8bef85e42f9c5a1bf8ebf87fc5bf62758e7c9`已DCO并精确同步GitHub的`codex/olume-foundation`；包含本次源码、长期原则和A独立审阅材料。后续文档提交不改变已验产品字节。

## 基线与实现

固定上游`makecindy/cindy v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；2026-11-03 04:44官方API复核正式版未变，未发布main不作为基线。完整入口、UI、IPC、权限、打包、持久化、取消/重试及原测试映射见[专项第24/25批](../../upstream-parity/2026-11-02-client.md)。保留原版权与NOTICE。

D `97e9d32f8c6e59f1bf300a6bb64064932dd15da3`以`0fb976d0182acc724be4fcd8b9fe85f2129f9e39`为净交付基线，包含研究`900746b7`。20条源码/测试/夹具路径以净patch整合，五语55条叶值增量合入，保留主线账户安全/群功能文案与已有preload/vite声明；专项报告仅追加24/25批，保留此前根校正的chatServer散列。候选分支版本不覆盖主线；根0.0.47、desktop0.0.31、mcps0.0.2串行递增。

| 行为 | 实际入口与源码 | 方式 |
| --- | --- | --- |
| 未决操作保存 | PublishDialog→preload→registerIpc→原SkillPublishService→PublishReceipts | intentional-divergence：修复固定上游丢commit回执缺口，复用原子写/跨进程锁/owner目录，无第二套发布器 |
| 显式恢复原请求 | 原失败区“恢复上次发布”与publish_skill的recover_pending | adapted-port：同权限/scan grant，原ossKey/body重放，无重复init/PUT、不改新版本；恢复成功不覆盖当前本地内容 |
| 文件保护 | updateSkillMdVersion/失败finally | adapted-port：同次before/after与dev/ino，读写间变化先拒绝，失败后只有未变化文件可回滚 |
| 取消与账号边界 | 入口首await前的AbortController；init/commit bodyFactory | adapted-port：锁等待可取消，每次发送前复核owner/generation/endpoint，旧操作不借新账号重发 |
| 原内容安装/审核 | 固定cloud af4c2071c + 完整publisher/installer/47模块消费者 | adapted-port：保留原压缩、原安装和独立审核，未知commit恢复同一release |

回执最多32条、请求256KiB、文件9MiB，损坏/失锁/超限明确失败；不保存token或签名上传URL。恢复只确认云端旧发布，不更新本地快照/registry，也不宣称后改内容已上传。清理失败但服务器已确认成功时仍报告成功；待确认记录不自动删除或重发。旧客户端不理解回执，回退前需先处理未决操作。

## 独立审阅与验证

A冻结预审通过245项既有相关行为，但三个独立用例复现：双读取回滚丢正文、锁获取期间取消失效、init迟到401用新身份重发。D保留红测后修复；A已在固定97e9d32f复跑，取消/换号原用例转绿，文件用例在更早写入前拒绝且保留新正文、零上传/commit。固定复验报告及主线最终检查稍后补记，不以单元总数掩盖行为缺口。

D候选：desktop382、mcps17、真实回环HTTP6项通过（2项旧“无法恢复”负向断言明确替换，非隐藏失败），两包类型通过。HTTP在服务commit后主动断响应，再改本地文件、重建服务、fork独立Node进程，从持久回执恢复原release且总一次PUT；不是只在同一publisher重试。服务重建不等于OS断电或客户端SIGKILL。

Chromium专项30/30（3场景×2主题×5语）与受影响矩阵480/480（zh-CN）通过，有重叠不累加。根已查看专项overview：恢复动作、旧版本确认、后改本地文件未发布提示可见；唯一类型声明UNCOVERED由typecheck覆盖。没有运行Electron。主线合入后只复跑相关测试与专项UI，不重跑整个原生应用。

保留缺口：正式服务部署及SkillHub专属审核/200MiB代理安装、真实账号、跨平台原生、手机身份仍未完成；expectedErrors、namespace多层技能、已验证descriptor复用已交下一独立批次，不能说全量v121完成。云31仅源码/141文件同SHA双平台发布冷恢复通过，actual current仍26，既有市场26待装材料保持有效。

## 主线最终验收

A独立报告`7501159fed017dca7768808dad5db338a9eb118b`的13份来源/红绿/复现材料逐字归档到[独立审阅](../../upstream-parity/skillhub-publish-review/REPORT.md)。固定D提交的253项相关及三个独立用例、类型和6项HTTP通过，2项旧反向断言明确替换。初始三条红测及更早拒绝的唯一预期调整均保留，没有用D自己的测试代替独立复验。

主线`pnpm --filter desktop typecheck`及`pnpm --filter @cindy/mcps exec tsc --noEmit`通过；14文件382项desktop、17项mcps、2项TapDB永久禁用、8项品牌和10项文档合同通过。`pnpm build:bundles`29/29成功，不启动应用；保留原JSON import attributes与大chunk提示。五语13927键一致，1369条既有同文案/术语警告保留；test-hygiene363基线通过。

`pnpm ui:check --page skillhub-publish-recovery --case all --theme all --locale all --engine chromium`主线30/30通过。专项480项受影响矩阵没有因等价净整合再重复；两套结果有重叠。源码构建与Chromium不替代Electron/安装包/手机验收。

主线HTTP固定tree`7f143df208d289b4087bbe45735c11dd9dcc86a8`：运行`OLUME_CLOUD_SOURCE=/Users/horacejett/Documents/OLume-cloud-worktrees/companions OLUME_SKILLHUB_CLIENT_TREE=7f143df208d289b4087bbe45735c11dd9dcc86a8 OLUME_SKILLHUB_RECOVERY_FIXED=1 node apps/desktop/scripts/fixtures/skillhub/run-consumer-review.mjs`，**6通过、2项历史负向断言跳过**。48个实际输入逐项与该Git tree散列核对；比D多一个既有branding输入，hubApi仅保留主线OLUME空端点文案，发布恢复本身同字节。初次把云源指向未配置专项依赖目录的云根导致ENOENT，改用已有正确依赖的专项树后重跑；服务仍固定af4c2071c，不读取浮动业务源码。

日志`.codex-audit/client47-{typecheck,mcps-typecheck,tests,mcps-tests,http-final,ui,bundles,tapdb,brand-final,dev-docs,i18n,hygiene}.log`。code-simplifier按净变更复核：保留原publisher与工具，回执读写单模块，身份检查沿原发送前钩子，未增加新框架或扩大手机权限。共享声明/五语采用增量，原账户与群功能保留。
