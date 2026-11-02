# 本机 TURN relay 池例外候选（2026-11-02）

**候选已准备，未部署。** 固定 coturn 源码确认同服务器 c2c 的 peer 会由 public 地址映回 private 地址，先映射后过滤；public/private 配置同时把该 private 地址加入 coturn 白名单。根防火墙模板只允许自身公网 UDP 池，而新的私网流量被 10/8 拒绝，存在直接冲突。源码与证据边界见 [脱敏诊断报告](turn-public-diagnostics-2026-11-02.md)。尚未取得修复后的实机 20/20，不能宣称公网 TURN 已修复。

总控已用 `331dcd895` 实机重测确认 UDP exit0、sent20/received0/lost20/dropped0、认证和释放各3，并确认实际模板及 relay 地址一致。已排除“认证没有完成”的猜测，但下述补丁能否恢复收发仍须应用后的实际复验。

## 最小补丁与固定基线

`deploy/alicloud/turn-local-relay-pool.patch` 只对根工作树的 `deploy/alicloud/olume-turn-firewall.sh` 新增一条规则和中文注释，没有修改根文件、服务器或共享 helper。防火墙基线来自根 commit **`201c2ae48be2e12dc6a309798926a89c8de7268d`**，blob `f0d72f4982f8f4f7f06c36d58dc13dacb881fdef`；准备时已核对根文件无未提交差异。

| 文件 | SHA-256 |
| --- | --- |
| 原防火墙脚本 | `b7fef4b33f79480cb3a7ea7500117b75742336247e146c5989399bf24b914ae0` |
| 应用补丁后的完整脚本 | `a03118bf4c078118a3e7c02576c49956daf6a6a504bd3cea94589faa02f6423d` |
| 补丁文件 | `50b1c1d6452c7cc13f62d85a80d471de691d957bbaea8375a7f6aed437f08291` |

新规则位于现有自身公网 UDP 池例外之后、私网拒绝之前：

```text
-A OLUME_TURN_PEERS -s 10.0.0.30/32 -d 10.0.0.30/32 -p udp --sport 49160:49259 --dport 49160:49259 -j RETURN
```

来源和目的都必须是本次部署已配置的单个 relay 地址，UDP 源端口及目的端口都必须落在 49160–49259。现有 OUTPUT 的 `--uid-owner olume-turn` 跳转继续限制身份；`RETURN` 只返回调用链，不是跳过后续系统规则的 ACCEPT。不开放 10/8 全段，不开放其他本机端口、不开放 TCP，不改变 IPv6 全拒绝或其他用户的链。

