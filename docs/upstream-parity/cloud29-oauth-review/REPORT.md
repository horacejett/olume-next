# cloud29 OAuth 配置、冷备与 SkillHub Nginx 独立审查

核验日期：2026-11-03。审查者在独立 `codex/market-admin` 工作树执行；根工作树只读，无真实 OAuth 请求、凭据读取、服务安装或生产切换。本报告固定29，不倒写后续30的修改。

## 结论

发现一项可复现的验收覆盖缺口：**完整部署烟测不能识别 OAuth 恢复环境回指原配置文件**。故意删除恢复文件、改回原文件后，烟测仍输出 `passed`。建议在恢复启动前断言规范化后的目标路径，并移除合成原文件；对照用例证明该断言可以拒绝同一故障。

未发现本次审查范围内的运行时或冷备实现阻断缺陷。既有60项测试、新增3项独立用例通过；移除原 OAuth 配置后的完整独立发布物演练通过。64 KiB 大小限制差异的早期猜测已排除：运行时和冷备 `smallEntry()` 都使用65536字节上限，精确边界和超限已实际测试。

**本结果不代表真实飞书/Jira应用可用，也不代表已部署29。** 调用仅为合成响应或真实回环 HTTP，正式服务商注册、秘密、回调和授权仍未验证。协调者提供的状态为实际服务仍26。

## 冻结来源

