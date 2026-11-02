# 2026-11-02 访客授权专项

## 实施前基线

分支 `codex/cloud-guest-access` 基于 Thread `cefabf3626340c63c75ab285fb1a5e999a2031af`，补入已交付的邀请账户门禁两个提交（本地 `d9967e8d0`、`9a6958ef2`，总控不重复合入）。基线类型检查与 28 文件/172 项通过。

2026-11-02 再核验 makecindy/cindy 最新正式 release/tag v0.1.121，固定 commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；许可证保存在 `services/companion-cloud/upstream/LICENSE`。私有 Chat Server 无法读取，服务实现只能标公开合同的 adapted-port。此文先于生产修改形成。

## 行为与源码映射

| 行为 | 固定上游源码与测试 | 本服务落点与实施前状态 |
| --- | --- | --- |
| 所有者授权 none/chat/tools，CAS 使用成员 accessRevision | renderer/features/bots/ChatBotAccessField.tsx 完整控件；shared ChatGroupAction；register.ts IPC；chatServer.manage:2720 | groups.ts/model.ts `/bot-access` 尚为501，not-started |
| 新群默认 chat；私密工具仅在 tools 模式进入 | docs/product-rules/bot-group-chat.md §10；chatServer 执行 schema、run:2132；chatGroupPrivacy 原测试 | GroupMember、Execution、groupRounds；旧访客仅文字，无执行，not-started |
| 当前成员/伙伴所有者/授权 revision/租约复核 | chatServer.validateExecutionAuthority:1813–1840、updateExecution；botGroupToolAuthorization.ts 及完整原测试 | claim/heartbeat/complete、当前账户同步查询，not-started |
| chat/tools 不获得 owner-action，临时失败可重试，确定撤销不能复活 | botGroupToolAuthorization 完整原实现/原断言；文件交付各边界 validateExecutionAuthority | 原消费者互操作与服务 BDD，not-started |
| grant、Thread、plan 分离历史与工作目录；chat 不读 SOUL/Home/记忆/skills | shared botGroupChat:749–770；localDb/ipc/bots.ts:334–382；botProfileRuntime 与 chatGroupPrivacy | 不移植客户端数据库到云；服务冻结 mode/revision，原纯函数验证，not-started |
| 授权变化、成员移除、账户停用、重启与晚到结果 | 上述实时授权检查、现有 execution 生命周期/JSON；账户代次沿邀请宿主接口 | 新执行需保存可信发起人账户代次；旧执行不得在停用恢复后复活，not-started |

公开 ChatServerApi、桌面和手机入口未发现消息编辑/删除写接口；事件消费者仅证明读取缓存失效语义，不据此编造后端写路由。本批先补公开 `/bot-access` 链路，编辑/删除保持待证实缺口。

## 实施边界

- 先运行完整原工具授权测试，再写服务红灯。Electron 只在审计打包中替换 OS locale 边界，翻译函数和五种语言资源保持原版；不启动桌面应用。
- 新群伙伴默认 chat；历史 JSON 无 guestAccess 的成员保留 none，避免升级默许既有私密能力。这是保守迁移分歧，所有者可显式修改。
- 外部真人访问宿主伙伴是本批范围。外部伙伴加入、访客分工计划、跨区域联合身份仍不支持；groupDiscussionParity 不开启。
- live account 查询复用已接线的同步 ReadAccountAuthorization，输入来自持久成员归属，缺失/故障拒绝执行，停用恢复代次不得回退。根宿主/contract/版本/lockfile/README/AGENTS 不修改。
- macOS Node22 loopback 合成验证；真实 Electron、手机、模型、系统媒体缓存及 Windows/Linux 不运行，不操作生产。

## 验证记录

| 已实施行为 | 实现/证据 | 状态 |
| --- | --- | --- |
| 伙伴所有者修改 none/chat/tools，成员 revision CAS 与幂等 | guestAccess.ts、model.ts；guest-access 权限/CAS/旧回执测试；完整原 manage 动作体实际 HTTP | adapted-port 服务；direct-port 消费者 |
| 真人请求按可信身份派生 owner/chat/tools，主群与 Thread 贯通 | groupRounds、Execution；默认 chat、无点名混合授权、同话题输出/停止、原 lane key | adapted-port |
| 撤权、离群、账户停用与恢复均使旧执行失效 | RequesterAuthorization 持久账户代次及成员 revision；claim/heartbeat/complete/claim回执当前授权复核；重启 BDD | adapted-port |
| 连续轮次不会借新 grant 恢复旧请求 | schedule 比较同一 round 已产生执行的 access_revision，排除发生变化的伙伴；混合权限 BDD | adapted-port |
| tools 不能升级为 owner-action，chat 不获工具权，临时失败可重试 | 完整原 botGroupToolAuthorization，完整原 validateExecutionAuthority/updateExecution，实际 members+heartbeat HTTP；12 项原断言、2 条互操作链 | direct-port 消费者 |
| JSON 恢复、证明不公开、旧无授权字段保留 none、损坏拒绝 | state.ts/publicExecution；11 项 BDD 中的恢复、旧数据、模式/请求者/证明篡改测试 | adapted-port |

