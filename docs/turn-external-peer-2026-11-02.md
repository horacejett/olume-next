# 独立 TURN peer 合成验收与 Mac 公网路径评估（2026-11-02）

**后续本地同 socket STUN 适配见 [同 socket 验证报告](turn-mapped-peer-2026-11-02.md)，公网缺口保留。**

**本地独立 peer 链路已通过；公网 relay 端口池仍未验证。** 本批用固定 coturn 的原 `turnutils_peer` 和 `turnutils_uclient` 单客户端 peer 模式，完成 UDP/TCP/TLS 各 20/20、错密码拒绝及恢复，并验证错误源端口、错误/旧随机值与重复包不能充当成功。只连接 `127.0.0.1/localhost`，没有连接新 ECS/生产、领取真实凭据、改配置或新增付费服务器。

## 固定来源与完整链路

2026-11-02 再核验官方 GitHub：`coturn/coturn` 身份 confirmed，14534 stars，pushed_at `2026-11-02T01:09:03Z`；最新 release 仍为同版本 Docker `docker/4.18.0-r0`。正式源码 tag **4.18.0** 的 annotated tag `000296e7fdb41ed99ca325fcbd19d64404990980` 仍指向 **`23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b`**。API license=NOASSERTION，实际固定源码 LICENSE 和 peer 文件头为 BSD-3-Clause，沿用已保留的 `coturn-LICENSE.txt`，不凭 stars 推断适用性。

| 行为 | 上游源码 → 本仓实现/证据 | 状态 |
| --- | --- | --- |
| 独立 UDP echo peer | `src/apps/peer/mainudpserver.c` 参数/启动 → `udpserver.c` socket bind、非 Linux recvfrom/sendto、Linux recvmmsg/sendmmsg/GSO、事件循环与退出 | `direct-port`：直接编译并执行原工具，没有修改 peer 源码 |
| 单 allocation 到独立 peer | `mainuclient.c` 不传 `-y`、`-e/-r -m1 -n20 -c` → `startuclient.c:start_connection` 的 probe、实际 Allocate、重复 ChannelBind → `uclient.c:start_client/client_write/process_received_buffer` | `adapted-port`：协议和统计保留，只限制专用 profile |
| 认证、TLS 与释放 | 原已审核 public profile 的私密 stdin、nonce/HMAC、CA/hostname、同步 Refresh(0)；新增对 `start_connection` 的 probe 提前释放 | `adapted-port`：要求每轮认证=2、释放=2；两次分别为原 probe 与实际数据 allocation，没有改写 TURN 协议 |
| 严格返回来源 | `ns_turn_server.c:peer_input_handler` 按 peer 地址/端口找绑定 channel；uclient 核对 channel number；专用 profile 拒绝 DATA indication 计数 | `adapted-port`：真实错源端口负向测试收到 0 个有效回包 |
| 每轮随机值及唯一序号 | `uclient.c` 原 `payload_template/stamp_message_info` → 新 profile 用 OpenSSL `RAND_bytes` 填充 message_info 后剩余字节；接收时验证随机尾部、已发送范围、0–19 序号与去重 bitmap | `intentional-divergence`：原序号/时间戳不是新鲜随机挑战；20 个固定成功标记才通过，未改原发送/丢包计数 |
| 失败、取消、资源回收 | 复用 `turn-public-smoke.py:run_tool/stop_process` 与回环工具的 child/reserved_ports；独立临时目录、子进程组、合成证书/凭据 | `adapted-port`：25 秒单调用上限，私密日志仅临时保存，SIGINT/SIGTERM 后回收本轮子进程；异常不声称服务端释放已确认 |
| Mac 同 socket STUN 映射与 NAT 穿透 | 官方 `stunclient.c` 与 peer socket 生命周期不相连 | `not-started`：本批没有伪造映射结果或接公网 |
| Chromium relay↔srflx 确选 pair | W3C getStats/ICE 合同 | `not-started`：方案见下，无浏览器实际验收 |
| Linux 新 profile、Windows、真实公网 peer | 源码分支/释放路径已静态核对 | `not-started`：本批实际运行仅 macOS arm64；Windows 不支持现有 POSIX 编排 |

