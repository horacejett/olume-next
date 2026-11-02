#!/bin/sh
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077
turn_stage=/root/olume-turn-firewall-20261102-r2
turn_target=/usr/local/libexec/olume-turn-firewall
turn_next=/usr/local/libexec/.olume-turn-firewall-20261102-r2.new
test "$(id -u)" = 0
test ! -e "$turn_stage" && test ! -L "$turn_stage"
test ! -e "$turn_next" && test ! -L "$turn_next"
test -f "$turn_target" && test ! -L "$turn_target"
install -d -o root -g root -m 0700 "$turn_stage"
install -o root -g root -m 0700 /home/olume-admin/turn-firewall-candidate-20261102.sh "$turn_stage/candidate.sh"
install -o root -g root -m 0700 "$turn_target" "$turn_stage/original.sh"
printf '%s\n' \
  'a03118bf4c078118a3e7c02576c49956daf6a6a504bd3cea94589faa02f6423d  /root/olume-turn-firewall-20261102-r2/candidate.sh' \
  '8db732ff11d901195bc45497772dad29ed62f14d7e94e45c98969fabc0073b91  /root/olume-turn-firewall-20261102-r2/original.sh' | sha256sum -c -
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
