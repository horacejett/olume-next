# SharedTask 发布入口、全冷备与客户端入口增量验收

本批基于干净 **root 0.1.17 / d5e669bc52f7f7795d4479c0147537cc4d043256**。总控已在 `services/server.ts` 显式传入 `sharedTasks: true`，真实 `start.mjs` 可以提供共享任务；`createCloudRuntime` 仍允许测试或其他宿主不配置此能力。本批保留该接线，不再添加第二个默认关闭的部署开关，不修改根/A工作树或实际服务器。

增量只包含：共享网页接受当前 OLUME 邀请提示值；独立发布测试模块；现有 smoke 的34行增量；固定基线重建验证器。原基础双账户冷恢复、群聊生命周期及账户检查全部保留。**整体客户端对齐仍为部分完成**，源码有入口不等于实际桌面/手机已通过验收。

## 来源与最小接线

2026-11-03 00:05（Asia/Shanghai）通过官方 GitHub API重新核验最新正式版本仍为 [makecindy/cindy v0.1.121](https://github.com/makecindy/cindy/releases/tag/v0.1.121)，固定commit **727afb1ad6902176e2ec55254154b900c489a998**，Apache-2.0。公开消费者、协议、MediaStore继续沿用前批固定源码和许可证。私有云实现没有公开，不将自有权限库描述为私有后端直接移植。未安装依赖。

| 链路 | 当前实现和证据 | 状态 |
| --- | --- | --- |
| 实际进程入口 | root17 `services/server.ts` → `createCloudRuntime({ sharedTasks: true })` →账户原会话/授权事实→`SharedTaskService`；发布 `start.mjs` 再进入cloud-server bundle | adapted-port；本机独立发布实测 |
| 部署 smoke 增量 | `services/device-link/shared-task/release-probe.mjs`；一文件patch接入 `apps/account-service/scripts/deployment-smoke.mjs`，不重写server/runtime/media | adapted-port（自有部署验收） |
| 当前桌面邀请 | 客户端 `apps/desktop/src/shared/invitationApp.ts` 产生 `olume/olumecn/olumedev`；网页原先只认Cindy，现 `page.ts` 允许固定六种提示值，仍只生成固定 `olume-next` 与固定服务origin | adapted-port；新增3项VM回归 |
| 全冷备 | 原 `scripts/full-backup.mjs create/verify/restore` 原样执行，账户CLI显式撤销全部会话；共享任务目录按文件摘要完整复制 | adapted-port；本机完整冷备恢复实测 |

精确patch为 `docs/patches/shared-task-deployment-2026-11-03.patch`，只有发布smoke一个目标。JSON清单记录固定root、patch、所有模块与before/after SHA256。整合时取本提交的三个模块文件，再应用patch；不要重放11月2日八文件patch或覆盖root的server/runtime。版本及根README/AGENTS/部署记录由总控更新。

## 冷恢复的正确终态

1. 通过真实PKCE和离线账户CLI创建独立合成房主/访客，启用 `shared-task-v2`，整机远控保持关闭。真实双向WS中继覆盖访客invoke和房主reply，服务改写伪造来源；只验证运输合同，不称作Agent执行。
2. 创建任务、加入、核对公开membership身份，上传 **1 MiB**附件；跨成员读取、Range与HEAD通过。另建并显式关闭一个任务。
3. 正常SIGTERM→重启：原会话仍有效，原任务保持active、memberId不变、附件可重新签发，双向WS仍可用。冷备前再签发GET及尚未使用的PUT票据。
4. 停机后，对 `device-link/shared-task/` 的所有文件逐一取SHA256，包括JSON、实际对象和媒体元数据；调用真实加密全冷备create、verify、restore。恢复启动前，副本及原目录都与原摘要完全相同。说明附件进入备份，不只是目录或JSON存在。
5. 恢复会撤销host session。使用**相同账户、相同物理deviceId**重新PKCE登录：旧任务和原显式关闭任务均为closed；旧access/refresh返回401，旧邀请join返回404，旧任务重新邀请404，旧媒体重新签发404，旧GET/未使用PUT URL返回403。旧scope发WS调用得到relay-error。
6. 同一local session显式新建，获得新的sharedTaskId和memberId，新的邀请、加入、附件可正常使用，然后显式关闭。它是新的授权，不恢复旧链接。
7. 再次停止并重启恢复副本：仍重复核对旧任务closed、旧票据/邀请/媒体拒绝，证明关闭不是仅存在内存。演练结束时原数据目录所有文件摘要仍与备份前一致。

“旧媒体不复活”指访问授权不恢复，不是销毁归档中的附件字节。历史对象仍在恢复目录里，但没有旧任务的活动授权就不能领取新URL。恢复副本不会回写原实例；没有操作生产凭据、旧生产、真实模型/ASR/IM或扩大sudo权限。

## 干净发布证据与复现

```sh
node services/device-link/verify-shared-task-deployment.mjs /absolute/path/to/OLume-cloud
```

验证器仅从固定Git commit归档；逐项核验模块和patch摘要，使用已安装依赖，执行类型与行为检查。然后在**临时副本**创建一个组合验证commit，要求工作树干净，以现有build-release生成仓库外产物。`release.json` 的 `sourceDirty=false`、sourceCommit与该临时commit一致；这是本地组合候选证据，不冒充root已发布commit或GitHub上的正式发布。

测试助手也打成独立bundle：传 `--release` 后不加载构建依赖，搬离仓库运行真实 `start.mjs`、账户CLI及全冷备CLI；产物不存在node_modules。助手自行核对release.json中全部文件的SHA。验证完成将发布清单、助手和结果保存到 `.codex-audit/shared-task-deployment/`；临时源码及测试账户删除。

最终结果见同目录 `patch-verification.json`：三项类型检查（services/account/relay）、17文件312项设备/宿主测试、4文件45项relay、7文件118项原SharedTask消费者，以及完整独立发布smoke。另在当前客户端固定源码运行邀请消费者12项通过。没有启动Electron或手机。最终commit/tree、发布清单SHA及助手SHA在结果JSON中，当前实际部署版本仍以总控部署记录为准。

本次通过的组合验证commit为 `5e4c66d25e5c87333728ef96995b7dfd0706c76d`，tree为 `a571526ac9b02f42db2aae026c33cc7b8e8f1b07`；96个发布文件，清单SHA256 `18c3a29541170f36215467d8330f7adf8af19e5432d9257ad51897213a71dacd`；独立smoke助手SHA256 `f547a8fd105f8e9dbc5e00f2709b5599a6594c25c031662f5617177f31e5341d`。patch SHA256 `b92d0bac330595d11508a855fa94c5dab50995ce6ec531aa2915b27a56e6a377`。该commit仅存在于临时验证仓，临时仓已按设计清理；固定基线、模块摘要、补丁与验证脚本可重建相同源码tree，不保证新生成commit时间戳相同。

code-simplifier复核限定本次改动：HTTP状态解析、WS收发、附件检查和目录摘要分别用命名函数；原smoke只负责生命周期和插入点。未修改既有业务状态机、框架、依赖或原字节存储内核。验证器初版把依赖目录符号链接视为源码未提交，已修正为仅在临时仓排除node_modules链接；实际源文件仍要求全部已提交，未隐藏源代码变更。

## 当前客户端入口与上游差异

客户端固定审计 **1fb4ec744d270c513295f329d4813fd1e450b5de**，只读 `OLume-next` 源码。逐文件证据见 `shared-task-client-audit-2026-11-03.json`：对照前批已按Git blob验证的v121源码，98个本地存在的文件中75个字节一致；这是文件证据，不能换算为功能完成率。

| 行为 | 上游 → 当前客户端 | 判断与缺口 |
| --- | --- | --- |
| Desktop创建/管理/加入 | `SessionTaskMenu`、`SharedTaskDialog`/`JoinSharedTaskDialog` → `preload/preload.ts`共享通道→`bootstrap-electron.ts`注册的`sharedTaskIpc`/`sharedTaskCommands`→`sharedTaskApi`→当前deviceLink endpoint；设置页 `SettingsView` 也挂载管理对话框 | 已有可达源码链；CN `config/endpoint.json` 指向c.olume.cn；未运行真实UI |
| Desktop网页回跳 | brandIdentity.primaryScheme=`olume-next`；`deepLink.ts` 显式将品牌scheme传给原邀请parser；`MainLayout` 消费shared-task-join并打开加入对话框 | 已有适配链；本批修复网页拒绝新app提示值。实际浏览器→OS→原生冷/热启动blocked（未实测） |
| Mobile加入与任务页 | `app/+native-intent.ts`→`sharedTaskInvitationIntent.ts`→`app/shared-session.tsx`→Admission/Screen→`useSharedTaskApi` | 原产品链存在；当前app.config/env仍使用cindy/cindycn/cindydev身份，邀请intent默认也只认这些scheme。网页当前只唤起olume-next桌面，不声明可直接打开手机；OLume原生身份迁移及手机handoff未完成 |
| 列表刷新 | v121 `sharedTaskListPoller` 的30秒活动轮询、可见性/前台控制、成员变更与撤权即时刷新；Desktop list请求5秒复用及fresh失效 | 当前Desktop `useSharedTaskTasks`、Mobile `useSharedTasks`仍每5秒轮询，没有接入新的通知/poller；Desktop `sharedTaskApi`也未带上v121列表复用，Mobile `sharedTaskMembershipSignal.ts`尚不存在。**not-started：客户端最新策略未移植**，不能因协议包已包含poller就算可达 |
| 房主恢复调度 | v121 `sharedTaskHost.needsAuthorityRefresh`、未确认创建/关闭跟踪，`sharedTaskRuntime`区分本地5秒/服务端30秒及重连epoch | 当前仍使用较早的5秒restore调度；基础终态逻辑存在，但上述调度优化/孤立创建跟踪未齐。**not-started**，不能用本批云恢复测试替代客户端journal验收 |
| 房主交互权限 | v121 `sharedTaskDispatch`额外拒绝 `ghost_contribution_submit` / `ghost_cancel_plugin_review` 的访客确认 | 当前分支缺这两项附加拒绝；需要客户端核对工具可达性并补齐相应原测试，**not-started**；本批未验证或放宽房主工具权限 |

以上差异不是已批准的intentional-divergence。本专项只修补服务所属的邀请页兼容问题，其余留给客户端模块按固定源码补齐。已存在的合同与错误边界为adapted-port；没有实现或没有原生环境证据的项保留not-started/blocked，不宣称整条SharedTask完成。

## 平台与部署边界

本批实测平台为macOS arm64 / Node22，全部使用loopback和合成账户。未在本专项启动Ubuntu/Windows服务、Electron或手机，也未执行新机activate或配置修改。测试助手无新增依赖/本机路径依赖，可交总控对其同一正式发布包在新Ubuntu以olume用户运行；应保留固定受限helper，不恢复宽sudo。

root17的显式启用已解决“server.ts不可达”；实际新机启用、HTTPS/WSS反代及该正式SHA上的部署smoke须由总控记录。冷备验证覆盖本次SharedTask格式和合成附件，不是规模/压力/恢复时间目标或所有灾难情况承诺。禁用新入口不会删除新文件；旧binary的数据兼容性不可因能回滚代码就推定。
