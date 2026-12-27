#!/bin/bash
# macOS 本机复验。在独立云源码根执行，桌面仓只提供 Git 对象和已安装的依赖。
set -euo pipefail
export GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0
unset NODE_USE_ENV_PROXY
desktop=$(cd "$1" && pwd -P)
cloud=$(pwd -P)
legacy=e9feb7e392d302244e48da6df0acd622ff89a8ce
runner=docs/upstream-parity/2026-12-26-v206/handoff-lease-loopback.mjs
cloud_tree=$(git rev-parse --verify "${2:-HEAD}^{tree}")
echo "云端源码树 $cloud_tree"
mkdir -p "$cloud/.codex-audit"
work=$(mktemp -d "$cloud/.codex-audit/desktop-lease.XXXXXX")
trap 'rm -rf "$work"' EXIT
for rev in 92758c795e0db252f4b9ddbae94e6af3581a365d 378ab54673f573e26bcc5df30349efd6f45787bc; do
  echo "$rev"
  for file in LICENSE NOTICE; do
    test "$(git -C "$desktop" rev-parse "$rev:$file")" = "$(git -C "$desktop" hash-object "$desktop/$file")"
  done
  test "$(git -C "$desktop" rev-parse "$rev:pnpm-lock.yaml")" = "$(git -C "$desktop" hash-object "$desktop/node_modules/.pnpm/lock.yaml")"
  root="$work/$rev"
  mkdir -p "$root"
  git -C "$desktop" archive --output="$root/export.tar" "$rev" "$runner" packages apps/desktop/{src,package.json,vitest.config.ts} scripts/shared config package.json
  tar -xf "$root/export.tar" -C "$root"
  # 原脚本把测试夹具与服务绑定在同一旧提交。保留原夹具，服务从本次待测源码树导出。
  node --input-type=module - "$root/$runner" "$cloud_tree" <<'NODE'
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
const [, , file, tree] = process.argv;
const source = readFileSync(file, 'utf8');
const archive = "revision,\n    fixture, 'services'";
const fixture = "readFileSync(join(cwd, fixture), 'utf8')";
assert(source.includes(archive) && source.includes(fixture));
writeFileSync(file, source
  .replace(archive, JSON.stringify(tree) + ", 'services'")
  .replace(fixture, "execFileSync('git', ['-C', resolve(cloud), 'show', revision + ':' + fixture], { env, encoding: 'utf8' })"));
NODE
  # 复用原收件器测试，旧发送端和回执持有者使用另一份源码。
  mkdir -p "$root/apps/legacy"
  git -C "$desktop" archive --output="$root/legacy.tar" "$legacy" apps/desktop/src
  tar -xf "$root/legacy.tar" -C "$root/apps/legacy" --strip-components 2
  cat docs/upstream-parity/cloud-v206/legacy-sender.ts >> "$root/apps/desktop/src/main/maker-ipc/__tests__/sessionHandoffIpc.test.ts"
  ln -s "$desktop/node_modules" "$root/node_modules"
  for part in apps/desktop "$root"/packages/*; do
    rel=${part#"$root"/}
    if test -d "$desktop/$rel/node_modules/@cindy"; then
      mkdir -p "$root/$rel/node_modules"
      cp -R "$desktop/$rel/node_modules/@cindy" "$root/$rel/node_modules/"
    fi
  done
  ln -s "$root/apps/desktop/node_modules" "$root/apps/legacy/node_modules"
  (
    cd "$root/apps/desktop"
    export HOME="$root" TMPDIR="$root" XDT_ISOLATED=1 ELECTRON_SKIP_BINARY_DOWNLOAD=1 ELECTRON_OVERRIDE_DIST_PATH="$root/no-electron"
    # Vite 只读取本次源码导出及其引用的已安装依赖，避免把仓外依赖误判为缺失。
    cat > integrated.config.mts <<'VITE'
import config from "./vitest.config.ts";
import {realpathSync} from "node:fs";
import {resolve} from "node:path";
export default {
  ...config,
  server: {fs: {allow: [resolve("../.."), realpathSync("../../node_modules")]}},
};
VITE
    node "$root/node_modules/vitest/vitest.mjs" run --config integrated.config.mts --no-cache --maxWorkers=1 --minWorkers=1 \
      src/main/maker-ipc/__tests__/{remoteTaskActionLease,taskActionLease,taskActionAuthorization,sessionHandoffIpc}.test.ts \
      src/main/mcp-integrations/__tests__/sessionHandoffRemote.test.ts
    node "$root/$runner" "$cloud"
  )
done
