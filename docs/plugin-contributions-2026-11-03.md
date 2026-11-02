# 2026-11-03 个人社区插件投稿服务

本批实现个人社区插件真实投稿、人工审核、上架、下载与恢复的独立服务候选。**整个技能/插件市场仍为部分完成；根宿主、正式客户端与生产尚未接线。** 当前分支 `codex/cloud-plugin-contributions`，基于已发布审查基线 `00fdcd5cbbab25e36b80343bffd27872e048ebcb`；只修改 services/plugin-market 与本专项报告。

## 固定来源与逐项映射

上游 makecindy/cindy v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`，2026-11-03 已核验官方仓库、正式 release、tag 与 Apache-2.0 LICENSE。许可证 SHA-256 为 `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`。完整调查见 market-baseline-2026-11-03.md。没有取得私有 plugin-server 后端，业务状态机按公开合同做 adapted-port，不能称为直接移植私有服务。

下表目标路径除报告外均相对于 services/plugin-market。

| 行为 → 固定上游源码/原测试 | OLUME 实现/验证 | 状态 |
| --- | --- | --- |
| plugin-protocol/src 全部市场、manifest、namespace、上传/展示协议与 14 个测试文件 | upstream/protocol；原 203 项测试 | direct-port；两处测试路径为 adapted-port |
| shared/pluginContributionContract.ts 的 v2 请求、回执、主体、审核投影 | upstream/pluginContributionContract.ts；service.test.ts 响应逐项过原 schema | direct-port |
| GhostManager.parse/流式解压限额，ghostSignature/ghostZipPermissions/ghostManualValidation，shared/ghost.ts locale 完整验证闭包 | upstream/package、package.ts、zipDirectory.ts；package.test.ts 10 项真实 ZIP | adapted-port；原函数体保留，导入、导出、无宿主错误与云边界适配 |
| skillSlot.checkSkillMdConsistency + skillhub/frontmatterValidation | upstream/package、yamlMatter.ts；真实 SKILL.md 名称/说明不符、动态引擎拒绝 | adapted-port；只接受 YAML 是 intentional-divergence |
| prepare→PUT→commit→GET；原 host.ts/API/registerIpc 及共享合同 §1–3 | model.ts/index.ts/objects.ts/state.ts；service.test.ts 幂等、大小/SHA、坏包、并发 pending、精确主体；consumer-interop.test.ts 真实原 Host/API/PUT | adapted-port |
| 初次固定作者/精确提交 ACL、版本永久消耗、提交成功只待审 | JSON 同一事务写 plugin/release/receipt/audit/operation；取消不释放版本，坏包不占号 | adapted-port |
| 本人插件、版本、历史、原提交内容、作者隐私、取消 CAS | views.ts/index.ts/model.ts；本人/他人、撤权后隐藏他人新待审、历史续页、原作者设置、取消与批准竞态 | adapted-port |
| 审核 Web/CLI 的精确 revision、批准/上架/退回/撤回 | review-control.ts/review-cli.ts，服务 UID 的 0600 Unix socket；service.test.ts 真实 socket | 私有审核 API 直接移植 blocked；本地受控接口 intentional-divergence，不自动批准 |
| market/api.ts + delivery v2，兼容版本回落与下载身份 | index.ts；原 PluginMarketApi 列表/详情/下载全部通过，原 schema 校验 | adapted-port |
| downloadVerifiedPlugin + 完整 downloader/PUT transport | verify-upstream-contributions.ts 固定整文件构建；原下载器真正写临时 .cindy，逐字节等于上传包 | adapted-port；Electron 网络边界替换为 Node HTTP/fetch |
| 未知 commit、停止后重试、账号撤销、冷恢复 | JSON 操作/对象持久化，5 秒显式退避；原 API 用持久 operationId 找回回执；旧票据即时撤销 | adapted-port；原 Host 冷启动前置预检缺口另列，客户端自动恢复 blocked |
| 真实 OLUME 账户签发器与只读 membership | account-integration.test.ts + verify-account-integration.ts；实际 sessions/createCloudAuthenticate/readIdentityCardProfile | adapted-port；保持 accountId 与 membershipId 分离 |
| 原安装确认、权限、原子落位、ledger 恢复与 UI | 仍由正式客户端专项移植/验收 | not-started；本批不声称已运行原生安装 |
| 组织发布 Connection JWT、官方 GitHub OIDC、SkillHub、公共/本地分享 | 不开放替代或空成功端点 | blocked / not-started；不计入本批完成 |

原始文件哈希、摘取符号分别见 upstream/protocol-source.json、upstream/package-source.json，完整许可证及来源说明保留。消费方构建取固定 Git tree，不取浮动 checkout。原 19 文件 299 项基线仍保留，源码测试与实际 HTTP 互操作证据分开。

## 身份和 token 格式必须分开

内部对象、ACL、操作与配额按 CloudPrincipal.ownerId（accountId）隔离；wire.subject 是 `{authority, membershipId}`，来自宿主配置的可信 issuer 与注入的 `readSubject(principal)`，不能将 accountId 或解码 JWT 当 membershipId。首个写操作原子保存该映射，后续不允许同一账户静默换主体，也不合并不同身份。请求/包作者字段不能决定归属，保留 `cindy-` 原用户发布禁用前缀；所有本批投稿 publisherKind 恒 personal。

根最小接线为：

```ts
const market = createPluginMarket({
  dataDir: path.join(config.dataDir, 'plugin-market'),
  region: config.region,
  authority: config.publicUrl, // 必须等于账户验证器 issuer
  publicBaseUrl: config.publicUrl,
  authenticate,
  readSubject: principal => sessions.readIdentityCardProfile(principal).subject,
  readAccountProfile: principal => sessions.readAccountProfile(principal),
});
// 业务路由之前调用 market.handle(req, res)，handled=false 再交其他模块。
// 需要本机运营审核时：await market.startReviewControl();
// 停机：await market.close();
```

以上是接线合同示例，未写根 runtime。正式 HTTPS 必须从配置生成对象 URL，不信 Host/反代请求头。HTTP 只为显式 loopback 测试启用，上传固定 `/dev-local/member-upload`，对象下载固定 `/dev-local/object`；生产上传固定 `/api/plugin-uploads`，生产对象路径 `/api/plugin-objects`。Nginx 须为精确上传路径允许 128m 包体和 5 分钟上传，不能沿默认 100m；根负责模板、安装和实际代理验收。根限额须允许 PUT 包体经过本服务，不能先按账户 JSON 正文上限读取。

**两种 token 证据不同：**固定 v121 原 ContributionApi 要求 `sub=membershipId`，互操作测试使用真实签名的合成上游形状 token。根 0.1.24 候选的真实签发器保持旧 `sub=accountId`，附加 `olume_membership_v:1/membership_id/ctx`。account-integration.test.ts 使用后者实际签发、验签、会话读取与撤销，服务响应仍是正确 membershipId；不声称未经适配的原客户端可以直接消费这种新云 token。客户端合同适配由 D 执行。

02:26 的实际根联调读取 HEAD `01da533a584c7c2e7c4bff457a8a1a8fed49fe55`（**dirty 候选，不以 HEAD 冒充被测文件**）；sessions.ts 加载内容 SHA-256 `c64d7d7ad009ae14e829a9d94238231b4f6930f22d75ed3536b6b432653a4eda`。完整逐文件哈希在 `.codex-audit/market-account-candidate-source.json`。16 份实际加载源码逐一与已部署 commit `816bd6b494fa8d78571b9a35dd8db60975b41589` 的 git blob 核对 SHA，全部相同；工作树其他修改不计入此结论。根后续提交时可用同一命令重放。

## 包、持久化与真实审核

包原字节独立落 objects/{operationId}.cindy；请求大小/SHA 来自流并在提交前再次核验。原 8/128 MiB 包上限、32/256 MiB 解压总量、256/2048 条目、256 KiB manifest、512 KiB icon、64 KiB SKILL/manual/locale 限额保留。原签名验证器拒绝损坏签名；签名不能自动取得市场审核或官方身份。实际校验代码入口、声明文件、locale、skill/manual、符号链接与保留文件；不执行插件代码。

额外服务器差异：在 JSZip 覆盖/规范化名字之前核对 ZIP 原目录和本地头；拒绝重复、大小写/NFC 别名、文件与父目录碰撞、Windows 设备名/尾部空格点/ADS、非 UTF-8 名字、ZIP64 和多卷。服务预算不需 ZIP64；可能拒绝原桌面容忍的非标准包。回退只能重新打包为规范 UTF-8 ZIP，不能放开歧义路径。YAML 读取保留原字段一致性检查，拒绝 gray-matter 的 JavaScript 动态引擎。

JSON state.json 的一次事务写入提审事实、固定作者与 ACL、不可变回执、精确修订审核事件和 operation 成功；对象先刷盘再事务落盘。准备和上传不占版本，成功提审后取消/退回/撤权/下架不释放版本；每插件只有一个实际 pending。暂态失败保留操作和已上传包，显式同 commit 重试，缺少终态证据不返回 succeeded。冷启动校验关系、版本唯一、主体与回执引用，矛盾状态拒绝启动。

上传/下载使用短时 HMAC 票据和每次进程随机 bootId，主状态保存签名 key、会话引用和公开主体，**不保存 Access Token、PUT URL 或账户秘密**。消费票据时复查当前会话/主体、上架或本人权限；最后异步验证之后、rename 或 HTTP 交付之前同步复查期限/当前操作/权限，重启使旧票据失效；撤销会话、下架、撤回后旧票据也失效。并发对象工作最多 4 个，每账户最多 32 个活跃操作、512 MiB 对象预算，全服务 4 GiB；JSON 上限 64 MiB。过期/失败对象和崩溃临时文件回收，历史回执不因回收丢失。

仅服务 UID 可以使用审核 socket，必须在该 UID 拥有的 0700 数据目录，socket 0600；不监听管理 TCP，不注册普通用户 HTTP 审核接口。`pending` 分页列实际待审和原始包本机路径；`inspect` 读取精确 release。`review` 必须显式指定 approved/rejected 和 expectedRelease；退回须有原因。approved 仍不上架，`listing` 再单独指定 releaseId，null 表示下架。`revoke` 需要精确修订与原因，`submit-permission` 只改 ACL，不改固定作者。审计前缀记录 `local-uid-*` 信任边界，操作标签不冒充 Platform 用户身份。

根可把 review-cli.ts 打包为独立 Node CLI（构建须复制运行时许可证）。命令文件示例：

```json
{"action":"review","pluginId":"c…","releaseId":"…","expectedRelease":{"releaseId":"…","sha256":"…","displayUpdatedAt":"…"},"decision":"approved","reason":null,"actor":"operator"}
```

```sh
node <已构建的review-cli.mjs> /绝对市场数据目录              # 只读待审
node <已构建的review-cli.mjs> /绝对市场数据目录 /审核命令.json # 显式执行
```

根发布接线和真实运营审核尚未进行。本地接口是明确适配，不能声称复用了未公开 Platform Web/CLI。

## 原 Host 未知提交恢复缺口（已交客户端专项）

真实顺序：原 Host 保存 pending operation → 服务成功提交 → 刻意丢失 commit 响应 → 服务与 Host 冷恢复 → 新 prepareContribution 预检获得 VERSION_ALREADY_SUBMITTED → submitContribution 在执行内部 pendingCommits 恢复前直接抛错。服务端回执、包字节与永久版本占用均正确，原 ContributionApi.operation(id) 能取回同一回执，prepare/PUT 总次数保持 1。

固定源码位置：plugin-contributions/host.ts:212 的 submitContribution 先要求 preflight.actions.canSubmit；同文件 :286 的 submit 才查询 pendingCommits。这是真实入口的恢复顺序缺口，不能用预设允许的 mock preflight 掩盖。

- 原失败日志：`.codex-audit/market-consumer-second.log`，明确 `[VERSION_ALREADY_SUBMITTED]`。
- 最小 fixture：`services/plugin-market/consumer-interop.test.ts` 的 fixture/dropNextCommit、第三个用例；`verify-upstream-contributions.ts` 生成完整固定原 Host/API/PUT/下载器。
- 当前测试明确断言这个原缺口仍存在，随后验证按持久 operationId 取回同一回执，**没有改写上游函数或放宽服务版本唯一约束**。
- 正式客户端 42 尚无 main/plugin-contributions，D 执行整链移植及恢复修复；本批状态保留 blocked，不把服务可用等同正式桌面产品路径可达。

## 依赖、许可证与安装边界

新依赖只装入 ignored `.codex-audit/market-deps`，services/plugin-market/node_modules 开发链接在 git exclude；根 package/lock/version 未改。

- JSZip 3.10.2：官方 npm gitHead 与 tag `020fa3384c994f923123141bbeebae0c3a44dd0d` 一致，选择 MIT；对上游 3.10.1 的兼容 patch。依据 [官方 CHANGES](https://github.com/Stuk/jszip/blob/v3.10.2/CHANGES.md)。
- gray-matter 4.0.3：与上游一致，MIT；js-yaml 固定兼容 3.x 的 3.15.2，含 merge 空对象 CPU 限额、omap 复杂度和原型污染修复。依据 [官方 CHANGELOG](https://github.com/nodeca/js-yaml/blob/3.15.2/CHANGELOG.md)。不使用动态 JavaScript 引擎。
- zod 4.3.6：复用现有根 override。
- runtime-dependencies.json 含精确依赖/override 和 24 个完整传递版本、integrity、license；RUNTIME-NOTICES.md 含其完整许可文字。根接线需同步声明、锁定、bundle 和发布 NOTICE，不把 ignored 开发安装当发布依赖已就绪。

## 验收命令与实际证据

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
export OLUME_ACCOUNT_SOURCE=/Users/horacejett/Documents/OLume-cloud
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run services/companion-cloud services/plugin-market --maxWorkers=2
node --experimental-strip-types services/plugin-market/verify-upstream.ts
pnpm exec vitest run --config .codex-audit/market-upstream.config.mjs --maxWorkers=2
# 重放原消费者缺口和真实根签发器：
pnpm exec vitest run services/plugin-market/consumer-interop.test.ts services/plugin-market/account-integration.test.ts --maxWorkers=2
```

