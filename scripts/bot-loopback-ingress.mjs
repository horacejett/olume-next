import { once } from "node:events";
import { connect, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

// 仅供 Linux 回环演练。固定本机 BOT 端口，按连接透传 HTTP 和 WS，不接受外部转发目标。
export async function createLoopbackIngress() {
  let paused = false;
  const active = new Set();
  const server = createServer(client => {
    client.on("error", () => client.destroy());
    if (paused) {
      client.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const upstream = connect(8793, "127.0.0.1");
    upstream.on("error", () => upstream.destroy());
    for (const socket of [client, upstream]) {
      active.add(socket);
      socket.once("close", () => active.delete(socket));
    }
    client.once("close", () => upstream.end());
    upstream.once("close", () => client.end());
    client.pipe(upstream).pipe(client);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: "http://127.0.0.1:" + server.address().port,
    async pause() {
      paused = true;
      for (let i = 0; active.size && i < 50; i++) await sleep(10);
      return active.size === 0;
    },
    resume() { paused = false; },
    close() {
      server.close();
      for (const socket of active) socket.destroy();
    },
  };
}
