# OLUME 国内 SkillHub 现状与上线准备

2026-11-15 北京时间，从固定发布物、公开 HTTPS 和新机的受限 SSH 复查。云35 `0.1.35-2c09bc44d` 已运行，内容、审核配置、代理和桌面清单在本轮检查中均未改动。

## 当前能用到哪里

| 环节 | 结果 |
| --- | --- |
| 服务 | 云35的统一宿主显式启用 SkillHub。匿名市场目录与本人已发布路由返回 HTTP 401 和 `AUTH_REQUIRED`，进入了 SkillHub 专属鉴权。 |
| 目录和账户 | 用已获准的独立测试账号临时登录，市场目录 `scope=market` 和本人已发布列表返回 200，`total` 均为 0。团队与部门返回 200 空集合，合成不存在的条目返回 404。退出 200 后本轮会话请求 `/api/me` 返回 401。 |
| 桌面入口 | 国内和国际 OLUME 清单的 `cindySkillHubApiBaseUrl`、`skillhubApiBaseUrl` 均为空。桌面 `canUseSkillHubCloud` 使用前者，并要求云会话。因此正式桌面还未向用户开启云技能市场。 |
| 审核 | 新机缺少 `/usr/local/libexec/olume-skillhub-admin`、运行 CLI 和 `olume-skillhub-admin` sudoers 规则。云35固定审核安装候选仍在 `/home/olume-admin/cloud35-stage.824ajH/skillhub/install-skillhub-admin.sh`，SHA-256 为 `aea483e9555d1b83c232437b90511ed2ed997e71769a5a0b85de03ca089697e8`。 |
| 上传 | 线上 `c.olume.cn` Nginx 缺 `/api/skills-hub/uploads/` 200 MiB 专属规则，目前从主站继承 100 MiB。已有 2 GiB 路由是设备中继对象专用。服务器协议允许原包 200 MiB。 |
| 组织 | 本轮只核验个人目录和空组织能力，未部署组织来源、组织身份信任和自动分发。 |

