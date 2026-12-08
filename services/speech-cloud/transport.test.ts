import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { connect, fixture, provider } from "./fixture.ts";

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

describe("语音会话的 WebSocket 关闭握手", () => {
  it.each([1000, undefined])(
    "主动结束（%s）会让供应商收到正常关闭",
    async (code) => {
      const f = await start();
      const providerConnected = once(f.gatewayWs, "connection");
      const socket = await connect(await f.allocate());
      const [peer] = await providerConnected;
      const closed = once(peer, "close");
      socket.close(code);
      await expect(closed).resolves.toEqual([1000, Buffer.alloc(0)]);
    },
  );

  it("供应商不确认关闭时在一秒后终止连接", async () => {
    const f = await start();
    const providerConnected = once(f.gatewayWs, "connection");
    const socket = await connect(await f.allocate());
    const [peer] = await providerConnected;
    const echo = once(socket, "message");
    socket.send("synthetic");
    await echo;
    peer.pause();
    // 与公开客户端补丁一样，用受控时钟测试不确认 Close 的连接。
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const originalClose = WebSocket.prototype.close;
    let observeClose!: (socket: WebSocket) => void;
    const upstreamClosing = new Promise<WebSocket>((resolve) => {
      observeClose = resolve;
    });
    const close = vi
      .spyOn(WebSocket.prototype, "close")
      .mockImplementation(function (this: WebSocket, code, reason) {
        if (this.url === String(f.config.asr[provider]?.url)) observeClose(this);
        originalClose.call(this, code, reason);
      });
    const terminate = vi.spyOn(WebSocket.prototype, "terminate");
    try {
      socket.close(1000);
      const upstream = await Promise.race([
        upstreamClosing,
        delay(500, undefined, { ref: false }).then(() => {
          throw Error("供应商连接未收到正常关闭");
        }),
      ]);
      const closeArgs = close.mock.calls[close.mock.contexts.indexOf(upstream)];
      expect(closeArgs?.[0]).toBe(1000);
      vi.advanceTimersByTime(999);
      expect(terminate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(terminate).toHaveBeenCalledTimes(1);
      expect(terminate.mock.contexts[0]).toBe(upstream);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
      peer.resume();
    }
  });

  it("客户端断线时立即终止供应商连接", async () => {
    const f = await start();
    const providerConnected = once(f.gatewayWs, "connection");
    const socket = await connect(await f.allocate());
    const [peer] = await providerConnected;
    const closed = once(peer, "close");
    socket.terminate();
    await expect(closed).resolves.toEqual([1006, Buffer.alloc(0)]);
  });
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
    const providerConnected = once(f.gatewayWs, "connection");
    const socket = await connect(await f.allocate());
    const [peer] = await providerConnected;
    const closed = once(socket, "close");
    const providerClosed = once(peer, "close");
    f.behavior.authenticate = () => new Promise(() => {});
    expect((await closed)[0]).toBe(1008);
    expect((await providerClosed)[0]).toBe(1006);
  });
});
