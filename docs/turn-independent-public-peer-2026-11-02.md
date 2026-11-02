# 固定公网独立 peer 工具与配额时序核查（2026-11-02）

**生产 profile 已编译、可由总控执行；本专项没有连接公网 TURN，真实公网结果仍为 `not-started`。** 工具固定新实例 `c.olume.cn / 120.76.219.42`，UDP/TCP listener 3478、TLS 5349、UDP relay 池49160–49259。短期 ICE JSON 只经 stdin，工具不领取凭据、不读取共享密钥、不修改 ICE/服务/防火墙。总控负责实际执行和 finally 关闭 ICE。旧已上传工具及运维候选没有覆盖。

## 固定来源与行为映射

基线为官方 [coturn/coturn 4.18.0](https://github.com/coturn/coturn/tree/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b)，commit `23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b`，2026-11-02核验，BSD-3-Clause。仓库/tag/许可证证据沿用 [独立 peer 报告](turn-external-peer-2026-11-02.md)，保留原版权头和 `deploy/alicloud/coturn-LICENSE.txt`。没有修改服务端、引入新依赖或另写 TURN 协议栈。

按 public → external → mapped → independent-public 顺序应用四层补丁。前三层 SHA 与新层六个文件的前后 SHA、原生工具 SHA、Python依赖 SHA 均在 `deploy/alicloud/coturn-4.18.0-independent-public-peer.manifest.json`。本次从核对过原始SHA的五个C文件及未变的Makefile开始重放全部四层，七个结果文件与实际编译源码逐字节一致。第四层补丁 SHA：`0f05dcad5dedd45a38f4a88cdad27d8f283bd7bb69a48d60b68d5264437eb7d0`。

| 行为 | 上游入口 → 本层实现 → 行为验证 | 状态 |
| --- | --- | --- |
| peer同fd | `peer/mainudpserver.c`、`udpserver.c:udp_create_server_socket` → `--olume-independent-peer`、`olume_mapped_binding/echo(fd)` → 两次Binding和实际relay探测共用同一fd | `adapted-port` |
| STUN编解码与认证分配 | `apps/common/stun_buffer.c`、`client/ns_turn_msg.c`、`uclient/startuclient.c` → 原Binding builder/parser、Allocate/HMAC、ChannelBind、ChannelData、Refresh(0) → 真实coturn三传输测试 | `adapted-port` |
| 固定生产边界 | `mainuclient.c` 参数入口、`clnet_connect` → 新 `olume_peer_probe.h` 固定目标及pool、数值IP连接、TLS仍检查c.olume.cn → 地址guard无socket测试及输入BDD | `intentional-divergence`：一次性验收限制 |
| relay与peer交接 | 已认证实际Allocate取R，same-fd STUN取M → 父进程私密管道校验并交接 → endpoint不符立即失败 | `intentional-divergence`：原工具没有此控制管道 |
| NAT路径确认 | `olume_independent_handshake` → ChannelBind(M)、peer向R发一次nonce PUNCH、client经同allocation回ACK、peer核对精确R → 不同映射/不同返回源端口/无返回/错误nonce负向 | `adapted-port`：保留原channel和数据传输，新增受限确认 |
| 唯一数据回显 | 既有 `uclient.c` 的message_info、发送/统计及外部peer校验 → 双方48字节nonce、0..19去重、精确来源和64字节 → 正向20/20且无丢包/本地丢弃 | `adapted-port` |
| 释放/取消 | 原Refresh及父进程组清理 → ACK计数、EOF取消、固定期限 → 不将ACK命名为即时配额释放 | `adapted-port` |
| 本地生产限额复现 | 官方turnserver原样运行 → user8/total40/max-bps1048576/capacity4194304/relay-threads2 → 两类486及释放间隔对照 | `direct-port`：服务端未修改 |
| 公网真实NAT/EIP/relay pool | 此工具供总控实际执行 | `not-started`：本报告不关闭公网验收缺口 |
| Linux运行、Windows运行、真实手机/桌面 | POSIX分支静态检查；Windows显式拒绝新profile | `not-started`：没有以macOS结果替代其他平台 |

## 同fd与严格失败语义

生产peer仅接受无参数的 `--olume-independent-peer`，绑定0.0.0.0临时UDP端口；同一fd向固定EIP:3478做两次Binding，96位transaction ID每次重新随机，检查响应源、cookie/method、长度、属性边界、FINGERPRINT和唯一IPv4 XOR-MAPPED-ADDRESS。映射M必须为独立公网单播且不等于EIP。私网/回环/保留地址、变化映射、旧事务及非法消息均失败。未认证Binding不声称加密身份认证。

原uclient的probe与实际allocation使用短期认证；实际relay R必须为固定EIP与批准pool。只对M做一次原ChannelBind。peer随后从同fd向R发一个64字节PUNCH（固定16字节头+本轮48字节nonce），client只有在绑定channel收到精确PUNCH才通过同allocation回ACK；peer要求ACK来自精确R并匹配nonce。之后才放行原20包数据路径。

若NAT针对relay产生Q≠M，TURN可能将PUNCH作为含Q的Data indication转交；工具识别后报告 `PEER_MAPPING_DEPENDS_ON_RELAY_ENDPOINT`，不改绑Q。如果返回包源端口被重写，即使仍在pool也报 `RELAY_RETURN_SOURCE_MISMATCH`。没有返回只报 `PEER_RETURN_NOT_OBSERVED`，不能据此区分过滤、路由或防火墙。没有扩大端口、不接受任意回包、不回退c2c。这些限制对应 [RFC 4787的映射/过滤区别](https://www.rfc-editor.org/rfc/rfc4787.html) 与 [TURN permission/channel规则](https://www.rfc-editor.org/rfc/rfc8656.html)。

两次STUN稳定和一次relay握手只证明本轮选定端点路径，不能证明所有目的地都采用endpoint-independent NAT；最终JSON始终保留 `endpointIndependentNatProven=false`。只有UDP/TCP/TLS全部正向→错密码→恢复通过，才输出 `publicRelayPoolVerified=true`。本地合成报告始终false。

peer原生上限25秒、uclient30秒、父控制管道35秒及512KiB输出上限；凭据stdin最多16KiB、10秒，DNS固定查询独立子进程最多5秒。失败时先EOF争取Refresh回执，再终止本轮进程组。异常可能留下等待租约到期的allocation，不自动重启TURN、增加限额或重跑失败的矩阵。原生协议错误只输出数字/固定phase；原日志、凭据、nonce和peer地址不会进入最终JSON。

## 486与Refresh(0)的源码结论

以下行号指未修改的固定上游服务源码：

- `src/apps/relay/userdb.c:368` 的 `get_real_username` 在REST timestamp模式将 `timestamp:owner` 归为owner；`:680` 数量配额按realm及此owner计数，`:721` 对称扣减。更换时间戳仍占同一owner配额。
- `src/server/ns_turn_server.c:1408` 的 `inc_quota` 失败返回486；`:1414`起将缺省bps提升至realm的max-bps，再向全局 `allocate_bps` 预留；预留返回0在`:1422`也返回486，reason为 `Allocation Bandwidth Quota Reached`。
- `src/apps/uclient/mainuclient.c:109` 默认bps=0；`startuclient.c`仅在bps非零时添加带宽属性。默认不请求不代表不计带宽，服务端仍按max-bps预留。
- `src/apps/relay/netengine.c:166` 原子维护全服务器带宽预留；剩余容量不足可分配剩余值，完全耗尽才返回0。`mainrelay.c:1096`明确两配置单位都是bytes/second，输入与输出分别计量。模板1 MiB/4 MiB在默认请求下容纳4个allocation，与实际每轮只有20包无关。
- `handle_turn_refresh`在 `ns_turn_server.c:2098`传入0，`:2139`构造LIFETIME=0成功响应；但`:5004`的 `refresh_relay_connection`将小于1的寿命提升到1秒再设定删除timer。定时回调最终到`:4652`的 `dec_quota`及下一行 `dec_bps`。**ACK不是即时扣减证明**，且事件循环调度不能保证1秒为严格释放上界。
- `src/apps/relay/mainrelay.c:256`默认 `include_reason_string=false`。生产仅有数字486时不能区分两分支；本地对照夹具单独开启 `--include-reason-string`，不要求生产改变它。

同限额本地原public-probe复现：第一UDP正向20/20、auth/release各3；错密码拒绝；紧接恢复轮exit255、auth2/release1，并明确得到带宽reason。前轮两actual allocation在ACK后尚未扣减，新轮probe与首个actual占满4份，第二个actual返回486。该复现不依赖旧进程残留，但不据此宣称已证明生产每一次486的原因。全新空实例的首次c2c正向在本地通过，现场若能确认失败发生于第一正向而不是UDP恢复轮，仍需保留额外占用或其他原因的调查。

对照只在成功轮后等待1.25秒，不重试失败、不提高限额：UDP/TCP/TLS全部正向→错密码→恢复通过，六次正向均20/20、lost/drop0、auth/release各3。另将**本地夹具**user-quota设2，确认同一第三allocation从数量分支返回 `Allocation Quota Reached`。测试源码与结果可重复，而生产真实运行由总控另记。

独立peer每轮只有probe1+actual1，两轮衔接通常为前轮待删actual1+新轮2=3份，低于同限额容量4；同限额六次正向与三次错密码全矩阵无需额外等待即通过。这减少了工具自身资源占用，不保证有其他并发allocation时仍足够。

新工具诊断字段 `releaseAcknowledgementsComplete`只表示收到全部释放回执；`quotaReleaseConfirmed=false`明确没有管理端配额观测。1.25秒对照不等价于保证生产已归零，也不清理任何中断后未发送Refresh的长期allocation。

## 本机可直接执行的候选

本次macOS arm64 / Apple clang21 / Python3.9.6，复用已装OpenSSL3.6.3和静态libevent2.1.13，无依赖安装。原生二进制仅适用于本机；动态依赖包含 `/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib`、libcrypto及系统库，不能复制到Linux直接运行。

| 产物 | SHA-256 |
| --- | --- |
| 生产turnutils_uclient | `64fb211ee98f5345925433dd51d6f6849fed6eb7a65def8f9d6d780eff4cfb25` |
| 生产turnutils_peer | `73d9ba1b70806ff0fa0d3a8af59c69e8b66fa41e06333d1e2b8118291f89c0d1` |
| turn-independent-public-smoke.py | `d0c495cb18276e3ea861bc57ec11d7690316b004b1d4686ef4c7802fcfe74636` |

生产版本标识为 `olume-public-independent-v1`。同C源码以 `CPPFLAGS=-DOLUME_PEER_SYNTHETIC` 编译的本地测试版只连接127.0.0.1:39000/39001及39008–39039，标识 `olume-public-independent-synthetic-v1`；生产Python入口在任何DNS或网络动作前拒绝测试版。

总控将已授权、刚领取的短期ICE响应直接连接下列命令stdin，使用自身现有内存管道及finally关闭ICE；不要将凭据写argv或环境变量。下列命令本专项**未执行**，交付时stdin不能留空或用TTY输入：

```sh
python3 -I -B /Users/horacejett/Documents/OLume-cloud-worktrees/account/deploy/alicloud/turn-independent-public-smoke.py \
  --uclient /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-public-peer/coturn/bin/turnutils_uclient \
  --uclient-sha256 64fb211ee98f5345925433dd51d6f6849fed6eb7a65def8f9d6d780eff4cfb25 \
  --peer /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-public-peer/coturn/bin/turnutils_peer \
  --peer-sha256 73d9ba1b70806ff0fa0d3a8af59c69e8b66fa41e06333d1e2b8118291f89c0d1
```

stdin严格为一个JSON对象，顶层仅 `iceServers`、`expiresAt`；一个server内仅 `urls`、`username`、`credential`，urls必须恰为批准的UDP/TCP/TLS三个URL，username为10位expiry时间戳和64位hex owner，credential为HMAC-SHA1的28字符base64。expiresAt匹配timestamp，剩余240–3600秒；每个transport开始再核对足够的剩余期限。可选 `--ca-file` 指向明确的CA文件；不提供则使用OpenSSL默认可信根，始终校验hostname。

本runner从相邻文件复用 mapped→external→public→loop 的控制/统计。直接从上述绝对路径执行可用，无需先整合。整合需包含 external提交 `ea88d6a88b91a3ad853b0e0f45d318d2f8907ba8`、mapped提交 `feaa50c600465b1c3d9154a38abd83130942919c`及本批；不要以旧版公共diagnostic覆盖总控新增的安全枚举。manifest列的是本工作树审计版本，不声称总控后续变更SHA相同。

## 验证命令与保留缺口

```sh
make -C .codex-audit/turn-public-peer/coturn -j4 bin/turnutils_uclient bin/turnutils_peer
make -C .codex-audit/turn-public-peer/synthetic-coturn -j4 CPPFLAGS=-DOLUME_PEER_SYNTHETIC bin/turnutils_uclient bin/turnutils_peer
python3 -I -B deploy/alicloud/test_turn_independent_public.py \
  --tools-dir /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-public-peer/synthetic-coturn/bin \
  --openssl /opt/homebrew/opt/openssl@3/bin/openssl \
  --output /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-public-peer/positive.json
pnpm exec tsc -p tsconfig.json
```

构建、类型检查、四层patch重放通过。生产地址guard使用实际官方地址函数和生产header，覆盖私网/保留地址及精确pool边界，不打开socket。原mapped六项BDD在新生产binary的**本地profile**回归通过（6.583秒）。新完整BDD **13项全部通过、91.395秒、无跳过**：独立peer六次正向20/20与三次错密码拒绝，NAT映射/过滤/返回端口负向，严格输入，数量和带宽两类486，以及同限额释放间隔全矩阵。结果保存在 `.codex-audit/turn-public-peer/behavior-tests-capped-delivery.log`、`positive.json`、`quota-timing-matrix.json`。

code-simplifier复核只涉及本层：复用既有ControlChild、STUN/认证/原数据循环；固定常量放单一header，私密交接与结果核对各自独立，三阶段矩阵使用同一循环。负向测试各用独立真实turnserver，避免故意失败的allocation污染后续测试。没有以减少校验、扩大来源或改服务限额取得通过。

公网真实执行仍待总控，未验证macOS实际NAT、EIP返回端口和真实公网pool；Linux只有源分支静态检查，Windows新profile显式不支持。没有UI/IPC/业务持久化/后台任务/打包资源变更，没有改根版本、README、AGENTS、共享运维helper或账户fixture。若公网失败，保留该次固定原因/计数及未完成状态，不把合成结果当公网通过。
