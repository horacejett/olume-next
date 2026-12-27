import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { transform } from "esbuild";
import { afterEach, expect, test, vi } from "vitest";
import { WebSocket } from "ws";
import { guestFixture } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { migrateBotStorage } from "./storage-migration.ts";
import { cleanups, harness, setup } from "./testHarness.ts";
import { connect as connectActor, observe } from "./workNotificationTestHarness.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function connect(url: string, autoPong = true) {
  const ws = new WebSocket(url.replace("http:", "ws:") + "/v1/ws", { autoPong });
  cleanups.push(async () => ws.terminate());
  await once(ws, "open");
  return ws;
}

async function authenticate(ws: WebSocket, token: string) {
  const frame = once(ws, "message");
  ws.send(JSON.stringify({ type: "auth", token }));
  const ready = JSON.parse(String((await frame)[0])) as { actorId: string };
  expect(ready).toEqual({ type: "ready", actorId: expect.any(String), heartbeatSeconds: 20 });
  return ready.actorId;
}

function simulatedClock() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  // 等服务端确实收到 pong 后再推进时钟，避免把尚在回环传输的帧当成丢包。
  const original = WebSocket.prototype.ping;
  const pongs: Promise<unknown>[] = [];
  vi.spyOn(WebSocket.prototype, "ping").mockImplementation(function (this: WebSocket, ...args) {
    pongs.push(once(this, "pong"));
    original.apply(this, args);
  });
  return pongs;
}

test("同账户两台设备空闲超过两次心跳，旧端可主动探测。撤权只回收对应连接", async () => {
  const h = await harness();
  const pongs = simulatedClock();
  const [legacy, current] = await Promise.all([connect(h.url), connect(h.url)]);
  expect(await authenticate(legacy, "one:a")).toEqual(await authenticate(current, "one:b"));
  const data = vi.fn();
  current.on("message", data);
  const ping = vi.fn();
  current.on("ping", ping);
  const legacyPong = once(legacy, "pong");
  legacy.ping();
  await legacyPong;
  pongs.length = 0;
  await vi.advanceTimersByTimeAsync(19_999);
  expect(pongs).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all(pongs);
  expect(ping).toHaveBeenCalledTimes(1);
  expect(pongs).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(20_000);
  await Promise.all(pongs);
  expect(pongs).toHaveLength(4);
  h.revoked.add("one:a");
  const revoked = once(legacy, "close");
  await vi.advanceTimersByTimeAsync(1_000);
  await revoked;
  await vi.advanceTimersByTimeAsync(19_000);
  await Promise.all(pongs);
  expect(pongs).toHaveLength(5);
  expect(ping).toHaveBeenCalledTimes(3);
  expect(data).not.toHaveBeenCalled();
  const closed = once(current, "close");
  await h.close();
  expect((await closed)[0]).toBe(1012);
  expect(vi.getTimerCount()).toBe(0);
});

test("未回 pong 的连接在 8 秒后释放名额，重连后主动关闭不遗留计时器", async () => {
  const h = await harness(undefined, { realtimeLimits: { ownerConnections: 1 } });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const ws = await connect(h.url, false);
  const actor = await authenticate(ws, "one:a");
  const ping = once(ws, "ping");
  const closed = once(ws, "close");
  await vi.advanceTimersByTimeAsync(20_000);
  await ping;
  await vi.advanceTimersByTimeAsync(7_999);
  expect(ws.readyState).toBe(WebSocket.OPEN);
  await vi.advanceTimersByTimeAsync(1);
  expect((await closed)[0]).toBe(1006);
  const next = await connect(h.url, false);
  expect(await authenticate(next, "one:b")).toBe(actor);
  const nextPing = once(next, "ping");
  await vi.advanceTimersByTimeAsync(20_000);
  await nextPing;
  const done = once(next, "close");
  next.close();
  await done;
  await h.close();
  expect(vi.getTimerCount()).toBe(0);
});

