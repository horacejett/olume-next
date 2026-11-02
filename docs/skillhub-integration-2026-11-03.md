# 0.1.28 个人技能市场与群计划取消

状态：源码集成候选；实际新机仍运行 0.1.26 / `aadb8983c217b9f3194b6151efa3e4d8cd6f6d35`。本记录不代表部署、客户端端点开放或原生应用验收。

## 固定来源与行为映射

2026-11-03 03:45 CST 再查官方 GitHub：最新正式 `makecindy/cindy v0.1.121`，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。未发布 main 为 `e1bed8973a72a7555405fccc297ecf832851a05e`，未作为已对齐基线。原始响应在 `.codex-audit/upstream-before-cloud28.json`。

公开上游没有这套私有服务端源码。完整原发布器、确定性 ZIP、目录/hash、市场 DTO、下载与安装器及测试优先复用；云端按这些公开消费者的合同适配，不能称已还原私有实现。完整逐项源码和状态矩阵见 [SkillHub 专项](skillhub-baseline-2026-11-03.md)。

| 行为 | 实际入口与实现 | 状态与边界 |
| --- | --- | --- |
| 个人发布、文件校验、人工审核、公共目录、下载 | 固定 v121 `publishService` / `marketService` / installer → `services/skillhub-cloud/` | adapted-port；原文件及原测试保留来源清单。成功提交仅为待审，普通 HTTP 身份无审核权限 |
| 统一真实登录身份 | `services/runtime.ts` → `sessions.readMembership`、现有 `createCloudAuthenticate` / profile | adapted-port；仅从当前账户正本读取 membership，不把 JWT 内部 sub 当作者 ID，不接受请求自报身份 |
| 生命周期与发布包 | `server.ts` 显式启用；runtime 库默认关闭；独立 `skillhub-review.mjs` | adapted-port；关闭顺序为审核 socket → 技能服务，再释放账户实例锁；不执行包内代码 |
| 全服务加密冷备 | `scripts/full-backup.mjs` → SkillHub inventory / ZIP validator | adapted-port；取得写锁、排除精确瞬时路径、拒绝未知文件/缺对象/错摘要，实际校验 ZIP、CRC、展开限额和 folderHash |
| 群停止规划的兼容声明 | `companion-cloud/model.ts` 的 `/me` → `groupCancelPlanning: 1` | adapted-port；取消路由原已存在，只声明这项能力，不冒充完整 `groupDiscussionParity`。只有原消息作者可取消 |

技能压缩包上限 200 MiB、展开 500 MiB / 10000 项；单账户 2 GiB、总量 10 GiB；同时上传/提交及下载均有约束。当前服务器为 4 GB 内存，不能把合成小包验证描述成已完成公网最大尺寸压测。

## 恢复与权限边界

- 根全冷备只恢复到新空目录，已有目标先拒绝。因此没有调用“与现存 SkillHub 安全状态合并”的函数，也不支持原地覆盖。空目录恢复不知道快照之后的下架、私有化、删除、审核拒绝和账户撤权；正式切入前必须核对这些后续决定。
- 冷恢复后原账户会话和旧进程上传/下载票据失效；重新登录仍可读取原批准包，已知原 ossKey 的 commit 得到原 releaseId。**这不等于原客户端自动恢复发布结果**：原 publisher 在 finally 清理 init/pack cache，丢失 commit 回执后重启会遇到版本占用；该客户端恢复缺口仍未关闭。
- 组织/部门共享、真实自动安全扫描、平台推荐和统计没有真实服务来源，不伪造成功。人工审核明确标记人工，TapDB 仍永久禁用。
- schema 1/2 为未部署候选，不能未经迁移审核拿旧演练状态直接启动新格式。实际账户 V5 不变；旧云 26 不理解技能状态，不能把其旧备份器当作包含技能的完整恢复工具。

## 集成验收

