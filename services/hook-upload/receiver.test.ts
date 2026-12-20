import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { buffer } from "node:stream/consumers";
import { afterEach, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { createHookUploadPool, MAX_UPLOAD_FRAME, welcome } from "./receiver.ts";
import { createAttachmentUpload } from "./upstream/attachmentUpload.ts";
import {
  ATTACHMENT_LIMITS,
  ATTACHMENT_UPLOAD_FEATURE,
  TELEGRAM_UPLOAD_CHUNK,
  TELEGRAM_UPLOAD_FEATURE,
  parseHookMessage,
  serializeHookMessage,
} from "./upstream/index.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function fixture(provider: keyof typeof ATTACHMENT_LIMITS) {
  let now = Date.now();
  const attach = createHookUploadPool(ATTACHMENT_LIMITS[provider], () => now);
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPayload: MAX_UPLOAD_FRAME });
  cleanup.push(async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || !address) throw Error("端口不可用");
  return async function connect(pauseDelivery = false) {
    const revoked = new AbortController();
    let signalStart: () => void;
    const started = new Promise<void>((resolve) => {
      signalStart = resolve;
    });
    let active = true;
    const files = new Map<string, Buffer>();
    const incoming = once(server, "connection");
    const client = new WebSocket("ws://127.0.0.1:" + address.port);
    const [socket] = (await incoming) as [WebSocket];
    const receiver = attach(socket, {
      provider,
      current: () => active,
      revoked: revoked.signal,
      async deliver(id, body, size, signal) {
        signalStart();
        if (pauseDelivery) await once(signal, "abort");
        signal.throwIfAborted();
        const bytes = await buffer(body);
        expect(bytes.length).toBe(size);
        files.set(id, bytes);
      },
    })!;
    async function read() {
      const [data] = (await once(client, "message")) as [Buffer];
      const parsed = parseHookMessage(data.toString());
      if (!parsed.ok) throw Error(parsed.error);
      return parsed.message;
    }
    const hello = read();
    socket.send(
      serializeHookMessage(welcome(["v1", TELEGRAM_UPLOAD_FEATURE, ATTACHMENT_UPLOAD_FEATURE], receiver)),
    );
    expect(await hello).toMatchObject({
      type: "welcome",
      payload: {
        features: ["v1", provider === "telegram" ? TELEGRAM_UPLOAD_FEATURE : ATTACHMENT_UPLOAD_FEATURE],
      },
    });
    async function send(frame: Buffer) {
      const result = read();
      client.send(frame);
      const reply = await result;
      if (reply.type !== "tool.response") throw Error("回执类型不符");
      expect(reply.payload.replyTo).toBe(frame.toString("latin1", 4, 40));
      return reply.payload.ok;
    }
    return {
      receiver,
      client,
      send,
      files,
      revoked,
      started,
      expire: () => (now += 600_001),
      revoke: () => (active = false),
    };
  };
}

it.each(["telegram", "feishu", "slack", "discord"] as const)(
  "上游 %s 上传遇到丢回执只追加一次，引用仅可在当前连接交付",
  async (provider) => {
    const connect = await fixture(provider);
    const a = await connect();
    const b = await connect();
    const bytes = Buffer.alloc(TELEGRAM_UPLOAD_CHUNK + 23, 42);
    const ids = new Set<string>();
    const upload = createAttachmentUpload(async (id, frame) => {
      ids.add(id);
      if (!(await a.send(frame))) return "failed";
      return ids.size === 2 ? "retry" : "ok";
    }, provider);
    const id = await upload(bytes);
    expect(ids.size).toBe(3);
    const reference = provider === "telegram" ? { telegramUploadId: id } : { attachmentUploadId: id };
    await expect(b.receiver.deliver(reference)).rejects.toThrow("UPLOAD_UNAVAILABLE");
    await expect(a.receiver.deliver({ telegramUploadId: id, attachmentUploadId: id })).rejects.toThrow();
    await a.receiver.deliver(reference);
    expect(a.files.get(id)?.equals(bytes)).toBe(true);
    await expect(a.receiver.deliver(reference)).rejects.toThrow();
  },
);

function chunk(size: number, offset = 0, id = randomUUID()) {
  const frame = Buffer.alloc(84 + Math.min(size - offset, TELEGRAM_UPLOAD_CHUNK), 1);
  frame.write("CTG1");
  frame.write(randomUUID(), 4);
  frame.write(id, 40);
  frame.writeUInt32BE(size, 76);
  frame.writeUInt32BE(offset, 80);
  return frame;
}

it("拒绝错通道、超限、越序、截断和篡改重传，过期与断线释放共享预算", async () => {
  const connect = await fixture("telegram");
  const a = await connect();
  const b = await connect();
  const id = randomUUID();
  const size = ATTACHMENT_LIMITS.telegram;
  const wrong = chunk(1);
  wrong.write("CIM1");
  expect(await a.send(wrong)).toBe(false);
  expect(await a.send(chunk(size + 1))).toBe(false);
  expect(await a.send(chunk(size, TELEGRAM_UPLOAD_CHUNK, id))).toBe(false);
  expect(await a.send(chunk(size).subarray(0, 90))).toBe(false);
  expect(await a.send(chunk(size, 0, id))).toBe(true);
  expect(await a.send(chunk(size, 0, id).fill(9, 84))).toBe(false);
  expect(await b.send(chunk(1))).toBe(false);
  await expect(a.receiver.deliver({ telegramUploadId: id })).rejects.toThrow();
  a.expire();
  expect(await a.send(chunk(size, TELEGRAM_UPLOAD_CHUNK, id))).toBe(false);
  expect(await b.send(chunk(size))).toBe(true);
  b.client.close();
  await once(b.client, "close");
  expect(await a.send(chunk(2, 0, id))).toBe(true);
  a.revoke();
  await expect(a.receiver.deliver({ telegramUploadId: id })).rejects.toThrow();
  expect(a.files.size).toBe(0);
});

it("无完整宿主时移除两种上传声明，无有效回执标识的帧关闭连接", async () => {
  expect(welcome([TELEGRAM_UPLOAD_FEATURE, "legacy", ATTACHMENT_UPLOAD_FEATURE]).payload.features).toEqual([
    "legacy",
  ]);
  const a = await (await fixture("telegram"))();
  const closed = once(a.client, "close");
  a.client.send(Buffer.from("CTG1"));
  expect((await closed)[0]).toBe(1008);
});

it("交付中的授权撤销会取消读取并释放共享预算，重连后旧引用失效", async () => {
  const connect = await fixture("telegram");
  const a = await connect(true);
  const id = randomUUID();
  expect(await a.send(chunk(1, 0, id))).toBe(true);
  const pending = a.receiver.deliver({ telegramUploadId: id });
  await a.started;
  a.revoked.abort();
  await expect(pending).rejects.toThrow();
  expect(a.files.size).toBe(0);
  expect(welcome([], a.receiver).payload.features).toEqual([]);
  const b = await connect();
  await expect(b.receiver.deliver({ telegramUploadId: id })).rejects.toThrow();
  expect(await b.send(chunk(ATTACHMENT_LIMITS.telegram))).toBe(true);
});
