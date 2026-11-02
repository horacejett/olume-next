#!/bin/sh
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077
test "$(id -u)" = 0
account_stage=/root/olume-account-key-admin-014-20261102
test ! -e "$account_stage" && test ! -L "$account_stage"
for target in /usr/local/libexec/olume-account-admin /etc/sudoers.d/olume-account-admin /etc/sudoers.d/.olume-account-admin.new; do
  test ! -e "$target" && test ! -L "$target"
done
test "$(readlink -f /opt/olume-cloud/current)" = /opt/olume-cloud/releases/0.1.14-08ec661e4
printf '%s\n' '77235595941d64c2e13288e2330b2e492ea8b483a33bd2e3b427aa50b4470451  /opt/olume-cloud/releases/0.1.14-08ec661e4/release.json' | sha256sum -c -
/usr/sbin/visudo -c
install -d -o root -g root -m 0700 "$account_stage"
install -o root -g root -m 0600 /home/olume-admin/account-key-admin-candidate-20261102/wrapper.py "$account_stage/wrapper.py"
install -o root -g root -m 0600 /home/olume-admin/account-key-admin-candidate-20261102/sudoers "$account_stage/sudoers"
printf '%s\n' \
  '31cb7e62ced870031c168fb55990b892ec3a66553d1a96562d678d1a7f374207  /root/olume-account-key-admin-014-20261102/wrapper.py' \
  '55182c35d22805687ba4c66f1f2f8c628acb329c9fdbeb2082c6dd2266f80d21  /root/olume-account-key-admin-014-20261102/sudoers' | sha256sum -c -
/usr/bin/python3 -I -c 'import ast,pathlib; ast.parse(pathlib.Path("/root/olume-account-key-admin-014-20261102/wrapper.py").read_text())'
/usr/sbin/visudo -c -f "$account_stage/sudoers"
install -o root -g root -m 0755 "$account_stage/wrapper.py" /usr/local/libexec/olume-account-admin
install -o root -g root -m 0440 "$account_stage/sudoers" /etc/sudoers.d/.olume-account-admin.new
mv -T /etc/sudoers.d/.olume-account-admin.new /etc/sudoers.d/olume-account-admin
if ! /usr/sbin/visudo -c; then
  rm /etc/sudoers.d/olume-account-admin /usr/local/libexec/olume-account-admin
  /usr/sbin/visudo -c
  exit 1
fi
printf '%s\n' 'ACCOUNT_KEY_WRAPPER_INSTALLED_NO_DATA_OPERATION_RUN'
