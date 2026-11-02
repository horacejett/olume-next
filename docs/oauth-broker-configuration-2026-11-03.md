# 第三方授权的服务端配置与上线条件

源码29候选，未部署。客户端正式 OAuth 端点仍为空，实际云端仍26；没有飞书/Jira真实应用注册、秘密或授权验证。不得把 transport 和配置通过合成验证写成用户已经能授权。

## 固定来源

2026-11-03 03:59 CST 重新核验官方 GitHub：正式 `makecindy/cindy v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998`、Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`；未发布main `e1bed8973a72a7555405fccc297ecf832851a05e` 未作为对齐基线。原始响应 `.codex-audit/upstream-before-cloud29.json`。

A transport `0239877d333da2a14526edd1d1705f65b69d8ed5` 串行引入为 `8aca1a3a9`。固定原消费者完整链和155项原测试见 [来源报告](upstream-parity/oauth-broker-2026-11-03.md)，真实传输编码、取消、轮换与错误白名单见 [服务商合同](../services/oauth-broker/TRANSPORT.md)。公开仓库没有私有后端，服务端适配是 intentional-divergence，不能声称直接复用了未知实现。

根另读飞书v3官方文档及Jira官方3LO文档，核对固定端点、表单/JSON编码与成功响应；飞书文档 SHA256 `cb57fd82dbc6a6e8294f0f03b0d883eaafacaa17aa0d1212af607cd37f4556d1`，全文只在忽略审计目录，不进发行包。注册回调与客户端所声明clientId的一致性仍须在真实启用前核验。

## 配置合同

缺省不设置 `OLUME_OAUTH_BROKER_CONFIG_FILE`，统一宿主仍关闭服务商能力；有登录但未配置返回503，没登录401。可用 [关闭示例](../deploy/oauth-broker.example.json) 明确禁用。配置只在启动时读取，不热重载或自动切服务商版本。

启用配置需包含：

| 字段 | 要求 |
| --- | --- |
| schemaVersion / enabled | 1 / true |
| authority / region | 与当前账户服务规范化public URL及cn/global精确匹配 |
| providers.feishu | clientId、clientSecret、redirectUris、allowedMembershipIds、显式tokenVersion=v2或v3 |
| providers.jira | clientId、clientSecret、redirectUris、allowedMembershipIds |
| redirectUris | 1–16个已注册的HTTPS或带端口127.0.0.1 HTTP回调，逐字匹配，无userinfo/query/hash |
| allowedMembershipIds | 1–1000个去重的个人membership ID；不是内部owner/sub、用户名、组织或通配符 |

只接受已支持的字段及provider，不允许配置任意token URL。秘密不放env命令行、不入Git；独立文件必须绝对路径、普通单链接且0600/0640，最大64KiB。链接、目录、宽权限、畸形、跨区域/authority、空准入名单或未知字段均拒绝启动，错误只有静态码，不回显路径/secret。

`config.ts` 复用 transport 既有profile与回调验证，构造不发网络请求。`createConfiguredOAuthBroker` 固定当前profile和准入集合；每次请求通过 `sessions.readMembership` 重验账户正本及会话，不把最初登录结果或JWT内部sub缓存为准入事实。原broker仍在异步准入前后重验会话，保持注销/停机边界。库依赖注入与文件配置互斥，避免一部分profile来自文件、另一部分来自意外覆盖。

**准入名单只是服务使用权限，不是插件安装证明。** 原Host仍负责已安装插件、manifest、当前owner、回调state/PKCE及保险库。原wire不传clientId，单provider只配一个受控app；正式开启前必须核对Host/插件声明与该app匹配。多app选择、公开回调bounce及真实平台政策不在本批实现。

## 加密备份与恢复

`scripts/full-backup.mjs` 将显式引用配置归档为加密 `config/oauth-broker.json`，验证真实解密内容及服务身份，恢复时重定位为目标私有0600文件。配置无引用时不自动扫描或收集秘密；账户数据仍V5，第三方用户token继续只在客户端保险库，不新增服务端token库。

空目标恢复不知道快照之后的app secret轮换、准入收回或平台撤权。切入前必须复核这些外部决定；旧快照不能当作恢复授权的依据。未提供配置仍关闭，不能因恢复中出现历史app资料就替维护者决定启用。

## 验收与保留项

源码行为包括：未配置关闭、严格配置及文件边界、真实PKCE登录的会员准入、未准入用户403且零provider调用、当前用户成功、注销/重启旧token拒绝、跨区域构造失败释放锁、完整加密配置恢复和独立bundle验证。第三方响应为合成替身；没有向真实服务商换取或刷新token。

验收命令与最终结果随批次收口记录。原transport203项已根复跑通过；首次配置/宿主22项、备份定向2项通过，均与后续完整回归有重叠，不累加。正式发布演练将使用无任何真实会员命中的合成准入名单，证明有配置也不能靠普通登录调用provider，冷恢复后同样拒绝。

下一步：完成同SHA干净发布/恢复；拿到真实平台app和回调信息后核对clientId/权限/区域，明确个人测试范围，再通过正式Host完成授权、轮换和注销验收。技能市场管理工具、200MiB代理与发布回执恢复并行推进；旧生产及手机原生保持原授权边界。


## 根批次验收（04:13 CST）

- `pnpm typecheck` 全服务/协议通过；原消费者/合成HTTP/transport共3文件203项通过。
- 配置、统一宿主、完整加密备份3文件60项通过（config4/runtime18/full-backup38）。独立编译备份CLI也验证配置，测试无真实平台请求。
- A技能工具96e76df87串行整合fd39e9fd9：固定schema3实际CLI/socket的wrapper20项、生成安装器7项在macOS及Ubuntu均通过，fixture严格类型通过。系统UID/proc/current边界为明确替身，没有安装线上工具；同SHA上传验证后在普通管理用户私有目录运行。
- 技能及市场代理安装器Ubuntu16项通过；真实Nginx `-t` 改用临时证书、日志和回环非特权18443/18080端口通过，不启动或reload。初次443语法检查遭普通用户权限拒绝，原失败日志保留；不借测试扩大系统权限。
- 第一次固定CLI构建错误地选择来源仓库内输出，被工具拒绝；改为全新`/tmp/olume-cloud29-admin-20261103`后构建、20项和类型通过。首次后续测试因缺产物失败不计为通过。
- `code-simplifier`复核：配置仅分解析/文件读取/准入三个职责，复用原transport验证；代理测试仅提取六个候选参数，原市场安装材料未改；不再抽象通用特权框架。

审计日志：`.codex-audit/cloud29-{typecheck,transport,related}.log`、`cloud29-admin-{build-r2,wrapper-r2,installer,typecheck-r2,ubuntu}.log`、`cloud29-nginx-ubuntu.log`、`cloud29-nginx-ubuntu-syntax.log`。干净发布及独立审阅仍单列后续证据，不从本表推定已部署。

SkillHub代理候选以已交维护者的市场128MiB配置为前提：原市场模板SHA256 `e08a7996fdd7b4e06d37b51b7425717877a1b798304677254de70d49bdb540fd` 保持；技能候选 `0d4deeac93dcf917ebbc7b43254553b20d0f948d85a65ded90503224a27e8849`。当前线上仍旧100MiB配置，不能直接应用技能候选或悄悄跳过待执行的市场安装。


## 干净发布与同SHA双平台冷恢复（04:16 CST）

源码 `78a036cbc742625867e5a65f0ccb20566ddbd290` 已DCO提交并精确同步GitHub。140文件发布包 `sourceDirty:false`，release manifest SHA256 `fb44b6149a7d012f8bcbe2c6327a67b48a0af6b68fd7b33403e2bdb4ba054030`；同一字节包在macOS与Ubuntu均完成完整独立服务启动、PKCE、HTTP/WS、市场和技能审核/下载、停机、全加密冷备及空目标恢复。OAuth合成配置在恢复后重新读取，未准入仍403、未配置provider503，零真实平台调用。

命令：`pnpm exec vitest run --config services/oauth-broker/vitest.config.ts`（203项）；`pnpm exec vitest run services/oauth-broker/config.test.ts services/runtime.test.ts services/full-backup.test.ts --maxWorkers=2`（60项）；`node scripts/build-release.mjs /tmp/olume-cloud29-release-20261103`；`node apps/account-service/scripts/deployment-smoke.mjs --cloud --release /tmp/olume-cloud29-release-20261103`。Linux独立smoke bundle SHA256 `a1a5ffd1eaa2f1ab8c651fc137bd8da2ce3bcb94ced9869c648fac083e52e7bd`，先逐文件核验清单与精确目录，再以普通管理用户在`/home/olume-admin/cloud29-check-78a036cbc`合成目录执行。不是正式业务用户/数据/系统配置的上线验收。

日志 `.codex-audit/cloud29-{release-build,release-smoke,ubuntu-smoke,push}.log`；Ubuntu核验脚本 `cloud29-ubuntu-runner.py`。基于这份clean包生成的技能管理安装候选在 `/tmp/olume-cloud29-skillhub-install-20261103`，摘要归档 `cloud29-skillhub-install-artifact.json`；要求future current为精确29，当前26不能执行。未下发新系统安装命令，未修改此前市场26脚本。

实际部署仍 `0.1.26/aadb8983c`。29已具备可复验产物，生产切换、平台app配置、正式客户端授权端点、技能运维与200MiB代理实际安装仍分别保留；独立审阅由A继续，语音与客户端回执恢复继续推进。
