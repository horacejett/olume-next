#!/usr/bin/env bash
# 独立、离线打包。沿用 OLUME 更新服务 5935dc4 已固定的纯 JS 依赖与许可。
set -euo pipefail
[[ $# == 1 && "$1" = /* && ! -e "$1" && ! -L "$1" ]] || {
  echo '请指定尚不存在的绝对归档路径' >&2
  exit 1
}
here=$(cd "$(dirname "$0")" && pwd)
source_dir="${OLUME_UPDATE_SOURCE:-$here/../../../olume-update-service}"
source_dir=$(cd "$source_dir" && pwd)
cd "$source_dir"
printf '%s\n' '6946b297bf40faa2266079bf4541e3646a3be91b95748954ffb573a04597e602  package.json' \
  '91d088845a11845b018f432230dea23158675f3d078f86738a18db824398d878  bun.lock' | shasum -a 256 -c -
work=$(mktemp -d)
trap 'node -e "require(\"node:fs\").rmSync(process.argv[1], { recursive: true })" "$work"' EXIT
cp "$here"/{server,oss-download,ecs-ram-role}.cjs "$here/server.test.cjs" "$work/"
node - "$work" <<'JS'
const fs = require('node:fs')
const lock = JSON.parse(fs.readFileSync('bun.lock', 'utf8').replace(/,\s*([}\]])/g, '$1'))
for (const [name, [pin]] of Object.entries(lock.packages)) {
  const source = 'node_modules/' + name
  const pkg = JSON.parse(fs.readFileSync(source + '/package.json', 'utf8'))
  if (pkg.name !== name || name + '@' + pkg.version !== pin) throw Error('依赖不匹配 ' + name)
  fs.cpSync(source, process.argv[2] + '/' + source, { recursive: true })
}
JS
cd "$work"
[[ -z $(find node_modules \( -type l -o -name '*.node' \) -print -quit) ]]
unset NODE_PATH
node -e 'if (require("./node_modules/ali-oss/package.json").version !== "6.23.0") throw Error("ali-oss")'
node --test server.test.cjs
COPYFILE_DISABLE=1 tar -czf "$1" server.cjs oss-download.cjs ecs-ram-role.cjs node_modules
shasum -a 256 "$1"
