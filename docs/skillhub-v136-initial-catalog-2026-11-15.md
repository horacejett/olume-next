# OLUME 国内 SkillHub 首批技能

上游为 `makecindy/cindy` 的固定发行 `v0.1.136`，提交 `7227e8311a2d782f399323b21483c072fb1353b8`。首批采用上游 BOT 包 `0.5.2` 中的十个独立证据处理技能。每个来源目录包含原 `SKILL.md`、Python 脚本、输入样例与输入输出契约。本批添加基于 BOT 包的显式版本字段、固定来源说明、原 Apache-2.0 `LICENSE` 和原 `NOTICE`，保留原正文、脚本、模板字节。 [上游发行](https://github.com/makecindy/cindy/releases/tag/v0.1.136) · [LICENSE](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/LICENSE) · [NOTICE](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/NOTICE)

这些脚本使用 Python 3.10+ 标准库，读取显式提供的 stdin、写 stdout，不依赖外部网站、帐号或 OLUME 特权接口。源码使用受限输入及数据校验，技能安装不执行脚本。每个原始样例已在隔离环境按 `python3 -I -B` 运行并核对输出。固定云36与固定 v0.1.136 原桌面发布器、审核 CLI、目录、下载器、安装器的隔离链对下列十项全部通过，每次安装核对七个文件字节和 registry 归属。

| 市场名称 | 标识与固定来源 | 功能 |
| --- | --- | --- |
| 交付证据核对 | [engineer-bot-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/engineer-bot/0.5.2/skills/engineer-bot-evidence) | 核对检查与证据是否属于当前交付版本 |
| 页面清单回归对比 | [startup-qa-bot-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/startup-qa-bot/0.5.2/skills/startup-qa-bot-evidence) | 根据两份清单识别同环境页面状态变化 |
| 原型验收检查 | [proto-bot-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/proto-bot/0.5.2/skills/proto-bot-evidence) | 复核给定原型的验收覆盖和缺失状态 |
| 资讯来源与链接去重 | [cooper-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/cooper/0.5.2/skills/cooper-evidence) | 按输入记录比较资讯与历史链接 |
| 审计发现记录去重 | [nightly-audit-engineer-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/nightly-audit-engineer/0.5.2/skills/nightly-audit-engineer-evidence) | 对显式输入的发现记录生成指纹并归并重复项 |
| 广告花费台账核对 | [ad-spend-watch-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/ad-spend-watch/0.5.2/skills/ad-spend-watch-evidence) | 根据给定台账和阈值核算花费与转化 |
| Apple 搜索广告词分析 | [apple-search-ads-review-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/apple-search-ads-review/0.5.2/skills/apple-search-ads-review-evidence) | 根据提供的数据分组汇总搜索词并生成候选词 |
| 检索关键词归组 | [seo-aeo-desk-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/seo-aeo-desk/0.5.2/skills/seo-aeo-desk-evidence) | 归并输入的词条、主题和估算指标 |
| 精灵图尺寸与色板检查 | [sable-game-art-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/sable-game-art/0.5.2/skills/sable-game-art-evidence) | 读取输入图像，报告尺寸、色板与分帧问题 |
| 视频时间轴校验 | [video-editor-evidence](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages/video-editor/0.5.2/skills/video-editor-evidence) | 检查给定时间轴片段和边界 |

上游 `learn` 需要 `cindy_helper` 与托管 Learn Host，主题创建和插件创建包含专属 Host 与格式要求。其完整可用性需要在 OLUME 另行对照后确认。本批公开目录仅收录上表的独立技能。 [上游内置技能说明](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/system-skills/README.md)

## 国内正式发布回执

管理员执行单 `t-sz07376nib2s0zk` 返回 0。运营通过受限 SSH 核对六项审核规则与专属 200 MiB 代理，云36、Nginx 和 H5 健康。先用独立 OLUME 账户提交一个私有条目，确认待审、批准、签名下载及原安装器落盘。随后撤下并删除该条目，原签名地址失效，正式公开目录始终搜不到该条目。

上表十个真实技能已在 `c.olume.cn` 按 `0.5.2` 审核发布。每项待审时均未进入市场，审核前按固定来源逐项核对七个文件摘要，批准后均在登录可见的公开目录中出现。签名对象均属于 `https://c.olume.cn`。各公开简介只保留用途和所需输入。

使用同一个获准的独立 OLUME 账号，分两次 PKCE 登录、使用两个临时设备会话及两套空白客户端配置，通过上游 v0.1.136 原安装器将十项全部安装到各自隔离目录。两套配置的每个包 SHA-256、七文件校验和 registry 结果一致。第二轮只读目录与下载，无审核或发布写入。两次会话均已注销并复验 401，临时客户端目录已清理。此次证据来自原桌面安装核心。两位独立账号的公网验证安排在下一次已批准的云升级停服冷备窗口新增专用测试账户后进行。

| 已核对的正式 ZIP | SHA-256 |
| --- | --- |
| `engineer-bot-evidence` | `d5a8eaeeef8e8313230aef12cd8ba6fd0d5cf8e51c930d7a1385ca3379bac24d` |
| `startup-qa-bot-evidence` | `d8e8a71d40bd299dd39f88731531204e8d3daa3cf4f7265926c78c8ea51c91e7` |
| `proto-bot-evidence` | `6371994be9ecf1389da53d732ac288d1cf5aa84baf2d5e4a31ac5b7b40663ed7` |
| `cooper-evidence` | `3837fe8d7bfa1625f51d51d1bb82a758686d557a4c3c78e0ac660061d8b394c0` |
| `nightly-audit-engineer-evidence` | `d0aacd8524c2564829b917ab57116ec0772379c6ed4271eb342dd10304726897` |
| `ad-spend-watch-evidence` | `20dd7d9c3b5f7ebc54d5e5a56f938110ff59a4701b9396920bca94246f4a808e` |
| `apple-search-ads-review-evidence` | `4471492845307e7364773186a228fe48fe8b9f6605ef2c9a5f5bafd731946e91` |
| `seo-aeo-desk-evidence` | `d96c8953cd739e84e96f7ac519d7ed830079b9455784ff859f41e4817520d9cc` |
| `sable-game-art-evidence` | `467c6e92fcb6d5c28eed278ab7ceae5777fe96b2a3ae9d4a2e85a5e26bf2808c` |
| `video-editor-evidence` | `f28f2a9aaee57894e95e3d4c85dcbd501fc2ca71d3ed84778fdc04200b4dccbc` |

零凭据的本机验收输出位于 `.codex-audit/skillhub-cloud36/{private-canary-live,public-seeds-live,public-seeds-second-profile}.log`。如需撤下技能，通过既有发布者或受限审核入口操作该条目。云回退同步遵循 [配置与内容回退](skillhub-cloud35-readiness-2026-11-15.md#上线顺序和回退)。
