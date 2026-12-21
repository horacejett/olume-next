// 只在临时目录内启动本轮进程。TLS 终结在本地，HTTP 和 WebSocket 原样转交随机端口的独立 BOT。
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout, clearTimeout } from 'node:timers';
import { pathToFileURL, URL } from 'node:url';
import { connect } from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { createServer } from 'node:tls';

export async function launchHandoff(cleanups) {
  const root = realpathSync(process.env.OLUME_INBOX_TLS_DIR);
  const stops = [];
  cleanups.push(async () => {
    const errors = [];
    for (const stop of stops.reverse()) {
      try { await stop(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, '未正常结束收件箱联验进程');
  });
  const certificate = path.join(root, 'cert.pem');
  async function launch(file, folder, args = []) {
    const cwd = path.join(root, folder);
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const child = fork(new URL(file, import.meta.url), args, {
      cwd, execArgv: ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href],
      env: {
        PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, TMP: cwd, TEMP: cwd,
        NODE_EXTRA_CA_CERTS: certificate, OLUME_CLOUD_SOURCE: process.env.OLUME_CLOUD_SOURCE,
      },
    });
    const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
    const reply = async message => {
      const controller = new globalThis.AbortController();
      const pending = once(child, 'message', { signal: controller.signal });
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        if (message) child.send(message);
        const result = await Promise.race([pending, exited]);
        if (!Array.isArray(result)) throw Error(folder + ' 提前退出 ' + JSON.stringify(result));
        return result[0];
      } finally {
        clearTimeout(timeout);
        controller.abort();
      }
    };
    async function stop() {
      if (child.connected) child.disconnect();
      const timeout = setTimeout(() => child.kill(), 4000);
      try {
        assert.deepEqual(await exited, { code: 0, signal: null });
      } finally {
        clearTimeout(timeout);
      }
    }
    stops.push(stop);
    return { ...await reply(), pid: child.pid, stop, reply };
  }
  let bot = await launch('bot-worker.mjs', 'worker');
  const connections = new Set();
  const server = createServer({
    key: readFileSync(path.join(root, 'key.pem')), cert: readFileSync(certificate),
  }, client => {
    if (!bot) return client.destroy();
    const upstream = connect(bot.port, '127.0.0.1');
    connections.add(client);
    client.on('error', () => client.destroy());
    upstream.on('error', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.on('close', () => { connections.delete(client); upstream.destroy(); });
    client.pipe(upstream).pipe(client);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'https://127.0.0.1:' + server.address().port;
  const disconnect = () => { for (const socket of connections) socket.destroy(); };
  stops.push(async () => {
    disconnect();
    await new Promise(resolve => server.close(resolve));
  });
  return {
    root, endpoint,
    get pid() { return bot.pid; },
    desktop: identity => launch('desktop-process.mjs', identity.replace(':', '-'), [endpoint, identity]),
    async restart() {
      const old = bot;
      bot = null;
      disconnect();
      await old.stop();
      bot = await launch('bot-worker.mjs', 'worker');
      assert.notEqual(bot.pid, old.pid);
    },
  };
}
