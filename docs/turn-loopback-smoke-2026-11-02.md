# coturn 隔离 loopback 验证候选（2026-11-02）

本批新增 `deploy/alicloud/turn-loopback-smoke.py` 和 11 项编排测试。脚本使用 coturn 官方 `turnserver`、`turnutils_uclient`，不自行实现 TURN/STUN。仅在新建私密临时目录启动独立回环实例，使用每次生成的合成密钥；不读取生产配置、凭据、数据或 systemd unit，不控制已部署服务，不修改防火墙或开放公网端口。

当前状态：**本地编排测试完成；总控已报告 Ubuntu 固定服务端 + 最小退出修正客户端的真实回环验收通过，证据见文末。** 本机未安装 coturn、cmake、pkg-config，本专项未安装或构建依赖。测试中的 Python 替身只提供进程、端口和日志行为，不能证明 TURN 互通。

## 固定上游与源码映射

核验日期 2026-11-02；官方仓库 [coturn/coturn](https://github.com/coturn/coturn)，源码 tag [4.18.0](https://github.com/coturn/coturn/releases/tag/4.18.0)，固定 commit `23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b`。已读取固定 [LICENSE](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/LICENSE)：三条款 BSD。没有复制 C 服务代码或重写协议；分发官方工具时仍须保留其许可证和第三方依赖声明。

源码链覆盖官方 CLI 参数、REST 鉴权、服务启动与配置加载、数据库选择、客户端收发/错误、退出清理和原有 client-to-client 示例。没有 renderer/IPC/账户持久化链路；本脚本不是账户 ICE 接口、浏览器 WebRTC 或设备远控验收。

| 行为 | 固定上游源码 | 本仓实现与测试 | 实施状态 |
| --- | --- | --- | --- |
| 两个官方客户端经 TURN 收发、UDP/TCP 客户端传输 | `README.turnutils`、`examples/scripts/longtermsecure/secure_udp_c2c.sh`、`src/apps/uclient/mainuclient.c` | `client_command`、`execute_cases`；成功用例校验四次调用顺序 | `adapted-port`：沿用官方 c2c 工具，改为回环、低流量和自动合成密钥 |
| `-W` 生成时间戳/HMAC 凭据，错密钥被拒绝 | `src/apps/uclient/mainuclient.c`、`startuclient.c`；服务端 `src/apps/relay/userdb.c` | 正确密钥 UDP/TCP、独立错密钥 TCP、再次正确密钥 TCP；鉴权旁路/连接失败用例 | `adapted-port`：官方鉴权流程，增加正负对照 |
| 非零实际收发和丢包统计 | `src/apps/uclient/uclient.c` 的最终统计 | `transfer_result`；零流量、缺失统计、部分丢包、发送丢弃、非零退出拒绝 | `adapted-port`：解析官方输出，不以退出码单独宣称成功 |
| 跳过配置、关闭 CLI/管理/TLS/DTLS、禁止默认 PID/日志文件 | `src/apps/relay/mainrelay.c`、`README.turnserver` | `server_command`、版本读取、目录副作用检查；参数/版本/环境用例 | `adapted-port`：限定独立临时服务 |
| 静态合成 secret，无 DB 配置 | `src/apps/relay/userdb.c`、`src/apps/relay/dbdrivers/dbdriver.c` | `-n`、`--use-auth-secret`、`--static-auth-secret`；不传 userdb、不接受临时目录出现 DB/PID | `adapted-port`：沿用官方静态鉴权路径 |
| 临时端口、目录、身份与子进程生命周期 | 官方工具以前台进程运行；CLI 不启用 daemon | `prepare_paths`、`reserved_ports`、`child`、`stop_process`；目录保护、身份拒绝、超时、SIGTERM、强制终止用例 | `intentional-divergence`：OLume 自有运维隔离；不改工具协议 |
| 真实 Linux/coturn UDP/TCP 转发 | 上述固定服务端与文末最小退出修正客户端 | 总控执行下节命令并保留结果 | `adapted-port`：总控已报告 Ubuntu 回环通过，工具 SHA 见文末 |
| TLS/DTLS、公网 NAT、生产 UID 防火墙、浏览器/手机、账户 owner/凭据到期 | 不属于本脚本覆盖链路 | 另行验收 | `not-started` |

参数依据：[固定 README.turnutils](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/README.turnutils)、[固定 README.turnserver](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/README.turnserver)。4.18.0 已移除旧 `--no-cli`/`--no-dtls`，使用 `--cli=0`/`--dtls=0`；`--version` 在加载配置前退出，实际服务使用 `-n` 跳过默认配置。允许回环 peer 是测试专用差异，不能复制到生产配置。

## 总控执行入口

以 `olume-admin` 或其他独立非 root 测试用户运行；脚本明确拒绝 root、`olume` 和 `olume-turn`。生产 TURN 进程身份仍为 **`olume-turn/olume-turn`**；其 UID 防火墙可能拒绝回环流量，故独立测试用户的成功不能代替生产 UID 出站约束验证。

需要服务器已有 Python >= 3.9，以及同一已核验固定源码构建的两个官方可执行文件。两者必须在指定目录内为普通可执行文件，不允许文件软链、setuid/setgid 或组/其他用户可写。目录链接会先解析为固定绝对路径，`turnserver --version` 必须严格输出 `4.18.0`。

在已审核脚本所在的仓库目录执行，下面 tools 路径对应已部署的 current/bin；运行前确认其实际 release 来源。临时目录名必须未存在，重复执行换新名字，不覆盖前次证据：

```sh
python3 -I deploy/alicloud/turn-loopback-smoke.py \
  --tools-dir /opt/olume-turnserver/current/bin \
  --temp-dir /tmp/olume-turn-loopback-20261102-001
```

不需要 sudo。若 `turnutils_uclient` 未随现有构建安装，先由总控准备同一固定源码构建的工具目录；脚本不会自行下载、安装或从 PATH 查找另一个版本。`expectedSourceCommit` 仅记录期望来源，**不是二进制的来源认证**；版本检查不能证明客户端源码 commit，须结合总控构建记录与结果中的两个 SHA-256 核对。

## 执行与成功判定

1. 新建 `/tmp` 或 `/var/tmp` 下的 0700 目录，文件日志和结果为 0600。只接受显式绝对工具目录与临时目录，拒绝已有目标及工具目录重叠；不接受配置、凭据或任意命令参数。
2. 在 `127.0.0.1` 预占一段连续 40 个 TCP/UDP 高位端口，范围位于 20000–40037；监听使用首端口，relay 使用后 32 个端口。避开 3478、5349、49160–49259。启动前释放预占端口，若竞争占用则失败；随机独立密钥避免把另一实例误判成本次成功。
3. 只监听与中转 IPv4 loopback，显式关闭 TLS、DTLS、CLI、web-admin、TCP peer relay 和 STUN binding；允许的 peer 仅 127.0.0.1，其他 IPv4/IPv6 地址拒绝。UDP 与 TCP 两项指**客户端到 TURN 的传输**，peer 数据中转仍是 UDP。
4. 使用两个官方 c2c 客户端，每个 10 条、每条 64 字节、20ms 间隔。正向 UDP、正向 TCP 均要求工具退出 0、最终发送至少 20 条、接收等于发送、lost/dropped 都为 0。
5. 用另一随机错密钥执行 TCP Allocation，要求非零退出且出现官方 `Cannot complete Allocation`，不能有正数接收统计。超时或普通连接失败不算鉴权拒绝。随后再用正确密钥完成一次 TCP 收发，证明服务仍可用。
6. 清理本次持有的子进程组，写入 `result.json`，stdout 返回同一 JSON。没有删除临时目录；总控核验后按其保留策略处理日志。

合成密钥带 `SYNTHETIC_` 前缀，来自 `secrets.token_hex`，与任何生产 secret 无关；按官方 `-W`/`--static-auth-secret` 接口传 argv。进程参数与原始日志可能包含这些合成值，结果 JSON 不包含密钥。子进程使用固定干净环境、无 shell、关闭 stdin，不继承调用者的业务环境或动态加载变量。

单次版本调用超时 5 秒、服务就绪 8 秒、每个客户端 30 秒；异常、SIGINT 或 SIGTERM 时只终止本次新建的子进程组，先 TERM，2 秒后仍未退出则 KILL。不会按进程名查杀，不读生产 PID，也不调用 systemctl。SIGKILL、主机崩溃等无法保证脚本完成清理；不能把正常中断测试外推为这些情况。原始 coturn 日志保留在新目录；公开回报只用无密钥的结果摘要。

| 结果/错误 | 含义 |
| --- | --- |
| `status=ok`、`scope=isolated-loopback-only` | 上述四次调用全部通过；范围仅为独立回环实例 |
| `USE_SEPARATE_NONROOT_TEST_USER`、`TARGET_EXISTS`、`INVALID_TOOL_FILE` | 身份、目录或可执行文件不符合约束；不运行工具 |
| `COTURN_VERSION_MISMATCH` | 服务端版本不匹配；不启动测试服务 |
| `SERVER_EXITED`、`SERVER_NOT_READY`、`TOOL_TIMEOUT` | 生命周期失败；不算网络或鉴权验收成功 |
| `CLIENT_FAILED`、`MISSING_TRANSFER_SUMMARY`、`INCOMPLETE_TRANSFER` | 正向转发未被统计证明 |
| `AUTH_REJECTION_NOT_PROVEN` | 错密钥拒绝证据不充分 |
| `INTERRUPTED`、`UNEXPECTED_PERSISTENCE`、`SMOKE_FAILED` | 中断、意外 DB/PID 或其他错误；保留现场并查看私密日志 |

路径准备成功后的失败会写错误结果；参数/路径准备阶段失败仅在 stderr 返回错误。整个脚本返回 0 才算本项通过；原始日志不能替代 `result.json` 的所有判定。

## 本地验证与交接

```sh
python3 -I -B deploy/alicloud/test_turn_loopback_smoke.py
pnpm exec tsc -p tsconfig.json
```

macOS / Python 3.9.6：11 项编排行为测试通过，含真实 OS 临时文件、回环端口和替身进程生命周期；Node 22.22.3 / pnpm 10.33.2 的根 TypeScript 检查通过。替身不实现 TURN；没有真实 coturn、Linux UID 防火墙或公网验收。没有安装依赖、操作真实服务或修改根版本/锁文件/既有部署脚本。code-simplifier 复核只覆盖新增脚本与测试，保持标准库单文件编排，复用官方工具，不引入配置系统或协议实现。

helper 的 TURN 身份修正 `587f6733886f02df2460473dfa2b1f486110ea00`、激活失败停止并等待审核 `a010dd596cca79cc047ee4b1677b384865c48835` 已交总控整合。后者保留 attempted/current/previous 信息，**不自动重启旧 loader**；本脚本不调整该恢复策略。发布文件权限修正、根版本与共享文档由总控维护。

初始交接要求：总控使用固定二进制运行上述隔离命令，记录实际主机/Python/工具 SHA、计数和退出码；后续执行结果见下节。真实公网端口、TLS/DTLS、NAT、生产防火墙、账户凭据与浏览器/手机仍分别保留未验证状态，不能由回环结果推定完成。

## Ubuntu 实跑反馈与 uclient 退出顺序修正

2026-11-02 总控反馈：首次因工具文件为 0775，被 `INVALID_TOOL_FILE` 正确拒绝；复制到专用 0755 工具目录后，真实 UDP 最终发送/接收均 20、lost=0，但 send dropped=2，脚本按 `INCOMPLETE_TRANSFER` 失败。工具目录 `/home/olume-admin/coturn-smoke-tools`、合成日志目录 `/tmp/olume-turn-loopback-20261102-2018`；本专项没有登录服务器或读取该目录。这个失败结果仍保留，不能当成全部验收通过。

固定 v4.18.0 的 `src/apps/uclient/uclient.c` SHA-256 为 `ac4189f3517eafa7c51523b892c889f51d9a323e4246f4dbd1992fd15e4dcfa7`。完整调用顺序证明 send dropped 不是单纯预热指标：

1. `timer_handler` / `sender_timer_handler` 在一轮开始调用 `uclient_send_batch_begin`，一轮末尾才调用 `uclient_send_batch_end`。
2. `client_timer_handler` 在收发完成时调用 `refresh_channel(elem, 0, 0)`，即释放 Allocation 的 Refresh(0)，随后立即 `client_shutdown`。
3. Linux `send_buffer` 把这个控制报文放进线程本地队列；`client_shutdown` → `remove_all_from_ss` → `uc_delete_session_elem_data` 已关闭相应 fd。
4. 下一个 fd 入队或一轮结束才 flush；`sendmmsg` 以及 fallback `send` 都面对已关闭 fd。`uclient_tx_flush` 每次实际发送失败递增 send dropped，每个客户端一次。统计包括控制发送失败，不能从该数字直接判断媒体丢包，也不能忽略它。

源码定位：[batching 与 flush](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/uclient/uclient.c#L429)、[shutdown](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/uclient/uclient.c#L1926)、[完成时释放与 timer 顺序](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/uclient/uclient.c#L2567)。原参数没有禁用 Linux batching 的开关；单线程路径也进入 batching。`-s` 只改 Send Indication/ChannelData，不能消除 Refresh(0) 的排队；`-h` 会不退出且没有最终摘要，不能用超时替代成功。

候选补丁 `deploy/alicloud/coturn-4.18.0-uclient-flush-before-close.patch` 只在 Linux `client_shutdown` 关闭 socket 前 flush 当前线程待发队列，保留所有发送失败计数和最终严格断言。状态为 `adapted-port`：客户端是固定官方源码加这个可追溯修正，不能再称未经修改的官方客户端；服务端源码与生产 unit 不改。补丁不是直接将 dropped 清零，也不在 Python 中扣掉 2。

本地证明命令：

```sh
python3 -I -B deploy/alicloud/test_coturn_uclient_shutdown.py \
  --source-dir /absolute/coturn-4.18.0-source \
  --cc /usr/bin/cc
```

脚本先检查固定 C 文件散列，只在临时副本 `git apply --check` 和 apply；逐字提取 batching 与 shutdown 编译，保留原源树只读。macOS / Apple Clang 21 实测：修正前控制发送 dropped=2、接收=0；修正后 dropped=0、接收=2；两者故意向坏 fd 发送都仍计 dropped=1。用真实回环 UDP socket，模拟 session 清理只保留 close 副作用；macOS 的 sendmmsg 适配逐条调用 sendmsg，本用例单报文不进入 GSO。**这是源码片段/退出顺序复现，不是完整 Linux coturn 互通或 GSO 验证。**

总控下一步：在固定源码的独立构建副本应用该补丁，仅重编 `turnutils_uclient`；记录原 commit、补丁 SHA 与新工具 SHA，保留原许可证。将已审核的新客户端与原服务端置于专用不可组写的工具目录，然后换新临时目录运行原 loopback 命令。保留原 20/20、lost=0、dropped=0、错密钥拒绝和拒绝后再次收发判定；完整 UDP/TCP/负向结果仍需这次真实运行提供，不据片段复现提前通过。

### 后续总控 Ubuntu 结果

2026-11-02 总控报告已整合补丁为 `945b68af2`，在独立源码副本仅修正 uclient，保留原官方服务端。UDP、TCP 和错密钥拒绝后的再次收发均为 20 发/20 收、lost=0、dropped=0，`wrongSecretRejected=true`。原失败记录仍保留；这属于总控服务器执行证据，本专项没有登录服务器。

- `turnutils_uclient` SHA-256：`80f7c93cf6cde283c730f38102bfbbd35abcfe2915d9cf820d59f7cc5db4a5ba`
- `turnserver` SHA-256：`116162752b8c0dba5752250480f646b792be626c07b48265adc980bb7e0307d3`

矩阵中的真实 Linux/coturn 回环项据此关闭；公网端口/NAT、TLS/DTLS、生产 UID 防火墙、账户 owner/到期及真实浏览器/手机仍未验证，生产 issuer 保持 disabled。
