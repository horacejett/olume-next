# 公网独立 peer 的 TLS 分帧修复候选（2026-11-03）

> 总控接续结果（2026-11-03 00:22）：修复后独立公网UDP/TCP/TLS的正向→错密拒绝→恢复全部20/20，零lost/drop，ICE已正式启用。见[部署实证](alicloud-deployment-2026-11-02.md)。下文“待总控/未执行公网”是专项提交时的历史范围，Linux/Windows工具和手机仍未验；未取得生产TLS record抓包，保留对原15/20现场唯一原因的限制。

**已复现并修复验收客户端的 TLS 分帧缺陷；修复后公网 TLS 复验仍待总控。** 不降低20/20门槛，不增加等待时间或生产限额，不修改服务端、防火墙、ICE配置和已交付二进制。所有新运行仅回环合成实例；旧工具及首次公网失败证据保留。

## 实际结果与本地因果证据

总控部署0.1.16后首次真实独立peer运行：UDP/TCP各正向→错密码→恢复全部通过，正向各20/20、auth/release各2、same-fd两次STUN和精确relay往返通过；TLS第一正向sent20/received15/lost5/drop0、exit0，peer实际20次唯一回显且无拒绝，认证/释放各2，最终因 `EXTERNAL_INCOMPLETE_TRANSFER` 失败并finally关闭ICE。只读证据为总控 `.codex-audit/turn-independent-public-0.1.16.log`，没有把该次运行改写为成功。

