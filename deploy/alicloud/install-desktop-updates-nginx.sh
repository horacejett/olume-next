#!/bin/sh
# 沿用 install-skillhub-upload-nginx.sh 的固定配置、备份、原子替换与失败回退。
# 专用于深圳 2026-12-27 首装。只在现有 TLS 站点增加一行 include。
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077
test "$(id -u)" = 0
stage=/root/olume-desktop-updates-20261227
target=/etc/nginx/sites-available/olume-cloud
snippet=/etc/nginx/snippets/olume-desktop-updates.conf
next=/etc/nginx/sites-available/.olume-desktop-updates.new
storage=/srv/olume-desktop-updates
for path in "$stage" "$snippet" "$next" "$storage"; do
    test ! -e "$path"
    test ! -L "$path"
done
test -f "$target"
test ! -L "$target"
test "$(stat -c '%U:%G:%a:%h' "$target")" = root:root:644:1
test "$(readlink /etc/nginx/sites-enabled/olume-cloud)" = "$target"
test -f "$1"
test ! -L "$1"
/usr/sbin/nginx -t
install -d -o root -g root -m 0700 "$stage"
install -o root -g root -m 0600 "$target" "$stage/original.conf"
install -o root -g root -m 0600 "$1" "$stage/snippet.conf"
sed '/^    location \/ {$/i\    include /etc/nginx/snippets/olume-desktop-updates.conf;' \
    "$stage/original.conf" > "$stage/candidate.conf"
cd "$stage"
sha256sum -c - <<'SUMS'
340752fc3d6dbf750ff02bba5651d094c15f659a82f9bbc9adfe6f568defab49  original.conf
8b0706532fd087ff22d658892646215063aa0f1ae17bde8aa660c8fff8cca7e8  snippet.conf
ab04070925f41a3b5a2e1beeb6744dd94ba668695883ec5e811827d3e1236b00  candidate.conf
SUMS

# 仅检查本机 TLS 和新路径。只有空站同时满足两个条件才算首装成功。
status() {
    curl -q --noproxy '*' -sS --max-time 3 --resolve c.olume.cn:443:127.0.0.1 \
        -o /dev/null -w '%{http_code}' "https://c.olume.cn/$1"
}

ready() {
    for attempt in 1 2 3 4 5; do
        if test "$(status healthz)" = 200 && test "$(status desktop-updates/)" = 404; then
            return 0
        fi
        sleep 1
    done
    return 1
}

test "$(status healthz)" = 200
test "$(status desktop-updates/)" = 401
install -d -o root -g root -m 0755 "$storage" "$storage/public"
install -o root -g root -m 0644 snippet.conf "$snippet"
install -o root -g root -m 0644 candidate.conf "$next"
cmp original.conf "$target"
mv -T "$next" "$target"
if /usr/sbin/nginx -t && /usr/bin/systemctl reload nginx.service && ready; then
    echo DESKTOP_UPDATES_INSTALLED
else
    cmp candidate.conf "$target"
    install -o root -g root -m 0644 original.conf "$next"
    mv -T "$next" "$target"
    /usr/sbin/nginx -t
    /usr/bin/systemctl reload nginx.service
    echo DESKTOP_UPDATES_FAILED_ROLLED_BACK
    exit 1
fi
