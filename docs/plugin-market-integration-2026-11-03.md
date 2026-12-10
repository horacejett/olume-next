# 个人社区插件市场整合（2026-11-03）

## 实际26部署与待安装项

2026-11-03 02:58，`0.1.26 @aadb8983c217b9f3194b6151efa3e4d8cd6f6d35` 已部署 `/opt/olume-cloud/releases/0.1.26-aadb8983c`。127文件、sourceDirty=false，release.json SHA256 `d5683ff43696b02f330c4aaf030b6d2772b5c76c60db0878e21187a6e1bff846`。同SHA macOS/Ubuntu完整发布、实际审核CLI/批准与上架分离、原字节下载、完整冷备恢复及旧票据拒绝全部通过；A6项独立复核正式commit通过。管理20项在两个平台最终bundle均通过，生成安装器的五种隔离场景也通过，来源见[安装器验收脚本](upstream-parity/market-root-review/installer-smoke.py)。

首次激活被固定helper的RELEASE_DIRECTORY拒绝：新建解包根继承umask002为0775，未改变current；立即恢复24并确认active。静态目录审计仅根权限不符，附加/缺失文件均为0；仅修新目录0755，再冷备并激活成功。后续必须 `mkdir -m 0755`，在停服务前核对目录权限和精确文件集。不要因模式错误放宽helper。

公网独立新验收账户完成 prepare→HTTPS PUT→commit→精确回执→pending不公开→本人撤回，小型合成包不执行、不审核上架；保留其撤回历史和原包供冷备核验。既有账户、可信membership、组织关闭503、WSS/临时设备删除、1MiB媒体PUT/Range/HEAD/DELETE、RS256名片、公共V6/精确V5/LKG通过。原账户探针首轮断言失败，公开GET/HEAD响应核验正确，按当前探针源重建后串行通过，未因此改服务。03:00真实新机10文件11618字节冷备create/verify通过，服务重新active。

以下两项已上传、核对散列、完成前置测试，**仍未实际安装**，已一次性请求维护者管理员控制台执行，其他工作继续：

- 管理安装器 `/home/olume-admin/market-admin-20261103/install-market-admin-20261103.sh`，SHA256 `4ccb98f478ca72d8094bac8a491e09c3afc8f71255f54d25fe364692d9b3dc48`，只固定26发布/CLI及九动作，无自动审核。
- Nginx安装器 `/home/olume-admin/install-market-upload-nginx-20261103.sh`，SHA256 `941079a674ae3d03a39265521f19330ee56b35824a792a1779d4dedf439af99c`，候选配置e08a7996...，仅上传路径128MiB。

完成答复后核验root文件属性、sudo精确九项/非法动作拒绝、实际pending空或明确已撤回记录、Nginx精确规则及公网限额。当前仍为原100MiB代理限制；实际128MiB上传未验，不能把小包成功写成全限额通过。每次current更新后管理批准必须重新核对，因此待安装期间不要让26固定安装命令静默指向别版。

## 26部署前修正

25/aa6921419同SHA127文件已在macOS与Ubuntu完成完整发布、实际审核CLI/上架/下载和全冷恢复，但A独立复核发现原始PUBLIC_URL尾斜杠/主机大小写/默认端口导致冷备校验失败，以及既有localhost配置被新市场拒绝。切换前已拦截，**25未部署、安装器未授权执行**。26只导出复用现有serviceUrl并补回环localhost；类型及4文件82项通过，三种配置各执行实际runtime、create、独立bundle verify与restore。

02:53:53再次核验上游正式v0.1.121/727afb1及Apache-2.0未变，未引入main。管理候选的最终25bundle在macOS20/20，Ubuntu19/20；唯一失败是合成文件继承umask002，与生产拒绝组写要求一致，A2cf597273仅3行fixture权限修复已合入，26正式bundle将复验。生成的管理安装器在Ubuntu普通用户隔离目录5种场景全部通过（成功、散列不符、已有目标、错误current、sudoers全局失败回滚），仅系统路径/身份/visudo替代；没有实际安装。

以下25记录保留过程证据，不代替26最终SHA和线上结果。

当前源码25已完成接线，**实际部署仍24/816bd6b49，市场尚未上线**。客户端43/291139e7a已推送群内能力路由；完整个人投稿入口由D继续。C779944d/461d91c/d478778/9044c71/cf07ec6和A20f8ce6/29dbebb已串行整合，根负责发布、版本和部署。不能以组织Connection路由存在代替个人投稿，也不能以空目录200代替真实提审/下载。

本轮上游在02:29:16核验makecindy/cindy正式v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998，Apache-2.0；未引入未发布main e1bed897。公开协议/原包校验为direct-port或边界adapted-port，私有云按公开合同适配；逐项来源与差异见C专项报告，不声称取得私有后端源码或全应用升级完成。

