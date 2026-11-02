# 同 socket STUN 与独立 TURN peer 候选（2026-11-02，仅本地）

**本地同 socket 映射和独立 peer 路径已验证；公网 NAT 与公网 relay 池没有验证。** 本层在既有 coturn public/external profile 上增加严格回环 profile，peer 用原本已绑定的 UDP fd 完成两次 STUN Binding，再在同 fd 收发 20 个带本轮随机值的数据包。没有连接 ECS、读取共享密钥、领取真实凭据、改 cloud.env/防火墙、上传或覆盖旧二进制与 TURN r2 安装候选。

## 固定上游与适配边界

复用同日已核验的官方 `coturn/coturn 4.18.0 / 23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b`，BSD-3-Clause；仓库/tag/许可证证据见 [独立 peer 报告](turn-external-peer-2026-11-02.md)。保留原文件版权头及 `deploy/alicloud/coturn-LICENSE.txt`，没有引入依赖或第二套 TURN 协议实现。

按顺序应用：

1. `coturn-4.18.0-public-probe.patch`，SHA `c3790919cfa26a7fcef6ca95dbab23ef65d946a22f903279873574090d0ed54f`。
2. `coturn-4.18.0-external-peer-probe.patch`，SHA `02873981927e9bc2173370cae6ffb191ca613086eb3226dca62143ffaa439f65`。
3. 新 `coturn-4.18.0-mapped-peer-probe.patch`，SHA `2fd6a5197dbbd9aaedecbf149706706b460104c4fa6d8f5ee6ef26be4b12bb13`。

每个目标文件的第二层后/第三层后 SHA 见 `coturn-4.18.0-mapped-peer-probe.manifest.json`。本地从已核对原始 SHA 的三个 uclient 文件及两个未修改 peer 文件开始，真实应用三层 patch，与编译的五个文件逐字节一致。新层没有修改 TURN 服务端/协议库，不覆盖旧 public/external 二进制。

| 行为 | 固定上游源码 → 本层适配/测试 | 状态 |
| --- | --- | --- |
| 同 fd 生命周期 | `peer/udpserver.c:udp_create_server_socket` 的 socket/addr_bind → 新受限分支 olume_mapped_echo(fd) → 两次 olume_mapped_binding(fd) → 同 fd recvfrom/sendto → close/退出 | `adapted-port` |
| Binding 编码与地址解码 | `apps/common/stun_buffer.c`、`client/ns_turn_msg.c` 的 prepare_binding_request、tid、消息检查及 attr_get_addr；额外严格事务/来源/属性边界校验 | `adapted-port` |
| 单实际 allocation 与 ChannelBind | 原 uclient start_connection probe/实际 Allocate/ChannelBind/ChannelData 路径；沿用认证完整性、TLS、统计及 Refresh(0) | `adapted-port` |
| relay 端点私密交接 | 实际 Allocate 完整性通过后输出固定 marker + endpoint，Python 限制为该回环 relay 池，再交给 peer；peer 第二次映射不变才允许 uclient 继续 | `intentional-divergence`：新增验收控制管道 |
| 数据来源、nonce、序号 | uclient 原 message_info + 原 external profile 校验；新模式双方 stdin 共享每轮 secrets 生成的48字节 challenge；peer 固定 relay tuple、0..19 去重 | `adapted-port`：安全收紧原无界 echo |
| 控制取消与释放 | uclient 未收到精确 READY+EOF 时执行原 Refresh(0) 后退出；两 allocation 的回执仍必须为2 | `adapted-port` |
| 本地工具编排 | 新 turn-mapped-loopback-smoke.py 复用既有端口、证书、合成凭据、进程清理和统计；原 external local_environment 仅增加默认 false 的 stun 参数 | `intentional-divergence` |
| 公网 STUN、NAT、ECS relay 池与 Linux 实跑 | 没有执行；新 profile 硬限制 IPv4 回环/隔离端口 | `not-started` |

## 协议与执行限制

peer 新命令仅 `--olume-mapped-peer STUN_PORT LOCAL_PORT`，地址硬编码127.0.0.1，端口限定20000..40039且不可相同；拒绝附加参数。uclient 新 `--olume-mapped-peer-probe` 必须 localhost、-L/-e127.0.0.1、上述端口范围、m1/n20/l64、ChannelData/UDP relay、单线程、不启用RTCP/even-port，拒绝公网目标、额外配置和 c2c/Send indication。既有两个 profile 和原 peer 默认入口保持原行为。

每次 Binding 仍由官方库构造，使用 OpenSSL RAND_bytes 覆盖96位事务ID。响应必须来自被请求的127.0.0.1:STUN_PORT，magic/type/消息长度匹配、本轮 tid 相同、Binding success、属性边界完整，并且恰有一个合法IPv4 XOR-MAPPED-ADDRESS。属性边界检查先于官方完整/FINGERPRINT检查；旧事务、错误源、错误cookie/method、缺失/重复/越界XOR属性、截断和超时均失败。两次映射不同时不进入数据阶段。未认证 STUN 的事务匹配不代表服务端加密身份认证。

原 peer 的已绑定 fd 在新分支内只关闭一次，没有把独立 stunclient 进程的映射套到另一 socket。普通 peer 的第二个相邻端口、事件循环、Linux批量/GSO及DSCP反射不进入专用 profile；这是一次性有界验收，不承诺其吞吐或QoS行为。peer 上限15秒，Binding接收等待3秒；数据等待单独8秒，以保留原 uclient 随机1–6秒启动延迟，最多处理100个数据报、成功只收20个唯一包。uclient上限20秒，父控制管道25秒/512KiB；不做后台保活。

