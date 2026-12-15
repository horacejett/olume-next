import { once } from "node:events";
import { expect } from "vitest";
import WebSocket from "ws";
import { cleanups } from "./testHarness.ts";

interface Frame {
  type: string;
  cursor: string;
  scope: string;
  changes?: Array<{
    type: string;
    entityId: string;
    data: { work?: { botId: string; conversationId: string }[] };
  }>;
  error?: { code: string };
}

export const observe = <T>(read: () => T) => expect.poll(read, { interval: 5 });

export async function connect(url: string, human: string, token = "one:a", after = "0") {
  const ws = new WebSocket(url.replace("http:", "ws:") + "/v1/ws");
  cleanups.push(async () => ws.terminate());
  const scope = "actor:" + human;
  const frames: Frame[] = [];
  const send = (body: object) => ws.send(JSON.stringify(body));
  const prompts = () => frames.flatMap((f) => f.changes ?? []).filter((c) => c.type === "work.available");
  const hints = () => prompts().flatMap((change) => change.data.work ?? []);
  const cursor = () => frames.at(-1)!.cursor;
  const subscribe = (after: string) => send({ type: "subscribe", scope, after });
  ws.on("message", (raw) => frames.push(JSON.parse(raw.toString())));
  await once(ws, "open");
  send({ type: "auth", token });
  await once(ws, "message");
  expect(frames[0]?.type).toBe("ready");
  subscribe(after);
  // 身份被撤销时，服务端会直接结束连接。
  await observe(() => frames.length > 1 || ws.readyState === WebSocket.CLOSED).toBe(true);
  return { ws, frames, hints, prompts, scope, cursor, send, subscribe };
}