首次完整候选验证：类型通过；**65 文件 617 项通过**（market-complete-suite.log，53.37 秒）。固定原测试 **19 文件 299 项通过**（market-original-final.log）。随后补保留前缀拒绝和 Windows 目录 fsync 静态适配，最终市场复跑与 code-simplifier 结果见末尾 CHANGELOG。

macOS Node HTTP、真实磁盘、签名、ZIP、下载器和 Unix socket 实跑；不启动 Electron/手机，不使用生产账户/真实模型/IM。Windows/Linux 未实跑：路径用 node:path；Windows 不调用 getuid/Unix socket、目录 fsync 跳过而文件先刷盘；Unix 控制入口在 Windows 明确不支持。Linux 发布 bundle/服务权限/完整卷恢复交根验收，不写为已验证。真实原生安装、UI、组织身份、官方来源、SkillHub、分享均未验收。

## 备份与回退

全量备份必须包含 state.json 与 objects/，不是仅目录索引；state 内 HMAC key 也是机密运维数据。停机后复制，排除 .writer.lock、review.sock、*.tmp；崩溃锁只在确认旧进程已退出后由运维处理，不能自动抢锁。恢复保留原 authority/region；不同身份配置拒绝混用。不清除 receipt、作者绑定或版本历史来兼容旧 reader。回退根服务可关闭市场路由并完整保留目录；不得用整批前备份覆盖已有目标来回退安全决策。没有生产数据迁移、清库或本批部署。

