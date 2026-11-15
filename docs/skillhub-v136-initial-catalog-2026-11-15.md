# OLUME 国内 SkillHub 首批技能

上游为 `makecindy/cindy` 的固定发行 `v0.1.136`，提交 `7227e8311a2d782f399323b21483c072fb1353b8`。首批采用上游伙伴包 `0.5.2` 中的十个独立证据处理技能。每个来源目录包含原 `SKILL.md`、Python 脚本、输入样例与输入输出契约。本批添加基于伙伴包的显式版本字段、固定来源说明、原 Apache-2.0 `LICENSE` 和原 `NOTICE`，保留原正文、脚本、模板字节。 [上游发行](https://github.com/makecindy/cindy/releases/tag/v0.1.136) · [LICENSE](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/LICENSE) · [NOTICE](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/NOTICE)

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

上游 `learn` 需要 `cindy_helper` 与托管 Learn Host，主题创建和插件创建包含专属 Host 与格式要求。其完整可用性需要在 OLUME 另行对照后确认。本批公开目录仅收录上表的独立技能，临时验收条目使用私有可见性。 [上游内置技能说明](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/system-skills/README.md)