relay endpoint 来自已认证的实际 Allocate，Python再验证它属于本轮隔离池。peer只接受该精确IP/port、64字节、0..19序号、本轮48字节随机尾部，并按bitmap去重；错误来源、损坏/旧nonce、重复、长度不符不回显。客户端仍核对绑定channel及本轮唯一echo，不能用peer输出计数代替端到端统计。控制管道只在进程内存，最终JSON不输出地址、nonce、原日志或凭据。

控制握手非READY/EOF会调用原Refresh(0)再退出；Python异常时先关闭stdin，给子进程短暂释放机会，然后只终止本次进程组。SIGKILL/崩溃/超时仍可能不能取得释放回执，失败不会标成释放成功；正式成功严格要求两次认证和两次释放回执，残余测试allocation受本地服务60秒最大租期约束。没有自动重试已失败控制握手。

## 本地执行与证据

macOS arm64 / Apple clang21 / Python3.9.6，沿用既有libevent2.1.13与OpenSSL3.6.3，没有安装依赖。仅在独立 `.codex-audit/turn-mapped/` 副本构建，源码/构建日志和JSON留在该目录，不提交二进制。命令示例中的路径均为本地合成专用：

```sh
make -C .codex-audit/turn-mapped/coturn -j4 bin/turnutils_uclient bin/turnutils_peer
python3 -I -B deploy/alicloud/turn-mapped-loopback-smoke.py \
  --tools-dir /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-mapped/coturn/bin \
  --openssl /opt/homebrew/opt/openssl@3/bin/openssl
python3 -I -B deploy/alicloud/test_turn_mapped_peer.py \
  --tools-dir /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-mapped/coturn/bin \
  --openssl /opt/homebrew/opt/openssl@3/bin/openssl
python3 -I -B deploy/alicloud/test_turn_external_peer.py \
  --tools-dir /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-mapped/coturn/bin \
  --openssl /opt/homebrew/opt/openssl@3/bin/openssl
```

新二进制 SHA（仅本机工具身份，不是部署许可）：

| 工具 | SHA-256 |
| --- | --- |
| turnserver（未改） | `ba8342a9dfa0a7b13663d77d945918e2b507a86ea465ac3c664807fa226aa8d2` |
| turnutils_uclient | `63c91d426c7592a51059bfee6087e1ceb821103a774d54d7c164dfe28ace6a43` |
| turnutils_peer | `feb9295f27f7d9c9d43b69e407d70e46a4a898030e49c1c0fb8a2270873dbcd9` |

- 新 profile UDP/TCP/TLS 正向均20/20、lost/dropped=0、双方唯一回显20、同socket映射检查2、认证/释放各2；TLS两连接验证CA与hostname。证据 `.codex-audit/turn-mapped/positive.json`。
- 新负向BDD **6项通过、7.175秒、无跳过**，包含8种首轮STUN错误、第二轮旧tid/变化映射、同socket和新鲜tid、错误来源/nonce/长度/重复、上一轮实际完成并捕获的数据重放、非法地址/参数，以及取消控制后两次释放回执且无数据回显。证据 `negative-tests.log`。
- 最终UDP/TCP/TLS各完成正向→错密码拒绝→恢复；共6次正向全部20/20、映射检查2、认证/释放各2，3次错密码均拒绝。证据 `auth-recovery.json`。
- 新二进制上的原external负向BDD **7项通过、75.324秒、无跳过**，覆盖旧随机值/重复/错来源/静默/非法profile/TLS失败；原默认官方peer另做真实UDP回归，20/20且两次释放通过。证据 `external-regression.log`、`default-peer-regression.json`。
- 根TypeScript检查通过；三层补丁从固定上游SHA重放后5个源码文件逐字节一致。
- 初次编译发现ioa_addr字段名错误，已改为官方ss成员；首轮联调peer超时早于原客户端随机发送窗口，已分离Binding与数据等待。最终源码才用于patch/hash重放；不是以放宽数据真实性条件取得通过。

code-simplifier复核限定本层：复用原socket创建、STUN编解码、Allocate/ChannelBind/Refresh、父进程清理与统计；新增两段有明确职责的C函数、一个私密有界管道类，未引入多种传输抽象或自写TURN栈。源文件原版权头、旧profile、共享运维候选保持不变。

跨平台静态核对：新增POSIX socket/timeout分支用于macOS/Linux；Windows明确拒绝新profile，相关POSIX函数从Windows编译分支排除。没有图标/安装包/生产路径改动，不把macOS运行视作Linux验证。

## 公网缺口

本工具的JSON始终明确 `publicRelayPoolVerified=false`、`publicNatMappingVerified=false`。本地映射是回环地址；两次对同一STUN listener的稳定映射不能证明运营商NAT对不同relay端口采用同一映射，也没有模拟endpoint-dependent filtering或EIP hairpin。

下一阶段仍需要总控认可的真实独立peer环境、真实STUN和短期TURN凭据、同fd的有限出站开口及实际端点复核；不得只删掉本profile的localhost限制就称作公网工具。若另走Chromium，必须检查实际selected candidate pair与双方nonce数据，浏览器关闭仍不等同原生Refresh(0)回执。公网端口池、NAT及真实桌面/手机验收继续保留 `not-started`，不因本地同fd成功关闭矩阵缺口。