coturn 4.18.0 / `23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b` 的 [ns_ioalib_engine_impl.c: create_relay_ioa_sockets](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/apps/relay/ns_ioalib_engine_impl.c#L1635) 从 relay 池分配端口并绑定到 relay 地址；[ns_turn_server.c: write_to_peerchannel](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/src/server/ns_turn_server.c#L4550) 使用这个 relay socket 向解码后的 `chn->peer_addr` 发送。因此不必放开 listener 的源端口，双端池限制与当前非 multiplex、UDP relay 配置一致。[Netfilter 官方扩展手册](https://ipset.netfilter.org/iptables-extensions.man.html)说明 owner 按本地输出 socket 的 UID 匹配，UDP 支持包含端点的 sport/dport 区间。若未来修改 relay 地址、端口池或启用 multiplex，需要重新审核，不能静默扩大该规则。

采用状态为 `intentional-divergence`：部署专用的最小本机 relay 例外，保留 coturn 原地址映射和协议行为；没有修改上游服务端。它仅解除这一处明确的候选冲突。Linux 本机路由、INPUT 其他规则、conntrack 与公网端口池仍需要总控实测。

## 本地复现与检查

```sh
python3 -I -B deploy/alicloud/test_turn_local_relay_pool.py \
  --source-script /absolute/root-checkout/deploy/alicloud/olume-turn-firewall.sh
```

**7 项离线 BDD 通过，无跳过**。测试读取根公开脚本、核对原/候选 SHA，在临时目录真实 `git apply --check` / `git apply`，并通过 `/bin/sh -n`；从实际候选规则提取有限匹配模型，未知模块/选项会拒绝，不调用系统 iptables。

- 原规则对本机 relay NEW 流量为 REJECT，候选只对本机 UDP 双端池 RETURN。
- 双端口下界/上界/中间值通过；49159、49260、listener、8787 和其他端口拒绝。
- 非 UDP、其他源地址、相邻私网主机、loopback、阿里云/通用 metadata、其他私网和 multicast 拒绝。
- 原公网池、独立外部 peer 策略与 ESTABLISHED/RELATED 响应顺序不变。
- 只有一个规则/一个注释新增；UID 跳转、IPv6 拒绝、原子专用链更新及其他原文件字节均保留。

测试可接受原始脚本或精确候选脚本；其他版本会要求重新核对基线。按 code-simplifier 复核，补丁保持单条规则，测试只建模当前链的有限选项，没有新增生产解析器、配置层或依赖。Linux iptables 原生解析/内核收发未实测，离线模型不替代这些证据。

## 总控整合与安装影响

总控已应用精确补丁到受 Git 管理的正式模板，并将下述安装流程保存为 `deploy/alicloud/install-turn-local-relay-pool.sh`，额外固定 PATH 与私有 umask。7项离线BDD及脚本语法再次通过；服务器安装状态仍单独记录，源码准备不等于实机生效。

总控可在根工作树先检查再应用候选：

```sh
git apply --check deploy/alicloud/turn-local-relay-pool.patch
git apply deploy/alicloud/turn-local-relay-pool.patch
python3 -I -B deploy/alicloud/test_turn_local_relay_pool.py
shasum -a 256 deploy/alicloud/olume-turn-firewall.sh
```

本专项只交付补丁而不提交另一个完整脚本，是为了不覆盖总控独占的现有部署文件。基线若有变化应重新审查，而不是强行应用。根版本与公共部署状态由总控更新。

实机更新需要 **一次限定 root 操作**：当前 sudoers 与 `olume-admin.parse_command` 只允许 `status olume-turn-firewall`，没有 firewall restart、脚本安装或任意文件复制权限。不能假定 `restart olume-turnserver` 会重新执行处于 active/exited 的 oneshot firewall，也不应为本次更新恢复宽 sudo。本专项未执行安装或请求权限。

总控审核安装时应将精确候选放入 root 控制、非软链接的 staging 目录，核对上表候选 SHA 与固定地址/端口池；保留原脚本及其 SHA。先对候选执行 `sh -n`，提取其中 `*filter` 至 `COMMIT` 的规则段交给目标 Ubuntu 的 `iptables-restore --test -w --noflush` 做原生检查，再以 root:root 0755 原子替换 **`/usr/local/libexec/olume-turn-firewall`**，重启 **`olume-turn-firewall.service`**。只安装这一文件，不替换 unit、sudoers、helper、coturn binary、私密配置或业务发布目录。

为避免让用户猜目录，总控应先将上表精确候选准备到 **`/home/olume-admin/turn-firewall-candidate-20261102.sh`**，核对源文件 SHA，再统一交付下列一次性 root 控制台操作。本专项没有上传或执行；若该文件未准备，不能把命令交给用户尝试。安装从用户暂存区复制到新建 root 私有目录后，再核对副本 SHA，避免校验后原文件被换掉。

```sh
set -eu
turn_stage=/root/olume-turn-firewall-20261102
turn_target=/usr/local/libexec/olume-turn-firewall
turn_next=/usr/local/libexec/.olume-turn-firewall-20261102.new
test "$(id -u)" = 0
test ! -e "$turn_stage" && test ! -L "$turn_stage"
test ! -e "$turn_next" && test ! -L "$turn_next"
test -f "$turn_target" && test ! -L "$turn_target"
install -d -o root -g root -m 0700 "$turn_stage"
install -o root -g root -m 0700 /home/olume-admin/turn-firewall-candidate-20261102.sh "$turn_stage/candidate.sh"
install -o root -g root -m 0700 "$turn_target" "$turn_stage/original.sh"
printf '%s\n' \
  'a03118bf4c078118a3e7c02576c49956daf6a6a504bd3cea94589faa02f6423d  /root/olume-turn-firewall-20261102/candidate.sh' \
  'b7fef4b33f79480cb3a7ea7500117b75742336247e146c5989399bf24b914ae0  /root/olume-turn-firewall-20261102/original.sh' | sha256sum -c -
sh -n "$turn_stage/candidate.sh"
sed -n '/^\*filter$/,/^COMMIT$/p' "$turn_stage/candidate.sh" > "$turn_stage/rules.v4"
/usr/sbin/iptables-restore --test -w --noflush < "$turn_stage/rules.v4"
install -o root -g root -m 0755 "$turn_stage/candidate.sh" "$turn_next"
mv -T "$turn_next" "$turn_target"
if /usr/bin/systemctl restart olume-turn-firewall.service && /usr/bin/systemctl is-active --quiet olume-turn-firewall.service; then
  printf '%s\n' 'TURN_FIREWALL_CANDIDATE_INSTALLED'
else
  install -o root -g root -m 0755 "$turn_stage/original.sh" "$turn_next"
  mv -T "$turn_next" "$turn_target"
  /usr/bin/systemctl restart olume-turn-firewall.service
  printf '%s\n' 'TURN_FIREWALL_INSTALL_FAILED_ROLLED_BACK'
  exit 1
fi
```

命令在原文件 SHA 不同、原生规则检查失败或暂存目录已存在时会停止，不猜测实际旧版本，也不重用未知暂存文件。服务启动失败会恢复已校验的原脚本并重启规则；回退若也失败则非零退出，不能当作安装成功。若中途终端断开或主机异常，应由总控核查当前脚本 SHA 和规则状态，不盲目重跑。

若后续真实验收失败，保留 ICE disabled、先处理未释放 allocation，再执行以下固定回退；它仍需要限定 root 控制台，不授予持续文件编辑权限：

```sh
set -eu
test "$(id -u)" = 0
test ! -e /usr/local/libexec/.olume-turn-firewall-20261102.new
test ! -L /usr/local/libexec/.olume-turn-firewall-20261102.new
printf '%s\n' 'b7fef4b33f79480cb3a7ea7500117b75742336247e146c5989399bf24b914ae0  /root/olume-turn-firewall-20261102/original.sh' | sha256sum -c -
install -o root -g root -m 0755 /root/olume-turn-firewall-20261102/original.sh /usr/local/libexec/.olume-turn-firewall-20261102.new
mv -T /usr/local/libexec/.olume-turn-firewall-20261102.new /usr/local/libexec/olume-turn-firewall
/usr/bin/systemctl restart olume-turn-firewall.service
/usr/bin/systemctl is-active --quiet olume-turn-firewall.service
printf '%s\n' 'TURN_FIREWALL_ORIGINAL_RESTORED'
```

既有脚本通过 `iptables-restore --noflush` 原子重建专用 IPv4 链，不清空全局规则；INPUT、安全组、IPv6、其他 UID 和业务服务不在这次改动范围。正常应用不要求重启 TURN/cloud，不主动清除 conntrack。需要核对 oneshot 成功及实际单条规则后，再由总控用新凭据执行严格公网诊断，并保留失败 trap 关闭 ICE；仍要求每个 transport 的正向 20/20、错密码拒绝、恢复正向和释放回执。

失败回退使用保留的原脚本重新安装并执行同一 firewall unit，保留 ICE disabled，不删除安全规则或清空全局 conntrack。原有 ESTABLISHED 例外意味着回退不承诺终止已经建立的流；应先确认探针 allocation 释放，未确认时由总控按已有权限停止 TURN，核查残留后再决定重启。任何需要修改内网例外、重启业务或清理连接跟踪的后续操作都应单独留证。

即使本机 c2c 修复通过，独立公网 peer 对公网 relay 池的可达性仍为 `not-started`，不能因此宣称浏览器/桌面/手机或公网全部 TURN 能力通过。
