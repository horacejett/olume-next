# cloud30 语音配置、宿主与冷备独立审查

核验日期：2026-11-03。根工作树只读，所有执行在审查工作树的冻结副本中。没有修改实际服务、待装26材料、生产配置或真实凭据，没有麦克风、真实ASR或润色供应商调用。

## 结论

本轮独立重点是受控个人准入、配置文件与服务身份、持续会话撤权，以及全冷备只恢复配置、不恢复语音票据或额度状态。

在固定接线快照上，仅叠加C独立修复 `fa2227b0ec70cb64300cdb55aeba6c7d2d3fc5c4` 的4个文件后，10个测试文件共112项全部通过、0跳过；包括108项既有行为/原消费者测试和4项独立用例。根及账户服务两套类型检查、完整独立发布物演练通过。恢复启动前已核对 OAuth/语音配置的精确路径、字节和0600权限，并删除原合成配置。

根已发现的异步准入等待竞态，使用独立HTTP用例在初始钩子快照复现为200应401；同一用例在固定补丁后通过，确认恢复准入后重新读取有效身份。该已知问题在本次固定范围内关闭。本审查未发现新的阻断缺陷；真实供应商、持久账本及原生客户端仍不在已验证范围。

## 固定来源与边界

| 阶段 | 证据 |
| --- | --- |
| 接钩子前 | 根 `df5dc1ed1819560f2b52fb75082e2dabfe777095` 加候选改动，1063个文件；完整清单SHA-256 `179351ab53113788e0960a11c197223870bef3430e29c04f85c196655d3a7f04` |
| 初始授权钩子 | C `3c48a7d3149fcd8fbb2a0202dd5e2dc623a23c73` 引入根 `1f47029b0099acc0bf97541bc1833a7f29154ef7`；1064文件；完整清单SHA-256 `144d2f15939e99275726d7292c1bb5d86458e632abf91f58bf88ffe521edd4a7` |
| 已知竞态修复 | 仅叠加 `fa2227b0ec70cb64300cdb55aeba6c7d2d3fc5c4` 的4个固定文件，应用前逐字节核对父版本匹配；完整清单SHA-256 `feaf889fb7a3c2a3972a72910af8e19301267ed3d2b1c129e07c6e1c85219ffe`；根对应提交 `7e2e1642d08e7b0a9361616d3fa48f51659e7187` |
| 原消费者 | Cindy v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；运行既有 `verify-consumer.ts` 从固定Git对象构建51个模块 |

先固定所有文件，核对复制前后HEAD、状态和每个文件散列一致，再开始测试。初始专项104文件见 `initial-snapshot.json`，最终105文件见 `snapshot.json`；当时未提交接线见 `snapshot.patch`，仅4文件的后续修复见 `race-fix.patch`。没有引入C未提交的其他transport、账本或heartbeat改动。既有完整链路和许可证见 `services/speech-cloud/upstream/SOURCE.md` 及根 `docs/speech-baseline-2026-11-03.md`。未知私有语音后端没有源码，服务端合同重建仍为 `intentional-divergence`，不声称直接移植后端。

最终专项文件与根 `7e2e1642...` 的比对见 `root30-comparison.json`：101/105逐字节相同，4处不同为版本文件、整合说明、runtime参数/关闭列表排版，以及根将同一语音配置校验提前到对象字节校验之前。本审查执行的是冻结顺序；根实际同SHA包须另行验证，不能据此把所有文件称为完全一致。

`.codex-audit/cloud30-speech-review-2026-11-03/` 保留各阶段源码副本、完整清单及原始输出。本地审查产物在嵌套目录构建，元数据会取得祖先审查仓库的commit，不能当作根30干净同SHA发布包。测试源码身份以冻结清单为准；根自己的双平台发布物由根单独验收。

## 源码映射与独立证据

