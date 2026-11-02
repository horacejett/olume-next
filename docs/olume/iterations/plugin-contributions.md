# 个人插件社区投稿整合与验收

2026-11-03，客户端0.0.44 / desktop0.0.28 / cindy-tools0.0.1 / plugin-protocol0.0.1 / maker-shared0.0.9。正式安装包尚未发布。

## 来源和实施边界

03:07 CST再次核验GitHub正式release：makecindy/cindy v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998；Apache-2.0，LICENSE blob d645695673349e3947e8e5ae42332d0ac3164cd7。未发布main e1bed8973a72a7555405fccc297ecf832851a05e不整合。整应用仍是v115基础加已审增量，不能称全量v121。

来源D候选708de4327ad1a425e5918c1cc52df8fb40d73b38，相对9e316f7a7ad84887e9ec1adb47045a9949bf334a的93条净路径，按diff串行合入根291139e7ac9ad92009204567d4d3216af4714e75，未覆盖大型共享文件。唯一文本冲突为shared/ipc-errors.ts，保留原ACCOUNT_SECURITY错误并增加投稿错误；五语账户安全、群设置和品牌原样保留。语音fixture b576f0380959b0a1b7a53279a1c8e7d1db0e718c仅增加关闭菜单后的语义等待8行，不改保存行为。内置creator bundle16→17；无新依赖/lockfile/DB migration/移动原生变更。

完整来源提交、原测试和逐项映射见[专项第20/21批](../../upstream-parity/2026-11-02-client.md)。以下只列本次关键链：

| 行为 | 上游与OLUME同路径（desktop/src省略） | 状态 |
| --- | --- | --- |
| 发布按钮、选择当前安装、管理本人插件/版本/撤审 | renderer/features/plugin/{GhostPluginPage,PluginPublishDialog,MyPluginsPage}.tsx及原测试 | adapted-port，保留OLUME文案与原交互 |
| 精确快照、IPC、owner/批准/来源、未知结果恢复 | main/plugin-contributions/{registerIpc,prepared,host}.ts，preload/preload.ts及shared合同 | adapted-port，真实版本唯一时先取原回执，禁止重复上传 |
| 登录身份与个人权限 | main/plugin-contributions/api.ts及api.test.ts | adapted-port，仅可信discovery协商membership，签名与ACL在服务端 |
| Agent入口与权限 | main/mcp-integrations/ghost.ts、maker-host/index.ts、maker-ipc及packages/cindy-tools | direct-port，访客/restricted拒绝，Ask/Auto/Full Access沿用 |
| 本地内容导出、来源、可选releaseNotes、市场交付 | cindy-brain、plugin-market、packages/plugin-protocol、creator手册 | direct-port，既有安装/批准/启停/Library无迁移 |
| CN自有端点与共享错误 | config/endpoint.json、shared/ipc-errors.ts | adapted-port，CN pluginApiBaseUrl=c.olume.cn，Global为空；账户安全错误保留 |

## 服务与产品路径

正式服务cloud0.1.26 @aadb8983c217b9f3194b6151efa3e4d8cd6f6d35已在新机c.olume.cn运行。个人投稿HTTP、真实ZIP校验、待审、撤审、目录/下载以及加密全冷备已实现；同SHA macOS/Ubuntu完整发布/审核/上架/下载/冷恢复通过，公网小包上传→待审→撤回通过。审核与上架为两个独立动作，个人提交不会自动公开或获得官方身份。

客户端验收路径：插件列表→发布插件→选择本人本地安装→核对版本/用途/更新说明→提交审核→本人管理详情；也可从可信本地安装的使用详情进入同一发布弹窗。未知结果先查询相同operation回执，账户/安装/批准/内容不符时拒绝借用。个人署名投影遵循服务端返回，不从包作者推断权限。新的IPC仅可信桌面窗口，不进入device-link白名单，手机没有新增投稿页。

可信登录discovery显式olume_membership_v=1才使用membership_id；sub仍为内部accountId，ctx与membership_id匹配当前AuthState。旧会话无标记只经原refresh一次；没有discovery标记的上游仍按原sub/ctx。持久pending JSON仅包含未知commit摘要/安装绑定，不保存token、票据或临时包路径。公开与组织发布分离，组织authority缺配置仍关闭；不开放GitHub官方发布或凭空认领官方作者。

**尚待系统安装**：九条市场审核受限管理委派和Nginx128MiB精确上传location已准备并向维护者一次性提出管理员命令，尚未收到完成答复。当前小包通路可用，但不能宣称管理安装或128MiB公网边界已验收。账户/key旧七条工具与TURN r2此前已安装核实，不应重复请求。此处不改变旧版生产服务、域名、用户数据或凭据。

## 验证记录

根目录均为OLume-next，Node22/pnpm10和现有依赖；没有启动Electron或手机。