根最初接线：全服务/协议 `pnpm typecheck` 通过；宿主 17 项、规划取消 30 项及完整技能冷备定向 1 项通过。完整技能冷备使用编译后的审核 CLI，检查上传→审核→下载→加密 create/独立 bundle verify/restore→重新登录→原字节；故意缺对象、篡改对象、未知文件和已有锁均拒绝。

最终管理候选 C `af4c2071c8f0ce964be457b74ccc0b5077da1533` 串行整合为 `1b62faad2`，范围仅 SkillHub 和来源报告。schema 3 保留原冷备函数签名；PATCH、独立公开审核、下架/删除、旧审核不能复活均纳入。最终 `pnpm typecheck` 通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run services/skillhub-cloud services/runtime.test.ts services/full-backup.test.ts services/companion-cloud/discussions.test.ts services/companion-cloud/groups.test.ts services/companion-cloud/plans.test.ts --maxWorkers=2` **20 文件 / 250 项通过**（SkillHub 167、宿主17、全冷备36、群30）。以上定向数量不与全量结果累加。

code-simplifier 复核：成熟服务模块不改框架；根只组合真实鉴权、最小会员投影、关闭顺序及冷备验证。发布演练复用同一独立 helper，不再复制上传/审核协议到两处。未增加依赖或数据库。运行日志位于 `.codex-audit/cloud28-*`。没有启动 Electron、手机、真实模型/ASR/IM，未读取旧用户数据。

## 上线前仍需完成

1. 固定最终源码 SHA，干净独立发布包在 macOS 与 Ubuntu 执行同版完整冷恢复后才可启用。
2. 技能审核的受限管理工具及独立 200 MiB 上传代理；沿用普通运行用户与固定批准规则，不开放通用 root。
3. 目前已提交给维护者的插件市场安装器固定在 cloud26；未收到安装答复，不能悄悄切换 current 使其失效。该待办与已安装的七条账户管理/TURN r2 分开。
4. 正式客户端接线和发布回执恢复完成后再开技能端点；原生实机、不同 NAT 手机远控另验，不以服务 HTTP 通过替代。

## 干净发布与独立复核补记（03:58）

源码 `d486e26dc275d3b95527108887c321bc7058be12` 已 DCO 提交并核实 GitHub 分支精确同 SHA；129 文件发布包 `sourceDirty:false`，manifest SHA256 `65ad67254d465003d70afe91899a2b4da7fa0a42ad1a1b0e676bb8d0068f43a8`。macOS 与新服务器 Ubuntu 使用**同一份**发布包完成全部独立产物演练及完整加密冷恢复；两端均包括技能实际 CLI 审核、下载字节、冷恢复后原回执/旧票据失效，OAuth 恢复前后保持关闭。

Ubuntu 演练由非 root 的 olume-admin 在 `/home/olume-admin/cloud28-check-d486e26dc` 与随机 `/tmp` 合成目录执行，先核验精确文件集合、全部散列及不可组写模式；没有使用真实运行卷或配置、没有切换 current，实际业务仍是 olume 用户的26。日志 `.codex-audit/cloud28-{release-build,release-smoke,ubuntu-smoke,push}.log`，本地产物路径保存在 `cloud28-release-path.txt`。

A 独立审查 `0020421d3298edff3e0524a6b0de51ccee2be2bc` 的固定快照/71文件指纹/5项新验收已随文档串行整合，见 [独立报告](upstream-parity/skillhub-cloud28-review/REPORT.md)。它针对 schema2 接线快照，**不是最终 schema3 干净包证据**；schema3 则由根250项及上述同SHA双平台发布验证。审查实证新空目录恢复会恢复快照当时的 approved，不能自动保留之后 revoke；该限制保留在切换条件中。

上线仍等待专属审核与上传代理运维交付、当前待安装的market26批准核对、正式客户端端点和回执恢复。没有把双平台 Node 演练写成手机或 Electron 验收。