### 三种恢复边界和根备份接线

1. **正常重启**：JSON 的审核/下架/撤回/ACL 保留。旧 PUT/下载票据因 bootId 变化拒绝；未完成操作仍用原幂等键申请新 PUT，已成功操作保留同一回执。`service.test.ts` 实测。
2. **已有目标恢复**：导出的 `assertPluginMarketRestorePreservesSecurity(current, restored, {authority, region})` 在任何备份覆盖前比较主体绑定、固定作者/提交 ACL、目录状态/现行版本、发布修订/审核/撤回/曾上架事实；任一差异返回 409 `RESTORE_WOULD_WEAKEN_PLUGIN_MARKET_SECURITY`，不按时间猜新旧、不静默合并。这是保守的完全相同安全决策要求；包括一些不会削弱权限的差异也拒绝。撤回、下架、撤权三项守卫已实测，**根恢复 CLI 尚未接线**。直接手工覆盖 JSON 会绕过守卫，不能声称具备防回退。
3. **空目录恢复**：没有快照后的撤权正本，无法判断后来发生的撤回/下架/ACL 变化。旧票据仍因新 bootId 失效，但若重新认证后，快照仍声称包已上架，服务会签发新下载票据。此限制已有明确测试，不能把旧票据失效宣称为全部防回放。根恢复必须沿既有原则清空账户会话，隔离恢复候选并核对快照后的安全决策，再开放服务。