test("未发送 auth 或认证失败时不给出 ready，也不启动心跳", async () => {
  const h = await harness(undefined, { realtimeLimits: { authTimeoutMs: 30_000 } });
  const pongs = simulatedClock();
  const [idle, invalid] = await Promise.all([connect(h.url), connect(h.url)]);
  const frames: string[] = [];
  for (const ws of [idle, invalid]) ws.on("message", raw => frames.push(JSON.parse(String(raw)).type));
  const rejected = once(invalid, "close");
  invalid.send(JSON.stringify({ type: "auth", token: "global:a" }));
  await rejected;
  const expired = once(idle, "close");
  await vi.advanceTimersByTimeAsync(30_000);
  await expired;
  await h.close();
  expect(frames).not.toContain("ready");
  expect(pongs).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

// 同 workPolling-interop，载入固定版本的真实客户端。XD Inc. / Apache-2.0，v0.1.206。
const source = process.env.OLUME_V206_SOURCE;
interface DesktopLiveness {
  watchChatSocketLiveness(ws: WebSocket, options: { onDead(reason: string): void }): {
    ready(seconds: unknown): void;
    dispose(): void;
  };
}

test.skipIf(!source)("v206 桌面原版监听器跨过五个真实 ping 后保持连接，收不到心跳后恰在 45 秒判定静默", async () => {
  const raw = await readFile(path.join(source!, "apps/desktop/src/main/maker-ipc/chatSocketLiveness.ts"));
  expect(createHash("sha1").update(`blob ${raw.length}\0`).update(raw).digest("hex"))
    .toBe("6dc9eb3ee277b8c20765fbc1691a2554ab4f6a45");
  const { code } = await transform(raw.toString(), { loader: "ts", format: "cjs", target: "node22" });
  const mod = { exports: {} };
  new Function("module", code)(mod);
  const h = await harness();
  const pongs = simulatedClock();
  const client = await connect(h.url);
  const onDead = vi.fn();
  const live = (mod.exports as DesktopLiveness).watchChatSocketLiveness(client, { onDead });
  client.once("message", frame => live.ready(JSON.parse(String(frame)).heartbeatSeconds));
  client.once("close", () => live.dispose());
  await authenticate(client, "one:a");
  for (let beat = 1; beat <= 5; beat++) {
    await vi.advanceTimersByTimeAsync(20_000);
    expect(pongs).toHaveLength(beat);
    await pongs[beat - 1];
  }
  // 只屏蔽客户端的 ping 事件，保留底层自动 pong，避免服务端先回收。
  client.removeAllListeners("ping");
  for (let beat = 6; beat <= 7; beat++) {
    await vi.advanceTimersByTimeAsync(20_000);
    await pongs[beat - 1];
  }
  await vi.advanceTimersByTimeAsync(4_999);
  expect(onDead).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(onDead).toHaveBeenCalledExactlyOnceWith("silent");
});

test("关闭工作提示时，v206 本人超前游标仍可在原连接从零重订，不能探测其他人的进度", async () => {
  const h = await harness();
  const { human } = await setup(h);
  const other = (await h.call("/me", "GET", undefined, undefined, "two:a")).data.actor.id;
  const client = await connectActor(h.url, human, "one:a", "9999999999");
  expect(client.frames.at(-1)).toMatchObject({ type: "scope_error", error: { code: "CURSOR_AHEAD" } });
  client.subscribe("0");
  await observe(() => client.frames.at(-1)?.type).toBe("changes");
  expect(client.hints()).toEqual([]);
  const cursor = client.cursor();
  client.send({ type: "ack", scope: client.scope, cursor });
  client.send({ type: "subscribe", scope: "actor:" + other, after: "9999999999" });
  await observe(() => client.frames.at(-1)?.error?.code).toBe("PERMISSION_DENIED");
  client.subscribe(cursor);
  await observe(() => client.frames.at(-1)).toMatchObject({ type: "changes", cursor, changes: [] });
});

test.each(["JSON", "SQLite"])("%s 群聊心跳丢失后按已确认游标补读离线消息，分页游标不会跳到最新位置", async (mode) => {
  const { h: first, room } = await guestFixture();
  await first.close();
  const root = await realpath(first.root);
  if (mode === "SQLite") migrateBotStorage("import", root);
  const h = await harness(root, {
    openStorage: mode === "SQLite" ? openSqliteModelStorage : undefined,
    realtimeLimits: { ownerConnections: 1 },
  });
  const scope = "conversation:" + room;
  type Event = { type: string; entityId: string };
  async function subscribe(ws: WebSocket, after: string) {
    const next = once(ws, "message");
    ws.send(JSON.stringify({ type: "subscribe", scope, after }));
    const frame = JSON.parse(String((await next)[0])) as { cursor: string; changes: Event[] };
    expect(frame).toMatchObject({ type: "changes", scope });
    ws.send(JSON.stringify({ type: "ack", scope, cursor: frame.cursor }));
    return frame;
  }
  async function post(operationId: string) {
    const result = await h.call(`/conversations/${room}/messages`, "POST", {
      operationId, content: [{ type: "text", text: operationId }], mentions: [],
    }, undefined, "one:b");
    expect(result.status).toBe(200);
    return result.data.id;
  }
  await post("已接收");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const ws = await connect(h.url, false);
  await authenticate(ws, "two:a");
  const { cursor } = await subscribe(ws, "0");
  const closed = once(ws, "close");
  await vi.advanceTimersByTimeAsync(28_000);
  expect((await closed)[0]).toBe(1006);
  vi.useRealTimers();

  const missed = [await post("离线一"), await post("离线二")];
  const page = await h.call(`/changes?scope=${scope}&after=${cursor}&limit=1`, "GET", undefined, undefined, "two:a");
  expect(page.status).toBe(200);
  const { cursor: partial, head, changes } = page.data as unknown as { cursor: string; head: string; changes: Event[] };
  expect(BigInt(partial)).toBeLessThan(BigInt(head));
  const current = await connect(h.url);
  await authenticate(current, "two:a");
  const rest = await subscribe(current, partial);
  expect(rest.cursor).toBe(head);
  expect([...changes, ...rest.changes].filter(e => e.type === "message.created").map(e => e.entityId)).toEqual(missed);
  expect((await subscribe(current, rest.cursor)).changes).toEqual([]);
});
