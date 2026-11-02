# 托管语音宿主与配置整合

状态：源码30整合及竞态修复已通过类型/行为，干净发布验收待做，未部署。实际服务仍26，正式客户端语音端点未开放，没有真实ASR/润色/麦克风调用。原生手机仍按维护者决定暂缓。

## 固定基线与分工

2026-11-03 04:15 CST再次访问官方GitHub：正式`makecindy/cindy v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`；未发布main `e1bed8973a72a7555405fccc297ecf832851a05e`未作正式基线。响应留在`.codex-audit/upstream-before-cloud30.json`。

C独立语音基线`baa63861d295dd4282ab22418ccd9a856073ab4d`串行引入为`edefd6ff8`。原公开入口/UI、IPC、状态、录音/恢复、设备转写与跨平台边界详见[源码映射](speech-baseline-2026-11-03.md)。公开库未提供私有语音后端，不能称直接移植后端。根复跑固定30文件487项原测试通过，51个固定原消费者构建通过，无依赖安装。

## 本批映射

| 行为 | 实际入口/实现 | 方式与边界 |
| --- | --- | --- |
| session/refine/warmup HTTP及ASR upgrade | 原桌面/手机consumer→统一`services/runtime.ts`→`speech-cloud` | intentional-divergence：公开合同重建；默认503，warmup明确未实现 |
| 真实账户与个人准入 | 原账户JWT验证→`sessions.readMembership`→`createSpeechAdmission` | intentional-divergence：显式limited-pilot名单，普通登录不自动拥有付费语音；403不假装会话过期 |
| 私有服务配置 | `OLUME_SPEECH_CONFIG_FILE`→`speech-configuration.ts`→模块既有配置验证 | intentional-divergence：仅启动读取，绑定authority/region，全部资源预算显式配置 |
| 关闭/注销 | runtime统一close、模块会话持续复验与WS/refine取消 | adapted-port：复用已验账户生命周期；模块自己的合成取消/资源测试保持 |
| 全冷备 | `full-backup.mjs`的显式外置配置清单与身份校验 | adapted-port：只保存加密配置，重定位私有文件；无录音/票据数据恢复承诺 |
| 发布物独立恢复 | `deployment-smoke.mjs` | intentional-divergence：合成配置从恢复目录读取，删除原配置后再启动；真实平台和用户数据不参与 |

## 配置和恢复边界

缺省不设置语音配置，[关闭示例](../deploy/speech.example.json)只有schemaVersion1/enabledfalse。启用必须固定服务publicBaseUrl与region、`usagePolicy: limited-pilot`、1–1000个去重个人membership ID、至少一个支持的ASR route和完整limits；可选固定refiner模型/路由。不得从请求选择供应商或凭据，不存储、返回或记录供应商secret。原有三种ASR协议元数据沿用固定消费者。

文件为绝对路径、非链接、普通单链接、0600/0640，最大64KiB；坏格式、宽权限、无准入、未知字段、跨区域、未固定预算拒绝启动，错误静态化。生产要求TLS；仅当账户服务本身是明确回环HTTP开发地址时允许同类回环测试，无用户可控`allowLoopback`字段。

当前限流是内存会话/次数/帧/字节/并发保护，不是持久账户额度、套餐或费用账本。没有账本和真实供应商配额合同前，仅保留明确的受控试用配置能力，不提供全员开通开关。启用生产仍依赖供应商注册、受限凭据和实际预算决定；此批没有填写或使用真实材料。

全冷备只包含显式引用的加密`config/speech.json`，恢复后重定位为0600文件。语音session、单次ticket及音频不落盘；重启后旧会话/票据失效，需要客户端重新申请，不能恢复录音。空目标恢复不知道快照后供应商key轮换、名单撤回及费用决定，切入前须核对。

## 验收进展

- 根复跑固定v121：`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run --config .codex-audit/speech-upstream.config.mjs --maxWorkers=2`，30文件487项通过；消费者构建51模块通过。
- 根真实PKCE/JWT宿主红测已复现：接入准入钩子之前，未准入bob申请session错误返回200而非403，`.codex-audit/cloud30-admission-before.log`。C钩子3c48a7d31已整合1f47029b0，实际主机红测变绿；随后审出异步准入等待期间注销的另一个竞态，正在补修，尚不进入最终发布。
- 私有配置4项、全备份40项合计44通过，包含独立编译CLI验证与删除原配置后的验包；与后续统一回归有重叠，不相加。
- A独立审阅29发现原完整烟测可能误引用原OAuth文件仍通过；根30新增精确恢复路径/字节/0600断言，并删除原OAuth和语音文件后再启动。这是测试覆盖加固，未声称29恢复实现已坏。

后续：接收C固定钩子/transport提交，统一类型及实际账户HTTP/WS/注销/重启回归；根串行更新版本与公共文档，再制作同SHA双平台发布/完整冷恢复。真实ASR、预热、持久计费、手机/桌面原生和正式端点仍单列未验。


首轮根验收已完成：`pnpm typecheck`通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run services/speech-cloud services/speech-configuration.test.ts services/runtime.test.ts services/full-backup.test.ts --maxWorkers=2`为7文件106项（speech43、config4、runtime19、backup40），无skip。包括真实PKCE/JWT、有限名单403且零supplier、允许者实际回环WS/SSE、注销关闭WS、重启旧会话404、配置失败不遗留账户锁。日志`cloud30-{typecheck-first,related-first}.log`。类型/行为通过不消除随后代码审出的异步准入竞态，最终提交需包含修复后重新验收。

`code-simplifier`按本批边界复核：沿用模块与原测试，仅拆私有配置解析/读取/准入；HTTP/upgrade与close都接同一实例，根函数参数和排空清单换行以便审阅，没有更换成熟框架、持久格式或扩大原生范围。


## 竞态修复与最终源码验收

C独立补丁`fa2227b0ec70cb64300cdb55aeba6c7d2d3fc5c4`已串行整合`7e2e1642d`，在异步准入完成后重新验证真实账户会话，比较owner/region/session/device，不能只看JWT未到期；已断开请求不迟到读取正文。红测明确证明旧实现会接受等待期间注销的身份，修复后拒绝；取消晚到不打开供应商。此补丁没有混入尚未接线的外部额度adapter或新的启动门禁。

根最终`pnpm typecheck`通过；相同相关命令为7文件108项（speech45/config4/runtime19/backup40），所有消费者互操作启用且无skip。日志`.codex-audit/cloud30-{typecheck,related}.log`。此前106与后续108有重叠，不累加。原v121487项及51消费者仍对应相同固定基线，不重复跑整个原应用。

源码30具备独立发布验收条件，尚未完成本批同SHA双平台冷恢复；真实ASR、无额外消费的预热、持久计费、采样率实机与手机原生仍未验证。C后续heartbeat/外部预留接口属于下一候选，不能将接口当账本已实现。