根可导入 `validatePluginMarketBackupEntries(snapshot, {authority,region}, readMetadata)`，每次取得 `{sizeBytes,sha256}` 或 null；**只能使用根已逐文件解密认证并校验实际 hash 的清单元数据**，不能直接信任未验证备份中的字段。此入口复用同一状态/引用不变量，不缓存最多 4 GiB 对象。原 `validatePluginMarketBackup(snapshot, {authority,region}, readObject)` 保留，逐个计算大小/SHA 后调用同一元数据入口；`readObject(operationId, kind)` 返回实际对象 Buffer 或不存在时 null；只把 ENOENT 转 null，其他读取错误传播。函数核验完整状态引用、所有 succeeded 操作的原包大小/SHA、所有声明图标大小/SHA，未上传操作可缺包；未完成操作有包时仍校验。不得用清单里的 SHA 代替实际读取。导出函数没有启动服务、创建目录或写入文件的副作用。

必须备份 `<dataDir>/state.json`（含持久 HMAC secret、subjects、operation/receipt/release/history/audit）、`objects/{operationId}.cindy`、声明图标 `objects/{operationId}.icon`。snapshot 中 `operations[].request` 为原包大小/SHA，`releases[].operationId` 关联原包，`releases[].icon` 为图标元数据。成功提交的包永久保留；failed/expired 操作的孤儿包可清扫；awaiting_upload/validating 可没有包。排除 `.writer.lock`、`review.sock`、`*.tmp`，停机快照或等效一致性协调。进程 bootId 不持久化、不备份，也不需要新外部密钥。JSON HMAC secret 为敏感数据，使用根现有加密备份机制；发布代码不携带实际 secret。

