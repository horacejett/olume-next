# 公网 TURN 失败诊断与 c2c 路径核对（2026-11-02）

总控回报首次完整公网运行在 UDP 第一轮出现 `INCOMPLETE_TRANSFER`，退出 trap 已将 ICE 恢复 disabled；独立的未认证 UDP/TCP/TLS 401 与真实 TLS 证书验证通过。本报告没有读取该次原始日志、凭据或服务器私密配置，具体收发计数仍待重测，不能用以下合成例子填补公网证据。

**后续真实重测（总控回报）**：使用 `331dcd895` 后，UDP 返回 exit=0、sent=20、received=0、lost=20、dropped=0、authenticatedAllocations=3、releaseAcknowledgements=3。新的账户 HTTPS 短凭据签发成功，logout 后旧 JWT 返回 401；退出 trap 已恢复 ICE disabled。总控另确认实机安装的 firewall 模板及 `10.0.0.30` 配置一致。上述是总控实际执行的结果，本专项没有领取凭据或登录主机。TCP/TLS 认证数据轮因首错停止而仍未运行。

## 本次变化

仅修改 `deploy/alicloud/turn-public-smoke.py`、其 BDD 与本专项报告。失败时新增 `diagnostics`，严格限制为八个字段：

| 字段 | 含义 |
| --- | --- |
| `transport` | 本次客户端连接使用的 `udp` / `tcp` / `tls` |
| `exitCode` | 已观察到的子进程退出码；超时/中断清理前尚未退出为 null，不能当作退出 0 |
| `sent` / `received` | coturn 最终汇总行的发送/接收数；不采纳 `msz=` 进度行，缺失或格式异常为 null |
| `lost` / `dropped` | 最终丢包/客户端发送丢弃数；缺失或格式异常为 null |
| `authenticatedAllocations` | 收到的完整固定认证成功标记数 |
| `releaseAcknowledgements` | 收到的完整固定 Refresh(0) 已确认标记数 |

这些字段来自有界内存解析，不输出日志摘录、地址、端口、路径、时间戳或凭据。数值只接受最多十位十进制；不存在用原始错误文本兜底的输出路径。超时、输出超限和 SIGTERM 也保留已观察到的脱敏信息。启动前校验没有 transport 时不添加该对象。

以下 JSON 最初作为 **BDD 合成失败**；后续总控真实重测回报的八项计数与此一致（证据来源见上），合成测试本身仍不作为公网执行证据：

```json
{"status":"error","code":"INCOMPLETE_TRANSFER","cleanupConfirmed":false,"diagnostics":{"transport":"udp","exitCode":0,"sent":20,"received":0,"lost":20,"dropped":0,"authenticatedAllocations":3,"releaseAcknowledgements":3}}
```

原成功判定未变：每轮正向仍要求 **20/20、lost=0、dropped=0、认证=3、释放回执=3**，TLS 另要求三次身份验证。仍在首个失败处停止，不新增重试、不继续执行其他 transport、不将失败或 null 变成通过。失败总状态保持 `cleanupConfirmed=false`；已观察到的释放数单独呈现，不据此替整轮背书。

本次没有修改 coturn C 补丁或二进制。总控可以沿用 [原运行命令](turn-public-smoke-2026-11-02.md) 和本机 binary SHA-256 `30a8f3d4fd19d01b1ab68b540f0eb206c33c144457676325eb738b9b5c7d8148`，换用本次 Python 脚本及新领取的私密 0600 ICE 文件；仍由总控控制临时启用和失败后关闭。

## 固定源码映射与路径判断

沿用已核验的 coturn **4.18.0 / `23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b` / BSD-3-Clause**。服务端源码只读，未修改生产 turnserver。

