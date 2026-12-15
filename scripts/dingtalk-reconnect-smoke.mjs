// 手动运行 node --import tsx scripts/dingtalk-reconnect-smoke.mjs，约 30 秒。
// 仅替换凭据校验和网关寻址。使用原始 SDK、WebSocket 和计时器，禁止接入在用机器人。
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { DWClient, TOPIC_ROBOT } from "dingtalk-stream";
import { WebSocketServer } from "ws";
import { DingTalkIM } from "../packages/lizi-im/src/dingtalk/index.ts";

async function until(condition, reason, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    assert(Date.now() < deadline, reason);
    await sleep(20);
  }
}

let attempts = 0;
const clients = [];
const messages = [];
const acks = [];
const peers = [];
let pings = 0;

const server = new WebSocketServer({
  host: "127.0.0.1",
  port: 0,
  verifyClient(_info, accept) {
    // 让第二次握手跨过旧连接的 8 秒心跳。旧版会在这里因 ping(CONNECTING) 退出。
    if (++attempts === 2) setTimeout(() => accept(true), 8_800);
    else accept(true);
  },
});
await once(server, "listening");
server.on("connection", (socket) => {
  peers.push(socket);
  socket.on("ping", () => pings++);
  socket.on("message", (data) => acks.push(JSON.parse(data.toString())));
});
const endpoint = DWClient.prototype.getEndpoint;
DWClient.prototype.getEndpoint = async function () {
  assert.equal(this.config.clientId, "fixture");
  clients.push(this);
  if (clients.length === 3 || clients.length === 4)
    throw new Error("ENOTFOUND");
  this.dw_url = `ws://127.0.0.1:${server.address().port}`;
  return this;
};

const secrets = new Map([
  ["dingtalk-bot-app-key", "fixture"],
  ["dingtalk-bot-app-secret", "fixture-only"],
  ["dingtalk-bot-owner-user-id", "owner"],
]);
const im = new DingTalkIM(
  {
    secrets: {
      isAvailable: () => true,
      read: (key) => secrets.get(key) ?? null,
    },
    ipc: { broadcast() {} },
  },
  {
    fetcher: async (url) => {
      assert.equal(
        String(url),
        "https://api.dingtalk.com/v1.0/oauth2/accessToken",
      );
      return Response.json({ accessToken: "fixture-token", expireIn: 7200 });
    },
  },
);
im.onMessage((message) => messages.push(message.messageId));

function send(socket, id, receipt) {
  socket.send(
    JSON.stringify({
      type: "CALLBACK",
      headers: { topic: TOPIC_ROBOT, messageId: receipt },
      data: JSON.stringify({
        conversationId: "direct",
        conversationType: "1",
        robotCode: "fixture",
        senderStaffId: "owner",
        senderId: "owner",
        senderNick: "fixture",
        msgId: id,
        msgtype: "text",
        text: { content: "loopback" },
      }),
    }),
  );
}

try {
  await im.init();
  assert.equal(im.getStatus().kind, "connected");
  peers[0].close();
  await until(
    () => peers.length === 2 && im.getStatus().kind === "connected",
    "握手未恢复",
    16_000,
  );
  assert.notEqual(clients[0], clients[1]);
  send(peers[1], "first", "a");
  await until(
    () => pings && messages.length && acks.length,
    "缺少心跳、消息或回执",
  );

  peers[1].terminate();
  await until(
    () => peers.length === 3 && im.getStatus().kind === "connected",
    "寻址失败后未恢复",
    16_000,
  );
  send(peers[2], "first", "b");
  send(peers[2], "second", "c");
  await until(() => messages.length >= 2 && acks.length >= 3, "重试后收发异常");
  assert.deepEqual(messages, ["first", "second"]);
  assert.deepEqual(
    acks.map((ack) => ack.headers.messageId),
    ["a", "b", "c"],
  );
  assert(
    acks.every(
      (ack) => ack.code === 200 && JSON.parse(ack.data).response.success,
    ),
  );

  await im.dispose();
  await sleep(4_000);
  assert.equal(server.clients.size, 0);
  assert.equal(clients.length, 5);
  assert.equal(attempts, 3);
  console.log(
    "钉钉回环通过，断线恢复后心跳正常，3 次回执、2 条唯一消息，停用后无连接。",
  );
} finally {
  DWClient.prototype.getEndpoint = endpoint;
  await im.dispose();
  for (const peer of server.clients) peer.terminate();
  server.close();
}