固定源码入口：[peer](https://github.com/coturn/coturn/tree/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/peer)、[uclient](https://github.com/coturn/coturn/tree/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/uclient)、[turnserver](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/server/ns_turn_server.c)、[stunclient](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/stunclient/stunclient.c)。无新增 UI、IPC、业务持久化、迁移或后台任务。

原 peer 两个平台分支都只是回显收到的 datagram，会绑定指定端口及相邻端口，不做 STUN、不验证挑战，也没有接管既有 UDP fd 的命令参数。因此本工具始终给它 `-L 127.0.0.1`，不能把原 echo server 直接暴露在公网或把另一 socket 的 mapped address 当成它的可达地址。`turnutils_stunclient` 自己创建和关闭 socket，单独运行它后再启动 peer 不能保持同一 NAT 映射。

## 可运行工具与复现

新增 `deploy/alicloud/turn-external-loopback-smoke.py`，CLI 仅接受本地 tools-dir 与 openssl，不接受 host、peer 地址、真实凭据或外部配置。默认用原工具启动隔离 turnserver、官方 peer 和单个 uclient，全部固定 IPv4 loopback；每 transport 正向→错密码→正向。stdout 固定含 `scope=independent-peer-loopback-synthetic-only`、**`publicRelayPoolVerified=false`**、统计与工具 SHA，不输出原日志、随机值、凭据或地址。

专用 C profile 为 `--olume-external-peer-probe`；保留旧 `--olume-public-probe`，新增独立版本检查 `--olume-external-probe-version`。新 profile 固定一客户端、20 个 64 字节数据包、UDP peer relay、单线程、ChannelData，拒绝 c2c、Send indication、额外客户端和已有负载/随机故障选项。TLS 同一连接检查 CA、hostname 与最低 TLS1.2。初始 probe 和实际数据连接各释放一次，所以认证/释放数是 **2**，不是 c2c 的 3；20/20、lost=0、dropped=0 门槛未降低。

在独立 coturn 源码目录核验上述 commit 和 [原文件 SHA](turn-public-smoke-2026-11-02.md)，先应用 `coturn-4.18.0-public-probe.patch`，再应用 **`coturn-4.18.0-external-peer-probe.patch`**。后者为叠加补丁，SHA-256：`02873981927e9bc2173370cae6ffb191ca613086eb3226dca62143ffaa439f65`。已从精确原文件 SHA 重建补丁链，逐字节对照本次实际编译的三个 C 文件通过。

使用已核验的本机 OpenSSL 3.6.3、libevent 2.1.13，构建 `bin/turnserver bin/turnutils_uclient bin/turnutils_peer`；没有安装新依赖或覆盖旧公网探针。原 c2c binary SHA 仍为 `30a8f3d4fd19d01b1ab68b540f0eb206c33c144457676325eb738b9b5c7d8148`。

```sh
python3 -I -B deploy/alicloud/turn-external-loopback-smoke.py \
  --tools-dir /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-external/coturn/bin \
  --openssl /opt/homebrew/opt/openssl@3/bin/openssl
python3 -I -B deploy/alicloud/test_turn_external_peer.py \
  --tools-dir /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-external/coturn/bin \
  --openssl /opt/homebrew/opt/openssl@3/bin/openssl
```

本机候选 SHA（不适用于别的平台/编译器）：

| 产物 | SHA-256 |
| --- | --- |
| turnutils_uclient | `73ba4b158d9645760066ed345c600529556268e6e5cfefe52e2e2b971efe01ee` |
| 原 turnutils_peer | `4743d8fcaf53375cfc646cd96228f10dfcc3152460678e87b73219be8e879b94` |
| 合成 turnserver | `ba8342a9dfa0a7b13663d77d945918e2b507a86ea465ac3c664807fa226aa8d2` |

## Mac 作为独立公网 peer 的条件

只读接口元数据发现：物理 `en0` 没有 Python 分类为 global 的 IPv4，`utun8` 有此类地址；这只是隧道接口元数据，**不是公网 UDP 可达证据**。没有发 STUN、访问公网测试站、改路由/代理/系统防火墙或启用端口转发。固定 `/Applications/Google Chrome.app` 未找到，但已有 Playwright Chromium 1223/1234/1237 缓存，可评估复用，不需购置主机或下载新浏览器。

Mac 与新 ECS 可以构成两个不同网络位置的 peer，现阶段缺的是有证据的 NAT/socket 路径，不是已证明必须购买第三台服务器。不能仅通过“发现 srflx 地址”宣布可达：[RFC 8489](https://www.rfc-editor.org/rfc/rfc8489.html)明确 STUN 本身并非完整穿透方案；[RFC 4787](https://www.rfc-editor.org/rfc/rfc4787.html)区分映射和过滤行为，同一内网 socket 对 listener 3478 与 relay 池端口可能有不同映射/入站许可。

若继续原生同 socket 方案，最小要求为：

1. peer 的同一个 UDP fd 完成 STUN、保持映射、发送 NAT 开口探针与回显；不关闭后重绑、不用另一进程的映射。复用 coturn 原 STUN builder/parser 及 peer 的收发实现，需要专用 profile/受限 fd 接入，不能把 `turnutils_stunclient` 的文本输出接到 `-e` 就宣称完成。
2. 每次 Binding 使用新鲜随机 96-bit transaction ID，只接受本轮 ID、Binding success、精确已请求 server IP/port、长度/属性合法的 XOR-MAPPED-ADDRESS；旧回包、错误源、非法/缺失属性和超时都不产生可用映射。未认证 STUN 不具有服务端加密身份认证，不能把事务匹配称作身份认证。
3. 映射只在内存中短期有效；再次确认映射变化或 socket/网络变化立即终止。不能由两次对 listener 的稳定映射推断 endpoint-independent NAT。
4. 真实 Allocate 后取得本轮 relay endpoint，经受限私密管道交给同 fd peer。仅向该 endpoint 做有限开口探针，只接受该精确源 IP/port、本轮随机值及唯一序号；禁止任意目的地址、无界 UDP echo 或公网日志。若 NAT 对 relay 端口重映射导致 ChannelBind 的 peer tuple 不符，必须报路径不可用，不能接受另一个来源或扩大允许范围。
5. 只有确认 20 个新鲜唯一数据包经 relay 池与 Mac peer 往返，再验证错误凭据、恢复与释放，才计为独立公网 peer 成功。当前本地新 profile 可复用其 payload/来源校验及释放逻辑，**本报告阶段同 fd STUN/映射交接尚未实现**；后续 [同 socket 候选](turn-mapped-peer-2026-11-02.md) 仅在回环实现并验证，仍未模拟真实运营商 NAT。

此路线可控但需要增加 peer 的 STUN 与 fd 生命周期适配。若目标是尽快使用现有 Mac/ECS 验证真实公网池，Chromium 的完整 ICE 实现是另一条更少手写 NAT 逻辑的候选：

- 在隔离 browser context 创建 A/B 两个 RTCPeerConnection。A 只配本轮短期 TURN 并设 `iceTransportPolicy=relay`；B 只配明确获准的 STUN，不给 TURN 凭据。不能让两端都使用同一 TURN relay。
- 信令只交换 A 的 relay、B 的 srflx candidate，SDP 内嵌与 trickle 两个入口都过滤，避免 host 或隐藏 relay 路径混入。使用 ICE 自带的双向检查与权限建立，不手动把另一 socket 的 mapped address 填进 SDP。[RFC 8445](https://www.rfc-editor.org/rfc/rfc8445.html)
- 建链后依据 transport 的 **`selectedCandidatePairId`** 找真实 pair，再核对 `localCandidateId/remoteCandidateId` 对应类型、UDP、预期 TURN server/relay 池、外部 peer 地址不等于该 ECS 的 relay 地址；要求 A 是 relay↔srflx、B 是 srflx↔relay，并在传输前后复核。`connected`、gathering 出现 srflx 或 pair nominated 都不能代替 selected pair。[W3C WebRTC Stats](https://www.w3.org/TR/webrtc-stats/)
- DataChannel 双向发送带独立随机 nonce 的 20 个序号，逐条精确确认且去重；错误 nonce/重放/错 pair/候选变化/超时均失败。信令/凭据仅在隔离进程内存传递，不开启 trace、录像或 HAR；最后关闭两端并清理 context。浏览器 close 不提供与原生 Refresh(0) 标记等价的释放回执，因此结果必须单列该限制。
- 若实际选中 prflx、host 或 relay↔relay，则这项严格 srflx 验收未满足，保留实际类型，不自动改判成功。没有第三台服务器、没有运营商 NAT 可达条件时也可能失败；这不能直接等同云 relay 池故障。

两条公网路线当前均未运行。本地 STUN/公网探针或 Chromium 接新 ECS 的下一阶段应由总控统一安排；本批没有新增对第三方 STUN 的访问授权假设。

## 验证与保留缺口

- `turn-external-loopback-smoke.py`：真实官方 peer，UDP/TCP/TLS 共 6 次正向，各 sent20/received20/lost0/dropped0、新鲜唯一回包20、认证/释放各2；3 次错密码明确拒绝，TLS 正向两条连接各验证身份。
- `test_turn_external_peer.py`：**7 项真实 coturn BDD 通过，77.106 秒，无跳过**；错误随机尾部、其他来源端口、重复一包、上轮真实捕获的 20 包重放、静默 peer、非法 profile、TLS 错 hostname/不受信证书。故障注入 peer 只用于负向夹具，正向使用官方 peer。数据错误时依旧取得两次释放回执。
- 根 `pnpm exec tsc -p tsconfig.json` 通过；补丁基线 SHA 和应用后字节一致检查通过；构建仅有既有 unused function/SNI const cast/重复链接库警告。
- 用新二进制重新执行 `test_turn_public_real.py`，原 c2c 的 UDP/TCP/TLS 正向、错密码/恢复、错 hostname/不受信证书均通过；结果保存在 `.codex-audit/turn-external/c2c-regression.json`。未修改或覆盖总控在用的旧二进制。
- code-simplifier 复核：正向环境、命令和结果判断分开，复用既有进程/端口/TLS/凭据逻辑；仅一处随机尾部与一个 20-bit 去重状态，不写第二套 TURN，不泛化成公网任意地址工具。
- 公网 relay 池、Mac 实际 STUN 映射、Chromium selected pair、Linux 新 profile 实测、浏览器/桌面/手机仍未完成。同机 c2c 成功及本报告本地独立 peer 成功均不填补这些缺口。