- 桌面typecheck通过；cindy-tools/plugin-protocol分别exec tsc --noEmit通过（首次误用@cindy/cindy-tools筛选没有执行该包，已用真实包名cindy-tools补验）。maker-shared及随包端点增量待下方收尾补记。
- 93路径中的24个桌面原行为测试1582/1582通过，包含Host105、页面/Agent/权限/导出/下载，数字不可与专项重复相加。协议4文件94/94，工具ghostMcp91/91。
- 存量恢复、端点与统计边界5文件163/163；本批未改变旧安装状态。新增品牌禁用/随包端点检查待下方收尾。
- pnpm build:bundles通过29个源码目标；包含main/preload/renderer，不是安装或运行。保留已有chunk size和构建元数据静态警告。
- D先运行固定上游原链81/81；补真实版本唯一预检后原Host红测1/48，再完成回执适配。专项插件Chromium120/120（6场景×5语×2主题×2尺寸）并已看overview；required changed467/468的唯一语音fixture时序失败经b576修复，同页220/220复验，未重跑整个changed。根已审截图，未把已有截图冒充根实机运行。
- 11条browser UNCOVERED路径继续保留，实际App/Sidebar/登录完整路由没有整体浏览器验收；Windows原子rename平台项在macOS跳过。相关jsdom测试和截图不能替代真实应用或Windows/Linux安装验收。
- brand terminology、endpoint source guard通过。文档检查最初因本整合记录尚未写入失败，完成文档后重跑；hygiene初次因origin/main不存在退出，改用实际origin/codex/olume-foundation基准，不能放宽基线。

按code-simplifier复核本批身份分支、恢复和IPC整合：复用原Host和共享schema，保留各个await前后的权限复核，无新平行发布器，也不为缩短代码合并不同授权时点。未做无关重构。

## 差异、回退和下一步

1. 独立 adapted Host→cloud HTTP 合成审核已完成，3项通过；根重复运行亦3/3通过，说明见下节。真实应用/公网整链仍未验，不能写成整体端到端完成。
2. 管理工具/128MiB代理安装后核验固定文件所有权、sudo允许/拒绝、精确发布批准和代理配置。后续发布会关闭不匹配的管理CLI，不能用可写发布目录绕过root批准。
3. 公网上架仍无实际社区内容，未用真实用户发布、真实模型、手机或Electron；APNs、模型网关、组织发证的真实依赖未解决。C继续SkillHub，D继续群分工/自动接续。
4. 客户端回退须整批撤销实现及CN端点，同时保留服务端已提交版本/审核决定；不能靠清本地pending或恢复旧客户端撤销远端事实。旧生产与原生手机身份继续隔离。

## 根收尾检查（03:12）

maker-shared exec tsc --noEmit通过，随包resolver测试5/5（包含CN插件自有端点、Global空、无网络/CDN/旧缓存访问）；两处真实TapDB禁用入口2/2。品牌同步/文档合同18/18通过，hygiene以origin/codex/olume-foundation为可信基准通过（363文件），未提高基线。正式文档与CHANGELOG同步；首次校验失败原因如上保留。

## 独立 Host × 实际云 HTTP 收口（03:21）

A候选2befce8fb/5d4a2d13d已合入云仓596a961b5/b2324476a；正式证据与可运行夹具在云仓docs/upstream-parity/adapted-host-review-2026-11-03.md。固定D708de4327与cloud26/aadb8983c实际Host/API/prepared/包快照/上传器/云账户与持久层走loopback TLS，生产HTTPS上传路径、正常CA校验；Electron壳、登录容器和安装器实例为合成边界。

3/3通过：可信discovery把真实签发JWT的accountId sub映射到membership；旧声明只refresh一次；JWT自报marker不能在未声明discovery下选择兼容分支。第一项还执行commit落盘后丢响应、云runtime关闭/重开、Host模块重载、重新PKCE、变更内容拒绝旧回执与同内容不同ZIP时间戳恢复：prepare/PUT/commit各1次，回执和原包sha完全一致。根在03:21以相同固定源码复跑3/3，7.74秒。

根d5f35eb73的Host/API/prepared/exportGhostPackage/serverApiClient/putObject六文件散列与审阅对象完全相同。首次夹具重复打包Undici导致跨实例invalid onError method，统一已装依赖后通过，未改产品上传器。严格类型检查通过；没有新的生产上传、用户数据、Electron或手机验收。

客户端0.0.44产品提交d5f35eb73fd5c3fbb1493ba7deed2cf8c183f9da已精确核验GitHub；市场root委派/128MiB代理仍未安装，保持线上26。后续C的SkillHub预审已发现待审元数据提前进入公共目录，反例确认、修复中且未部署；A转OAuth合同，D继续群分工。
