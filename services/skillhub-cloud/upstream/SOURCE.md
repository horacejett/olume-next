# SkillHub 固定来源

makecindy/cindy v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；完整 LICENSE 保留，原文件 SHA-256 见 source-manifest.json。

当前已有可重复的原消费端测试、源码调查及独立包校验；已有独立 JSON/对象发布事务，但没有 HTTP 接线、原安装下载互操作或机器扫描实现。source-suite.config.mjs 从固定 Git 对象加载原 SkillHub main 全部 40 个测试文件及 9 个 renderer 纯规则测试，不修改业务或断言；复用原 Electron test stub，加隔离临时目录，并将登录边界固定为无真实账号。详细入口、状态、IPC、持久化、取消/恢复、跨平台与未公开服务边界见 docs/skillhub-baseline-2026-11-03.md。

私有 cindy-skill-hub-server 不在已取得的公开仓库中；后续云实现只可记 adapted-port 公共合同，不能冒称直接移植私有服务。版本重用、目录 scope、folderHash/ZIP SHA 与插件社区投稿不同，不共享其状态模型。

包校验复用文件与适配逐项见 package-source.json；folderHash、packageIgnore、zipPacker 原断言一并保留。testLogger 只服务合成打包互操作，生产校验不引用打包器。云校验不会把结构检查称为 AI 安全扫描。

目录读取模块复用完整 infoMapping/skillhubCatalog 与原测试；新 catalog 读路径是公开合同 adapted-port，还未接入网络服务或原安装器。
