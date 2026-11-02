import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { connect, fixture } from "./fixture.ts";

// 仅缩短原心跳时钟；保留真实socket、ping/pong、认证与业务帧。
vi.mock("./upstream/keepAlive.ts", async (importOriginal) => {
  const source =
    await importOriginal<typeof import("./upstream/keepAlive.ts")>();
  return {
    ...source,
    keepAlive: (
      socket: Parameters<typeof source.keepAlive>[0],
      onTimeout: () => void,
    ) => source.keepAlive(socket, onTimeout, 60, 25),
  };
});
const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
async function start() {
  const f = await fixture();
  active.push(f);
  return f;
}
afterEach(async () => {
  await Promise.all(active.splice(0).map((f) => f.close()));
});

describe("给定原provider心跳行为的双向代理适配", () => {
  it("供应商不回pong时关闭两端，代理代答不能掩盖断线", async () => {
    const f = await start();
    f.gatewayWs.options.autoPong = false;
    const socket = await connect(await f.allocate());
    expect((await once(socket, "close"))[0]).toBe(1011);
  });
  it("客户端不回pong时停止供应商连接", async () => {
    const f = await start();
    let closed = false;
    f.behavior.ws = (socket) => {
      socket.on("close", () => {
        closed = true;
      });
    };
    const session = await f.allocate();
    const socket = await connect(session, session.ticket, false);
    expect((await once(socket, "close"))[0]).toBe(1011);
    await expect.poll(() => closed).toBe(true);
  });
  it("双方活跃且正常pong时可跨多个检测周期传输", async () => {
    const f = await start();
    const socket = await connect(await f.allocate());
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 70));
      const echo = once(socket, "message");
      socket.send("synthetic");
      expect((await echo)[0].toString()).toBe("synthetic");
    }
    socket.close();
  });
  it("上游握手等待期间零字节帧也有队列上限", async () => {
    const f = await start();
    let release!: () => void;
    f.behavior.beforeUpgrade = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const socket = await connect(await f.allocate());
    const closed = once(socket, "close");
    for (let i = 0; i < 1100; i++) socket.send("");
    expect((await closed)[0]).toBe(1013);
    release?.();
  });
  it.each([307, 401, 429])(
    "供应商握手状态 %s 明确关闭且不跟随重定向",
    async (status) => {
      const f = await start();
      f.behavior.upgradeStatus = status;
      const socket = await connect(await f.allocate());
      expect((await once(socket, "close"))[0]).toBe(1011);
      expect(f.socketCalls).toHaveLength(0);
    },
  );
  it("供应商永不升级时由握手时限关闭", async () => {
    const f = await start();
    let release!: () => void;
    f.behavior.beforeUpgrade = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const socket = await connect(await f.allocate());
    expect((await once(socket, "close"))[0]).toBe(1011);
    release?.();
  });
  it("身份复验挂起时也会停止活跃语音", async () => {
    const f = await start();
    const socket = await connect(await f.allocate());
    const closed = once(socket, "close");
    f.behavior.authenticate = () => new Promise(() => {});
    expect((await closed)[0]).toBe(1008);
  });
});
