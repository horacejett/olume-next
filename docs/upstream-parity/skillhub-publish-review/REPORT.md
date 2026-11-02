# SkillHub 发布恢复独立预审与固定提交复验

核验日期：2026-11-03。D 工作树只读，执行限于审查工作树的冻结副本、临时合成技能、模拟网络及真实回环 HTTP。未启动 Electron、读取真实技能/凭据/userData，未开放正式 SkillHub 端点。

## 结论

**固定提交 `97e9d32f8c6e59f1bf300a6bb64064932dd15da3` 已通过本轮独立复验，三个发现均关闭。** 初始候选三个红测保留；修复后 253 项相关/独立测试通过，真实回环 HTTP 6 项通过、2 项历史反向断言跳过，初始与最终桌面类型检查均通过。此结论限定发布恢复审查范围，不代表正式市场或跨平台应用已验收。

初始四组既有测试 108/108 通过。三个红测分别覆盖双读取之间的用户编辑、取得回执锁前取消、旧 init 的迟到 401 跨账号重试，均未被这 108 项覆盖。通过项和缺口分开保留，不用总数替代行为结论。

本次先审未提交候选，再从 D 最终 Git commit 重建独立副本，复跑自己的原用例。只提交审查材料，不修改候选实现、根版本或公共状态文档。

## 固定来源

