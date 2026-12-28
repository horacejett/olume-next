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
# 切换下载源时也持有相同的平台锁。一次发布只按锁内读取的模式执行。
marker=/etc/olume-desktop-oss/enabled
storage_mode() {
  if [[ -d ${marker%/*} && ! -x ${marker%/*} ]]; then echo '无法读取下载源开关' >&2; return 1; fi
  if [[ -f $marker ]]; then echo oss; else echo local; fi
}
storage=$(storage_mode)
check_storage() {
  [[ $(storage_mode) == "$storage" ]] || { echo '下载源已切换，终止发布' >&2; exit 1; }
}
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
    check_storage
    sudo -n mv -T "$temp" "$dest"
  fi
  temp=''
}
if [[ $key == darwin-* ]]; then ext=dmg; else ext=exe; fi
for rel in desktop/*-"$key"/*; do
  [[ $rel =~ ^desktop/([0-9]+\.[0-9]+\.[0-9]+-$key)/ ]]
  [[ $rel == "desktop/${BASH_REMATCH[1]}/olume-next-${BASH_REMATCH[1]}.$ext" ]]
  digest=$(awk -v file="$rel" '$2 == file {print $1}' SHA256SUMS)
  [[ $digest =~ ^[a-f0-9]{64}$ ]] || { echo '安装包摘要缺失或重复' >&2; exit 1; }
  if [[ $storage == oss ]]; then
    # 同名本地包不能替换。先回读 OSS 校验，再让签发器在发布目录看到新包。
    if [[ -f $public/$rel ]]; then cmp "$rel" "$public/$rel"; fi
    /opt/olume-runtime/node-v22.22.3-linux-x64/bin/node /opt/olume-desktop-oss/current/server.cjs \
      upload "$stage/public/$rel" "$rel" "$digest" </dev/null >/dev/null 2>&1 || {
        echo '安装包 OSS 上传或校验失败' >&2; exit 1;
      }
    check_storage
  fi
  put "$rel" fixed
  if [[ $storage == oss ]]; then
    # 沿正式站点探测签发器，响应头和短期地址不进入日志。
    status=$(curl -q -sI --noproxy '*' --max-time 8 --resolve c.olume.cn:443:127.0.0.1 \
      -o /dev/null -w '%{http_code}' "https://c.olume.cn/desktop-updates/$rel") || status=000
    [[ $status == 302 ]] || { echo '下载入口未就绪，保留原版本' >&2; exit 1; }
  fi
done
for rel in notice/"$key"/[0-9]*.json; do
  [[ $rel =~ ^notice/$key/[0-9]+\.[0-9]+\.[0-9]+\.json$ ]]
  put "$rel" fixed
done
check_storage
commit=1
put "$page" mutable
put "$index" mutable
put "$manifest" mutable
(cd "$public" && sha256sum --check --strict "$stage/public/SHA256SUMS")
check_storage
commit=2
echo "storage=$storage"
echo "backup=$backup"