审核 CLI 与备份校验器由根构建；Linux 发布 bundle、代理 128m、真实完整备份恢复仍待总控同 SHA 验收。本专项未改公共 runtime/backup/build/package/lock。

## CHANGELOG

- 完整原协议/纯包验证器、真实文件服务、提审状态机和本机审核入口已实现；逐项状态、保留差异和客户端恢复缺口如上。
- 真实根签发器验证 accountId 与 membershipId 不相等，主体只取可信账户读取器；原 token 形状互操作和新云合同不混写。

- 安全专项：先复现上传/下载异步到期红测（market-expiry-red.log），修后服务 22 项通过；增加进程票据、三种恢复边界及备份校验后市场 18 文件 246 项通过（market-security-all.log）。

- 功能提交前最终验证：`pnpm exec tsc --noEmit` 通过（market-feature-typecheck.log）；市场 **18 文件 248 项通过**（market-feature-green.log）。组合回归的伙伴服务 **47 文件 381 项通过**；同次市场唯一失败为新增 ACL 测试误写 403，公开合同实际为 409，已修正断言并整批市场重跑通过。该次组合日志保留为 market-feature-full.log，不冒称原失败运行全绿。

- 根冷备适配：新增 `validatePluginMarketBackupEntries`，实际字节入口只计算大小/SHA 后复用，元数据及缺包/错 hash 拒绝有回归；不改变任何投稿或下载合同。

- 独立 code-simplifier：使用 TypeScript AST 将事件记录与六个本机审核/运营动作移入 reviewActions.ts，model.ts 从 1129 行降为 902 行；七个函数的 AST 打印内容前后完全相同。移除未引用 hash helper，三个摘取文件仅清理 EOF 空行，不改上游函数体。类型检查通过；市场 **18 文件 248 项通过**（market-simplify-tests.log），固定原测试 **19 文件 299 项通过**（market-simplify-upstream.log）。功能提交 `779944d027e6dc292cbb4027681e579487fca287`，冷备元数据入口 `461d91c1350fe02a70b660337d91f1d73c42bf92`，简化单独提交。

## 编译产物验收 helper

新增 `services/plugin-market/deployment-smoke.mjs`，只导出两个入口，不改根 smoke/build/runtime：

