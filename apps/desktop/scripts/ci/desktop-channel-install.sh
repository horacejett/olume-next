#!/usr/bin/env bash
# 通过专用运维用户 SSH 执行，只有安装静态文件时使用 sudo。
set -euo pipefail
stage=$1 key=$2 previous=$3
base=/srv/olume-desktop-updates
public=$base/public
[[ $stage =~ ^/home/olume-admin/desktop-release\.[[:alnum:]]{10}$ ]]
[[ $key =~ ^(darwin|win32)-(arm64|x64)$ ]]
[[ $previous == none || $previous =~ ^[a-f0-9]{64}$ ]]
cd "$stage/public"
# 每平台只有一个提交者。传输及公证检查均在此之前完成。
exec 9>"$HOME/.desktop-publish-$key.lock"
flock -n 9
manifest=manifest-$key.json
index=notice/$key/index.json
page=$key.html
old=none
if [[ -f "$public/$manifest" ]]; then old=$(sha256sum "$public/$manifest"|cut -d' ' -f1); fi
[[ $previous == "$old" ]] || { echo '通道已变更，需重新核对' >&2; exit 1; }
sha256sum --check --strict SHA256SUMS
backup=$base/backups/$key/${stage##*.}
sudo -n install -d -m 0700 "$backup"
for r in "$page" "$index" "$manifest"; do
  if [[ -f "$public/$r" ]]; then sudo -n cp "$public/$r" "$backup/${r##*/}"; fi
done
commit=0
temp=''
cleanup() {
  if [[ -n $temp ]]; then sudo -n rm -f -- "$temp"; fi
  if [[ $commit == 1 ]]; then
    for r in "$manifest" "$index" "$page"; do
      if sudo -n test -f "$backup/${r##*/}"; then
        sudo -n cp "$backup/${r##*/}" "$public/$r.rollback"
        sudo -n mv -T "$public/$r.rollback" "$public/$r"
      else
        sudo -n rm -f -- "$public/$r"
      fi
    done
  fi
}
trap cleanup EXIT
put() {
  local rel=$1 dir dest
  dest=$public/$rel
  dir=$(dirname "$dest")
  if [[ ! -d $dir ]]; then sudo -n install -d -m 0755 "$dir"; fi
  temp=$(sudo -n mktemp "$dir/.new.XXXXXXXX")
  sudo -n install -m 0644 -- "$rel" "$temp"
  cmp "$rel" "$temp"
  if [[ $2 == fixed ]]; then
    if [[ -f $dest ]]; then cmp "$rel" "$dest"; else sudo -n ln -T "$temp" "$dest"; fi
    sudo -n unlink "$temp"
  else
    sudo -n mv -T "$temp" "$dest"
  fi
  temp=''
}
for rel in desktop/*-"$key"/*; do
  [[ $rel =~ ^desktop/([0-9]+\.[0-9]+\.[0-9]+-$key)/olume-next-[0-9]+\.[0-9]+\.[0-9]+-$key\.(dmg|exe)$ ]]
  put "$rel" fixed
done
for rel in notice/"$key"/[0-9]*.json; do
  [[ $rel =~ ^notice/$key/[0-9]+\.[0-9]+\.[0-9]+\.json$ ]]
  put "$rel" fixed
done
commit=1
put "$page" mutable
put "$index" mutable
put "$manifest" mutable
(cd "$public" && sha256sum --check --strict "$stage/public/SHA256SUMS")
commit=2
echo "backup=$backup"
