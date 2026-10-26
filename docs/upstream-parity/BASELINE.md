# 源码基线与行为映射

- 来源：https://github.com/makecindy/cindy
- tag：`v0.1.115`
- commit：`6e12261af3121a1fc8f56a23481f3b99bb32787c`
- 核验日期：2026-10-27（Asia/Shanghai）
- 许可证：Apache-2.0；保留根 LICENSE、NOTICE 与 docs/legal/notices。
- 新仓采用独立提交历史；上游 ref 保留在本地 upstream remote，来源 commit 在此固定，不宣称原始代码由 OLUME 从零编写。

## 实施状态

本表的 `direct-port` 表示源码按基线完整导入，不等于运行验证通过。需要运行证据的项目在验证列单独登记；未列全的行为不得概括为已验收。

| 行为 | 来源文件 / 测试 | OLUME 文件 | 采用方式 | 验证 / 缺口 |
| --- | --- | --- | --- | --- |
| Bot 生命周期、工作区与记忆 | apps/desktop/src/main/maker-ipc/botLifecycleService.ts、botWorkspaceRuntime.ts、botMemoryService.ts 及 __tests__ | 同路径 | direct-port | 未实测，不改编排 |
| Bot 委派与恢复 | botDelegationService.ts、botDelegationLifecycle.ts、botRuntimeRestore.ts（上述目录） | 同路径 | direct-port | 待定向测试 |
| 主进程 / preload / renderer / 本地数据库 | apps/desktop/src/{main,preload,renderer}、drizzle | 同路径 | direct-port | 保留架构和历史 migration |
| 品牌显示与系统身份 | packages/maker-shared/src/{branding,brandIdentity}.ts | 同路径 | not-started | 需独立数据和协议身份 |
| 登录 / 续期 / 凭证存储 | packages/auth-client/src/{client,types}.ts、apps/desktop/src/main/authManager.ts | 同路径与新增服务 | not-started | 先读完整入口与错误恢复 |
| 端点选择 / 缓存 / 镜像 | config/endpoint*.json、main/{clientEndpointsService,endpointManifestLoader,endpointManifestCache}.ts | 同路径 | not-started | 不能遗留上游远程覆盖 |
| 更新与分发 | apps/desktop/forge.config.ts、main/updateService.ts、cindy-updater | 同路径 | not-started | 独立发布通道；真机未授权 |
| 遥测与心跳 | renderer/analytics/tapdbClient.ts、main/heartbeatService.ts | 同路径 | not-started | OLUME 无已确认采集目标 |
| 开源声明 | LICENSE、NOTICE、docs/legal/notices | 同路径 | direct-port | 许可证文件保持，UI 添加小型来源入口 |

## 明确保留差异

- 独立产品身份与发行渠道；不认领、导入或清理原客户端/旧 OLume 的目录或进程。
- 自有账户与通道服务；尚未接入的云能力必须保留未完成状态。
- 包作用域、内部协议名与原有数据库迁移保持，避免品牌工作侵入核心架构。

## 验证记录

初始化：源码 checkout 成功，尚未安装全部依赖，尚未运行应用或上游测试。真实应用测试由维护者决定；此限制覆盖旧工作区规则中的强制真机条款。