固定coturn `4.18.0 / 23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b` 的 `uclient.c:recv_buffer`：普通TCP分支用 `stun_get_message_len_str` 消费一帧；TLS分支却把一次 `SSL_read` 的全部结果交给 `process_received_buffer`。`stun_is_channel_message_str`允许返回首帧实际长度，并将buffer.len改为它；调用方没有保存多出的帧。TLS record可以包含多条TURN帧，TURN帧也可以跨record；这与 [OpenSSL SSL_read合同](https://docs.openssl.org/3.6/man3/SSL_read/) 一致。

接收回调已经循环调用 `client_read`，`STOPPING_TIME`原值为10秒；仅增加 `SSL_pending` 检查或延长收尾等待不能取回已丢弃的字节。

新增回环夹具用自己的测试证书终止TLS，向真实coturn的回环TCP listener转发原始认证/ChannelData，再与同fd native peer实际往返。它只重组返回TLS record边界，不改凭据、nonce、序号和数据内容；这不是生产代理配置。原生产同限额8/40、max-bps1048576、bps-capacity4194304保持。

修复前，把20个实际peer回包放进一次TLS写入：原客户端稳定sent20/received1/lost19/drop0、peer20、auth/release各2，严格报不完整。证据 `.codex-audit/turn-tls-framing/baseline-coalesce-red.log`，1项预期red，17.934秒。这证明一个独立可复现的客户端缺陷；没有生产TLS record抓包，因此不声称已从该日志证明现场5包缺失的唯一原因。

## 实施与源码映射

沿用前四层 [固定公网候选](turn-independent-public-peer-2026-11-02.md) 的源码、许可证与行为门禁，BSD-3-Clause版权头及 `coturn-LICENSE.txt` 保留。第五层 `deploy/alicloud/coturn-4.18.0-tls-framing-probe.patch`只修改 `src/apps/uclient/uclient.c`，不改peer及TURN服务端。补丁SHA为 `1fd092791f6778b5b491c26e4f9bbb5eac8eb0c283d16752c7460927a566d9f5`；依赖链及单文件前后SHA见同名manifest，实际重放与编译源码逐字节一致。

| 行为 | 官方源码 → 修复 → 证据 | 状态 |
| --- | --- | --- |
| 一次只消费一条TURN帧 | `ns_ioalib_engine_impl.c` stream缓冲读取模式、`ns_turn_msg.c:stun_get_message_len_str` → 直接调用同一长度解码器，保留其后的字节 | `adapted-port` |
| record合并与拆分 | `uclient.c:recv_buffer` TLS分支 → `olume_tls_recv_frame`，只对已有单线程public probe及其派生profile启用 | `adapted-port` |
| 状态归属与回收 | 原 `SSL_free` 路径 → OpenSSL ex_data索引与free回调；每个SSL连接至多一个STUN_BUFFER_SIZE缓冲，连接重建不会共享旧字节 | `adapted-port` |
| 同步/异步等候 | 原事件循环及同步请求 → 先排空完整帧与SSL已有字节；WANT_READ/WRITE异步返回待续，同步按需要select且有3秒边界 | `adapted-port` |
| 认证、来源、nonce与统计 | 仍经原 `recv_buffer` 的method/tid匹配、HMAC、channel/nonce/去重及统计；TLS证书/hostname、20/20和两次释放门槛不变 | `direct-port`：原路径保留 |
| 真实公网修复后验证 | 总控使用新独立路径及SHA复验，finally关闭ICE | `not-started` |

缓存不足4字节时继续收集；出现可判定的非法类型、未对齐STUN长度、超过固定buffer的帧长或完整却无法解码的帧时失败。完整帧的wire长度包括TCP padding，交给上层的application长度沿用官方解码结果。所有半帧跨调用保留；合包逐帧交回原校验，不按长度粗算成功包数。新逻辑不进入默认CLI/TCP relay子连接。

`SSL_read`前清理当前线程错误队列，紧接失败调用 `SSL_get_error`，依其WANT_READ/WANT_WRITE选择等待方向，遵守 [OpenSSL错误处理合同](https://docs.openssl.org/3.6/man3/SSL_get_error/)。public profile既有单线程限制保证ex_data索引初始化不与listener/sender线程竞争。缓冲只在使用此profile的TLS连接分配，未给全部压测session增加64KiB结构字段。

## 验证与交付

最终TLS夹具四项全部通过（32.328秒）：20帧合在一个record；帧头/帧体跨record并延迟；Allocate/ChannelBind/Refresh响应拆分；故意缺少一个回包仍以19/20失败，peer20不能代替client20。修复后的三项正向各20/20、唯一回显20、释放ACK2。夹具只允许合成profile，固定loopback端口，不接收生产工具身份。

新增TCP端口预留允许夹具关闭连接的TIME_WAIT复用，仍拒绝在监听的TCP端口；UDP预留继续独占。没有通过扩大relay池解决夹具冲突。原独立peer与配额13项用最终构建全部通过（83.823秒），含UDP/TCP/TLS正向→错密码→恢复、映射变化/来源变化/nonce损坏/缺失回包拒绝、计数与带宽486区分及释放时序。结果在 `independent-tests-final.log`；本批合计17项通过。

```sh
make -C .codex-audit/turn-tls-framing/coturn -j4 bin/turnutils_uclient
make -C .codex-audit/turn-tls-framing/synthetic-coturn -j4 CPPFLAGS=-DOLUME_PEER_SYNTHETIC bin/turnutils_uclient
python3 -I -B deploy/alicloud/test_turn_tls_framing.py \
  --tools-dir /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-tls-framing/synthetic-coturn/bin \
  --openssl /opt/homebrew/opt/openssl@3/bin/openssl
python3 -I -B deploy/alicloud/test_turn_independent_public.py \
  --tools-dir /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-tls-framing/synthetic-coturn/bin \
  --openssl /opt/homebrew/opt/openssl@3/bin/openssl \
  --output /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-tls-framing/positive.json
```

本机macOS arm64候选：uclient SHA `c37b03fed1c9109a17f8f39e16da23ecb19ff882d3072b5ec30c66fe7db43ab2`；peer原样复用，SHA `73d9ba1b70806ff0fa0d3a8af59c69e8b66fa41e06333d1e2b8118291f89c0d1`。runner不变，SHA仍 `d0c495cb18276e3ea861bc57ec11d7690316b004b1d4686ef4c7802fcfe74636`。总控仅需将短期ICE JSON经现有内存管道接到以下stdin，不改服务器：

```sh
python3 -I -B /Users/horacejett/Documents/OLume-cloud-worktrees/account/deploy/alicloud/turn-independent-public-smoke.py \
  --uclient /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-tls-framing/coturn/bin/turnutils_uclient \
  --uclient-sha256 c37b03fed1c9109a17f8f39e16da23ecb19ff882d3072b5ec30c66fe7db43ab2 \
  --peer /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-tls-framing/coturn/bin/turnutils_peer \
  --peer-sha256 73d9ba1b70806ff0fa0d3a8af59c69e8b66fa41e06333d1e2b8118291f89c0d1
```

code-simplifier复核仅此增量：一处TLS分支、一段帧消费helper和SSL释放回调，复用原decoder/统计/认证，不增加通用传输框架。TLS夹具负责record边界，已有真实TURN与peer夹具负责行为，不复制生产凭据获取逻辑。原构建的unused helper、SNI const cast及重复链接库警告保留，没有新编译警告或新依赖。

仍未执行Linux/Windows或修复后公网TLS；公开profile的POSIX编排限制不变。未读取生产秘密配置、未执行任何生产网络或运维动作；公共ModelRegistry仅完成基线与消费者映射，因本次真实TLS失败优先级提升尚未实施，账户V5合同未改。
