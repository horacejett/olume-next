#!/bin/sh
# 仅切换 2026-12-27 深圳首装片段的一行限速。使用首装时已归档的原件，绝不改站点主文件。
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077
test "$(id -u)" = 0
stage=/root/olume-desktop-updates-20261227
site=/etc/nginx/sites-available/olume-cloud
snippet=/etc/nginx/snippets/olume-desktop-updates.conf
original=8b0706532fd087ff22d658892646215063aa0f1ae17bde8aa660c8fff8cca7e8
limited=a787ca6a646eac88ce5082f292bb7f35cd120acf3ca9f265db614cf839b7817a
site_hash=ab04070925f41a3b5a2e1beeb6744dd94ba668695883ec5e811827d3e1236b00

test "$#" = 1
case "$1" in
    apply) before=$original; after=$limited ;;
    rollback) before=$limited; after=$original ;;
    *) exit 2 ;;
esac

check_file() {
    test -f "$1"
    test ! -L "$1"
    test "$(stat -c '%U:%G:%a:%h' "$1")" = "root:root:$2:1"
    printf '%s  %s\n' "$3" "$1" | sha256sum -c -
}

replace_snippet() {
    if test "$2" = "$limited"; then
        sed '/^        add_header Content-Disposition attachment;$/i\        limit_rate 4m;' \
            "$stage/snippet.conf" > "$next"
        chmod 0644 "$next"
    else
        install -o root -g root -m 0644 "$stage/snippet.conf" "$next"
    fi
    check_file "$next" 644 "$2"
    check_file "$site" 644 "$site_hash"
    check_file "$snippet" 644 "$1"
    mv -T "$next" "$snippet"
}

healthy() {
    for endpoint in healthz desktop-updates/manifest-darwin-arm64.json; do
        status=$(curl -q --noproxy '*' -sS --max-time 4 --resolve c.olume.cn:443:127.0.0.1 \
            -o /dev/null -w '%{http_code}' "https://c.olume.cn/$endpoint") || return 1
        test "$status" = 200 || return 1
    done
}

exec 9< "$stage"
flock -n 9
test "$(readlink /etc/nginx/sites-enabled/olume-cloud)" = "$site"
check_file "$stage/snippet.conf" 600 "$original"
nginx -t
healthy
next=$(mktemp "$snippet.XXXXXXXX")
trap 'rm -f "$next"' EXIT
replace_snippet "$before" "$after"
if nginx -t && systemctl reload nginx.service && healthy; then
    echo "DESKTOP_DOWNLOAD_RATE_OK $1"
else
    replace_snippet "$after" "$before"
    nginx -t
    systemctl reload nginx.service
    echo DESKTOP_DOWNLOAD_RATE_FAILED_RESTORED
    exit 1
fi