| 行为 | 实现 | 核验 |
| --- | --- | --- |
| 有限个人试用名单 | `services/speech-configuration.ts` 的严格schema与 `createSpeechAdmission` | 必须显式 `limited-pilot`，1–1000个去重ID；读取账户正本membership且kind必须personal；内部sub、组织和跨区域拒绝。普通登录不等于准入 |
| 配置身份与供应商固定 | `parseSpeechConfiguration` → `speech-cloud/config.ts:validateSpeechConfig` | 规范化authority/region一致；未知字段拒绝，生产TLS，固定路由/认证头/预算；本地回环仅来自明确的本地服务身份 |
| 文件边界及启动锁 | `readSpeechConfiguration` → `runtime.ts` | 绝对路径、非符号链接、单硬链接、私有权限、最大65536字节；先解析再取账户锁。新增精确边界、超限和真实FIFO测试 |
| 统一HTTP/WS与关闭 | `server.ts` → `runtime.ts` → `speech-cloud/index.ts` | 同一账户身份、实例锁和端口；HTTP与upgrade均可达；关闭和失败清理包含speech模块 |
| 当前会话持续撤权 | `SpeechSessions.identity/authorize/claim` → `proxyAsr/proxyRefiner` | 原测试覆盖ASR周期复验；独立真实PKCE用例在润色200流已开始后注销，响应体中断、上游关闭；未使用票据401且供应商WS连接数保持0 |
| 语音会话所有权 | `SpeechSessions.authorize` | 注销后原token401；同一会员重新登录的新会话不能访问旧语音会话，返回404 |
| 仅配置冷恢复 | `full-backup.mjs` 显式配置清单、`smallEntry`、配置解析和重定位 | 恢复后删除原配置，仅用恢复env启动；新登录同membership，旧账户token401、旧语音session和ticket404，新申请真实回环WS成功 |
| 内存资源保护的边界 | `SpeechSessions.records/rates` | 独立用例设每分钟1次，源进程第2次429；冷恢复后可重新申请，再次超限429。明确证明计数会重置，不能当作持久费用/账户额度账本 |
| 29的烟测覆盖缺口 | `apps/account-service/scripts/deployment-smoke.mjs` | 完整正向演练实际经过精确路径/内容/0600断言，移除原OAuth与语音配置后再启动。29报告保留历史红测，不倒写 |

配置适配和有限试用政策为明确宿主分歧，`intentional-divergence`；账户会话和冷备接线沿用已验收本地实现。原消费者业务代码通过固定Git对象读取，仅登录、原生环境、日志及本地持久化为合成替身；没有改写原消费者来适应服务端。

## 独立用例

本目录只新增两组既有夹具的用例尾部、一项独立竞态用例和生成器，生产实现不变。生成器先校验专项散列，并拒绝在根工作树运行。冷备测试辅助 `serve` 按实际server传入同名 `speechConfigurationFile`，使恢复测试经过真实配置入口。

1. **配置读取和冷备边界**：65536字节合法JSON（空白补足）可读取、备份、恢复；65537字节被运行时及备份拒绝，未产生COMPLETE且源锁释放；真实FIFO在账户锁创建前拒绝。Windows不执行FIFO部分，不能外推为Windows实测。
2. **真实注销中断流**：真实Alice/Bob登录；Bob403；Alice申请会话后启动真实回环SSE，确认200响应后注销。客户端读流失败、供应商连接关闭；未使用WS票据401且没有供应商WS连接。同会员新账户会话不能重用旧语音会话。
3. **冷恢复与内存计数边界**：限定每分钟1次并触发429，冷备到新目录后删除原语音配置，仅用恢复env启动；旧JWT401、旧语音会话及票据404。重新登录后新语音会话通过真实回环WS收发合成字节，随后再次触发429。

4. **已知异步准入竞态的独立复现**：在会话分配前最后一次准入暂停，撤销合成身份后放行准入。初始钩子返回200，固定修复后返回401/UNAUTHORIZED，供应商连接和调用均为0。此用例使用语音模块的合成身份夹具，不冒充真实PKCE注销；第2项另行覆盖真实账户路径。

