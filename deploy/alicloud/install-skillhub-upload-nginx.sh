#!/bin/sh
# 仅替换新机精确站点；先核对现状及候选，不修改其他站点或sudo授权。
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077
test "$(id -u)" = 0
skillhub_stage=/root/olume-skillhub-nginx-20261103
skillhub_target=/etc/nginx/sites-available/olume-cloud
skillhub_next=/etc/nginx/sites-available/.olume-skillhub-20261103.new
test ! -e "$skillhub_stage"
test ! -L "$skillhub_stage"
test ! -e "$skillhub_next"
test ! -L "$skillhub_next"
test -f "$skillhub_target"
test ! -L "$skillhub_target"
test "$(stat -c '%U:%G:%a:%h' "$skillhub_target")" = root:root:644:1
test "$(readlink /etc/nginx/sites-enabled/olume-cloud)" = "$skillhub_target"
install -d -o root -g root -m 0700 "$skillhub_stage"
install -o root -g root -m 0600 "$skillhub_target" "$skillhub_stage/original.conf"
install -o root -g root -m 0600 /home/olume-admin/skillhub-nginx-candidate-20261103.conf "$skillhub_stage/candidate.conf"
printf '%s\n' \
  'e08a7996fdd7b4e06d37b51b7425717877a1b798304677254de70d49bdb540fd  /root/olume-skillhub-nginx-20261103/original.conf' \
  '0d4deeac93dcf917ebbc7b43254553b20d0f948d85a65ded90503224a27e8849  /root/olume-skillhub-nginx-20261103/candidate.conf' | sha256sum -c -
/usr/sbin/nginx -t
install -o root -g root -m 0644 "$skillhub_stage/candidate.conf" "$skillhub_next"
mv -T "$skillhub_next" "$skillhub_target"
if /usr/sbin/nginx -t && /usr/bin/systemctl reload nginx.service; then
  printf '%s\n' 'SKILLHUB_UPLOAD_NGINX_INSTALLED'
else
  install -o root -g root -m 0644 "$skillhub_stage/original.conf" "$skillhub_next"
  mv -T "$skillhub_next" "$skillhub_target"
  /usr/sbin/nginx -t
  /usr/bin/systemctl reload nginx.service
  printf '%s\n' 'SKILLHUB_UPLOAD_NGINX_FAILED_ROLLED_BACK'
  exit 1
fi
