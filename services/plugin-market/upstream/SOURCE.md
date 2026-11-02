# 市场原消费者验证来源

基线：makecindy/cindy v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`；2026-11-03 官方 GitHub 仓库、latest release 和 tag ref 三处核验。Apache-2.0，完整许可证见 LICENSE。

本目录目前只有可重放的源码验证配置，尚无市场后端。配置从固定 Git tree 提取 `packages/plugin-protocol` 全部原测试及实现、社区投稿 `plugin-contributions` 的 API/Host/prepared/IPC 原测试，以及 `plugin-market` 原 API 测试；其他导入按固定 Git tree 解析。原断言、函数体、官方冻结统计夹具不修改。

Node 适配只有 `electron.app.isPackaged=true` 的缺省 OS 边界；测试自己已有的 `vi.mock` 保持。parse5、zod 等测试传递依赖使用已安装客户端模块，不安装、不链接到生产市场。Vite/Vitest使用云根已锁定版本。不能把这些 mock 单元测试说成服务端 HTTP、原生 UI、真实审核或实际安装验收。

全部生成源码和测试日志在忽略的 `.codex-audit`，不调用真实账户、生产服务或用户安装包。固定 Git 身份及未来实施映射见 `docs/market-baseline-2026-11-03.md`。