根 `pnpm typecheck` 通过。相关验证：宿主/全冷备2文件45项、市场17文件247项、显式提供原客户端及正式账户源码后2文件4项、A持久独立复验7项通过；管理20项由A候选实际Node22/socket验证，根仍须最终bundle及Ubuntu再验。市场第一次4项因缺少来源环境跳过，后续显式4项全部通过；首次macOS长临时路径socket截断已用前置UTF-8长度检查和实际边界测试修复，根改用私有短测试目录。新增mjs声明补齐后完整类型通过，不重复将先前失败算成功。

依赖先查npm官方版本/完整性，网络metadata重试失败后用已有同完整性缓存offline安装，不执行依赖脚本。只把gray-matter的js-yaml固定3.15.2，保留ESLint既有4.3.0；包来源及许可证清单随bundle发布。有限code-simplifier复核保持宿主薄接线、复用市场校验器和已认证摘要；没有另写一套备份状态解析或新增数据库。

## 宿主与冷备接线要求

- 沿现有单端口runtime，使用当前sessions的authenticate/readAccountProfile/readIdentityCardProfile.subject；内部accountId和公开membershipId分离，issuer为固定配置publicUrl。
- 市场独立`plugin-market/state.json`保存HMAC key、回执、审核/上架/撤回及ACL，objects保存原包/图标；统一关闭等待对象工作结束。真实审核仅同UID本机socket，普通HTTP不提供管理动作。
- full-backup递归保留全部市场状态与对象，排除并协调市场writer锁/审核socket；对象引用、大小/摘要由C导出校验器与已认证manifest检查，不能只备份账户库。只有新目标恢复，旧票据因账户会话清空/进程绑定拒绝；切入前仍须核对快照之后撤回、下架、投稿权限和账号安全决定。
- 根发布包增加独立审核CLI/备份校验导出，依赖按来源清单锁定并带许可证。运行服务仍olume，审核管理不授予通用Node/任意路径或root应用。
- 使用真正编译包完成 prepare→PUT→commit→待审→明确批准/上架→目录/下载字节及全冷恢复；不执行插件、不调用真实模型或原生安装，不自动审核任何真实投稿。

## 代理限额候选

实际站点 `/etc/nginx/sites-available/olume-cloud` 为root:root0644单链接，启用链接指向该文件；2026-11-03只读核对SHA256 `a1aadab9179dfa4bcbea2ffaa8c2778da16e0bc49eba38f0c3f2d67777b147c3`，与已提交模板相等。原全局100MiB会提前拒绝协议允许的128MiB包。

候选仅新增精确`location = /api/plugin-uploads`，128m、client_body_timeout/proxy_send_timeout为300s，其他JSON/站点/设备中继规则保持。生产HTTPS由C使用此路径，开发回环仍用原`/dev-local/member-upload`。候选SHA256 `e08a7996fdd7b4e06d37b51b7425717877a1b798304677254de70d49bdb540fd`。

`deploy/alicloud/install-market-upload-nginx.sh` 将旧/新文件复制root私有目录后核验固定SHA，语法检查前后各一次，原子替换并只reload Nginx，失败恢复精确旧文件并reload。目录/链接/owner/mode/link count与既有stage均检查，不添加sudo规则。安装器已上传供隔离验证，**没有执行真实管理员安装**。

验收：本机Shell/Python语法通过；Ubuntu普通用户合成目录8项全部通过，真实文件复制/散列/原子替换/回退执行，nginx/systemd替代。首轮7/8暴露`set -e`不会退出AND-list左侧失败，拆成独立test后8/8通过，失败日志保留。另用新Ubuntu实际Nginx、临时合成证书及私有配置执行`nginx -t`通过；未启动监听、未读生产私钥。日志`.codex-audit/market-nginx-{tests,tests-final,syntax}.log`。

真实安装须与A审核管理工具一起准备具体版本/固定散列/回退说明后交维护者管理员控制台；现有olume-admin仅能test/reload，不能改root站点或sudo规则。此为已核实权限边界，不能用上传发布包或备份helper绕过。未安装时须如实保留100MiB公网限制，不把本地128MiB通过写成公网完整通过。

## 2026-12-10 桌面插件正式上架

维护者授权三个 OLUME 插件进入国内云插件市场。生产账户和市场继续运行 `0.1.49-f787524b`，发布前后同一 PID `246075` 且公网健康 200。无应用重启或域名切换。正式云固定审核工具原仅接受旧包后缀。源码 `6ae9003a0d` 支持 `.olume` 和历史扩展名，保留包目录、UUID、精确版本及固定审核 CLI 校验。

