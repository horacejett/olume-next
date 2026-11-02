# 公网 TURN 严格验收工具（2026-11-02）

本批交付 Python 标准库编排工具 `deploy/alicloud/turn-public-smoke.py`、coturn 专用验收补丁、许可证和测试。**真实 coturn 合成回环已通过；总控回报 c.olume.cn 首次公网认证测试在 UDP 第一轮以 `INCOMPLETE_TRANSFER` 失败，退出 trap 已恢复 ICE disabled。公网验收未通过。** 本专项未登录服务器、领取凭据、开启 ICE、修改服务/防火墙/共享 helper、安装账号 wrapper 或改动账户源码。新增脱敏诊断与同服务器 c2c 地址映射分析见 [诊断报告](turn-public-diagnostics-2026-11-02.md)；总控负责用新的短期 ICE 响应重测。

## 固定来源与采用方式

2026-11-02 21:44（Asia/Shanghai）核验官方 GitHub：

- [coturn/coturn](https://github.com/coturn/coturn)：正式源码 tag `4.18.0`，annotated tag `000296e7fdb41ed99ca325fcbd19d64404990980` 指向 commit **`23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b`**；latest release API 返回的是同版本 Docker 包 `docker/4.18.0-r0`，没有将 Docker tag 当源码 commit。仓库身份 confirmed，14534 stars，pushed_at `2026-11-02T01:09:03Z`，仅记录快照、不做成熟度评分。API license=NOASSERTION；实际固定 LICENSE 为 BSD-3-Clause，已保留在 `deploy/alicloud/coturn-LICENSE.txt`。
- Cindy 最新正式 `v0.1.121` / `727afb1ad6902176e2ec55254154b900c489a998` 未变。ICE 文件结构对照设备专项 `services/device-link/turn.ts` 的 `{iceServers:[{urls,username,credential}],expiresAt}`；不复制短期凭据签发算法，不读取 shared secret，不修改该文件。
- 本机缺少 libevent，仅在忽略目录 `.codex-audit/turn-public/` 构建。先核验官方最新稳定 [libevent 2.1.13](https://github.com/libevent/libevent/releases/tag/release-2.1.13-stable)，发布日期 2026-07-01，官方 release asset SHA-256 `f7e9383b8c0baa81b687e5b5eecc01beefaf1b19b64151d95ed61647fe7a315c`，下载后匹配。使用既有 OpenSSL 3.6.3、Apple clang 21、make；未修改全局包、根依赖或 lockfile。重分发构建产物时须连同 coturn/libevent/OpenSSL 许可证保留。

| 行为 | 固定上游源码 → 本仓适配 | 状态与证据 |
| --- | --- | --- |
| 双客户端、UDP peer relay、20 条消息 | `mainuclient.c` 的 `-y -c --no-even-port -X -m 2 -n 10 -l 64 -z 20`；`start_c2c_connection` → `clnet_allocate` / `turn_channel_bind`；`uclient.c` 收发与统计 → `client_command` / `transfer_result` | `adapted-port`：协议、数据与计数直接用官方工具；仅限制低流量编排 |
| 短期 ICE username/password | 原 `g_uname/g_upwd` → 补丁私密 stdin 两行 → 原完整性/鉴权函数 | `adapted-port`：不使用 `-W`、不生成服务端凭据，不在 argv/env 或日志输出凭据 |
| Allocate 必须完成认证 | `clnet_allocate` 原 nonce、MESSAGE-INTEGRITY 和 relay 地址校验后输出固定标记；无 nonce 的匿名成功拒绝 | `adapted-port`：每次要求 3 个认证 allocation（1 个原探测连接、2 个收发连接） |
| 错密码拒绝 | 同 username、随机错误 password → 原 challenge parser | `adapted-port`：第一次 401 为正常挑战；携带凭据后的第二次 401 才退出 76 并标记拒绝；普通断连/超时不算通过 |
| TLS 服务身份 | `mainuclient.c` TLS_CTX、`startuclient.c:tls_connect` → 强制 CA/hostname/TLS≥1.2 | `intentional-divergence`：上游缺少 hostname 校验，详见下节；真实正确证书通过、错 hostname/不可信证书拒绝 |
| 释放 allocation | 原 `turn_refresh_allocation(...,0)` → 原同步 transaction ID/method/完整性校验 → 确认 LIFETIME=0 → 固定标记 | `adapted-port`：提前释放原探测 allocation；两条数据连接结束后等待释放回执，要求 3/3 |
| 非阻塞 TLS 释放等待 | 原 `recv_buffer` 同步 TLS 路径、原 `wait_fd` | `intentional-divergence`：专用 profile 下等待可读；修复原 100 次 WANT_READ 忙转过早失败，未重写 TLS/STUN 协议 |
| 取消、超时、凭据保护 | 新 `run_tool/read_credentials` | `intentional-divergence`：有界内存日志、独立进程组、固定错误；异常时不声称服务端 allocation 已释放 |
| c.olume.cn 公网、真实账户签发 | 总控安装/启用服务后用 HTTPS 响应文件运行 | `blocked`：总控用 `331dcd895` 重测 UDP exit0、sent20/received0/lost20/dropped0、认证/释放各3；TCP/TLS 正向未执行，ICE 已恢复 disabled，待最小防火墙候选验收 |

关键源码：[mainuclient.c](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/uclient/mainuclient.c)、[startuclient.c](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/uclient/startuclient.c)、[uclient.c](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/uclient/uclient.c)。已覆盖参数/初始化、TLS、鉴权挑战与 HMAC 校验、Allocate/ChannelBind、事件与线程、收发统计、同步/异步 Refresh、关闭与失败路径；本工具无 UI/IPC/业务持久化或迁移。

## 原版 uclient 的 TLS 限制

固定源码 `mainuclient.c:659–686` 中，`SSL_CTX_load_verify_locations` 和 `SSL_CTX_set_verify(...SSL_VERIFY_PEER...)` 位于 `if (use_cert)` 内；而 `use_cert` 需要同时提供客户端 cert/key。因此**只用 `-S -E <ca>` 不能作为服务器证书验证证据**。`startuclient.c:113–122` 设置的是 SNI，整个 uclient 没有 `SSL_set1_host` / X509 hostname 检查。即使走到 CA 验证，SNI 本身也不验证 hostname。

专用补丁在实际承载 TURN 的每一条 TLS 连接设置 `SSL_set1_host(remote_host)`，并强制 `SSL_VERIFY_PEER`、最低 TLS 1.2，以及显式 `-E` CA 文件或 OpenSSL 默认信任路径。只有握手成功且 `SSL_get_verify_result()==X509_V_OK` 才输出固定验证标记。[OpenSSL 3.5 官方 API 说明](https://docs.openssl.org/3.5/man3/SSL_set1_host/)支持这一用法。没有用另一次独立 TLS 探测冒充本次 TURN 连接的身份验证；没有 `--insecure` 开关。

原工具会自动启用 listener 线程，即便只有两个客户端；专用 profile 显式保持原单线程模式，避免同步释放与 listener 竞争读取同一连接。Linux 的批量发送在同步释放前调用原 `uclient_send_batch_end()`，回执完成后恢复 begin；因此本 profile 不依赖上一批 flush-before-close 补丁，也不改原 dropped 计数。未启用 profile 时沿用原流程。原子失败或中断后不启动新的清理账户连接，不重试原操作；未收到的释放回执保持未确认，剩余 allocation 由服务器生命周期回收。

## 总控可直接使用的本机候选

已在本机 macOS arm64 编译，动态使用本机既有 OpenSSL；这个路径只是本次共享工作区产物，不适用于 Linux，也没有提交二进制：

```sh
python3 -I /Users/horacejett/Documents/OLume-cloud-worktrees/account/deploy/alicloud/turn-public-smoke.py \
  --uclient /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/turn-public/coturn-23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/bin/turnutils_uclient \
  --uclient-sha256 30a8f3d4fd19d01b1ab68b540f0eb206c33c144457676325eb738b9b5c7d8148 \
  --credentials-file /absolute/private/ice-response.json
```

`ice-response.json` 必须是总控刚通过已登录账户 HTTPS 获取的**原响应**，当前用户所有、0600、单硬链接普通文件，无 soft link，≤16 KiB。只接受一组 ICE server 与以下三个精确 URL；所有 URL 共用短期 username/password，expiresAt 与 username 的到期秒数一致、剩余 240–3600 秒：

```text
turn:c.olume.cn:3478?transport=udp
turn:c.olume.cn:3478?transport=tcp
turns:c.olume.cn:5349?transport=tcp
```

不接受 sharedSecret、登录 access token、Cookie、自定义主机/端口、其他附加字段或不完整 transport 列表。空 ICE 响应会失败，不会自行开通功能。证书信任默认来自构建所用 OpenSSL；需要指定 CA 时只增加 `--ca-file /absolute/regular/ca-bundle.pem`，文件不可组/其他用户写。不会读取调用者 SSL_CERT_FILE/NODE_OPTIONS 等环境覆盖。

每个 transport 顺序执行：正确凭据 → 相同 username 的错密码 → 再次正确凭据。每次正向都要求退出 0、最终 **sent=20 / received=20 / lost=0 / dropped=0**、认证 Allocate=3、已确认 Refresh(0)=3；TLS 还要求这三条连接各自证书链/hostname 验证通过。错误凭据必须退出 76、明确携带凭据后 401、没有任何 allocation 成功；随后成功对照确认服务仍可用。三种客户端到服务器 transport 的 peer relay **都是 IPv4 UDP**，不等同 RFC6062 TCP relay、DTLS 或浏览器 WebRTC。

stdout 只输出固定结果 JSON；原工具 stdout/stderr 合并后仅在 ≤1 MiB 内存中解析，不落盘/回传，秘密仅经 stdin。每个子进程 25 秒，总共 9 次业务调用；正常最久约 225 秒，剩余时间不足会提前拒绝。不自动重试；SIGINT/SIGTERM/超时仅终止本次进程组。任何失败输出 `cleanupConfirmed=false`，即使部分 allocation 已释放也不猜测全部完成。SIGKILL/断电无法保证退出清理，短期凭据过期也不等同已经建立的 allocation 立刻消失。

## 重建与来源校验

在**独立源码目录**检出上述固定 commit，先检查三个原文件 SHA-256，再应用 `coturn-4.18.0-public-probe.patch`，使用已核验依赖构建客户端。不要覆盖已部署 turnserver 或 current；不需要 root/sudo。下例由构建环境自行提供 OpenSSL/libevent 的标准开发路径：

```sh
git checkout --detach 23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b
printf '%s\n' \
  '01d8b67f62b6315b60b58bf0c945e1d589fcdb13a3f4c66a7e06cf640d13ef43  src/apps/uclient/mainuclient.c' \
  '94fa5edc0b513aa8825bcc710d91f35c159a5e2a46710c45100782948acb9fae  src/apps/uclient/startuclient.c' \
  'ac4189f3517eafa7c51523b892c889f51d9a323e4246f4dbd1992fd15e4dcfa7  src/apps/uclient/uclient.c' | shasum -a 256 -c -
git apply --check /absolute/reviewed/coturn-4.18.0-public-probe.patch
git apply /absolute/reviewed/coturn-4.18.0-public-probe.patch
./configure
make -j4 bin/turnutils_uclient
bin/turnutils_uclient --olume-probe-version
shasum -a 256 bin/turnutils_uclient
```

补丁 SHA-256：`c3790919cfa26a7fcef6ca95dbab23ef65d946a22f903279873574090d0ed54f`。候选必须输出 `olume-public-turn-v1`；版本标记不是来源认证，调用者须根据上述构建记录提供预期 binary SHA，不能把任意二进制的自报标记当可信来源。产物 SHA 因平台/编译器变化，不应直接复制 macOS SHA 到 Linux。

本机配置使用显式 `SSL_CFLAGS/SSL_LIBS` 和 `.codex-audit` 下 libevent 的 `EVENT_CFLAGS/EVENT_LIBS`。为不安装 pkg-config，设置 `PKGCONFIG=/usr/bin/false` 关闭自动可选包发现；所有必需 SSL/event 库均由显式路径提供，DB/Prometheus/SCTP/systemd 等可选功能禁用。合成回环 server 同时编译但不安装；正式云 server 没有变更。

## 验证结果与未验证项

```sh
python3 -I -B deploy/alicloud/test_turn_public_smoke.py
python3 -I -B deploy/alicloud/test_turn_public_real.py \
  --tools-dir /absolute/coturn-build/bin \
  --openssl /absolute/openssl
pnpm exec tsc -p tsconfig.json
git diff --cached --check
```

- **15 项编排 BDD 通过**：私密文件、严格输入/expiry/URL、digest/profile、三 transport 调用顺序、密码不进入 argv/log/result、匿名旁路/普通断连/丢包/缺失释放拒绝、TLS 标记缺失、超时/输出上限、SIGTERM 与子进程回收；新增失败 CLI 固定字段/机密排除、transport/退出码及最终统计解析。
- **真实 coturn 回环通过**：本机 macOS、Python 3.9.6、coturn 固定源码 + 专用补丁、libevent 2.1.13、OpenSSL 3.6.3。UDP/TCP/TLS 共 6 次正向，各 20/20、lost/dropped=0、Allocate=3、release ACK=3；3 次错密码各明确拒绝；TLS hostname 不匹配及不受信证书均在 Allocate 前拒绝。结果保存在 `.codex-audit/turn-public/real-result.json`，只含统计，无凭据。
- **根 typecheck 通过**。编译只有既有 unused function、SNI const cast 及本机重复链接库警告；没有编译错误。首次完整构建因本机 libevent 未启用 SSL 失败，重新以既有 OpenSSL 启用后通过；首次 TLS 释放失败暴露自动 listener 竞争和非阻塞 WANT_READ 忙转，补丁限定 profile 修复后重新完成真实全链验收，未放宽判据。
- **公网未通过**：总控首次运行已触达 UDP 正向，但数据收发不完整；不能由 listener 401 或证书通过推导 relay 端口池可用。NAT/安全组/生产 UID 防火墙的具体失败原因未确认，TCP/TLS 正向及真实外部 peer 未验。Ubuntu 本补丁构建运行、浏览器/桌面/手机未验；Linux 已静态核对单线程、批量发送 begin/end、路径与 TERM/KILL 进程组，没有伪称 Linux 实测。Windows 不支持本 POSIX 编排工具。
- 总控提供的 Playwright + Chromium 方案可另验 `iceTransportPolicy:relay`、selected candidate pair、DataChannel；本批保留原生 uclient 以直接核对 lost/dropped 与释放回执，没有把回环合成消费者写成桌面/手机验收。

code-simplifier 复核仅限新增工具/补丁/测试：文件校验、有限进程、结果判定与三 transport 编排分离；原协议逻辑仍在 coturn，无第二套 TURN 实现。不新增后台任务、配置框架、共享 helper 或账户状态算法。账号 wrapper `ec399b817` 继续留待后续审核，未安装。
