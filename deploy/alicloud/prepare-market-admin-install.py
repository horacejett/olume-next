import hashlib,json,pathlib,re,shutil,sys
release=pathlib.Path(sys.argv[1]).resolve()
out=pathlib.Path(sys.argv[2]).resolve()
m=json.loads((release/'release.json').read_text())
assert m['name']=='olume-cloud' and m['nodeMajor']==22 and m['sourceDirty'] is False
assert re.fullmatch('[0-9a-f]{40}',m['sourceCommit'])
name=m['version']+'-'+m['sourceCommit'][:9]
assert re.fullmatch('[0-9.]+-[0-9a-f]{9}',name)
files={'market-admin.py':'deploy/alicloud/olume-market-admin.py','market-admin.sudoers':'deploy/alicloud/olume-market-admin.sudoers.example','market-admin-cli.mjs':'apps/account-service/src/market-review-cli.mjs'}
out.mkdir(mode=0o700)
for target,source in files.items():
    data=(release/source).read_bytes()
    assert hashlib.sha256(data).hexdigest()==m['files'][source]
    (out/target).write_bytes(data)
approval={'schemaVersion':1,'release':name,'sourceCommit':m['sourceCommit'],'manifestSha256':hashlib.sha256((release/'release.json').read_bytes()).hexdigest()}
(out/'market-admin-release.json').write_text(json.dumps(approval)+'\n')
checks='\n'.join(hashlib.sha256((out/n).read_bytes()).hexdigest()+'  /root/olume-market-admin-20261103/'+n for n in [*files,'market-admin-release.json'])
script='''#!/bin/sh
# 固定发布、固定散列、固定九项委派；应用与CLI仍以olume运行。
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077
test "$(id -u)" = 0
test "$(readlink -f /opt/olume-cloud/current)" = /opt/olume-cloud/releases/RELEASE_NAME
stage=/root/olume-market-admin-20261103
test ! -e "$stage"
test ! -L "$stage"
for target in /usr/local/libexec/olume-market-admin /usr/local/libexec/olume-market-admin-cli.mjs /etc/olume-cloud/market-admin-release.json /etc/sudoers.d/olume-market-admin; do
  test ! -e "$target"
  test ! -L "$target"
done
install -d -o root -g root -m 0700 "$stage"
for file in market-admin.py market-admin.sudoers market-admin-cli.mjs market-admin-release.json; do
  install -o root -g root -m 0600 "/home/olume-admin/market-admin-20261103/$file" "$stage/$file"
done
sha256sum -c - <<'HASHES'
CHECKSUMS
HASHES
/usr/sbin/visudo -c -f "$stage/market-admin.sudoers"
installed=false
cleanup() {
  if test "$installed" = false; then
    rm -f /etc/sudoers.d/olume-market-admin /etc/olume-cloud/market-admin-release.json /usr/local/libexec/olume-market-admin /usr/local/libexec/olume-market-admin-cli.mjs
  fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
install -o root -g root -m 0755 "$stage/market-admin.py" /usr/local/libexec/olume-market-admin
install -o root -g root -m 0644 "$stage/market-admin-cli.mjs" /usr/local/libexec/olume-market-admin-cli.mjs
install -o root -g olume -m 0640 "$stage/market-admin-release.json" /etc/olume-cloud/market-admin-release.json
install -o root -g root -m 0440 "$stage/market-admin.sudoers" /etc/sudoers.d/olume-market-admin
/usr/sbin/visudo -c
installed=true
trap - EXIT HUP INT TERM
printf '%s\\n' 'MARKET_ADMIN_INSTALLED'
'''.replace('RELEASE_NAME',name).replace('CHECKSUMS',checks)
(out/'install-market-admin-20261103.sh').write_text(script)
print(json.dumps({'release':name,'installerSha256':hashlib.sha256(script.encode()).hexdigest(),'files':len(files)+2}))
