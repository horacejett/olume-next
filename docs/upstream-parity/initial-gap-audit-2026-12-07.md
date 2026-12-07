# Cindy v0.1.166 与 OLUME 的首轮源码对照

## 对照基线

核对时间为 2026-12-07 晚间（北京时间）。最新正式上游是 Cindy **v0.1.166**，发布于 22:14:39，提交 `2a2451a9c597d63e103ba15025ddc2d1e80a471f`。Apache-2.0 LICENSE blob 为 `d645695673349e3947e8e5ae42332d0ac3164cd7`，NOTICE blob 为 `8a0a725caa23a95d89f25fdd6475d847c12501f3`。以上基于正式发布、tag 指向和文件对象核对。逐项比较确定性较高的功能入口与原测试，整棵上游源码仍需在整合批次逐模块对照。 [正式发布](https://github.com/makecindy/cindy/releases/tag/v0.1.166) · [LICENSE](https://github.com/makecindy/cindy/blob/v0.1.166/LICENSE) · [NOTICE](https://github.com/makecindy/cindy/blob/v0.1.166/NOTICE)

| 组件 | OLUME 源码和发布证据 |
| --- | --- |
| 桌面 | 正式开发 `codex/olume-foundation@c11b4d60fc`。最新已签名公证的国内 Apple 芯片版 0.0.60 对应 `5199cac5bf`。历史基线后已分批回植，含 v0.1.160 多图请求和飞书终稿修复。 [发行核验](../olume/iterations/im-media-2026-12-06.md) |
| H5 | 独立仓 `main@0e34a47`。发布记录显示 `m.olume.cn` 为 0.1.29 `a9feaad`。`scripts/build-upstream-reference.sh` 仍固定上游 v0.1.130 的 `999f7b8b415b17d246acaed7fe07880439fcaf72`，加本项目 Web 适配及后续选取的补丁。 [构建入口](https://github.com/horacejett/olume-mobile/blob/0e34a47/scripts/build-upstream-reference.sh) · [上线记录](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md#0129-点按录音) |
| 云 | 独立仓 `codex/olume-cloud@1ca0af55ca`。23:28 只读 SSH 核对深圳发布指针及 systemd，账户 `0.1.49-f787524b`、独立 BOT `0.1.49-f787524ba`、模型 `0.1.46-c15965f7`、TURN `4.19.2-32d62f3b` 均 active。账户和模型健康、BOT 健康与就绪均为 HTTP 200。BOT 指向 SQLite 阶段发布目录。实际存储模式与全链流量另需验收回执。 [生产切换背景](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/shenzhen-production-cutover-2026-12-07.md) |

## 现在可以开工

| 优先级和改动范围 | 差异、处理方式和验收 |
| --- | --- |
| P0 · 桌面与 H5 设备连接 | `packages/device-link/src/client.ts` 已有失联重连、可靠 ACK 和补送。当前版本的超时会参考入站流量，正式版新增即便还能收到其他帧也约束 relay pong 的单独期限。当前的握手重置会清待确认状态，上游已修复双向同时握手时短暂复位导致确认丢失。优先从正式版引入完整补丁和原测试，连同 `dispatch.ts` 的弱网重放刻度核对，保留 OLUME 的 Web 设备、BOT 权限和媒体接线。验证中继失去 pong、假在线、双向握手、重连补读、慢连接和新旧端混用。现有云中继即可做隔离验证。瞬时复位保留确认的逻辑限于上游定义的设备路径，仍需验证分享、撤权时的完全重置。 [心跳修复](https://github.com/makecindy/cindy/pull/16143) · [自动恢复](https://github.com/makecindy/cindy/pull/16300) · [握手修复](https://github.com/makecindy/cindy/pull/16359) · [弱网补送](https://github.com/makecindy/cindy/pull/16222) |
| P0 · H5 会话恢复 | 新上游在 `MobileOutboxBridge.tsx`、`durableOutbox*.ts`、`DeviceLinkContext.tsx` 等处区分本机断网与电脑离线，处理重启后待发任务，以及撤销、回执丢失和状态收敛。现有 H5 的 `upstream/pilot/pilotWeb.tsx` 通过同源 RPC 开关设备连接，真正的 DeviceLinkClient 由 `scripts/h5/bundle.mjs` 在服务端打包。先确认该运行包编入了新共享客户端，再复用上游离线状态规则及队列用例。H5 已支持在线新建、续聊、停止和同标签回执，待发队列仍只读。保留网络恢复即拉历史的逻辑，待发删除和离线新建须补浏览器持久化及账号隔离。先做一份固定 v0.1.166 的隔离 H5 构建，验证刷新、重连、换号、中文输入、点按原声、历史音频和学习卡，实体 iPhone 复验麦克风和用户实际会话播放。设备连接的共享更改与桌面线一起整合。 [H5 代理入口](https://github.com/horacejett/olume-mobile/blob/0e34a47/upstream/pilot/pilotWeb.tsx) · [确认离线](https://github.com/makecindy/cindy/pull/16203) · [队列重启](https://github.com/makecindy/cindy/pull/16060) · [取消确认](https://github.com/makecindy/cindy/pull/16247) |
| P1 · 钉钉终稿 | 正式开发和 0.0.60 的 `packages/lizi-im/src/dingtalk/index.ts` 中 `sendMarkdownText()` 仍转给 `sendText()`。上游已有原生 Markdown 和测试。直接复用 API 与适配器更新，验收带标题、列表、链接的终稿、纯文本回退和文件消息回归。 [钉钉补丁](https://github.com/makecindy/cindy/pull/14972) |
| P1 · 插件市场用途筛选 | 当前 `GhostPluginPage.tsx` 有词串搜索和来源筛选，缺上游用途分类。可复用上游分类、数据投影与原测试，再接现有 OLUME 市场和安装流程。验收来源与用途组合、未分类旧条目和安装按钮。 [用途筛选补丁](https://github.com/makecindy/cindy/pull/16230) |
| P1 · Google Antigravity 桌面插件 | 0.0.60 安装产物有 Google 模型配置标识，桌面源码及包内缺官方 Antigravity ACP 插件完整调用链。当前插件市场宿主兼容基线为 0.1.121，官方插件 0.7.2 要求 0.1.148 起。复用官方 Plugin Harness、工具目录、验证回跳和插件代码，纳入 v0.1.166 的 Google 验证修正及可选 MCP 故障降级。补丁随完整宿主接入。先验证插件安装、引擎选择、工具权限、回跳、可选 MCP 失败和实际 `agy` 任务，再调整兼容声明。保持 OLUME 产品资产和本地模型、插件权限。 [官方插件清单](https://github.com/makecindy/cindy-official-plugins/blob/e76f58226bba0788130650f0e7ce9ba4a6ab25e8/cindy-antigravity-acp/ghost.json) · [验证回跳修复](https://github.com/makecindy/cindy/pull/16353) |
| P1 · 独立 BOT 群话题翻页 | 云 `services/companion-cloud/model.ts` 已有按话题拉消息和 WS 补读。`/me` 缺 `groupThreadIndex` 能力及单独的 `GET /v1/conversations/:room/threads`。上游公开客户端已有带 `hasMore`、`nextBefore` 的合同及历史话题编辑、删除追踪。复用公开消费端、类型和原测试，在独立 BOT worker 补索引和分页，复测历史编辑、删除、离群、跨页去重和旧客户端回退，分别检查历史分页游标与实时最新位置。 [客户端合同](https://github.com/makecindy/cindy/pull/15099) · [现有话题用例](https://github.com/horacejett/olume-next/blob/1ca0af55ca52b52970a05815513a7045f977a63b/services/companion-cloud/thread-interop.test.ts) |
| P1 · 任务重启接续 | 桌面已有旧任务带历史继续、任务迁移和运行恢复的部分基础。先复核上游「离线排队、多次重启恢复、更新后继续」与 `apps/desktop/src/main/maker-ipc/recoveryCoordinator.ts` 和任务迁移入口的重合。能覆盖现有行为的完整上游实现优先替换，保留旧任务导入和会话权限。用同一组夹具验证更新退出、手工暂停、排队中的附件、重复重启和跨设备迁移失败时的原任务保留。 [离线恢复](https://github.com/makecindy/cindy/pull/15316) · [更新后接续](https://github.com/makecindy/cindy/pull/14284) · [跨设备中断](https://github.com/makecindy/cindy/pull/16113) |

## 需要成组处理的兼容项

- **远程资源与定时列表增量**。上游同时改了桌面投影、协议包和手机客户端，连同目录失败退避成组引入。保留旧端全量回退，验证无缓存、缓存失效、大资源和弱网。不能只替换 H5 读取端。 [资源列表补丁](https://github.com/makecindy/cindy/pull/16208) · [定时列表补丁](https://github.com/makecindy/cindy/pull/16200)
- **WebP 缩略图及 Windows 插件启动**。H5 已请求缩略图，桌面有内联 WebP。补上游 filePeer 预览协商与缓存隔离，保留旧格式和权限检查。Windows 调度与导入已做部分环境透传，插件 worker 仍需对照 `PATHEXT`、`ComSpec` 和大小写，并以签名包验证真正启动。 [缩略图补丁](https://github.com/makecindy/cindy/pull/16218) · [Windows 启动补丁](https://github.com/makecindy/cindy/commit/560d636e867e2cd32637e823dc9aa34941c81bb4)
- **邀请及分享短链**。OLUME 已有群和共享任务长链接。v0.1.166 客户端的 `/api/shares`、`/api/chat-invites/:id/token` 与 `/chat-invite/:id` 是额外公开合同。先比对签发、兑换、撤销、过期和账号归属，继续支持已有长链接。群邀请和插件分享分别验收。 [上游短链签发](https://github.com/makecindy/cindy/blob/v0.1.166/apps/desktop/src/main/maker-ipc/chatInviteShares.ts) · [OLUME 云源码](https://github.com/horacejett/olume-next/tree/codex/olume-cloud/services/companion-cloud)
- **AgentNet 中继及完整桌面控制**。公开 `packages/agent-net-relay` 值得拿到隔离环境直接跑原测试。替换前须验证注册信任、设备授权、协议降级和新旧客户端。已运行的 coturn 和 BOT/H5 会话能力继续沿用。H5 全桌面画面与操作、完整远程文件浏览仍需 Web 适配和实机验收。桌面插件配置留在桌面，CAD 和移动原生身份仍按现行范围处理。 [正式版公开中继](https://github.com/makecindy/cindy/tree/v0.1.166/packages/agent-net-relay) · [H5 能力台账](https://github.com/horacejett/olume-mobile/blob/main/docs/MOBILE-PARITY.md)

- **托管 Webhook 与云电脑**。前者仍缺正式托管回调、队列和 GitHub App 配置，可以先复用公开消费端验证重试与去重。后者已有公开 Host 客户端，OLUME 缺资源、配额、电源和授权接口。需要独立的业务服务和资源预算，登录服务继续负责认证。这两项目前没有端到端上线证据。 [Webhook 对照](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/upstream-parity/cloud-endpoints-v136-2026-11-16.md) · [云电脑调用合同](https://github.com/makecindy/cindy/blob/v0.1.166/apps/desktop/src/main/device-link/cloudComputerApi.ts)

本轮为源码自查。核对了正式 tag、逐项补丁入口、当前代码、发布记录和云运行指针。暂无新功能提交、打包或服务切换。每项合入前补原测试、受影响的 typecheck 和跨端回归，发布前再核对 OLUME 品牌资产、服务域名、TapDB 禁用和现有用户兼容。按上表可并行启动设备链路、H5 会话、桌面插件/钉钉及 BOT 话题索引，整合时串行合并共享设备、IPC 与跨版本合同。
