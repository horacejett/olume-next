# 固定上游测试来源

https://github.com/makecindy/cindy/tree/727afb1ad6902176e2ec55254154b900c489a998

Apache-2.0 / XD Inc.。`source-suite.config.mjs` 从固定 Git commit 物化原文件与测试到 ignored `.codex-audit/speech-upstream/`；不从工作树或浮动 HEAD 读取业务源码，不修改原断言。许可证位于该固定树 LICENSE，详细映射见 `docs/speech-baseline-2026-11-03.md`。

环境适配：原 Electron stub 的临时目录改为 PID 隔离；独立登录边界保持未登录；手机原 expo stub、`__DEV__` 和虚构测试 URL；现有客户端 node_modules 只用来解析外部依赖。复现器为 OLUME 编写，业务实现不来自未公开的 cindy-server。

`consumer-source.json` 记录原消费者 bundle 中 51 个固定源文件的 SHA-256 和替换边界。`config.ts` 的 ASR 协议描述只改为服务端所需子集；保留本目录 LICENSE。后端身份/票据/代理实现为依据公开消费者合同的独立实现，不能标成原私有后端移植。

`transport-source.json` 记录两个桌面 ASR provider 的固定源码哈希及心跳方法映射。`keepAlive.ts` 为这些方法的 `adapted-port`：保留 25 秒 ping / 8 秒 pong 时限，将实例字段改为单连接闭包，由代理统一清理两端连接。原 provider 在 ping 抛错时只记录诊断，代理在此路径立即关闭两端；pong 超时时上游立即 terminate、客户端关闭握手最多等待 1 秒。适配原因、影响、测试及回退见专项报告的无账本 transport 拆分章节。
