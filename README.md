# OLUME Cloud

云源码 **0.1.55 候选** 已接入插件自动化主机选择和排他租约，并修复回退安装保护后旧认领回执可能误报成功的问题。已用固定桌面候选和两版旧端完成隔离回环。正式安装保护和伙伴工作提示仍关闭，未部署。详见[桌面联验与复验命令](docs/upstream-parity/cloud-v206/integration.md)。

云源码 **0.1.53** 新增可选的本机停用条件。另一个安装在同一设备接管后，携带旧安装和版本的请求会收到冲突。未带条件的旧端仍存在误停用窗口。正式协商关闭，未部署。详见[复现与桌面接入合同](docs/upstream-parity/companion-install-v184.md)。

云源码 0.1.52 在隔离回环中验证了群任务延期到点、租约过期后的工作提示和漏收补扫。访客请求宿主的伙伴时也要核对发起时的主人授权，旧任务缺少证明须重新发起。正式入口仍关闭提示，当前桌面仍用原领取流程。未部署。详见[工作通知与桌面接线](docs/upstream-parity/work-notifications-v180.md)。

云源码 0.1.50 已支持同一账户跨设备停用离线伙伴、群消息正文编辑和待领取任务补扫。云端保留历史，项目处置由客户端核验。当前为未部署候选，详见[接口与回归](docs/upstream-parity/companion-v180.md)。

云源码 0.1.45 候选在既有国内、国际账号绑定上识别官方图像模型，支持 OpenAI Images 与明确开放原生协议的 Gemini 生图和参考图编辑。现网发布状态见台账。 [Gemini 能力与验收](docs/official-gemini-images-2026-11-23.md) · [部署记录](docs/cloud40-dual-gateway-login-2026-11-16.md)