| 项目 | 固定证据 |
| --- | --- |
| 冻结时间 | `2026-11-02T20:11:45.263566+00:00` |
| 原根 HEAD | `fd39e9fd9205db27b67cf280fa82ecdf2dbe65cf` 加当时15个改动/新文件，见 `snapshot.patch` |
| 完整快照 | 1032个文件；完整清单 SHA-256 `ddfd089306cfe4f843ad8a60fb81db8ec37c0988832a8d3fe7b194ca2b16833a` |
| 本报告指纹清单 | `snapshot.json`，101个专项源码、测试与配置文件 |
| 根29提交 | `78a036cbc742625867e5a65f0ccb20566ddbd290` |
| 与根29的对应 | 101个文件中99个逐字节一致；仅根 `package.json` 与配置说明文档不同；所审生产实现和测试一致 |
| 上游边界 | Cindy v121 `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；既有消费者映射见 `../oauth-broker-2026-11-03.md` |

`snapshot.patch` 还原冻结时的未提交候选；`snapshot.json` 保留原状态和每个专项文件的 SHA-256。完整源副本和原始日志仅位于本工作树 `.codex-audit/cloud29-oauth-review-2026-11-03/`。测试只新增 `audit-*` 文件，不修改冻结实现。

冻结快照的包版本仍是 `0.1.28`。嵌套于审查工作树构建时，构建器从祖先仓库取得 `96e76df...` / `sourceDirty:false`；这**不是冻结源码的来源证明**，也不是根29干净同包验证。本报告使用冻结清单与逐文件匹配建立源码关联，明确不将本地140文件审查产物冒充根29发布包。协调者提供的根29 macOS/Ubuntu验证属于其他执行者证据。

## 行为与源码映射

| 行为 | 源码路径 | 验证与实施状态 |
| --- | --- | --- |
| 服务身份、区域、固定app与回调白名单 | `services/oauth-broker/config.ts:13`、`:43`；`transport.ts` | 既有配置测试4项；新增配置落盘变更前后请求验证。服务端私有实现不可见，属 `intentional-divergence` 的受控宿主配置，不声称移植未知后端 |
| 每次按当前个人membership准入 | `config.ts:72`；`runtime.ts:68`；账户 `sessions.ts` | 既有真实PKCE/JWT测试拒绝普通未准入会员、内部sub/组织/跨区；新增冷恢复前后同一membership调用。保持原broker异步操作前后会话复验 |
| 安全读取及锁边界 | `config.ts:56`；`runtime.ts:49`；`server.ts:13` | 校验先于账户锁；配置与库注入互斥；既有文件/权限/链接及启动失败测试；新增65536/65537边界 |
| 配置稳定直到重启 | `config.ts:78`；`transport.ts:copyProfile` | 新增运行中改文件后仍使用旧app/旧准入，重启后新app/新准入整体生效 |
| 显式秘密随冷备加密及恢复 | `scripts/full-backup.mjs:21`、`:298`、`:308`、`:335`、`:526` | 既有密文无明文秘密、0600恢复、身份验证；新增去掉原文件后仅用恢复env登录并真实回环换取合成token；旧会话401 |
| 超限/损坏配置失败与清理 | `full-backup.mjs:308`及CLI错误出口 | 新增超限无COMPLETE且源锁释放，损坏JSON CLI不回显秘密/路径；65536合法配置可备份、验包、恢复 |
| 独立发布物恢复验收 | `apps/account-service/scripts/deployment-smoke.mjs:728`、`:744` | 原有实现存在下述覆盖缺口；审查用加强变体通过；根修复状态在本冻结版记为 `not-started` |
| SkillHub上传代理 | `deploy/alicloud/nginx-skillhub-cloud.conf:55`；`services/skillhub-cloud/packageLimits.ts` | 静态核对新增200MiB段、继承流式设置、服务端限额一致；本机不声称通过真实nginx语法 |
| Nginx受控替换 | `deploy/alicloud/install-skillhub-upload-nginx.sh` | Shell语法及两端SHA核对通过；本机8个GNU工具集成用例跳过；不声称已安装 |

## 唯一发现：烟测可能接受原文件回退

位置：冻结 `apps/account-service/scripts/deployment-smoke.mjs:728-729`。恢复后的env与原env合并启动，原 OAuth 文件始终留在合成临时目录。随后只验证登录用户得到Jira403/飞书503，没有确认读取的配置位于恢复目录。

复现步骤全部在独立合成目录：

1. 运行原完整冷备流程，生成合法恢复文件。
2. 在第一次恢复启动前删除 `recovered.OLUME_OAUTH_BROKER_CONFIG_FILE` 指向的文件。
3. 将该变量故意设回 `env.OLUME_OAUTH_BROKER_CONFIG_FILE`。
4. 保留原烟测的其余校验和所有实现不变。

观察：完整烟测退出0、`status:passed`，错误恢复路径未被识别。`smoke-coverage.mjs ... fallback` 因期望该故障被拒绝而退出1，保留为本报告红测。该问题是**验收覆盖缺口**，不是已证明的恢复实现故障；原冷备单测另有路径/内容断言，新增独立用例也证实实际实现正确。

最小建议仅改合成烟测：从 `node:fs/promises` 导入 `realpath`，在第一次恢复启动前加入：

```js
assert.equal(recovered.OLUME_OAUTH_BROKER_CONFIG_FILE,
  path.join(await realpath(target), 'config/oauth-broker.json'));