```js
const saved = await preparePluginMarketRecovery({
  fetch, request, origin, token: freshTokens.accessToken,
  dataDir: path.join(data, 'plugin-market'), releaseDir: release, secrets,
});
// 主演练停机、完整备份、恢复到新目录、启动，随后重新登录：
await verifyPluginMarketRecovery({
  saved, fetch, request, origin, token: recoveredTokens.accessToken, secrets,
});
```

`request(route, token, body?)` 沿用根主演练；`fetch` 沿用有界回环请求。helper 自身也限制回环 HTTP 和同源对象 URL，拒绝重定向；版本头、幂等头由有需要的端点自行设置。`dataDir` 必须是实际市场持久目录，而非账户根目录。宿主须启动审核 socket。审核命令调用 `<releaseDir>/market-review.mjs <dataDir> <0600-command-file>`，实际执行 inspect → 精确 revision approved → listing，并断言批准后仍未上架。命令文件临时创建/清理，无用户 token。仅合成静态 `ghost.json/main.js`，Node 22.22.3 自带 crc32 写规范 STORE ZIP，不执行插件代码、不依赖新增包。

返回摘要包含 operationId、pluginId、releaseId、ghostId、不可变 receipt、subject、sizeBytes、sha256 及两张旧票据 URL；**仅供演练内存传递，不打印摘要或持久化票据**，完整 URL 与签名自动加入 `secrets`。恢复函数先核对旧 PUT/GET 403 和精确到期码，再以新会话读取/重试 commit、核对同一 receipt、目录、详情和新票据下载字节；返回值只含 ID/大小/SHA。

本地预验 `.codex-audit/verify-market-deployment-helper.mjs` 实际编译市场模块与审核 CLI，启动 loopback HTTP，使用隔离合成身份和真实磁盘，完整 prepare→PUT→commit→CLI inspect/review/listing→download；停机复制数据后重新登录，再运行恢复检查。`market-deployment-helper.log` 为成功，合成 ZIP 401 字节；`node --check` 通过。此预验不是根 release loader/真实账户/加密 full-backup 的最终验收，根负责同 SHA 发布宿主重放。

预验首次把 Unix socket 放在过深的仓库审计目录，路径超过 macOS Unix socket 上限，bind 后完整路径 chmod 返回 ENOENT；改用 `/tmp/olume-market-helper-*` 短目录后通过。根的 macOS 冷恢复临时根须保证 `plugin-market/review.sock` 完整路径不过长；不要把这个限制误记成对象或身份验证失败。本批未超范围修改审核服务。

code-simplifier 已复核本 helper：包构造、HTTP、CLI、首次发布和恢复分别为短函数，没有再引入抽象或更改功能。既有市场实现未修改。

## 审核 socket 长路径修复

根真实 PKCE 宿主与本专项编译预验均复现 macOS Unix socket 路径截断：listen 看似成功，随后完整路径 chmod 报 ENOENT。依据 [Node 官方 IPC 路径说明](https://nodejs.org/download/release/v25.4.0/docs/api/net.html#identifying-paths-for-ipc-connections)，Unix 路径会按平台长度截断，典型可用长度为 Linux 107 字节、macOS 103 字节。本服务在 `startReviewControl` 创建 server 之前及 `sendReviewCommand` connect 之前按 UTF-8 字节检查，Linux 上限 107，其余支持的 Unix 保守使用 103；超限明确返回 `LOCAL_REVIEW_SOCKET_PATH_TOO_LONG`，不尝试监听，不创建截断路径。Windows 仍不提供此本机审核接口。chmod 失败时等待 server.close 完成再报告原错误。

`review-control.test.ts`：ASCII 和中文超长路径均先红测复现 ENOENT，修后明确拒绝并核对整个临时子树无新增文件；中文用例字符数小于上限而字节数超限，防止误用 string.length；恰好本机上限的 socket 实际收发审核命令，close 后文件清除。macOS **3 项路径测试 + 31 项服务测试通过**（market-socket-green.log），类型通过（market-socket-typecheck.log），编译产物 helper 的真实 CLI 与恢复再次通过（market-socket-compiled.log）。Linux 分支待根 Ubuntu 实测，不以常量检查冒充实测。

code-simplifier 复核保留一个服务/客户端共用的长度守卫，没有重复校验分支或新的状态层。净范围仅 review-control.ts、新专项测试及本报告；未修改根 runtime fixture、备份、构建或依赖。
