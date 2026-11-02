# 来源与分析工具

- 2026-11-02：设备客户端和 wire protocol 升级至 `makecindy/cindy@727afb1ad6902176e2ec55254154b900c489a998`（v0.1.121，Apache-2.0）。认证/模型包仍保留既有来源，不将局部升级标成全部上游已对齐。行为映射、原测试和适配见 [设备协议证据](upstream-device-link-2026-11-02.md)。

- OLUME 源基线：`horacejett/olume-next@53ff7082bd52481f3724e633eee6d7cfb0dac713`。
- 0.1.1 从相同源基线提取完整 `packages/device-link`，供真实 DeviceLinkClient 互操作验证；原包类型检查、测试和源码保留，依赖固定源锁解析版本。
- 上游客户端：`makecindy/cindy@6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。认证、模型与设备协议直接保留；服务端行为须依照公开客户端合同独立实现，不冒称取得上游私有服务源码。
- 包括 `packages/model-compat/LICENSE.opencodex` 在内的原许可证、根 LICENSE/NOTICE 保留。旧头像是维护者已指定资产，来源随 `apps/account-service/resources/avatars/README.md` 保留。
- 头像测试原来读取桌面目录；分离后使用从上述固定客户端提交 30 张 PNG 直接计算的 SHA-256 基线 fixture，继续与 HTTP 响应校验，服务端无需安装桌面工程。
- 模型协议包测试还依赖 `tools/pi` 的目录格式/纠正/读取工具，原文件及类型声明一起保留；不包含下载或更新入口。
- 依赖固定源锁中的 Node/pnpm 工具合同和各包已解析版本，不默认升级 latest。首次 offline 锁解析缺 @types/ws 元数据，改为 prefer-offline 获取指定版本元数据；不更换版本。

## REA 核验（2026-10-31）

核验仓库 [morluto/rea](https://github.com/morluto/rea)，官网 [rea.tools](https://rea.tools/)。GitHub API 快照：412955 stars，MIT，pushed_at `2026-10-31T05:38:54Z`，verified_at `2026-10-31T05:46:49+00:00`，identity confirmed。星标不作为可用性判断。

官网说明可分析 JavaScript/Electron 调用链及浏览器请求；可作为需要时的辅助。当前已有开源客户端和协议类型，先直接追踪调用与测试；尚未安装/执行 REA，不扫描已登录应用或用户秘密。REA 不能让客户端观察自动变成私有服务端源码；未知服务行为明确记录，按合同做自己的实现。
