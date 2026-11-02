# Plugin Market 只读审查（2026-11-03）

当前结论：下述 P2 在 02:27 固定修复快照已通过独立红转绿和恢复复验；原审阅记录继续保留。旧快照中曾发现一项可复现的 P2 票据到期竞态；旧快照后的撤权决策属于必须在切入前核对的已知灾备边界，不能与普通重启或产品原地恢复漏洞混为一谈。没有修改 C 的源码，没有提交、部署或访问真实账号。C 仍开发中，本报告不能视为其最终提交的审查结论。

## 锁定范围

- C 工作树：`/Users/horacejett/Documents/OLume-cloud-worktrees/companions`，HEAD `00fdcd5cbbab25e36b80343bffd27872e048ebcb`，被审实现大部分尚未提交。
- 最终快照时间：北京时间 **2026-11-03 02:17:22**，复制 65 个文件，复制前后散列一致。`manifest-final.json` 记录每个文件 SHA-256，`snapshot-final/` 保留准确字节。
- 上游行为基线：makecindy/cindy v0.1.121，`727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；本次只读查看固定 Git 对象和 C 的来源记录，不重新宣称核验了新的上游发行版本。
- 最终关键散列：

| 文件 | SHA-256 |
| --- | --- |
| model.ts | `72219bec3ab283ca85071c95ac5ef3431a535960df5fd8ffe8793269a92abe0f` |
| objects.ts | `47782e0d3db5b49bf4330e9b5e4be155417b4f77ff3e12b48ece17f9a82acefd` |
| state.ts | `dfa24bcebab30cc4cbc12c11e320893e7131042eee0b71347d901f8e4ff6269d` |
| store.ts | `e17826e87fbaace1cc846ed011361f029fa56bf8d8f1eb14c4dba937a9f839a4` |
| index.ts | `4f9f6cf23473bda97ddd434a4129fd0cf7c887119aac2add408ee97f3af1756c` |

首份快照后 C 更新了 19 个文件，因此又冻结并重验最终快照，不能混用两次文件行号。下文行号均针对 `snapshot-final/`；最终核对时 C 对应文件与这些散列一致。

## 确定问题：P2 在异步复核后重新检查票据到期

位置：`model.ts:475`、`model.ts:1006`，配合 `objects.ts:85`。

上传 `assertCurrent()` 在 `await profile(latest.principal)` 之前检查 ticket 到期、session 绑定和操作状态；await 返回后只调用 `assertTarget()`，随即允许对象原子 rename。下载同样只在 `await profile()` / `await readSubject()` 之前检查五分钟票据期限。因此授权源异步响应期间票据到期，仍可落盘或交付字节。

可复现步骤（全部内存身份、临时目录）：

1. prepare 取得十分钟上传票据，在最终 profile 复核中让注入的 `now()` 前进 601 秒。父会话仍在一小时有效期内，profile 合法返回。`upload()` 成功且最终 `.cindy` 对象存在，此时票据已到期。
2. 对已批准并上架版本取得五分钟下载票据，在 profile 复核中让时钟前进 301 秒。`download()` 仍返回完整包，而票据已到期。

这不是未经验证账户通过鉴权：复现特意保持父会话有效，隔离出短票据自身期限的缺口。未读取真实账户或等待真实十分钟。

建议：异步身份复核完成后，在对象 rename/读取交付之前再次同步检查 ticket 到期、当前父期限及 service closed。上传还应重新读取当前 operation，复核 session 绑定、awaiting_upload 状态及目标权限，避免使用 await 之前的操作快照。不要削弱现有身份复核。验收应让上述两例返回 `UPLOAD_EXPIRED` / `DOWNLOAD_EXPIRED`，上传不产生最终文件，下载不返回字节。

复现代码：`review-final.test.ts:54`、`:63`。这些测试当前断言的是问题确实发生；绿色结果不代表该行为正确。

另已提供严格验收红测 `review-red.test.ts:54`、`:63`，改为期待 `UPLOAD_EXPIRED` / `DOWNLOAD_EXPIRED`。锁定快照实际 **2 失败 / 3 通过**，两项均为 promise resolved instead of rejecting，日志 `review-red.log`。C 可只移植这两个行为用例；`review-red.test.ts` 的恢复用例是边界观察，不要求加载器凭空推断快照后的撤权。

## 根接线缺口：旧市场快照会恢复已撤回版本及投稿 ACL

位置：`store.ts:30` 的状态加载与 `state.ts:127` 的结构/引用校验；本身没有比较当前撤权正本的恢复 API。

可复现：提审→批准→上架→保存市场状态→撤回 release 并取消 submitter→最新状态重启仍拒绝下载→停止模型、载入撤权前状态→恢复旧 ACL 且旧版本再次可下载。若旧账户会话仍有效，旧票据也复活；清空/换掉旧账户会话后旧票据确实返回 401，但重新登录签发新票据仍能下载被旧市场状态复活的版本。

必须明确区分三个场景：

| 场景 | 实测 / 源码事实 | 结论 |
| --- | --- | --- |
| 正常进程重启，读取最新状态 | 撤回后关闭/重开模型，旧版本与旧票据仍被拒绝 | 通过；没有重启复活撤权问题 |
| 已有目标原地回滚 | 审计直接替换 JSON 只用于演示加载旧状态的结果；C 没有原地恢复 API，根 full-backup 的 `newTarget()` 要求新目标 | 不把测试中的人工替换当作已存在的产品恢复漏洞；未来若允许原地恢复，必须拒绝回退当前撤权正本 |
| 空目录恢复旧快照 | 旧快照不含之后的撤回/ACL 撤销；清空旧会话只能让旧票据失效，不能自动补回市场决策 | 已知通用灾备边界；切入前必须核对快照后的撤回/下架/ACL 决定，不把缺少外部事实认定为正常重启 bug |

这不是“任意本地管理员能覆写 JSON”的远程鉴权漏洞，也不是 C 已发布恢复器的确定缺陷。现有 C 用例证明的是最新状态重启保留，不能替代撤权之后恢复旧备份的验收。根 `scripts/full-backup.mjs` 已要求新目标、同发布 SHA 并验证账户恢复；本次没有运行或修改该工具。只读核对时根 HEAD 为 `816bd6b494fa8d78571b9a35dd8db60975b41589`，该脚本 Git blob `ae304d37e6c24b3e4807e191365e6d4f4d553366`。账户会话清空并不恢复市场自身的撤权决策。

建议：恢复目标必须核对市场当前撤回/下架/submitter 撤权及不可变回执，不得自动以旧 revision 覆盖当前正本；有原地恢复入口时应拒绝回退或丢失撤权记录。空目录旧备份无法知道之后的撤权，需保留明确的人工复核/批准切换边界，或使用不随同旧备份回退的受信撤权记录。在完成该验收前不要将“冷恢复可用”写成市场撤权已安全恢复。

复现代码：`review-final.test.ts:90`。该例同时验证最新快照正常重启保留撤权，以及旧会话清空后新会话仍能访问恢复出的版本。

## 已确认有效的边界

| 关注点 | 源码与证据 | 审查结果 |
| --- | --- | --- |
| accountId / membershipId | `model.ts:readSubject/authenticate/prepare`；`state.ts:subjects`；C 原 service/consumer 测试 | 内部 ownerId 只用于归属；响应 subject 从宿主 readSubject 得到独立 membershipId，首次写入绑定并拒绝冲突。没有发现将内部 accountId 自动冒充 membershipId 的实现。根仍须注入真实账户来源。 |
| 上游身份范围 | 固定 v121 `plugin-contributions/prepared.ts:38` 和 `api.ts:token` | 原消费者接受 personal 或 org 当前 membership，API 核对 issuer/sub/ctx 与当前身份；不能仅因渠道叫“个人社区”就推断只允许 personal，并误报组织成员可进入为漏洞。 |
| 上传期间撤销会话 | `objects.ts:write` 的末尾复核；审计负向用例 `review-final.test.ts:74` | 在流式 EOF 前撤销当前会话，最终复核返回 401，不产生最终对象。 |
| commit 期间撤销投稿权 | commit 在验包、资料读取后 reauthenticate，并在同步 transaction 内 assertTarget；审计用例 `:81` | 异步资料阶段撤销 submitter，操作 failed，无新 receipt，不占新版本。 |
| 提审、审核和上架分离 | `commit/review/setListing/revoke`、`views.ts:marketAvailable`；C 19 项 service 测试 | succeeded receipt 的 outcome 仍是 submitted_for_review；批准不会自动上架，撤回或下架会使下载不可用。审核入口为受限本机 socket，无普通 HTTP 管理写入口。 |
| 持久回执 | `state.ts:validateState`、`views.ts:operationView`；现有幂等/重启/矛盾引用测试 | 正常重复 commit 及最新状态重启返回同一不可变回执；结构验证不等于旧备份撤权复核。 |

## 验证与限制

只在 A 的 `.codex-audit/plugin-market-review/` 执行；C 源文件只读。使用既有 Node 22 / pnpm / Vitest 和 C 已安装依赖的只读模块链接，没有安装依赖，没有启动 Electron/手机或实际企业资源。

```sh
cd /Users/horacejett/Documents/OLume-cloud-worktrees/account
PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" \
  pnpm exec vitest run --config .codex-audit/plugin-market-review/vitest.final.config.ts --maxWorkers=1
