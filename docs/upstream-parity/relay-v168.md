# v0.1.168 自建中继回植

正式上游在北京时间 2026-12-08 15:57:22 发布 v0.1.168。标签和发布指向 `35c25725cd55cc97eb46844f8ae26a22215d5b8b`。根 Apache 2.0 LICENSE `d645695673349e3947e8e5ae42332d0ac3164cd7` 与 NOTICE `8a0a725caa23a95d89f25fdd6475d847c12501f3` 均与 v0.1.166 及本仓一致。 [正式发布](https://github.com/makecindy/cindy/releases/tag/v0.1.168) · [许可证](https://github.com/makecindy/cindy/blob/v0.1.168/LICENSE) · [署名](https://github.com/makecindy/cindy/blob/v0.1.168/NOTICE)

直接沿用 #16421 的 `packages/device-link-relay/src/credentials.ts` 和 `server.ts` 实现，以 Node 随机整数生成四位配对核对码，用顺序扫描去除固定公开地址的尾斜杠。四位码只供设备配对时人工核对，授权继续使用原凭据及审批。范围是独立自建中继源码，现用登录、账户内置设备中继和 BOT 进程由各自发布物承接。 [公开源提交](https://github.com/makecindy/cindy/commit/9a11e26140fe5c7930e9b465a9eec048285d464f)

Node 22.22.3 下 `pnpm typecheck`、`pnpm test:relay` 的 45 项及 `pnpm test:relay-interop` 的原客户端配对与重连通过。媒体上传和下载链接验证公开地址带尾斜杠时仍保留路径前缀。使用临时目录、回环和合成设备。当前为源码候选。

## 其他云与移动合同

- Antigravity 普通本机任务优先接 #16350，确保异步提问工具在声明预算内可用。企业 BYOK #15841 涉及插件审批、Host 模型凭据、中继和客户端选路，按独立受管路径验收。 [异步提问](https://github.com/makecindy/cindy/pull/16350) · [企业 BYOK](https://github.com/makecindy/cindy/pull/15841)
- 群聊忙时补扫 #16405 落在 Desktop 与 Node Host 的群任务执行入口。深圳的独立 BOT 话题读取与写入接口沿现行合同。#16475 与 #16560 的伙伴读写由 Host 权威入口承接，#16419 的云主机更新则另外依赖服务端供应合同。 [群任务补扫](https://github.com/makecindy/cindy/pull/16405) · [伙伴云读](https://github.com/makecindy/cindy/pull/16475) · [伙伴云写](https://github.com/makecindy/cindy/pull/16560) · [云主机更新](https://github.com/makecindy/cindy/pull/16419)
- Agent-Net 被拒后重新加入及已撤权设备从模型来源移除由各自设备消费者优先承接。现有设备授权和旧站保持原边界。 [设备重新加入](https://github.com/makecindy/cindy/pull/16476) · [模型来源撤权](https://github.com/makecindy/cindy/pull/15839)
- 正式 H5 基线的提问草稿仍缺新版确认状态，#16394 需连同其状态机与原测试接入。文件搜索范围和 Unicode 匹配需要先接同源授权文件读取。Worker 状态提示依赖实际协同入口，iOS 快捷指令与原生依赖属于原生安装。 [提问草稿](https://github.com/makecindy/cindy/pull/16394) · [文件搜索范围](https://github.com/makecindy/cindy/pull/16371) · [文件名匹配](https://github.com/makecindy/cindy/pull/16392) · [Worker 状态](https://github.com/makecindy/cindy/pull/16557)
