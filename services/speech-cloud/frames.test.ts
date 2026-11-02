import { afterEach, describe, expect, it } from "vitest";
import { once } from "node:events";
import { WebSocket } from "ws";
import { connect, fixture } from "./fixture.ts";

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => {
  await Promise.all(active.splice(0).map((f) => f.close()));
});

describe("给定连接建立后的零字节帧", () => {
  it.each(["client", "upstream"] as const)(
    "%s方向到达250000帧仍可用，下一帧触发1008",
    async (direction) => {
      const f = await fixture();
      active.push(f);
      let connected!: (socket: WebSocket) => void;
      const upstreamReady = new Promise<WebSocket>((resolve) => {
        connected = resolve;
      });
      f.behavior.ws = connected;
      const client = await connect(await f.allocate());
      const upstream = await upstreamReady;
      const sender = direction === "client" ? client : upstream;
      const receiver = direction === "client" ? upstream : client;
      let received = 0;
      let batchReceived: (() => void) | undefined;
      receiver.on("message", (data) => {
        expect(data).toHaveLength(0);
        received++;
        if (received % 1000 === 0) batchReceived?.();
      });
      // 每批等待真实接收，避免先触发无关的发送背压上限。
      for (let batch = 0; batch < 250; batch++) {
        const delivered = new Promise<void>((resolve) => {
          batchReceived = resolve;
        });
        for (let frame = 0; frame < 1000; frame++) sender.send("");
        await delivered;
      }
      expect(received).toBe(250000);
      expect(client.readyState).toBe(WebSocket.OPEN);
      const closed = once(client, "close");
      sender.send("");
      expect((await closed)[0]).toBe(1008);
      expect(received).toBe(250000);
    },
    10000,
  );
});
