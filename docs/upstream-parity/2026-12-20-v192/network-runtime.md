# Agent Net 客户端接入记录

## 2026-12-21 · 传输核心、原生绑定与共享中继

以桌面 `deab301228` 为基线，复用 [v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/packages)（Apache-2.0）公开实现和对应原测。用 Git 树对象核对文件内容，缺少的公开源码按原始 blob 摘要校验。

- `agent-net-protocol` 的协议源码和测试已和上游一致，补上包构建命令。`agent-net-core` 含 Rust 核心、WASM、UDP 和模拟器实现，未带入上游的历史跑分结果。`agent-net-native` 包含原生库、平台构建脚本、Node 绑定和测试。
- `device-link-sharing` 和 `agent-net-relay` 提供共享任务、供应商分享、凭据校验、中继及客户端。只从上游追加 `device-link-relay/turn-ingress` 导出和对应实现，保留 OLUME 既有中继、证书及站点设置。没有向系统安装服务或改变云端路由。
- 分享页面沿用原有实现和参数校验，复用桌面 OLUME 图标，按地域使用 OLUME 官网，桌面固定使用 `olume-next://`。内部历史协议、签名上下文、原生 ABI、来源及许可保留兼容。移动端原生唤起和桌面解析完整 Agent Net 邀请需分别联验，页面构造链接不能证明两端已接入。

### 验证边界

- `agent-net-protocol`、`agent-net-relay`、`device-link-sharing` 和 `device-link-relay` 通过包级 `tsc --noEmit`。在仅允许本机回环的测试环境中，协议和中继 111 项上游测试通过，另有 6 项邀请页脚本测试通过，覆盖桌面唤起、国内及国际官网、错误应用提示和移动分享范围。
- 隔离安装 Rust 1.100.1，按锁文件获取依赖。核心 `cargo test --locked --offline -p agent-net-core` 通过 3 项。原生库用原源码完成测试编译，测试运行副本仅收窄 UDP 的通配监听到 IPv4/IPv6 回环，18 项单测和 8 项传输测试通过。Node 绑定按上游脚本在 macOS arm64 从源码构建并成功载入。未做移动签名、其他平台编译或实机网络测试。
- 上游 WASM 清单验证通过，另从源码独立编译 WASM。两份二进制摘要不同，后续本机工作使用自行构建的副本，不据此声称上游预编译包已实测。未做真实外网、生产服务、用户数据或设备探测。
- 尚需接入上层 Agent Net 和专用访客路由。完整验收须保留[普通设备 4410 停机和专用访客连接恢复](device-recovery.md)两类不同语义。根锁文件和打包由主线统一整合。