本次公网仅执行了账户授权、只读目录和注销。技能发布、审批、下载、安装与重启恢复已有 [云28同源集成证据](skillhub-integration-2026-11-03.md)，仍需在实际云35及正式安装包跑完整链路。核对云35和可重复测试范围见 [部署记录](cloud35-domestic-actual-2026-11-15.md) 与 [统一宿主](https://github.com/horacejett/olume-next/blob/2c09bc44dd5d260ddf5dd582ac71deec62df0809/services/server.ts#L7-L13)。

## 上游入口和复用范围

已从 GitHub 核验 `makecindy/cindy` 正式版 `v0.1.136`，提交 `7227e8311a2d782f399323b21483c072fb1353b8`，发布时间为 2026-11-13 11:10 北京时间，许可证 Apache-2.0。LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。 [固定标签](https://github.com/makecindy/cindy/releases/tag/v0.1.136) · [LICENSE](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/LICENSE)

- `skillhubApiBaseUrl` 留给已发布的旧 XD 服务消费者；`cindySkillHubApiBaseUrl` 是新客户端可选 HTTPS 基址，schema 无须升版。新客户端在值为空时抛 `UNSUPPORTED_CAPABILITY`，任何调用与 401 重试都不会回退到旧地址。只填写旧字段不会开启 OLUME 新版。 [上游清单字段](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/packages/maker-shared/src/clientEndpointSchema.ts#L107-L112) · [上游实际消费者](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/src/main/skillhub/hubApi.ts#L13-L38)
- 上游目录、详情、文件、版本和管理操作通过同一个 `skillhubApiFetch`。本仓此前复用公开消费者与原测试，服务端按公开合同做 OLUME 账户、对象签名和审核适配。本轮只核验真实入口。并未变更发布、下载及安装实现，也未将 v0.1.136 相对 v0.1.121 的变更标为全部合并。 [上游市场服务](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/src/main/skillhub/marketService.ts) · [既有实现矩阵](skillhub-baseline-2026-11-03.md)

## 上线顺序和回退

1. 先复核当前云35固定版本、内容审核路径和加密冷备。沿用已经核对摘要的云35审核候选，由新机管理员安装六个仅以 `olume` 身份运行的专用命令。安装后先跑 `pending` 和 `pending-visibility` 读操作，核对 `visudo` 和权限，再用专用合成条目手工验审阅、批准、撤下。公共提交只进入待审，每个内容与可见性动作保留独立授权。 [审核与发布候选](cloud35-domestic-canary-2026-11-15.md#阿里云暂存与预检) · [限定委派](../deploy/alicloud/olume-skillhub-admin.sudoers.example)
2. 按线上 `c.olume.cn` 站点重新生成只新增 `/api/skills-hub/uploads/` 的差异，按后端合同增加 `200m` 以及该路由的上传超时，保留现有 H5、媒体、插件和其他路径。现网配置 SHA-256 `a1aadab9179dfa4bcbea2ffaa8c2778da16e0bc49eba38f0c3f2d67777b147c3` 与旧安装器要求的 `e08a7996fdd7b4e06d37b51b7425717877a1b798304677254de70d49bdb540fd` 不同。旧暂存候选还会同时增加插件的 `/api/plugin-uploads` 规则。复用旧脚本的散列、原子替换、`nginx -t` 和失败回退流程，为本次仅技能上传的配置重新固定原本和候选摘要。 [原代理合同与回退步骤](../deploy/alicloud/install-skillhub-upload-nginx.sh)
3. 在国内受控桌面候选的实际端点清单只将 `cindySkillHubApiBaseUrl` 设为 `https://c.olume.cn`。按当前签名包实际采用的固定清单或自有远端清单交付，在可发布客户端上确认显示技能市场。以干净测试账号或受控合成技能验证提交、待审、审核后公开可见、下载、安装、失败重试及撤下。上限验证放在隔离的 Ubuntu 过代理验收，用 100–200 MiB 和超 200 MiB 的样例固定原代理行为，生产验收只需要小包。
4. 需要停止新增客户端接入时，把国内清单的 `cindySkillHubApiBaseUrl` 恢复为空并核对既有启动缓存，回退专属 Nginx 段前做好原文件核对。对已经提审或上架的记录，优先通过现有审核/撤下流程维护状态。完整冷恢复必须同时核对快照后的撤权或下架。旧 API、移动端域名、旧 manifest 字段和组织分发均独立处理。

本机复跑 `python3 -B -m unittest discover -s deploy/alicloud -p 'test_skillhub*.py'`，审核安装 7 项通过，Ubuntu 专用 Nginx 安装 8 项按平台跳过。`sh -n deploy/alicloud/install-skillhub-upload-nginx.sh` 通过。本轮没有启用审核、改反代、切客户端清单或发版。

## 云36审核和上传候选

固定发布物 `0.1.36-30ffd3cf` 的 `release.json` SHA-256 为 `e63f4d9b04068dcbed211fcb77aad1a87befe6ec4295156ab82c7c5efb11c160`。准备工具支持显式 `--release-id`，要求版本相等且后缀为已核验提交的 8–40 位前缀，同时保持原默认值及精确 `current` 检查。已在新机暂存并复核以下文件，实际安装顺序待云36和移动回跳完成后串行执行。

| 暂存文件 | SHA-256 |
| --- | --- |
| `/home/olume-admin/skillhub-admin-4fd1830c013df093/install-skillhub-admin.sh` | `c8d96ec7e52f1d797303acd4e21d31a8624614a76bacae49bf6f9a4a7bc707e5` |
| `/home/olume-admin/skillhub-nginx-candidate-20261115.conf` | `b93f5dc67f86c77372861420c182bd0174dfead36e0adce00b8c6f2f409b23d8` |
| `/home/olume-admin/install-skillhub-upload-nginx-20261115.sh` | `cc7e7eae19aed82b387d9ef0f6513993d10b164890140986a75b2fb280aea7db` |

代理候选是从现网配置插入一段专属上传路径，逐字保留其它路径。安装器校验现状、候选和替换前原文件，再原子替换并检查 Nginx，失败恢复原件。阿里云 Ubuntu 的隔离 Nginx 用 `Expect: 100-continue` 验证 6 个头部边界，未发送大型正文。技能上传的 100 MiB+1 和 200 MiB 返回 100 Continue，200 MiB+1 返回 413。普通 JSON 和既有插件在 100 MiB+1 仍返回 413，原设备对象在 200 MiB+1 仍返回 100 Continue。两套安装器在新机的 `sh -n` 均通过。更新后的审核安装 8 项在 macOS 通过，云仓 `pnpm typecheck` 通过。

云36隔离完整验收已完成。对暂存云36副本复核全部 150 个载荷，在本机回环临时库启动真实发行进程、创建合成账户并通过正常 PKCE 登录。固定 v0.1.121 原发布器、市场服务、共享下载器和安装器完成个人投稿。市场列表在待审时不显示，发行包自带 CLI 核对包文件和 SHA 后批准，条目进入公开列表，原安装器核验实际下载、文件字节、目录哈希及 registry 归属。撤下后目录移除条目、旧签名下载被拒，注销后原会话返回 401，进程、socket 和临时数据已清理。隔离验证没有提交任何正式市场内容，也没有运行正式签名应用。复现脚本和输出在本机云仓 `.codex-audit/skillhub-cloud36/`，复用 [固定桌面消费者构建](../services/skillhub-cloud/verify-consumer.ts)。

按相同边界从锁定 `v0.1.136` Git 对象构建消费者后，第二次独立试验也通过了全部步骤。夹具在临时目录调用上游 `configureUserDataDir` 与 `configureAppDataDir`，沿用真正的 Skill 跨进程锁、下载器和 registry。语言与 Electron 环境用夹具注入，安装目标为临时目录。云36已在 `c.olume.cn` 激活，云、Nginx 和原 H5 都 active。复验线上 Nginx 仍是安装器预期的原配置，专用审核工具还未安装。

## 正式审核、上传及首批目录已启用

管理员按固定材料完成六项审核规则及精确上传路由安装，Alibaba Cloud Assistant 执行单 `t-sz07376nib2s0zk` 退出 0。现网 Nginx 摘要与表中候选相同，受限 `pending` 和 `pending-visibility` 实际可用。已完成私有发布、审核、安装与撤下验收，以及十项真实技能公开发布与两套独立配置安装。 [条目、许可和正式 ZIP 摘要](skillhub-v136-initial-catalog-2026-11-15.md#国内正式发布回执)