# 最终快照：C service 19 + package 10 + 审计 5 = 34 项。

# 完善旧会话清空/新登录对照后，只重跑变更的 5 项审计：
PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" \
  pnpm exec vitest run --config .codex-audit/plugin-market-review/vitest.final.config.ts \
  .codex-audit/plugin-market-review/review-final.test.ts --maxWorkers=1
# 5/5 复现/对照通过；没有重复累加测试数量。

PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" \
  pnpm exec vitest run --config .codex-audit/plugin-market-review/vitest.red.config.ts \
  .codex-audit/plugin-market-review/review-red.test.ts --maxWorkers=1
# 严格期待到期拒绝：2 失败 / 3 通过，退出码 1。
```

日志：`review-final-tests.log`、`review-guards-final.log`。审计用例 5 项中，2 项证明票据到期问题、1 项证明旧快照边界、2 项为撤权负向对照。C 原消费者构建、正式根宿主接线、真实 JWT/账号、完整冷备产物及 Windows/Linux 未在本审查中重跑，不能从这里宣称通过。首轮隔离测试因缺少本地 zod 解析链接未收集 service 文件；补充既有依赖只读链接后完整运行通过，与产品代码无关。


## 02:27 修复快照与独立复验

C 的 HEAD 仍为 `00fdcd5cbbab25e36b80343bffd27872e048ebcb`，修复位于未提交 WIP，不能只凭 HEAD 代表内容。北京时间 2026-11-03 02:27:01 冻结 70 个文件，复制前后散列一致；完整快照保存在 A 工作树 `.codex-audit/plugin-market-review/snapshot-fixed/`。

关键修复 `model.ts` SHA-256 为 `911ccb474c550cb1030ae16e458863a2052f3023af9046e2f3509c540e630310`。上传在异步 profile 前后以及 rename 前同步重新读取操作并核对期限、父期限、当前 session、awaiting_upload 和目标；下载在异步身份复核及字节读取后重新核对期限和可下载性。每次进程启动生成 bootId，旧上传/下载票据不会跨重启复用，持久 operation 和 receipt 不含此临时期限限制。

- 原两项严格红测均转绿，上传结束前撤销会话与 commit 中撤销提交权两项对照保持通过。
- 最新状态重启保留版本撤回；旧票据因启动代次变化返回 DOWNLOAD_EXPIRED。恢复旧市场快照也不能复活旧票据；新登录对旧快照中版本的访问仍取决于切入前撤权核对，不能靠 bootId 自动恢复外部事实。
- PUT 已完整落盘但响应未知：重启、换当前会话后，同键 prepare 返回同一 operation 和新票据；无需重传即可 commit，只有一个 operation/release。
- commit 成功但响应未知：重启并换会话后，查询及再次 commit 返回原回执，只有一个 operation/release。

C 的固定快照服务测试 29/29 通过；独立审计最初 5/5、补充上述两项后 7/7 通过（日志 `review-fixed-final.log`、`review-recovery-final.log`）。不把反复执行的数量累计。CLI/控制合同保持固定：review-cli.ts SHA-256 `69a50d6b54382544a4cdf475ac32ba829390ec02fb44feb987751697421e1a76`，review-control.ts SHA-256 `3ea55bca5cad0a0af7af4b526acdbf9361b1a42ffb5a5e2996f4322878f094fb`。

持久证据：同目录 `plugin-market-review/manifest.json` 记录前后关键散列与结果，`plugin-market-review/review.test.ts` 为 7 项最小复验，引用整合后的正式 services/plugin-market 实现，不携带大型源码快照。根整合 C 后可用仓库既有 Vitest 执行：

```sh
pnpm exec vitest run --config docs/upstream-parity/plugin-market-review/vitest.config.ts --maxWorkers=1
```

原红测按快照运行的命令和日志仍在 ignored 审计目录。首次收集修复快照时遗漏 C 新增的 reservedId.ts，补齐全部 70 个源文件后重跑；这是快照准备错误，不记为产品失败。未修改 C 的代码，未启动实际服务或原生应用，未执行生产审核。

## 已提交版本最终复验

2026-11-03 02:44 针对根已合入的准确 commit `6cc10046b93762da8233fdc07acba2cb190cc1ab`，通过 Git 对象独立提取 70 个相关文件，按同一 7 项用例再次复验，**7/7 通过**。证据为 `.codex-audit/plugin-market-review/manifest-6cc.json` 与 `review-6cc.log`；不依赖持续变化的工作文件。该 commit 的 review-cli/control SHA 与上文冻结合同完全一致。该结果补足提交级证据，不替代根实际 PKCE、发布 bundle、Ubuntu、完整备份或安装委派验收。
