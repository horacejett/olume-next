#!/bin/sh
# 固定源与目标，无证书内容回显；只重启专用 TURN 服务。
set -eu
target=/etc/olume-turnserver/tls
/usr/bin/install -o root -g olume-turn -m 640 /etc/letsencrypt/live/c.olume.cn/fullchain.pem "$target/fullchain.pem.next"
/usr/bin/install -o root -g olume-turn -m 640 /etc/letsencrypt/live/c.olume.cn/privkey.pem "$target/privkey.pem.next"
/usr/bin/mv -f "$target/fullchain.pem.next" "$target/fullchain.pem"
/usr/bin/mv -f "$target/privkey.pem.next" "$target/privkey.pem"
/usr/bin/systemctl try-restart olume-turnserver.service