| 项目           | 固定值                                                                                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D 候选工作树   | `OLume-next-worktrees/feature-parity`，HEAD `900746b738fca9325ea71829c54e74b3e745752c` 加当时 27 个变更文件                                                                   |
| 冻结时刻       | `2026-11-02T20:37:24.148429+00:00`，北京时间 11 月 3 日 04:37                                                                                                                 |
| 完整源码清单   | 15,714 文件，清单 SHA-256 `3cbe0e82761969a59f10b30e5920855e5bc33ddf7b9d437992a545d5c3402dd6`                                                                                  |
| 专项清单与补丁 | `snapshot.json` 的 54 文件；`snapshot.patch` 从上述 HEAD 重建实际冻结字节，包含 staged 和 unstaged 内容                                                                       |
| 公开客户端来源 | [makecindy/cindy](https://github.com/makecindy/cindy)，v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；身份/版本沿用 2026-11-02 已核验基线，不另称“最新版” |
| 服务端合同参考 | C `af4c2071c8f0ce964be457b74ccc0b5077da1533` 的 `services/skillhub-cloud/repository.ts`；初始静态确认 init 副作用；最终从该固定对象构建服务端执行 HTTP                        |

冻结前后核对 D HEAD、状态及全部文件散列一致。用 A 自有临时 Git index 从 HEAD 应用补丁，再读取 index 对象，54 项散列全部匹配；没有触碰 D 或根的 index。完整源码、原始日志和全清单留在 `.codex-audit/skillhub-publish-review-2026-11-03/initial/`。

已核对 `900746b7` 的 `publishService.ts` 与固定 v121 完全同字节。以下三项涉及的旧双读取、较晚设置 current、init 静态 body 结构均已有来源；本报告保留初始候选中的缺陷记录，**不声称全部由本次恢复功能新引入**。补丁保留来源和根 LICENSE/NOTICE；未复制不明私有后端实现。

## 初始缺陷记录（最终已关闭）

### F1：两次读取之间的用户编辑会被失败回滚删除（P0）

源码：`apps/desktop/src/main/skillhub/publishService.ts:399–404`、版本更新函数 `:115–125`、回滚 `:740–755`。行号基于冻结副本。

`publishCurrent` 先把 SKILL.md 的原文 A 保存为回滚内容；`updateSkillMdVersion` 又读取一次。若用户在两次读取之间原地保存正文 B，版本更新会基于 B 写入新版本。随后 commit 回包丢失，回滚检测到同 inode 且磁盘字节等于本次写入结果，因而恢复旧 A，删除用户 B 中的新正文。

独立用例在第一次真实异步读取返回后保存一行合成新正文，再让真实版本更新、打包和回执准备继续，模拟 commit 丢响应。结果为 `PUBLISH_RECOVERY_REQUIRED`，commit 1 次，但用户新增正文消失。现有测试仅覆盖本次版本写入之后、commit 等待期间的编辑/替换，不能覆盖此窗口。

修复方向：回滚原文、写入结果和文件身份必须来自同一次受保护读取；写前发现字节或身份变化就中止，避免用较早的独立快照回滚较晚的内容。保留当前针对写后编辑的保护，并加入该时序的 BDD。未在 D 中实施修复。

### F2：回执锁获取前的取消被忽略，仍完成上传和 commit（P1）

源码：`publishService.ts:234–260`、`:343–345`；`publishReceipts.ts:60–63`。

公开 `publish()` 先异步取得回执锁，直到内层 `publishCurrent()` 通过身份检查后才设置 `this.current`。`cancel()` 只中止 `this.current` 的 controller，因此这段时间的取消不会被记住。

最小复现为 `const pending = service.publish(params); service.cancel(); await pending`。实际结果 `success: true`，init、上传和 commit 各 1 次；预期取消且三者均为 0。这里使用真实异步文件锁，没有人为计时或虚构慢身份服务。当前 `currentSkillhubIdentityPolicy()` 实际为同步读取；真实等待发生在文件锁等 await 边界。

用户入口为 `PublishDialog.tsx:829–836` 先进入 working 再调用发布 IPC，`:870–875` 的取消会调用 cancelPublish 并关闭弹窗；`registerIpc.ts:1033/1039` 直连同一服务。文件系统等待时可落入该窗口。本轮只核验源码/服务行为，没有冒充真实 UI 点击验收。

修复方向：在公开入口首次 await 前登记本次操作和取消信号，锁获取及内层执行复用该信号，并保证失败清理不影响其他操作。不得在内层另建 controller 丢失早期取消。

### F3：旧 init 的迟到 401 会用新账号重发旧请求（P1）

源码：`publishService.ts:461–466`，`serverApiClient.ts:104–119/156–165`；对照已保护的 commit `publishService.ts:652–657`。

init 使用静态 `body`，自动 401 重试前不复核原操作身份。独立用例模拟 A 的 init 已发出、其 401 回包前 B 已登录；随后 B 的正常 refresh 成功。真实 `serverApiClient` 第二次发送相同旧请求时使用 `Bearer synthetic-owner-b`。这不是假设 authManager 会接受一次被换号打断的旧 refresh：真实 refresh 会拒绝自身 epoch 改变；本例换号发生在它开始之前。

后置检查能阻止上传和 commit，测试确认二者均为 0，不能写成“技能已发布给错误账号”。但旧 slug/version 已在 B 身份下发送一次写请求。固定 C 合同中的 `repository.init` 会创建归属 B 的上传记录并占用未决上传额度，因此不能把它当无副作用读取。本轮只静态确认这一服务端影响，没有实际服务端持久化执行。

修复方向：init 与普通/恢复 commit 一样，在每次实际发送前通过 `bodyFactory` 检查原 owner generation、端点、执行授权及取消信号；被拒绝时返回取消，不重发旧请求。保留“确认 commit 成功后不得改报取消”的既有语义。

## 行为与源码映射

| 行为/来源                                           | 候选链路                                                                            | 实施状态                 | 预审证据与缺口                                                                                                     |
| --------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| v121 PublishDialog → preload → IPC → publishService | 同路径 UI/桥接/服务；`recoverPending` 新参数                                        | `adapted-port`           | 入口源码可达；原生应用未运行                                                                                       |
| v121 打包、init、PUT、commit、快照和 registry       | `zipPacker.ts`、`folderHash.ts`、`publishService.ts`、`snapshot.ts`、`registry/`    | `adapted-port`           | 初始既有测试通过；F1/F2/F3 在最终复验关闭                                                                          |
| 新增持久未决操作与明确恢复                          | `publishReceipts.ts` → ownerScopedUserDataPath → atomicWriteFile / crossProcessLock | `intentional-divergence` | 本地有界 JSON；32 条、单请求 256 KiB、存储 9 MiB；损坏、重复或锁失败拒绝继续；不是私有上游服务端直接移植           |
| 未知 commit 结果                                    | `pendingCommitErrorCode`、回执准备及重放                                            | `intentional-divergence` | 原 ossKey/body 持久化；明确恢复才重放，不把新表单/新目录内容混入旧请求；普通重试不能重新 init/上传                 |
| 明确拒绝与清理                                      | `isDefinitiveCommitRejection`、`PublishReceipts.clear`                              | `intentional-divergence` | 明确业务拒绝清理；401/403/408/429、5xx、网络/超时保持未知；空集合写盘避免旧备份复活；成功后清理失败不改报失败      |
| owner/endpoint/Agent 授权                           | `activeOwnerScopeKey`、`execution.isCurrent`、`agentTools.ts:isAuthorized`          | `adapted-port`           | 回执绑定 owner/author/endpoint，commit 每次实际发送前复核；初始 F3 遗漏已由最终 init bodyFactory 修复              |
| 取消和本地回滚                                      | `cancel()`、finally 的 identity/bytes 对比                                          | `adapted-port`           | commit 在途取消保留未知结果；写后修改保留；初始 F1/F2 窗口已在最终提交补齐                                         |
| 恢复后的本地状态与后台轮询                          | 恢复分支 `:387–392`、`startScanPoll`                                                | `intentional-divergence` | 恢复只确认原云端操作，不写本地版本/快照/registry；后台进度按原 owner fencing；不得用恢复成功宣称当前本地内容已上传 |

上表描述初始实现采用方式和当时缺口，最终三项关闭证据见后文，不代表所有平台行为已验收。已知 gray-matter 缓存修复已经出现在冻结源码中，未作为新增问题；总控已提示的浏览器 fixture Toast 容器问题也不作为本轮新增发现。

## 验证与复现

使用既有 Node 22.22.3、Vitest 3.2.7、TypeScript 5.9.3，无安装。依赖逐包链接到现有包；workspace 源码指向冻结副本。首轮类型检查因隔离副本漏接 browser-control-runtime 局部依赖，出现 3 处 undici/ipaddr 类型不一致；修正副本内依赖链接后重跑，不将该夹具错误报作产品缺陷。最终命令结果见 `results.json`。 `initial-red.txt` / `final-original.txt` 仅清理日志行尾空白；原始日志及其散列保持在审查目录。统一 diff 补丁的空白上下文按格式原样保留。

在独立目录解包固定 HEAD，应用 `snapshot.patch`，使用已有锁定依赖，再从审查仓库运行：

```sh
node docs/upstream-parity/skillhub-publish-review/prepare-tests.mjs /绝对路径/隔离源码副本
```

生成器先检查 54 项源码散列，只新增独立测试和本地 Vitest 配置；拒绝覆盖不匹配文件或写入已知工作树。进入副本 `apps/desktop`：

```sh
node ../../node_modules/vitest/vitest.mjs run --config audit.vitest.config.ts src/main/skillhub/__tests__/publishRecovery.test.ts src/main/skillhub/__tests__/publishService.test.ts src/main/skillhub/__tests__/publishServiceOwner.test.ts src/main/__tests__/serverApiClient.test.ts src/main/skillhub/__tests__/agentTools.test.ts src/main/skillhub/__tests__/registerIpcUsage.test.ts src/renderer/features/skillhub/__tests__/PublishDialog.feedback.test.tsx
node ../../node_modules/vitest/vitest.mjs run --config audit.vitest.config.ts src/main/skillhub/__tests__/auditPublishRecovery.test.ts
NODE_OPTIONS=--max-old-space-size=12288 node ../../node_modules/typescript/bin/tsc --noEmit --allowImportingTsExtensions -p tsconfig.json
```

在初始快照，独立红测第二条命令应退出 1；保留它用于前后对照。`recovery.case.ts` 复用原测试的临时目录、真实打包/锁/回执和清理逻辑，仅增加三个行为用例；无 resetModules、定时 sleep 或生产抽象。按 code-simplifier 做了范围内复核，未接管 D 修复。

## 固定提交复验与关闭证据

最终客户端：`97e9d32f8c6e59f1bf300a6bb64064932dd15da3`。`final-snapshot.json` 固定 55 个专项文件，完整 15,714 文件清单 SHA-256 为 `d94a7b775307d3b45040ba26944f69853f20dbfcc7576d1bb14016649a2e32cf`。最终全部文件与对应 Git blob 校验一致；git archive 的 export-ignore 漏掉一个不相关移动端构建脚本，已从同一 commit 对象补回并重新校验，没有使用工作树浮动内容。

与初始冻结快照相比，源码只变化四个文件：publishService、两份发布测试、整合报告，见 `final-comparison.json`。回执存储、owner scope、UI/IPC 与其他接线保持同字节；生产差异集中在三个修复，不混入其他服务改动。

| 发现    | 固定提交实现                                                                                                 | 独立关闭证据                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| F1 / P0 | `publishService.ts:138–157` 用同一 before/after/dev/ino 记录更新与回滚；读取后、写入前检查当前文件身份和字节 | 保留初始夹具和相同编辑注入点；修改后的正文完整保留，init/上传/commit 均为 0。写后编辑/替换原测试继续通过 |
| F2 / P1 | `:286–308` 在首个 await 前登记 current，锁与内层复用同一取消句柄，外层 finally 负责清理                      | 原独立用例不改，立即 cancel 得到 CANCELLED，init/上传/commit 均为 0                                      |
| F3 / P1 | `:485–493` 为 init 添加带 isCancelled 守卫的 bodyFactory，每次实际请求及 401 重试都会执行                    | 原独立用例不改，只有 A 的首次请求；B 的 Authorization 从未发送，上传/commit 均为 0                       |

先将三个独立用例和**初始 fixture**逐字复制到固定提交副本，原样执行结果为 2 通过、1 失败。唯一失败是 F1 仍要求“commit 已发送、返回 PUBLISH_RECOVERY_REQUIRED”，新实现已在写前拒绝并返回 INTERNAL；不是新正文丢失。保留此次原样输出作为证据。

依总控明确允许的更早拒绝语义，仅通过 `prewrite-expectation.patch` 调整 F1 的结果/计数断言：要求失败，并把 init/上传/commit 都收紧为 0；**编辑注入、正文完全相等检查以及 F2/F3 全部断言保持原样**。然后三项全部通过，且与相关七组测试一起 253/253、0 跳过。没有采用 D 新写的回归用例来替代这三个独立用例；D 的五个新增测试另计在 250 项既有测试内。

真实回环 HTTP 复验从固定客户端 commit 与 C 固定 commit 构建，运行 D 的消费者脚本：五项原 HTTP 场景加一项“服务重启、新 Node 进程显式恢复”，共 6 项通过。2 项跳过分别是原消费者和旧附加用例的“无法恢复”历史断言，被固定恢复场景替代；不是环境缺失跳过。恢复验证包括只保留原 release、只上传一次、保留后来本地编辑；测试展示名沿用 v121，但实际构建源是上述 D commit，47 个源码文件均按 Git blob 校验，来源清单见 `consumer-source.json`。

HTTP 首轮因副本嵌套在 A 的仓库内，构建器调用 git ls-tree 时带入子目录前缀，来源清单为空。虽副本字节已与最终 commit 一致，仍不把这轮当作固定消费者证据。只对本次审查命令显式设置 GIT_DIR 为 A 的已有 Git 对象目录、GIT_WORK_TREE 为最终副本，确认 ls-tree 返回 15,714 文件后重跑，得到 47 个实际 pinned 输入及其散列；未修改构建器、D 或 C 工作树。最终复现目录若也是另一仓库的子目录，须同样指定只读 Git 对象根与该副本工作树，不能接受空的来源清单。

复现最终阶段时，直接从 `97e9d32f...` 建立隔离副本（不要应用初始 snapshot.patch）：

```sh
node docs/upstream-parity/skillhub-publish-review/prepare-tests.mjs /绝对路径/最终副本 --final
# 先运行原独立用例，预期 2 通过、1 因更早拒绝而失败；然后仅在最终副本应用：
git apply /审查仓库/docs/upstream-parity/skillhub-publish-review/prewrite-expectation.patch
```

之后执行前文三条测试/类型命令；可把独立测试加到同一 Vitest 命令，合计 253 项。HTTP 复验在最终副本根目录运行：

```sh
GIT_DIR=/绝对路径/含固定对象的git目录 GIT_WORK_TREE=/绝对路径/最终副本 OLUME_CLOUD_SOURCE=/绝对路径/含固定C对象和已有依赖的云仓 OLUME_SKILLHUB_CLIENT_COMMIT=97e9d32f8c6e59f1bf300a6bb64064932dd15da3 OLUME_SKILLHUB_RECOVERY_FIXED=1 node apps/desktop/scripts/fixtures/skillhub/run-consumer-review.mjs
```

三项关闭只对应已复现时序；没有据此声称能对任意不合作外部进程提供文件系统事务。正式端点保持关闭，发布启用仍由总控决定。

未验证：Electron/真实 UI、真实账号与技能、生产服务部署、Linux/Windows 运行与打包。已验证的 HTTP 持久化/重启恢复使用合成服务与本地回环，不等于生产云或原生应用验收。macOS 的验证仅指上述合成服务/文件测试，不等于 macOS 应用实测；不得外推为全平台或正式市场已可启用。
