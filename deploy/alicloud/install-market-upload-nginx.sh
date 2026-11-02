#!/bin/sh
# 仅替换新机精确站点；先核对现状及候选，不修改其他站点或sudo授权。
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077
test "$(id -u)" = 0
market_stage=/root/olume-market-nginx-20261103
market_target=/etc/nginx/sites-available/olume-cloud
market_next=/etc/nginx/sites-available/.olume-market-20261103.new
test ! -e "$market_stage"
test ! -L "$market_stage"
test ! -e "$market_next"
test ! -L "$market_next"
test -f "$market_target"
test ! -L "$market_target"
test "$(stat -c '%U:%G:%a:%h' "$market_target")" = root:root:644:1
test "$(readlink /etc/nginx/sites-enabled/olume-cloud)" = "$market_target"
install -d -o root -g root -m 0700 "$market_stage"
install -o root -g root -m 0600 "$market_target" "$market_stage/original.conf"
install -o root -g root -m 0600 /home/olume-admin/market-nginx-candidate-20261103.conf "$market_stage/candidate.conf"
printf '%s\n' \
  'a1aadab9179dfa4bcbea2ffaa8c2778da16e0bc49eba38f0c3f2d67777b147c3  /root/olume-market-nginx-20261103/original.conf' \
  'e08a7996fdd7b4e06d37b51b7425717877a1b798304677254de70d49bdb540fd  /root/olume-market-nginx-20261103/candidate.conf' | sha256sum -c -
/usr/sbin/nginx -t
install -o root -g root -m 0644 "$market_stage/candidate.conf" "$market_next"
mv -T "$market_next" "$market_target"
if /usr/sbin/nginx -t && /usr/bin/systemctl reload nginx.service; then
  printf '%s\n' 'MARKET_UPLOAD_NGINX_INSTALLED'
else
  install -o root -g root -m 0644 "$market_stage/original.conf" "$market_next"
  mv -T "$market_next" "$market_target"
  /usr/sbin/nginx -t
  /usr/bin/systemctl reload nginx.service
  printf '%s\n' 'MARKET_UPLOAD_NGINX_FAILED_ROLLED_BACK'
  exit 1
fi