await rm(env.OLUME_OAUTH_BROKER_CONFIG_FILE);
```

macOS `/tmp` 会规范化为 `/private/tmp`，因此应比较 `realpath(target)`；直接比较未规范化路径会造成审查用例误报。加强后的完整正向烟测通过。同一故障加上该断言的 `guarded` 对照在恢复阶段拒绝，覆盖检查通过。未将建议写入根实现或原烟测。

## 验证结果与复现

运行环境：macOS arm64，Node `22.22.3`、Vitest `3.2.7`、TypeScript `5.9.3`，复用既有依赖，无安装。源码编译不启动Electron。

| 验证 | 结果 |
| --- | --- |
| `services/oauth-broker/config.test.ts`、`services/runtime.test.ts`、`services/full-backup.test.ts` | 60/60通过，26.57秒 |
| 审查新增 `audit-oauth-backup.test.ts`、`audit-oauth-runtime.test.ts` | 3/3通过，3.88秒 |
| 根及账户服务两套 `tsc -p ...` | 均退出0，包含生成的独立TypeScript用例 |
| `audit-oauth-detached-smoke.mjs --cloud --release ...` | 完整发布物演练通过；原OAuth文件已移除 |
| `audit-oauth-fallback-smoke.mjs --cloud --release ...` | 错误被接受，退出0，构成覆盖缺口证据 |
| `smoke-coverage.mjs ... fallback` | 预期红测退出1；断言指出错误被接受 |
| `smoke-coverage.mjs ... guarded` | 通过；确认故障在完整冷备恢复阶段被建议断言拒绝 |
| Nginx Shell语法、原/新候选SHA、只新增技能段和200MiB匹配 | 通过 |
| macOS运行 `test_skillhub_upload_nginx.py` | 8项全部跳过，不能记作通过 |

准备独立源码副本：在 `fd39e9f...` 上应用 `snapshot.patch`，使用既有依赖；或使用已保留冻结副本。先运行本目录的生成器，它核对101个指纹并拒绝修改根工作树：

```sh
node docs/upstream-parity/cloud29-oauth-review/prepare-tests.mjs /绝对路径/隔离源码副本
```

然后在副本中运行：

```sh
node node_modules/vitest/vitest.mjs run --config audit.vitest.config.ts services/oauth-broker/config.test.ts services/runtime.test.ts services/full-backup.test.ts
node node_modules/vitest/vitest.mjs run --config audit.vitest.config.ts services/audit-oauth-backup.test.ts services/audit-oauth-runtime.test.ts
node node_modules/typescript/bin/tsc -p tsconfig.json
node node_modules/typescript/bin/tsc -p apps/account-service/tsconfig.json
node scripts/build-release.mjs /绝对路径/新的审查产物目录
node apps/account-service/scripts/audit-oauth-detached-smoke.mjs --cloud --release /绝对路径/审查产物目录
sh -n deploy/alicloud/install-skillhub-upload-nginx.sh
python3 -B deploy/alicloud/test_skillhub_upload_nginx.py
```

在本审查工作树执行红测与对照：

```sh
node docs/upstream-parity/cloud29-oauth-review/smoke-coverage.mjs /绝对路径/隔离源码副本 /绝对路径/审查产物目录 fallback
node docs/upstream-parity/cloud29-oauth-review/smoke-coverage.mjs /绝对路径/隔离源码副本 /绝对路径/审查产物目录 guarded
```

生成器仅复用既有fixture前缀，给冷备fixture的runtime调用补上传真实server同名 `oauthConfigurationFile` 参数。没有修改生产实现，也没有改写原消费者测试。新增运行时配置切换用例使用合成Response；冷恢复授权用例经过真实回环HTTP，禁止其他网络地址。按code-simplifier做了有限可读性复核：保留3个行为用例，复用已有真实登录/备份夹具，未增加生产抽象或运行时依赖。

## Nginx前置条件及未验证项

SkillHub安装器要求当前配置为市场128MiB版，SHA-256 `e08a7996fdd7b4e06d37b51b7425717877a1b798304677254de70d49bdb540fd`；候选SHA为 `0d4deeac93dcf917ebbc7b43254553b20d0f948d85a65ded90503224a27e8849`。移除唯一技能上传段后，候选逐字节等于市场配置。它不是可以直接覆盖任意现状的安装器，实际26环境若尚未安装市场候选会被哈希门禁拒绝。

本机没有nginx，未执行真实TLS端口、代理超时、200MiB网络上传、真实systemd或特权安装。协调者报告的Ubuntu代理16项测试及高端口nginx语法通过，仅作为其提供的证据，不计入本审查实测数量。Windows/Linux的完整运行时与恢复本轮未亲自执行；未测真实第三方平台政策与账号授权。根30计划修复覆盖缺口，须以30自己的新冻结和结果验收，不能将本报告红测改写为29已经修复。