已安装仅绑定该生产发布的九项专用管理动作、root 拥有的 CLI 副本和固定批准记录。安装使用当前经验证的发布清单及固定 CLI SHA，四份文件校验、visudo 和真实待审查询通过。当前源码云 typecheck、22 项工具测试、精确线上 CLI 与 socket 20 项测试通过。切换生产版本须按现有流程重新核准工具。

| 插件 | 版本 | 公开目录标识 | 下载 SHA-256 |
| --- | --- | --- | --- |
| Meetings | 0.1.1 | `c3145fa38bd1e7f8e5ed081a1` | `f9e94b8d45ea7906efc85ca5ebcd4555d54d8cfb10c9021d639d735765a7517d` |
| Knowledge Bases | 0.1.0 | `cfbf4fd96b76d1aefd9770310` | `fcf8e15be80c7a668b3b04f87072cd3097bb19635623c0075c9c2ba7f32476cd` |
| 连接器 | 0.1.1 | `cf56e1fe6715100c79160fb8d` | `97947ca2e484d6e95d15cb75f4217b085c2dc1bb5459211464a17141bc1d8fef` |

三份原包以既有提交、审核、上架不同动作处理。随后用不同的已授权普通 OLUME 账号和桌面 0.0.63 的 `x-olume-version: 0.1.121`，请求正式公网目录、详情和下载票据并下载，逐字节匹配本地三份文件。条目按现有公开市场发布，安装仍由用户确认权限。当前证据覆盖正式市场，桌面插件业务实测另行登记。 [客户端入口](https://github.com/horacejett/olume-next/blob/codex/olume-foundation/docs/olume/iterations/legacy-integrations-plan-2026-12-03.md#2026-12-10-正式云插件市场)

独立 loopback 验收以同样三份包逐项演练下架和旧下载票据失效。正式环境如需撤下，只通过固定审核工具 `unlist` 精确指定该插件 ID，保留原审核记录，无需重启或回退数据库。

本轮复核 Cindy 最新正式 v0.1.170 `4f8bf69fbf507c7add64d8d9431c4073e3e8c908`，Apache-2.0 LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`，NOTICE blob `8a0a725caa23a95d89f25fdd6475d847c12501f3`。此修复只涉及 OLUME 部署专用审核工具。 [上游发行](https://github.com/makecindy/cindy/releases/tag/v0.1.170)


## 2026-12-10 桌面插件兼容候选

签名桌面 0.0.63 的 ASAR SHA-256 为 `b4fcfa25f09f96dcae92c036501d733613cc740d4ce175aa702108307a2d0869`。在实际 ASAR 的 `.vite/build/bootstrap-electron-Crbsy6eq.js` 中核验了固定请求头 `x-olume-version: 0.1.121`。目录、详情和下载共用该声明。这个数值指宿主协议基线，给包填 `minCindyVersion: 0.0.64` 时，服务端仍会判定 0.0.63 可下载。

候选沿用原协议头。支持三项新版插件的桌面另发 `x-olume-host-features: legacy-desktop-plugins-v1`。云服务只对上节三个确认的正式公开目录 ID 的 0.2.0 起发行及同线预发行使用这项能力条件。现有 `minCindyVersion` 仍全部生效。市场继续使用原已批准、曾上架、未撤销的历史版本回落，目录和详情显示同一发行，下载还单独重新验证显式请求的发行。分页区分会影响选包的能力，旧客户端保持原有作用域。声明用于选包，市场账号、短期票据及撤销继续使用现有鉴权。

真实市场发布前须先使用当前线上旧包做回归，然后部署兼容候选，确认两类头的目录、详情与下载握手。之后才逐项把新插件设为当前发行。旧包保持批准且已上架，不能把旧包一并撤销。每项上架后使用旧、新桌面各自实际请求头核对同一目录 ID 对应的版本和 SHA-256。旧桌面明确请求新发行时应得到 `RELEASE_UNAVAILABLE`。如需回退，先将目录指回已验证的旧发行，再撤销对应新发行，以终止先前签发的新包票据。若要回退云二进制，也必须先完成这两项并复核，否则无新门的旧服务可能接受仍有效的新发行 ID。

本轮合成验证走真实投稿、审核、上架、目录、详情、下载票据及对象读取。用相同 `0.1.121` 分别得到三份旧包与三份新包，验证实际 ZIP 字节、预发行筛选、原最低协议限制、第三方目录不受影响、跨能力游标拒绝，以及新桌面可显式下载仍有效的旧发行。云 `pnpm typecheck` 通过，市场 255 项通过，6 项按既有环境条件跳过。本批尚未部署。
