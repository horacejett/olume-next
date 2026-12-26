#!/bin/bash
# 在桌面仓执行 bash docs/upstream-parity/2026-12-26-v206/heartbeat-loopback.sh /path/to/OLume-cloud
# 复用 v206 桌面监听器与两版 OLUME 云端 testHarness。耗时约 50 秒，无需账号或公网。
set -euo pipefail
umask 077
desktop=$(cd "$(dirname "$0")/../../.." && pwd -P)
cloud=$(cd "${1:?请提供本机云端仓库目录}" && pwd -P)
watcher=apps/desktop/src/main/maker-ipc/chatSocketLiveness.ts
test "$(git -C "$desktop" hash-object "$watcher")" = 6dc9eb3ee277b8c20765fbc1691a2554ab4f6a45
test -f "$cloud/node_modules/vitest/vitest.mjs"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/olume-heartbeat.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
run_case() (
  local work="$scratch/$2"
  mkdir -p "$work"/{home,tmp,cloud}
  cd "$cloud"
  git archive "$1" | tar -x -C "$work/cloud"
  for dir in node_modules apps/*/node_modules packages/*/node_modules; do
    if test -d "$dir" && test -d "$work/cloud/$(dirname "$dir")"; then
      ln -s "$cloud/$dir" "$work/cloud/$dir"
    fi
  done
  cd "$work/cloud"
  cp "$desktop/$watcher" services/companion-cloud/
  cat >services/companion-cloud/heartbeat-loopback.test.ts <<'TS'
import { expect, test } from 'vitest';
import { WebSocket } from 'ws';
import { once } from 'node:events';
import { harness } from './testHarness.ts';
import { watchChatSocketLiveness, CHAT_SOCKET_DEFAULT_HEARTBEAT_SECONDS } from './chatSocketLiveness.ts';

test('compare the upstream observer with and without legacy probes', async () => {
  const h = await harness();
  const cleanup: Array<() => void> = [];
  const modern = process.env.NEW_SERVICE === '1';
  try {
    const clients = await Promise.all(['one:a', 'one:b'].map(async (token, index) => {
      const socket = new WebSocket(h.url.replace('http://', 'ws://') + '/v1/ws');
      cleanup.push(() => socket.terminate());
      await once(socket, 'open');
      const state = { dead: '', ping: 0, pong: 0, probes: 0, elapsed: 0 };
      const start = Date.now();
      const listener = watchChatSocketLiveness(socket, {
        onDead(reason) { state.dead = reason; state.elapsed = Date.now() - start; },
      });
      cleanup.push(listener.dispose);
      socket.on('ping', () => state.ping++);
      socket.on('pong', () => state.pong++);
      const first = once(socket, 'message');
      socket.send(JSON.stringify({ type: 'auth', token }));
      const ready = JSON.parse(String((await first)[0]));
      expect(ready.type).toBe('ready');
      expect(ready.heartbeatSeconds).toBe(modern ? 20 : undefined);
      listener.ready(ready.heartbeatSeconds);
      // 首条连接直接运行原版，第二条模拟 chatServer.ts 在未声明心跳时使用的探测。
      if (index === 1 && ready.heartbeatSeconds == null) {
        const timer = setInterval(() => {
          if (socket.readyState !== WebSocket.OPEN) return;
          state.probes++;
          listener.probe();
        }, CHAT_SOCKET_DEFAULT_HEARTBEAT_SECONDS * 1000);
        cleanup.push(() => clearInterval(timer));
      }
      return { socket, state };
    }));
    await new Promise(resolve => setTimeout(resolve, 48_500));
    console.log(modern ? 'modern' : 'legacy', clients.map(c => c.state));
    for (const [index, { state, socket }] of clients.entries()) {
      const lost = !modern && index === 0;
      expect(state.dead).toBe(lost ? 'silent' : '');
      expect(socket.readyState).toBe(lost ? WebSocket.CLOSED : WebSocket.OPEN);
      if (lost) expect(state.elapsed).toBeGreaterThanOrEqual(44_500);
      if (modern) {
        expect(state.ping).toBeGreaterThanOrEqual(2);
        expect(state.probes).toBe(0);
      } else if (!lost) {
        expect(state.pong).toBeGreaterThanOrEqual(2);
      }
    }
  } finally {
    cleanup.reverse().forEach(close => close());
    await h.close();
  }
}, 65_000);
TS
  env -i PATH="$PATH" HOME="$work/home" TMPDIR="$work/tmp" NEW_SERVICE="$2" XDT_ISOLATED=1 \
    node node_modules/vitest/vitest.mjs run --no-cache services/companion-cloud/heartbeat-loopback.test.ts
)
run_case 66dd629d0d5595d43170efc6369b413349464b55 0 &
old=$!
run_case dc2e4889ea757480ddfd86c758df7b482393b124 1 &
new=$!
rc=0
wait "$old" || rc=1
wait "$new" || rc=1
exit "$rc"