按code-simplifier复核：复用既有真实PKCE和全冷备辅助函数，保留3个跨层行为用例和1个已知竞态对照；没有生产抽象、依赖安装或无关重构。

## 初始授权钩子阶段执行结果

| 执行 | 结果 |
| --- | --- |
| 钩子前配置4项、全冷备40项 | 44/44通过；仅作阶段证据，不与后续重叠相加 |
| 钩子前宿主准入 | 已知红测：未准入Bob返回200而非403，1失败、18未选中 |
| 接钩子后配置/宿主/全冷备/语音模块 | 100通过、6消费者因未提供构建夹具跳过，30.99秒 |
| 固定消费者构建后单独执行 | 6/6通过，真实HTTP/WS、0原生应用；补齐前次6项跳过 |
| 独立新增用例 | 3/3通过，3.54秒 |
| 根与账户服务TypeScript | 均退出0，包含生成的独立用例 |
| 141文件独立审查产物及完整部署烟测 | 通过；冻结包版本仍0.1.29，不冒充根30同SHA发布物 |

这一步合计为106项既有行为与3项独立用例，不包括根提供的487项原测试结果，也不覆盖当时尚未修复的已知竞态。

## 固定修复后的最终补验

| 执行 | 结果 |
| --- | --- |
| `fa2227b0`父对象与初始冻结副本4文件比对 | 全部相同，未混入其他改动 |
| 同一独立分配前等待竞态 | 修复前红测200应401；修复后401，供应商0调用 |
| 既有与独立用例统一执行 | 10文件112/112通过，0跳过，35.31秒 |
| 原消费者 | 从固定v121重新构建51模块；6项互操作计入112，不重复相加 |
| 两套TypeScript | 根、账户服务均退出0；包含全部4项独立用例 |
| 141文件独立审查产物及原完整部署烟测 | 通过；原OAuth/语音文件删除后重启恢复实例 |

结果和原始日志散列见 `results.json`。初始和最终测试有重叠，不将历史阶段累计成额外覆盖数量。固定修复新增的是等待后的重新authenticate和取消后拒绝迟到正文读取；没有宣称加入任意异步准入回调的持久账本、全局配额或额外transport策略。

## 复现命令

使用Node22.22.3、Vitest3.2.7、TypeScript5.9.3和既有依赖，无安装。在根 `1f47029b...` 的隔离副本依次应用 `snapshot.patch`、`race-fix.patch`，然后在审查工作树运行：

```sh
node docs/upstream-parity/cloud30-speech-review/prepare-tests.mjs /绝对路径/隔离源码副本
```

在隔离副本运行：

```sh
OLUME_CLIENT_SOURCE=/绝对路径/含固定Cindy对象的只读仓库 node --experimental-strip-types services/speech-cloud/verify-consumer.ts
OLUME_CLIENT_SOURCE=/绝对路径/含固定Cindy对象的只读仓库 node node_modules/vitest/vitest.mjs run --config audit.vitest.config.ts services/speech-configuration.test.ts services/runtime.test.ts services/full-backup.test.ts services/speech-cloud services/audit-speech-backup.test.ts services/audit-speech-runtime.test.ts services/audit-speech-admission.test.ts
node node_modules/typescript/bin/tsc -p tsconfig.json
node node_modules/typescript/bin/tsc -p apps/account-service/tsconfig.json
node scripts/build-release.mjs /绝对路径/新的审查产物目录
node apps/account-service/scripts/deployment-smoke.mjs --cloud --release /绝对路径/审查产物目录
```

复现历史红测时不应用 `race-fix.patch`，向生成器传入 `--before-race`，然后仅运行 `services/audit-speech-admission.test.ts`，预期1项失败。该红测只作前后对照，不能与最终112项通过混写。

未执行Linux/Windows运行时、真实服务商、原生客户端、麦克风、生产部署、计费或真实预算验收。内存限流不覆盖重启后费用控制；有限试用身份名单也不等于供应商配额。空目录恢复不会知道快照之后的名单撤回或供应商密钥轮换，实际切入仍需核对这些后续决定。
