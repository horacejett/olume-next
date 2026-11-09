#!/bin/sh
# 云31与云26使用同一份市场审核 CLI。只更新已批准版本，不修改委派规则。
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077

test "$(id -u)" = 0
test "$(uname -s)" = Linux
test ! -L /run/olume-admin.lock
test "$(stat -c '%U:%G:%a:%h' /run/olume-admin.lock)" = root:root:600:1
exec 9<>/run/olume-admin.lock
flock -n -x 9

current=/opt/olume-cloud/current
release=/opt/olume-cloud/releases/0.1.31-19788acab
approval=/etc/olume-cloud/market-admin-release.json
test -L "$current"
test "$(stat -c '%U:%G' "$current")" = root:root
test "$(readlink -f "$current")" = "$release"
test -f "$approval"
test ! -L "$approval"
test "$(stat -c '%U:%G:%a:%h' "$approval")" = root:olume:640:1
test -f /usr/local/libexec/olume-market-admin-cli.mjs
test ! -L /usr/local/libexec/olume-market-admin-cli.mjs
test "$(stat -c '%U:%G:%a:%h' /usr/local/libexec/olume-market-admin-cli.mjs)" = root:root:644:1

sha256sum -c - <<'EXPECTED'
07e82e3a09e018094aef4293e66ed28a66f357de5f992b60f0344920cce23a41  /etc/olume-cloud/market-admin-release.json
43197e85ea09a60fc3489953b1749ae64121324aae3da964e2ccf0c54c9943c1  /usr/local/libexec/olume-market-admin
c7e073ecf76c269595690a6501858cb61598d06bcc025f8685d03113ec824f3e  /etc/sudoers.d/olume-market-admin
4fa574e905665ad70135de8bb139aba3320065c4caa6f44b046f724daf0bb4f0  /usr/local/libexec/olume-market-admin-cli.mjs
4fa574e905665ad70135de8bb139aba3320065c4caa6f44b046f724daf0bb4f0  /opt/olume-cloud/releases/0.1.31-19788acab/apps/account-service/src/market-review-cli.mjs
fe1a81ba4bd0ce4f51e93b25541da1feb51ac1ad04aeed40e294f8cc85cafae9  /opt/olume-cloud/releases/0.1.31-19788acab/release.json
EXPECTED

candidate=$(mktemp /etc/olume-cloud/.market-admin-release.XXXXXXXX)
trap 'rm -f -- "$candidate"' EXIT
trap 'exit 1' HUP INT TERM
printf '%s\n' '{"schemaVersion":1,"release":"0.1.31-19788acab","sourceCommit":"19788acabc4226fff2ea3ad66f8e09999e1d5b07","manifestSha256":"fe1a81ba4bd0ce4f51e93b25541da1feb51ac1ad04aeed40e294f8cc85cafae9"}' > "$candidate"
chown root:olume "$candidate"
chmod 0640 "$candidate"
mv -T -- "$candidate" "$approval"
printf '%s\n' 'MARKET_ADMIN_CLOUD31_APPROVED'
