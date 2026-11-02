# namespace 技能、兼容错误日志与 descriptor 复用独立审查

核验日期：2026-11-03。候选 `46689aac7cecb6f089503acc2831a4e0f9745352`，父提交 `97e9d32f8c6e59f1bf300a6bb64064932dd15da3`。D 工作树只读，所有执行在 A 的隔离副本和合成临时目录中。

## 结论

本轮三个指定消费链未发现新的 P0/P1 缺陷。桌面相关 381 项、核心扫描 51 项、独立组合 3 项及原项目根推导 1 项通过，合计 436 项、无跳过；桌面（含新增独立测试）及 maker-core 两项类型检查均通过；不包含此前客户端 47 的全量验收，不把 D 自测计数算作本轮独立执行。

三项独立验证确认：同名 namespace 技能保持不同物理身份及授权；外部导入只授权链接、改指向后旧授权失效；用户同名技能不能继承内置身份或禁用状态，下一次请求会拒绝损坏 bundle 的官方身份。owner、归档和本地技能边界沿原实现保留，相关 IPC 回归通过。完整 v121 对齐仍为部分完成，范围外差异与未实测项如下保留。

## 固定来源和范围

- 上游：[makecindy/cindy](https://github.com/makecindy/cindy)，v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。总控报告 2026-11-03 05:02:57 官方复核仍为该正式版；本专项固定该对象，不引入未发布 main。LICENSE blob 为 `d645695673349e3947e8e5ae42332d0ac3164cd7`。
- 上游特性来源：expectedErrors `8fd7953687a1964f37f2b1118e8794ce24742b21`；descriptor `849315e54bc89c5e8a9dd9c06a785b7b6a82b2fd`；namespace `77d7b4e3f696ab605a26dc07acb5b024a46c51bb`，实现按最终 v121 校验，包含后续排序、同名优先和 junction 修正。
- 固定候选完整 15,716 文件均按 Git blob 校验；全清单 SHA-256 `9440e7f4cb0ef6da42559da776b0fab80a206a49a198a6e33fe737cbf8b07d39`。archive 忽略的一个移动端构建脚本从同一 Git 对象补回后再核对，不混入工作树浮动字节。
- `snapshot.json` 保存 59 个专项文件的散列；`source-comparison.json` 逐项记录本批 33 个变更文件与固定上游的散列，18 个文件完全一致。其他文件为边界适配、测试/帮助增量或保留旧有差异，不能笼统标为整文件直接移植。
- 冻结目录 `.codex-audit/namespace-descriptor-review-2026-11-03/candidate/` 保存源码、完整清单与原始日志。依赖仅逐包链接既有安装，workspace 源码指向该副本，没有安装或升级。

## 行为、源码及验收映射

| 行为                        | 实际链路与采用方式                                                                                                                   | 独立核对                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 预期兼容错误日志            | `organizationAccountUsage → serverApiClient`，`adapted-port`                                                                         | 404 / 精确 501 仅选择 debug，仍抛同一异常；401 刷新、其他错误、redaction 和空端点拒绝不变。原 API 28 项及配额 facade 3 项通过                                                                 |
| 一层 namespace 发现         | maker-core shared customization / palette / remote scanner / skill-scan-limits 与 Pi customization，均 `direct-port`                 | 实现及多份原测试与 v121 同字节。只扫描直接项和一层 namespace，不进入技能资源的下一层，不递归 namespace symlink/junction；直接技能即使叫 dist 仍可发现                                         |
| 实际引擎与主进程入口        | Pi project-resource-cli、bootstrap 的 workspace:scan-slash-commands，`adapted-port`                                                  | namespace hunks 对齐原实现；保留其他已存在行为。Pi 物理项目根约束与参数预算原测试通过；bootstrap 源码/类型检查，未运行真实窗口                                                                |
| 投影、兼容链接和 Learn 索引 | `shared-global-skills`、`learn-host/skillsIndex`，均 `direct-port`                                                                   | 原冲突/排序/移动后断链测试通过；独立用例补实际 Pi 扫描→列表投影→Main grant 的同名 namespace 组合                                                                                              |
| 本地读写与删除目标          | `scanner`、`localSkillTarget` 为 `direct-port`，下游 skillListProjection / skillScanGrants / registerIpc / installService 保持原实现 | namespace 目录不成为删除实体；同目录另一个技能的字节由原真实临时文件卸载测试保护。独立导入用例确认仅链接可删，retarget 后旧 grant 和物理身份快照均拒绝                                        |
| descriptor 同步复用         | `activationPreferences` helper `direct-port`；maker-ipc 列表调用点 `adapted-port`                                                    | 先调用真实 builtInSkillDescriptors 检查 manifest/活动链接/目录哈希，紧接同步 readDisabledSkillPaths 与列表投影，中间无 await。不建立跨请求缓存，不从名称或 renderer 字段认定内置身份          |
| owner、项目和归档边界       | bootstrap → listAllowedSkillhubProjectRoots → registerIpc scan/read/rename/uninstall                                                 | 原实现与父提交无差异。实际 sender/owner generation、异步过期 grant、最后活动项目消失后的拒绝由 IPC 原测试覆盖；归档筛选按 SQL 明确要求 active + project + 非 remoteHost。未执行真实用户数据库 |
| 内置和普通同名技能          | builtInSkillDescriptors → activeCindyBuiltInAgentSkills → activationPreferences                                                      | 原完整性/替换/品牌目录测试通过；独立用例验证伪造 builtIn:true 被清除，禁用官方 Learn 不影响 namespace 用户 Learn，修改官方文件后新快照为空                                                    |

本批 `publisher`、`publishReceipts`、`appSessionState`、`allowedProjectRoots`、SkillHub `registerIpc`、内置 descriptor 验证器与父提交逐字节一致，没有重写旧 owner/归档或发布恢复保护。对内置信任的复用仅发生在主进程验证之后的同一同步处理段；`readDisabledSkillPaths` 本身不是一个允许 renderer 提交任意 descriptor 的 IPC。

## 三项新增独立行为

`independent.test.ts` 仅生成到隔离副本，不修改原测试。外部 Electron、registry 和 worker 启动边界用替身；Pi 文件扫描、列表投影、grant、路径身份、内置 materialization/校验和偏好文件使用真实实现。合成 bundle 的准备阶段将跨进程锁替换为立即执行回调，因此独立用例不验证跨进程互斥。

1. **同名物理身份与 namespace 遍历**：直接 echo、@alpha/echo、@beta/echo 共三份真实目录，加一个指向外部 namespace 的链接。只出现三项、ID/sourceKey 各三份，均要求 sourceKey；grant 和删除目标只落在三个技能目录，第一份 grant 不能读取第二份正文。外部 namespace 未被扫描。
2. **导入边界与旧快照撤销**：namespace 下的叶子链接指向另一个带 `.agents/skills` 布局的 checkout。它仍是 import，operationPath 为链接、linkOnly=true，不因目标目录形状而取得其所有权。将链接改指向另一 checkout 后，旧 grant 与删除身份快照同时失效，两份真实正文保留。
3. **官方身份与用户偏好隔离**：实际合成 bundle 验证出三个 descriptors；给官方 Learn 和用户 namespace Learn 都塞入 builtIn:true。禁用官方项后用户项仍保留、伪造标记被剥离；篡改 bundle 正文后重新取得的 descriptors 为空，下一次列表没有任何官方身份标记。

第三项证明信任失效，不声称任意本地文件会从普通技能列表消失；未验证 descriptor 的普通技能仍依原本地路径/运行时边界处理，不能获得官方身份授权。

## 验证结果和复现

使用 Node 22.22.3、Vitest 3.2.7、TypeScript 5.9.3。精确命令、退出码、日志散列见 `results.json`。首轮 core 审查配置误引用不存在的包级 vitest.config，尚未执行测试即退出；改用该包原本的默认 node 环境并指定本地缓存后 51 项全部通过，原实现/原测试未变。

从固定 commit 建立隔离源码副本，使用既有锁定依赖，在审查仓库运行：

```sh
node docs/upstream-parity/namespace-descriptor-review/prepare-tests.mjs /绝对路径/隔离副本
```

生成器先核对 59 项散列，拒绝写已知工作树根或覆盖不同内容。然后在副本中按 results.json 的包目录执行原相关测试，以及：

```sh
# apps/desktop
node ../../node_modules/vitest/vitest.mjs run --config audit.vitest.config.ts src/main/skillhub/__tests__/auditNamespaceDescriptor.test.ts src/main/skillhub/__tests__/allowedProjectRoots.test.ts
NODE_OPTIONS=--max-old-space-size=12288 node ../../node_modules/typescript/bin/tsc --noEmit --allowImportingTsExtensions -p tsconfig.json
# packages/maker-core
node ../../node_modules/typescript/bin/tsc --noEmit
```

按 code-simplifier 做了范围内复核：只用两个简单夹具辅助函数，三个独立行为，无新增生产抽象、依赖、resetModules 或 sleep。独立测试文件用于只读审查隔离，避免接管 D 测试夹具和生产改动；未重复 47 的 HTTP、Chromium 或打包矩阵。

## 保留差异和未验证范围

- `serverApiClient` 保留 OLUME 空端点在 token/body/timer 前拒绝的自有守卫，属于 `adapted-port`，不回退旧服务。
- 组织配额的 dailyLimit/todaySpend 模型与 Pi 超长启动参数的分项诊断仍未整体对齐 v121（`not-started`，已有范围外缺口）。本批只移植 expectedErrors 和 namespace 相关行为；参数长度保护本身仍在，未删除本分支测试。
- 主进程 register/bootstrap、帮助和测试保留 OLUME 独立品牌与现有 owner 边界，未整文件覆盖回 Cindy。许可证、来源和原测试断言保持可追溯。
- macOS 实测限 Node 合成文件、软链和模拟 IPC；没有 Electron、真实技能/账号/userData、真实 SSH、生产端点或用户数据库操作。Windows/Linux 仅核对平台分支与原参数/路径测试，不声明原生运行或打包通过。
- namespace、descriptor 和日志三条指定链的本轮结论可供总控串行整合；不据此声称全应用已升级到 v121 或正式市场已启用。