| 行为 | 固定上游源码 | 本仓证据与状态 |
| --- | --- | --- |
| 两个 allocation 互为 peer | [startuclient.c: start_c2c_connection](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/uclient/startuclient.c)：两次 Allocate 得到 relay_addr1/2，再交叉 ChannelBind | `client_command` 使用 `-y -c -m 2`；原有 `adapted-port`，本次不改 |
| 公私地址映射，保留端口 | [ns_turn_ioaddr.c: ioa_addr_add_mapping / map_addr_from_public_to_private](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/client/ns_turn_ioaddr.c#L666) | 服务端只读核对，不是本批移植 |
| STUN 地址在解析时映回私网 | [ns_turn_msg.c: stun_attr_get_addr_str](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/client/ns_turn_msg.c#L1749) | `XOR-PEER-ADDRESS` 解码后先 public→private，之后才返回给服务层 |
| external-ip 注册映射及白名单 | [mainrelay.c: case X](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/relay/mainrelay.c#L2367)；[单公网地址自动映射分支](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/relay/mainrelay.c#L3804) | 根工作树 `turnserver.conf.example` 使用 public/private 形式；未读取实机配置。该形式还会把 private 部分加入 coturn 静态白名单 |
| ChannelBind 校验及数据发送 | [ns_turn_server.c: good_peer_addr / ChannelBind / ChannelData](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/server/ns_turn_server.c) | 解码后的 peer 经 `good_peer_addr`，白名单先于普通黑名单；数据发往保存的 `chn->peer_addr` |
| 失败诊断 | 原 `uclient.c` 最终统计与既有专用标记 → `safe_diagnostics/run_case` | `intentional-divergence`：仅追加受限元数据，BDD 及真实回环通过；不放宽原验收 |
| 公网独立外部 peer 测试 | [README.turnutils](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/README.turnutils) 的 `turnutils_peer` 与 uclient `-e/-r` | `not-started`：当前 profile 固定 c2c，没有偷偷添加另一模式 |

**因此，当前 c2c 不能简单描述成“两个公网客户端的数据必定经阿里云 EIP hairpin”。** 客户端向同一 TURN 服务申请两个 allocation，服务端随后会把收到的、属于已配置映射的公网 peer 地址转回本机 relay 私网地址。该路径可以是本机私网 relay socket 互发，完全不要求 EIP 上的 NAT hairpin。即便 external-ip 只填单个公网地址，启动时仍可能根据 relay 地址自动注册映射，不能将改成单值视为去除映射的办法。

对照总控根工作树的公开部署文件：`deploy/alicloud/turnserver.conf.example` 使用 public/private 映射；`deploy/alicloud/olume-turn-firewall.sh` 放行 ESTABLISHED/RELATED，以及自身公网地址的 UDP relay 端口池，但拒绝新的私网目的地址。**若实机与该模板一致，coturn 内部映回的本机私网 peer 新流量会命中 UID 防火墙拒绝，公网地址的例外不匹配它。** 这是基于源码和候选规则的具体排查方向，不是已实测归因；实际生效规则、连接跟踪状态与部署配置形态仍须总控确认。

public/private 形式还将自身私网 IP 加入 coturn 白名单，所以普通 `denied-peer-ip` 的私网段未必会拒绝这一本机地址；独立 UID 防火墙继续承担边界。如果无匹配白名单且地址被 coturn 自身拒绝，ChannelBind 会得到 403，而非完整数据传输。不得为让探针通过而取消私网保护；本次没有修改或建议直接放宽规则。

后续总控明确要求准备候选后，另交付了 [本机 relay 双端 UDP 池限定补丁](turn-local-relay-pool-2026-11-02.md)；仅修改精确地址/端口范围的候选规则，不取消私网保护，未部署，实机结果仍待验证。

若最终没有匹配 public→private 映射，数据才可能发往自身公网 EIP，届时需要核查 EIP 回环、NAT、主机防火墙和安全组。官方 [EIP 文档](https://www.alibabacloud.com/help/en/eip/elastic-ip-address)不能证明这台 ECS 的同 EIP UDP 回环能力；本次未找到适用于该部署的官方保证，不把 ACK/Terway 容器网络行为套用到 ECS TURN。

## 重测数据能证明什么

- 若返回认证=3、释放=3、sent=20、received=0、lost=20、dropped=0，则本轮认证控制链路和释放有证据，数据链路失败。`dropped=0` 是 **uclient 本地发送**统计，不代表 TURN 进程、内核、防火墙或云网络未丢弃。
- UDP/TCP/TLS 指客户端到 TURN 的连接；当前三种模式的 peer relay 全是 UDP，因此改用 TCP/TLS 不会自动避开上述服务端 peer 路径。
- listener 的 401 和证书验证证明入口与拒绝未认证请求，不证明公开 relay 端口池或外部 peer 往返。
- c2c 通过也不能独立证明外部 peer 能访问公网 relay 端口池，因为地址映射可能让数据留在本机。两个浏览器都强制使用同一 TURN 的 relay candidate 也有同样局限。

要单独核查公网端口池，应使用另一台已获授权、独立于本 ECS/EIP 的公网 peer（例如官方 `turnutils_peer` UDP echo），通过 uclient 的 peer 模式验证双向数据；或者验证一端为独立外部 candidate 的真实 WebRTC selected pair。当前专用 profile 只接受 c2c，后续需单独适配并审核凭据 stdin、TLS、收发数量和释放判定，不能直接加入 `-e` 就声称本工具覆盖了新路径。该实验本次未实现或运行，同 EIP c2c 的失败仍保留。

## 本地验证

```sh
python3 -I -B deploy/alicloud/test_turn_public_smoke.py
python3 -I -B deploy/alicloud/test_turn_public_real.py \
  --tools-dir /absolute/coturn-build/bin \
  --openssl /absolute/openssl
pnpm exec tsc -p tsconfig.json
git diff --cached --check
```

- 15 项 BDD 通过，无跳过：新增用包含合成 username/password、地址及假 secret 的原始子进程输出，断言失败 JSON 仅有允许字段且首错即停；另验所有 transport、非零退出码、进度行排除、异常数字、超时和中断。
- 本次重新运行真实 coturn 合成回环通过：UDP/TCP/TLS 的 6 次正向各 20/20、lost/dropped=0、认证/释放各 3，3 次错密码明确拒绝；错 hostname 与不受信证书拒绝。运行平台 macOS arm64，未使用公网或生产凭据。
- 根 typecheck 通过。按 code-simplifier 复核，只有一个受限诊断解析器和一个单轮结果包装函数；原始成功/拒绝判定保持不变，无新增依赖、后台任务或第二套 TURN 实现。
- 未验证实机失败根因、独立公网 peer、Linux/Windows 新运行结果。账户 wrapper 安装继续等待，不改账户模块、共享 helper、生产服务或防火墙。
