#!/bin/sh
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077
test "$(id -u)" = 0
test ! -L /usr/local/libexec/olume-account-admin
test ! -L /etc/sudoers.d/olume-account-admin
printf '%s\n' \
  '31cb7e62ced870031c168fb55990b892ec3a66553d1a96562d678d1a7f374207  /usr/local/libexec/olume-account-admin' \
  '55182c35d22805687ba4c66f1f2f8c628acb329c9fdbeb2082c6dd2266f80d21  /etc/sudoers.d/olume-account-admin' | sha256sum -c -
rm /etc/sudoers.d/olume-account-admin
/usr/sbin/visudo -c
rm /usr/local/libexec/olume-account-admin
printf '%s\n' 'ACCOUNT_KEY_WRAPPER_DELEGATION_REMOVED'
