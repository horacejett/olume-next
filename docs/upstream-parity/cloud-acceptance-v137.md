# 云 0.1.43 候选验收

上游正式 `v0.1.137` 固定于 `2bd4acad80376fd06e33b0b6fd12efe7733042bb`。许可证为 Apache-2.0，许可证 blob 为 `d645695673349e3947e8e5ae42332d0ac3164cd7`。最新公开分支 `a2ecfc269f99992f862f071d952620bddef23dda` 未作为正式版引入。正式树的云功能逐项状态由客户端统一 [验收记录](https://github.com/horacejett/olume-next/blob/codex/olume-foundation/docs/olume/iterations/cloud-brand-acceptance-v137.md) 维护。 [固定上游源码](https://github.com/makecindy/cindy/tree/2bd4acad80376fd06e33b0b6fd12efe7733042bb)

| 操作 | 变化与核验 |
| --- | --- |
| A 创建或改名，B 读取 BOT 名称 | [云目录](../../services/companion-cloud/model.ts) 的创建、资料发布和 PATCH 接受桌面上限 200，保留权限。合成双设备 200 字符保真，201 字符拒绝。只覆盖云目录字段 |
| 市场新投稿、审核及冷备 | [对象](../../services/plugin-market/objects.ts) 新文件采用 `.olume`，先读当前后缀，旧对象可继续读取。[审批](../../services/plugin-market/reviewActions.ts) 和 [冷备](../../scripts/full-backup.mjs) 使用配套解析。旧读入对象和新写入对象均有测试 |
| 市场版本协商 | [HTTP 市场](../../services/plugin-market/index.ts) 优先 `x-olume-version`，早期客户端可继续发送旧头。以新、旧请求头访问真实回环 HTTP，都有版本选择测试 |
| 供应商分享公开引导页 | [共享页](../../services/device-link/provider-share-page.ts) 接受历史邀请并生成规范 OLUME 复制链接。沿用固定 HTTPS 来源、校验和 CSP |

`pnpm typecheck` 和 10 个定向测试文件 159 项通过，包括插件对象与备份恢复、权限拒绝、群和双设备资料、公开邀请。另用当前桌面和账户源码构造三套跨端测试，10 项通过，覆盖市场下载投稿、真实根账户签发以及头像/资料映射。正式 `c.olume.cn/healthz` 只读返回国内健康状态，0.1.43 未替换现网。

上线顺序先云后 Desktop 0.0.47。先核验当前档案和市场全量加密冷备、目标 Ubuntu 同包恢复，并用两代请求头灰度测试市场目录、投稿、审核及下载。云 0.1.43 写出新对象后，早期二进制无法读取新后缀；回退使用继续支持两种后缀的兼容构建，或者按核准流程恢复灰度前快照并核对之后的投稿与审核。旧版正在使用的两个 New API 站点不参与变更。