**跨Agent/模型先读 [统一开发交接](https://github.com/horacejett/olume-next/blob/codex/olume-foundation/docs/olume/HANDOVER.md)**（本机客户端 `docs/olume/HANDOVER.md`）。维护者要求每次进展更新该正本；本仓状态/专项报告保留服务证据，由整合者串行回写综合状态，避免两套全文漂移。2026-11-04只读复核实际部署仍26、云/TURN active，市场/技能管理工具仍未装；本批只整理文档。

源码 **0.1.31（未部署）**：语音代理补双向心跳、空帧上限与身份/准入有界等待，保持30的有限试用配置合同。全类型及9文件86项相关回归通过，19788acab的141文件干净产物已通过macOS/Ubuntu同SHA完整发布与冷恢复；真实供应商、持久账本、原生应用仍未验，实际current仍26。详见[31传输整合](docs/speech-transport-integration-2026-11-03.md)。

源码 **0.1.30（未部署）**：托管语音已接统一账户、HTTP/WS与停机链，私有供应商配置和个人准入名单纳入加密冷备。原v121的487项测试、主线类型及108项最终相关行为通过；异步准入期间注销及取消竞态已修复，992b25ad5的141文件干净包已通过macOS/Ubuntu同SHA完整发布与冷恢复；独立审阅112项及来源差异已归档。实际仍运行26，真实ASR、持久计费、预热和原生应用未验，详见[30整合记录](docs/speech-integration-2026-11-03.md)。

上一源码 **0.1.29（未部署）**：飞书/Jira transport 接入显式私有配置、当前个人会员准入及加密冷恢复；默认关闭，尚无真实平台应用配置。技能市场新增六条固定审核管理工具与200MiB专用代理安装候选，macOS/Ubuntu隔离验收通过，未安装系统规则。源码类型、授权203项、配置/宿主/冷备60项通过；78a036cbc的140文件干净产物已同SHA通过macOS/Ubuntu完整冷恢复，详见[本轮记录](docs/oauth-broker-configuration-2026-11-03.md)。

28 的个人 SkillHub 已接入当前账户身份、原包上传、人工审核、目录下载、资料和可见性管理、下架与删除，schema 3 状态及原包纳入全冷备；群服务独立声明规划取消。d486e26dc的129文件干净包已通过macOS/Ubuntu同SHA完整冷恢复。客户端丢发布回执恢复、正式技能端点、实际部署和运维安装尚待收口，详见[28整合记录](docs/skillhub-integration-2026-11-03.md)。

OAuth broker 已接统一宿主，缺 provider/准入配置时明确503，客户端端点仍空；没有宣称飞书/Jira授权已可用。来源与边界见[专项](docs/upstream-parity/oauth-broker-2026-11-03.md)。

上一服务源码 **0.1.26**：个人社区插件市场已接入统一宿主，支持真实包上传、提审回执、人工审核/上架、目录与下载，完整冷备包含状态及对象；修复25候选的URL规范化和localhost配置兼容。公开协议和包校验复用固定v121，私有后端按公开合同适配。类型及相关行为通过；独立发布包与实际部署另记于[本轮整合](docs/plugin-market-integration-2026-11-03.md)。

实际部署 **0.1.26 @aadb8983c**（2026-11-03 02:58）。同SHA127文件包在macOS/Ubuntu完成实际市场审核、上架、下载和完整冷恢复；公网小包上传/回执/撤回及既有账户/WSS/媒体/名片/目录通过，含市场的真实新机冷备已验证。九条管理委派与128MiB代理规则等待管理员安装；客户端44完整投稿已整合，45群分工/本机自动接续已通过主线验收，组织/模型/原生仍有缺口。

22的改密/全部资源会话退出及密码恢复守卫保持；桌面安全入口已随客户端42整合，没有修改真实初始账户密码或撤销其所有会话。完整群讨论、跨区域及其他云服务仍有缺口，不称全部对齐。

19公共V6/精确V5目录已上线；同SHA双平台发布/冷恢复和公网当前客户端parser/source、ETag/HEAD/LKG验证通过。账户网关未配，目录不授予凭据或会员模型能力。

SharedTask实际入口、个人列表/群解散已启用；七条受限管理与TURN r2已安装、独立keyring已初始化。TURN独立公网peer UDP/TCP/TLS完整20/20、零丢包，ICE正式启用且18升级后复验保持。手机远控未实测，APNs/模型无凭据关闭。
2026-11-02起持续对齐最新正式上游，每轮先查版本/源码再直接复用。当前核验v0.1.121，独立自建relay已直接引入，不能替代全部账户/伙伴云。新阿里云 `c.olume.cn` 使用非root独立账户/设备/伙伴宿主；模型网关明确未配置，独立8443中转未初始化。旧生产保持隔离。持续矩阵见客户端分支 `docs/olume/CONTINUOUS-CLOUD-PARITY.md`，服务侧见 [当前状态](docs/PROJECT-STATE.md)。

OLUME 自有云服务的独立源码分支。客户端保留在 `codex/olume-foundation`；服务端独立开发、版本与发布，当前同属私有 GitHub 仓库 `horacejett/olume-next` 的 `codex/olume-cloud` 分支。

## 当前可运行内容

- `apps/account-service`：已有身份登录、独立密码、PKCE、会话刷新/撤销、本人改密及全部资源会话退出、V5持久停用/恢复和密码回退守卫、模型绑定/代理、显示名与 30 款预设头像，沿用已验收源码。
- `packages`：认证/模型/设备协议与许可证，以及直接复用的 v121 独立自建中转，固定源版本。
- `services/cloud-contract.ts`：同一账户验证结果供设备与伙伴服务使用的内部合同。
- `services/device-link`：同账户设备目录、认证 WebSocket 中继、presence、原版 DeviceLinkClient 分片/重连与设备撤销；可选APNs注册与通知、会话有效性复核；同区域跨账户分享审批/暂停/退出、账户授权代次、短期委派及最终同步会话复核；已接入账户鉴权的流式附件、限额、Range及撤销，字节存储直接复用原MediaStore。
- `services/companion-cloud`：伙伴资料 JSON、账户资料同步、文本/媒体一对一、历史/镜像、附件与公开头像对象、执行租约及可信远端主力；支持 Range/HEAD/取消下载。统一宿主已接入群成员、讨论队列、分工卡与恢复，以及同区域真人邀请、消息反应、引用与HTTP历史补读；已接入主群/Thread独立队列、读水位/关注和回复历史。群内外部真人使用宿主伙伴的chat/tools授权、携带本人伙伴入群及普通跨账户执行已部署；外部伙伴讨论/分工已随23部署，跨区域及完整群讨论仍未完成。头像回收显式启用才生效，未知账户引用及旧头像保留。
- `services/runtime.ts` / `server.ts`：同一身份库、实例锁与端口的统一宿主，停机清理与独立 Node 发布产物；可信回环反代来源限流默认关闭，部署需 Nginx 覆写 X-Real-IP。普通正文与流式媒体分别限制接收时长。实际部署版本与测试证据以部署记录为准，不表示完整自有云或真实手机可用。
- `services/plugin-market`：个人社区投稿、原包校验、幂等回执、人工审核和单独上架、下载及撤回；审核使用同UID私有Unix socket，HTTP不授予管理写权。市场管理委派与128MiB代理规则目前为待安装候选；组织发布与移动原生尚未完成。
- `services/skillhub-cloud`：个人技能包、版本/公开审核、目录与下载及管理，私有审核 socket 和 schema 3 冷恢复；源码已整合，实际服务与正式客户端端点未开放。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm test:device-link
pnpm test:relay
pnpm test:relay-interop
pnpm smoke:deployment
pnpm build:release /absolute/new-release
# 按 apps/account-service/.env.example 在仓库之外配置运行环境后：
pnpm start
```

未配置真实环境时只能运行合成测试。测试不会需要或发现用户真实凭据；正式部署与合成测试使用独立目录和配置。

目录、并行任务和验证进展见 [项目状态](docs/PROJECT-STATE.md)，客户端合同及来源见 [来源](docs/SOURCES.md)。

本批检查与缺口见 [11月2日集成验收](docs/INTEGRATION-2026-11-02.md)，历史证据见 [0.1.2验收](docs/INTEGRATION.md)。新服务器部署和回退边界见 [部署执行](docs/alicloud-deployment-2026-11-02.md)；不能把 `/healthz` 当全云就绪。
