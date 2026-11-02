# 个人社区插件市场整合（2026-11-03）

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
