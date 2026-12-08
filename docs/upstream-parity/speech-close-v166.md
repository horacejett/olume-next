# 托管语音关闭握手

核对正式上游 v0.1.166，精确提交 `2a2451a9c597d63e103ba15025ddc2d1e80a471f`。根 LICENSE 和 NOTICE 与云仓一致。上游 #16068 的桌面实时通话正常结束时发送 WebSocket Close 1000，限制等待为 1 秒，连接未建立或供应商故障时直接终止。复用该关闭策略与时限到云的 ASR 代理，沿用既有双端认证、帧转发和心跳。 [正式版本](https://github.com/makecindy/cindy/releases/tag/v0.1.166) · [许可证](https://github.com/makecindy/cindy/blob/v0.1.166/LICENSE) · [署名](https://github.com/makecindy/cindy/blob/v0.1.166/NOTICE) · [公开源提交](https://github.com/makecindy/cindy/commit/175720481401df11e5a1e10740fafb6cca1f205b)

桌面和移动端已有不传状态码的 `WebSocket.close()` 调用，代理也将该正常结束转发为 1000。开始关闭时释放本次连接的待转发队列、鉴权检查和双向心跳。供应商确认关闭时立即取消超时计时。身份撤销、断网和超限仍停止供应商，客户端维持既有关闭码。

修复前的环回用例记录到主动关闭时供应商收到 1006。修复后，两种主动关闭入口都收到 1000。受控时钟覆盖供应商未确认时 999 毫秒内继续等待、1000 毫秒仅终止本次连接。客户端异常断链、未完成的供应商握手和异步身份复验继续通过。

源码候选通过 Node 22.22.3 的全仓 `pnpm typecheck` 和 `pnpm test`。全仓 1,537 项通过，106 项按夹具与平台条件跳过。关闭握手专项 13 项均通过。验收使用本地真实 WebSocket 和合成身份。真实供应商、计费和生产启用继续按托管语音试用准入推进。
