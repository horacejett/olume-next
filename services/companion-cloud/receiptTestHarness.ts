import { once } from "node:events";
import { WebSocket } from "ws";
import { expect } from "vitest";
import { cleanups } from "./testHarness.ts";

export async function subscribeReceipts(url: string, token: string) {
  const socket = new WebSocket(url.replace("http", "ws") + "/v1/ws");
  cleanups.push(async () => socket.terminate());
  await once(socket, "open");
  const frames: { type: string; scope: string; data: string; actorId: string }[] = [];
  socket.on("message", data => frames.push(JSON.parse(data.toString())));
  socket.send(JSON.stringify({ type: "auth", token }));
  await once(socket, "message");
  const self = frames[0]!.actorId;
  socket.send(JSON.stringify({ type: "subscribe", scope: "actor:" + self, after: "0" }));
  await once(socket, "message");
  expect(frames[1]?.type).toBe("changes");
  return { frames, socket, receipts: () => frames.filter(frame => frame.type === "ephemeral") };
}