服务只同步读取可信成员归属指向的账户 `{ownerId, region}`，不接收客户端账户证明；执行/轮次保存 generation 与成员 revision，公开执行响应剥离内部证明。查询抛错、缺失或格式错误返回通用 503，不能继续领取、延长租约或交付；瞬时故障不会被维护逻辑当成确定撤销，恢复后同一有效执行可重试。inactive/null/代次或成员变化为确定撤权，旧排队及运行任务在维护时取消，即使停用期间没有请求也无法在恢复后复活。

授权变更沿成员 revision 失效整项旧 grant，包括该伙伴原有 owner 执行；这与原客户端对所有模式都检查 accessRevision 一致。相同模式的显式写入不推进 revision（私有服务无实现可读，作为幂等适配规则记录）；新的 operationId 携带旧 expectedRevision 仍冲突。旧请求不能自行升级模式，访客不能取消主人的任务或进入其分工计划。

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-guest.ts
pnpm exec vitest run --config .codex-audit/guest-upstream.config.mjs --maxWorkers=2
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 实施前原工具授权完整 **12 项通过**；服务首批 **8 项红灯**，保存在 `.codex-audit/guest-red.log`。
- 类型检查通过，完整 **30 文件/185 项通过**（原172 + 11服务BDD + 2原消费者HTTP链），`.codex-audit/guest-full.log`。
- 原 manage 整个动作体保留，互操作只行使 botAccess 分支；resolveGroup/groupSnapshot/result/current/running 是显式合成边界。原工具授权、原成员+租约检查、原 grant/Thread route key 保持函数体。未把这些边界称为完整 Electron 宿主运行。
- 原翻译函数与五种语言资源一起打包，Electron 仅替换 OS locale；原 JSON 有重复键构建警告，未改动上游资源。审计产物保存在 `.codex-audit/`，不提交。
- 旧邀请首次加入测试改为验证默认 chat 执行；邀请/引用/Thread 的三个“未授权”负向测试改为先显式设 none，原拒绝断言及撤权覆盖保留。
- 无依赖安装；根版本、宿主、contract、锁文件、README、AGENTS 和生产均未修改。`groupDiscussionParity` 仍不暴露。

## 保留差异与未验证项

**部分完成**：外部真人使用群内宿主伙伴的授权与执行链已完成本批验证。外部伙伴身份、跨 owner 伙伴领取、访客分工/继续旧源、入会系统事件、跨区域群仍未实施；不能称完整群聊对标。

旧 JSON 未记录 guestAccess 时保留 none；新群和新加入伙伴为 chat，显式授权可统一到上游默认。执行开始后发生授权变化须发起新请求，旧轮次不能借新授权续跑。账户 generation 必须由宿主持久、不可回退地维护，沿总控现有 V5 恢复门禁；本批没有新建第二份账户状态。新 chat/tools 执行不能交给旧二进制解释，回退需停服恢复完整旧备份，不能删字段绕过校验。

客户端私密运行时完整源码已核对：botProfileRuntime:532–551 清空 chat 的记忆/扩展目录/可写目录及配置，:863 使用公开 description，:910 禁止 Home 挂载；localDb/ipc/bots:334–382 隔离模式/revision/Thread 的 lane 与工作目录。云不复制客户端数据库。本批未运行完整 chatGroupPrivacy / botGroupLaneTx / Electron Agent 宿主，不能据 route key 和工具授权测试宣称已验证真实私密文件隔离。原文件交付的分类/读取/上传/seal 复核源码已映射到同一 validateExecutionAuthority，未新增完整出站文件交付互操作测试。

媒体 API 本身没有 execution 参数，现有主人设备仍按账户/房间权限访问媒体；访客 tools 的逐次文件授权由原执行器在交付边界复核，本批服务同时拒绝旧租约完成。真实模型、系统文件/媒体缓存、UI截图、手机原生未运行；手机按维护者要求暂缓。macOS Node22/loopback 已运行，Windows/Linux未运行，本批无平台分支、Shell进程、图标、打包资源变化。

## CHANGELOG

- 新增伙伴访客授权端点与成员 CAS；主群和 Thread 执行携带可信 chat/tools 模式与 grant revision。
- 持久发起人账户/成员代次，防止停用恢复、离群重入、撤权再授权和旧领取回执恢复任务。
- 增加11项BDD、2项原消费者HTTP链与12项独立原授权断言；保留历史未授权负向覆盖。
- code-simplifier独立复核：轮次开始的连续布尔参数改为命名选项，资格筛选每个伙伴只读一次成员，并移除无语义增益的撤权转发函数；不改授权判断、顺序、取消、回执或原断言。简化后类型检查和30文件/185项再次通过，`.codex-audit/guest-simplified.log`。
