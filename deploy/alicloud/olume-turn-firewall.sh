#!/bin/sh
# 仅过滤专用 TURN 运行身份；不清空系统规则，不改变全局策略或其他业务。
set -eu
turn_uid=$(/usr/bin/id -u olume-turn)
case "$turn_uid" in ''|*[!0-9]*|0) exit 1 ;; esac
iptables=/usr/sbin/iptables
ip6tables=/usr/sbin/ip6tables
chain=OLUME_TURN_PEERS
# 原子替换专用链，重试不复用上次失败留下的半成品规则。
/usr/sbin/iptables-restore -w --noflush <<'RULES'
*filter
:OLUME_TURN_PEERS - [0:0]
-F OLUME_TURN_PEERS
-A OLUME_TURN_PEERS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
-A OLUME_TURN_PEERS -d 120.76.219.42 -p udp --dport 49160:49259 -j RETURN
# coturn 将自身公网 peer 映回 relay 内网地址；只允许本机 UDP relay 池互传。
-A OLUME_TURN_PEERS -s 10.0.0.30/32 -d 10.0.0.30/32 -p udp --sport 49160:49259 --dport 49160:49259 -j RETURN
-A OLUME_TURN_PEERS -d 120.76.219.42 -j REJECT
-A OLUME_TURN_PEERS -d 0.0.0.0/8 -j REJECT
-A OLUME_TURN_PEERS -d 10.0.0.0/8 -j REJECT
-A OLUME_TURN_PEERS -d 100.64.0.0/10 -j REJECT
-A OLUME_TURN_PEERS -d 127.0.0.0/8 -j REJECT
-A OLUME_TURN_PEERS -d 169.254.0.0/16 -j REJECT
-A OLUME_TURN_PEERS -d 172.16.0.0/12 -j REJECT
-A OLUME_TURN_PEERS -d 192.0.0.0/24 -j REJECT
-A OLUME_TURN_PEERS -d 192.168.0.0/16 -j REJECT
-A OLUME_TURN_PEERS -d 198.18.0.0/15 -j REJECT
-A OLUME_TURN_PEERS -d 224.0.0.0/4 -j REJECT
-A OLUME_TURN_PEERS -d 240.0.0.0/4 -j REJECT
-A OLUME_TURN_PEERS -j RETURN
COMMIT
RULES
if ! "$iptables" -w -C OUTPUT -m owner --uid-owner "$turn_uid" -j "$chain" 2>/dev/null; then
  "$iptables" -w -I OUTPUT 1 -m owner --uid-owner "$turn_uid" -j "$chain"
fi
# 本部署只公布 IPv4；禁止运行身份意外绕到 IPv6 私网/本机地址。
if ! "$ip6tables" -w -C OUTPUT -m owner --uid-owner "$turn_uid" -j REJECT 2>/dev/null; then
  "$ip6tables" -w -I OUTPUT 1 -m owner --uid-owner "$turn_uid" -j REJECT
fi
