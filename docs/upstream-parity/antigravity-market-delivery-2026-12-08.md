# Antigravity 安装与发布核验

## 固定来源

官方插件 0.7.2 源码固定在 `e76f58226bba0788130650f0e7ce9ba4a6ab25e8`。清单标识为 `cindy-antigravity-acp`，最低上游 Host 为 `0.1.148`，引擎为 `agy`。OLUME 适配保留内部标识、许可证和 NOTICE。本地 Forge 导出包 SHA-256 为 `e6b0916ad5be3ffe62d4b512d59fa350f42bcde7fae96338e3e096028eebdbbb`。该值是 OLUME 候选包的散列。[官方清单](https://github.com/makecindy/cindy-official-plugins/blob/e76f58226bba0788130650f0e7ce9ba4a6ab25e8/cindy-antigravity-acp/ghost.json)

正式上游 v0.1.168 `35c25725cd55cc97eb46844f8ae26a22215d5b8b` 通过已配置服务端市场列出官方模型引擎，要求公开条目的发布者身份为 `official`，并核对目录、详情和发布摘要。安装使用服务端下载票据、包字节和该次权限确认。只对 GitHub 内置插件的专门一方凭据链授予相应的 Host 信任覆盖。Antigravity 的 ACP 权限来自用户确认写入的安装回执。[上游官方模型引擎目录](https://github.com/makecindy/cindy/blob/35c25725cd55cc97eb46844f8ae26a22215d5b8b/apps/desktop/src/main/plugin-market/service.ts#L1761) · [上游安装落位](https://github.com/makecindy/cindy/blob/35c25725cd55cc97eb46844f8ae26a22215d5b8b/apps/desktop/src/main/cindy-brain/index.ts#L8159)

## 当前发布缺口

| 路径 | 当前行为 |
| --- | --- |
| 本地文件与自定义市场 | 打包版保留前缀闸拦截该内部标识。开发开关只能收紧闸门。 |
| OLUME 社区市场 | 社区预检、准备及提交复核不允许保留前缀。受限审核只接受现有提交或精确发布版本。目录公共条目由社区模型输出为个人发布者。 |
| OLUME 市场的兼容筛选 | 桌面送出独立 Host 兼容级 `0.1.121`。云端列表、详情和下载选版检查最低版本 `0.1.148`，旧级别不会获得该发布包。 |
| 已有随包入口 | `ghosts:restore-builtin` 针对随包种子按标识发起恢复对账。现有种子配置没有绑定固定 Antigravity 包和本次 ACP 安装确认的入口。 |

桌面首装若先通过签名应用交付，可为该插件增加固定资源入口，绑定内部标识、版本、散列和应用资源位置，交给现有权限弹窗及落位复核。若走 OLUME 市场，需要新增受限的官方发布准入，按单个经核验的包保留标识和来源，并验证该版本的兼容宣告。两条路径均保持现有普通投稿及本地文件的保留标识边界。

## 可复验的隔离结果

- `officialAntigravityPackage.test.ts` 首次构建验证包内入口、许可和四套本地化。第二项可用 `OLUME_TEST_ANTIGRAVITY_PACKAGE` 验证上述固定散列的候选，否则用实际 Forge 从受 Git 管理的插件源重新打包。
- 第二项通过开发 Host 的既有本机市场对象地址读取许可，使用回环 HTTP 和真实下载摘要校验。用户取消后没有安装。变更包摘要会使旧确认失效。默认分发不会自动授予 ACP 权限。
- 确认后由真实 `GhostManager` 在临时目录安装并保存 `agy` 批准。已安装的插件脚本经生产 `/harnesses` 处理器注册并发布模型及 Google 登录入口。换账号后旧目录不可见，卸载后注册和读取失效。目录发布信任、Electron 网络适配器和 Google worker 响应使用隔离夹具，文件落位与注册表使用真实实现。
- 云社区保留前缀的既有回归再次通过。正式 OLUME 市场上架、签名 App 安装和 Google 真账号出字待验收。云端或用户安装目录无改动。
