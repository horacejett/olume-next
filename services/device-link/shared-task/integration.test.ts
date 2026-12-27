import { describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { readdir } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { DeviceLinkClient } from "../../../packages/device-link/src/client.ts";
import { sharedTaskHostPeer } from "../../../packages/device-link/src/sharedTaskPeer.ts";
import type { InvokePayload } from "../../../packages/device-link/src/protocol.ts";
import { MediaStore } from "../../../packages/device-link-relay/src/media.ts";
import { sharedTaskFixture } from "./fixture.ts";
import type { Envelope } from "../../../packages/device-link-protocol/src/index.ts";
interface PutLink {
  key: string;
  putUrl: string;
}
interface GetLink {
  getUrl: string;
}
const media = "/api/device-link/media";
const shared = "/api/device-link/shared-tasks";
describe("SharedTask真实HTTP/WS/附件", () => {
  it("v206 来源在房主重试、访客加入和重启后保持，离群即不可读", async () => {
    const f = await sharedTaskFixture();
    await f.connect(f.host);
    const body = { sessionId: "source", title: "协作", sessionSource: "desktop" };
    const receipt = await (await f.raw(f.host, shared, body)).json() as { sharedTaskId: string };
    const { sharedTaskId } = receipt;
    expect(sharedTaskId).toEqual(expect.any(String));
    const retry = { ...body, sessionSource: "plugin" };
    expect(await (await f.raw(f.host, shared, retry)).json()).toEqual(receipt);
    const owner = f.api(f.host), guest = f.api(f.guest);
    await guest.join((await owner.invite(sharedTaskId)).invitation, "访客");
    expect(await guest.get(sharedTaskId)).toMatchObject(body);
    await f.restart();
    for (const actor of [f.host, f.guest]) {
      expect(await (await f.raw(actor, shared)).json()).toMatchObject({ sharedTasks: [body] });
      expect(await (await f.raw(actor, shared + "/" + sharedTaskId)).json()).toMatchObject(body);
    }
    expect(await (await f.raw(f.outsider, shared)).json()).toEqual({ sharedTasks: [] });
    await guest.leave(sharedTaskId);
    expect(await (await f.raw(f.guest, shared)).json()).toEqual({ sharedTasks: [] });
    expect((await f.raw(f.guest, shared + "/" + sharedTaskId)).status).toBe(404);
  });

  it("来源缺省、显式空值及长度上界分开保存，非法来源和伪造权限请求均拒绝", async () => {
    const f = await sharedTaskFixture();
    const body = { sessionId: "ordinary", title: "普通任务" };
    for (const extra of [
      { sessionSource: "x".repeat(65) }, { sessionSource: "im\n" }, { sessionSource: {} },
      { sessionSource: true }, { sessionSource: null, guestDelegation: true },
    ]) {
      const response = await f.raw(f.host, shared, { ...body, ...extra });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "INVALID_PARAMS" } });
    }
    expect(await f.api(f.host).list()).toEqual([]);
    await f.api(f.host).create(body.sessionId, body.title);
    const explicit = { ...body, sessionId: "explicit", sessionSource: null };
    const boundary = { ...body, sessionId: "boundary", sessionSource: "🙂".repeat(32) };
    for (const input of [explicit, boundary]) expect((await f.raw(f.host, shared, input)).ok).toBe(true);
    await f.restart();
    const list = await (await f.raw(f.host, shared)).json() as { sharedTasks: unknown[] };
    expect(list.sharedTasks).toMatchObject([body, explicit, boundary]);
    expect(list.sharedTasks[0]).not.toHaveProperty("sessionSource");
  });

  it("Given 删除已进入字节内核后注销，Then 最终删除拒绝且文件保留", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join();
    const put = (await (
      await f.raw(f.guest, media + "/presign-put", {
        sharedTaskId: task.sharedTaskId,
        size: 5,
        ext: "txt",
        contentType: "text/plain",
      })
    ).json()) as PutLink;
    await fetch(put.putUrl, { method: "PUT", body: "hello" });
    const original = MediaStore.prototype.delete;
    const deleting = vi
      .spyOn(MediaStore.prototype, "delete")
      .mockImplementation(async function (
        this: MediaStore,
        key,
        assertCurrent,
      ) {
        if (assertCurrent) f.sessions.delete(f.guest.sessionId);
        return original.call(this, key, assertCurrent);
      });
    try {
      expect(
        (await f.raw(f.guest, media, { key: put.key }, "DELETE")).status,
      ).toBe(403);
    } finally {
      deleting.mockRestore();
    }
    const get = (await (
      await f.raw(f.host, media + "/presign-get", { key: put.key })
    ).json()) as GetLink;
    expect(await (await fetch(get.getUrl)).text()).toBe("hello");
  });

  it("Given 固定原DeviceLinkClient，Then 共享peer的可靠分片/ACK保持独立且执行一次", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join();
    let executions = 0;
    const clients: DeviceLinkClient[] = [],
      sockets: WebSocket[] = [];
    const connect = (who: typeof f.host) => {
      const client = new DeviceLinkClient({
        getWsUrl: () => f.base.replace("http:", "ws:") + "/api/device-link/ws",
        getToken: async () => who.sessionId,
        getHello: () => ({
          deviceName: who.deviceId,
          platform: "darwin",
          appVersion: "test",
          remoteControlEnabled: false,
          busy: false,
          capabilities: ["shared-task-v2"],
        }),
        createWebSocket: (url, headers) => {
          const socket = new WebSocket(url, { headers });
          sockets.push(socket);
          return socket;
        },
        timing: {
          reconnectBaseMs: 30,
          reconnectMaxMs: 100,
          requestTimeoutMs: 4000,
          pingIntervalMs: 1000,
          transportRetryIntervalMs: 100,
        },
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      });
      clients.push(client);
      client.onFrame((frame) => {
        if (!frame.src || !frame.id) return;
        if (frame.kind === "link-open")
          client.sendLinkAccept(frame.src, frame.id, {
            appVersion: "test",
            allowlistHash: "synthetic-task",
          });
        if (frame.kind === "invoke") {
          executions++;
          client.sendInvokeResult(frame.src, frame.id, {
            ok: true,
            result: (frame.payload as InvokePayload).args,
          });
        }
      });
      client.start();
      return client;
    };
    try {
      const host = connect(f.host),
        guest = connect(f.guest);
      await vi.waitFor(() =>
        expect([host.getStatus(), guest.getStatus()]).toEqual([
          "online",
          "online",
        ]),
      );
      const target = sharedTaskHostPeer(task.sharedTaskId, f.host.deviceId);
      await guest.openLink(target, {
        controllerName: "合成访客",
        protocolVersion: 1,
        appVersion: "test",
      });
      const payload = "任务分片".repeat(95_000);
      const reply = await guest.invoke(target, {
        channel: "local-db:messages:list",
        args: [payload],
      });
      expect(reply.ok).toBe(true);
      if (!reply.ok) throw Error("原客户端未收到成功回执");
      const args = reply.result as unknown[];
      const digest = (value: string) =>
        createHash("sha256").update(value).digest("hex");
      expect(typeof args[0]).toBe("string");
      expect(digest(args[0] as string)).toBe(digest(payload));
      // 原客户端对历史读取自动附加内容引用协商，不改变任务内容。
      expect(args[1]).toEqual({ messageBodies: { known: [], version: 1 } });
      expect(executions).toBe(1);
      await f.api(f.host).remove(task.sharedTaskId, task.member.memberId);
      await expect(
        guest.invoke(target, { channel: "local-db:messages:list", args: [] }),
      ).rejects.toThrow();
      expect(executions).toBe(1);
    } finally {
      for (const client of clients) client.stop();
      for (const socket of sockets) socket.terminate();
    }
  });
  it("Given 下载进入字节内核后会话撤销，Then metadata await后的同步检查阻止响应", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join();
    const put = (await (
      await f.raw(f.guest, media + "/presign-put", {
        sharedTaskId: task.sharedTaskId,
        size: 5,
        ext: "txt",
        contentType: "text/plain",
      })
    ).json()) as PutLink;
    await fetch(put.putUrl, { method: "PUT", body: "hello" });
    const get = (await (
      await f.raw(f.guest, media + "/presign-get", { key: put.key })
    ).json()) as GetLink;
    const original = MediaStore.prototype.handleBlobRequest;
    vi.spyOn(MediaStore.prototype, "handleBlobRequest").mockImplementation(
      async function (this: MediaStore, request, response, url, assertCurrent) {
        f.sessions.delete(f.guest.sessionId);
        return original.call(this, request, response, url, assertCurrent);
      },
    );
    const response = await fetch(get.getUrl);
    expect(response.status).toBe(403);
    expect(await response.text()).not.toBe("hello");
  });

  it("Given 未显式配置，Then 不广告capability、不开放API或共享媒体兜底", async () => {
    const f = await sharedTaskFixture(false),
      peer = await f.connect(f.host);
    expect(
      peer.frames.find((frame) => frame.kind === "hello-ack")?.payload,
    ).not.toMatchObject({
      capabilities: expect.arrayContaining(["shared-task-v2"]),
    });
    expect((await f.raw(f.host, shared)).status).toBe(501);
    expect(
      (
        await f.raw(f.host, media + "/presign-put", {
          sharedTaskId: "task",
          size: 2,
          ext: "txt",
          contentType: "text/plain",
        })
      ).status,
    ).toBe(501);
    expect((await fetch(f.base + "/shared-task/join")).status).toBe(404);
  });
  it("Given 原API消费者，Then 创建/分享/目录/移除/重启均使用公开membership身份", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join();
    expect(task.connection.frames[0]?.payload).toMatchObject({
      capabilities: expect.arrayContaining(["shared-task-v2"]),
    });
    expect((await f.api(f.guest).get(task.sharedTaskId)).ownerAccountId).toBe(
      "membership-host",
    );
    expect(await f.api(f.outsider).list()).toEqual([]);
    await f.restart();
    await f.connect(f.host);
    expect(
      (await f.api(f.guest).list()).map((item) => item.sharedTaskId),
    ).toEqual([task.sharedTaskId]);
    await f.api(f.host).remove(task.sharedTaskId, task.member.memberId);
    await expect(f.api(f.guest).get(task.sharedTaskId)).rejects.toThrow(
      "NOT_FOUND",
    );
    await f.api(f.host).close(task.sharedTaskId);
    expect((await f.api(f.host).get(task.sharedTaskId)).status).toBe("closed");
  });
  it("Given scoped双向帧，Then 重写来源且不依赖整机开关、跨scope不降级", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join(),
      guest = await f.connect(f.guest);
    guest.send({
      v: 1,
      kind: "invoke",
      id: "request",
      src: "forged",
      dst: f.host.deviceId,
      sharedTask: {
        sharedTaskId: task.sharedTaskId,
        target: { role: "host" },
        source: { role: "host" },
      },
      payload: { channel: "local-db:sessions:get", args: ["local-session"] },
    });
    await vi.waitFor(() =>
      expect(
        task.connection.frames.some((frame) => frame.id === "request"),
      ).toBe(true),
    );
    expect(
      task.connection.frames.find((frame) => frame.id === "request"),
    ).toMatchObject({
      src: f.guest.deviceId,
      sharedTask: { source: { role: "guest", memberId: task.member.memberId } },
    });
    task.connection.send({
      v: 1,
      kind: "invoke-result",
      id: "reply",
      dst: f.guest.deviceId,
      sharedTask: {
        sharedTaskId: task.sharedTaskId,
        target: { role: "guest", memberId: task.member.memberId },
      },
      payload: { ok: true },
    });
    await vi.waitFor(() =>
      expect(guest.frames.some((frame) => frame.id === "reply")).toBe(true),
    );
    guest.send({
      v: 1,
      kind: "invoke",
      id: "unscoped",
      dst: f.host.deviceId,
      payload: {},
    });
    guest.send({
      v: 1,
      kind: "invoke",
      id: "mixed",
      dst: f.host.deviceId,
      sharedTask: { sharedTaskId: task.sharedTaskId, target: { role: "host" } },
      providerShare: { shareId: "other", target: { role: "host" } },
      payload: {},
    });
    await vi.waitFor(() =>
      expect(
        guest.frames.some(
          (frame) => frame.id === "mixed" && frame.kind === "relay-error",
        ),
      ).toBe(true),
    );
    expect(
      task.connection.frames.some((frame) =>
        ["unscoped", "mixed"].includes(frame.id ?? ""),
      ),
    ).toBe(false);
  });
  it("Given 目的缺少新能力，Then 明确拒绝不会回退普通远控", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join(),
      guest = await f.connect(f.guest, false);
    guest.send({
      v: 1,
      kind: "invoke",
      id: "old",
      dst: f.host.deviceId,
      sharedTask: { sharedTaskId: task.sharedTaskId, target: { role: "host" } },
      payload: {},
    });
    await vi.waitFor(() =>
      expect(
        guest.frames.find((frame) => frame.id === "old")?.payload,
      ).toMatchObject({ code: "VERSION_MISMATCH" }),
    );
    expect(task.connection.frames.some((frame) => frame.id === "old")).toBe(
      false,
    );
  });
  it.each(["host-to-guest", "guest-to-host"] as const)(
    "Given %s最终await期间目的注销，Then 不投递迟到帧",
    async (direction) => {
      const f = await sharedTaskFixture(),
        task = await f.join(),
        guest = await f.connect(f.guest);
      const toHost = direction === "guest-to-host",
        sender = toHost ? guest : task.connection,
        receiver = toHost ? task.connection : guest;
      const source = toHost ? f.guest : f.host,
        target = toHost ? f.host : f.guest,
        original = f.authenticate.getMockImplementation()!;
      let release!: () => void,
        reached!: () => void,
        count = 0;
      const blocked = new Promise<void>((resolve) => {
          release = resolve;
        }),
        entered = new Promise<void>((resolve) => {
          reached = resolve;
        });
      f.authenticate.mockImplementation(async (token) => {
        const principal = await original(token);
        if (token === source.sessionId && ++count === 2) {
          reached();
          await blocked;
        }
        return principal;
      });
      sender.send({
        v: 1,
        kind: toHost ? "invoke" : "invoke-result",
        id: "late",
        dst: target.deviceId,
        sharedTask: {
          sharedTaskId: task.sharedTaskId,
          target: toHost
            ? { role: "host" }
            : { role: "guest", memberId: task.member.memberId },
        },
        payload: {},
      });
      await entered;
      f.sessions.delete(target.sessionId);
      release();
      sender.send({ v: 1, kind: "ping", id: "barrier" });
      await vi.waitFor(() =>
        expect(
          sender.frames.some(
            (frame) => frame.id === "barrier" && frame.kind === "pong",
          ),
        ).toBe(true),
      );
      expect(receiver.frames.some((frame) => frame.id === "late")).toBe(false);
      expect(
        sender.frames.find((frame) => frame.id === "late")?.payload,
      ).toMatchObject({ code: "DEVICE_OFFLINE" });
    },
  );
  it("Given 成员移除提交于转发等待，Then 当前帧和之后帧均不可达", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join(),
      guest = await f.connect(f.guest),
      original = f.authenticate.getMockImplementation()!;
    let release!: () => void,
      reached!: () => void,
      count = 0;
    const blocked = new Promise<void>((resolve) => {
        release = resolve;
      }),
      entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
    f.authenticate.mockImplementation(async (token) => {
      const principal = await original(token);
      if (token === f.guest.sessionId && ++count === 2) {
        reached();
        await blocked;
      }
      return principal;
    });
    const frame: Envelope = {
      v: 1,
      kind: "invoke",
      id: "removed",
      dst: f.host.deviceId,
      sharedTask: { sharedTaskId: task.sharedTaskId, target: { role: "host" } },
      payload: {},
    };
    guest.send(frame);
    await entered;
    await f.api(f.host).remove(task.sharedTaskId, task.member.memberId);
    release();
    await vi.waitFor(() =>
      expect(
        guest.frames.some(
          (item) => item.id === "removed" && item.kind === "relay-error",
        ),
      ).toBe(true),
    );
    expect(task.connection.frames.some((item) => item.id === "removed")).toBe(
      false,
    );
  });
  it("Given 附件由访客上传，Then 房主/当前成员能读取，其他任务/账户与普通桶不能读取", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join();
    const putResponse = await f.raw(f.guest, media + "/presign-put", {
      sharedTaskId: task.sharedTaskId,
      size: 5,
      ext: "txt",
      contentType: "text/plain",
    });
    expect(putResponse.status).toBe(200);
    const put = (await putResponse.json()) as PutLink;
    expect(put.key).toMatch(
      new RegExp(
        "^cindy/device-link/shared-task/" +
          task.sharedTaskId +
          "/membership-guest/",
      ),
    );
    expect(
      (await fetch(put.putUrl, { method: "PUT", body: "hello" })).status,
    ).toBe(200);
    const response = await f.raw(f.host, media + "/presign-get", {
      key: put.key,
    });
    expect(response.status).toBe(200);
    const get = (await response.json()) as GetLink;
    expect(await (await fetch(get.getUrl)).text()).toBe("hello");
    const range = await fetch(get.getUrl, { headers: { Range: "bytes=1-3" } });
    expect(range.status).toBe(206);
    expect(await range.text()).toBe("ell");
    expect(
      (await f.raw(f.outsider, media + "/presign-get", { key: put.key }))
        .status,
    ).toBe(404);
    expect(
      (
        await f.raw(f.host, media + "/presign-get", {
          key: put.key.split("/").at(-1),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await f.raw(f.host, media + "/presign-get", {
          key: put.key.replace(task.sharedTaskId, "other"),
        })
      ).status,
    ).toBe(404);
    const bare = new URL(get.getUrl);
    bare.searchParams.delete("sharedTaskMedia");
    expect((await fetch(bare)).status).toBe(403);
  });
  it.each(["leave", "close", "session"] as const)(
    "Given 已签附件票据后%s，Then 上传和下载票据均失效",
    async (revoke) => {
      const f = await sharedTaskFixture(),
        task = await f.join();
      const input = {
        sharedTaskId: task.sharedTaskId,
        size: 5,
        ext: "txt",
        contentType: "text/plain",
      };
      const uploaded = (await (
        await f.raw(f.guest, media + "/presign-put", input)
      ).json()) as PutLink;
      await fetch(uploaded.putUrl, { method: "PUT", body: "hello" });
      const get = (await (
        await f.raw(f.guest, media + "/presign-get", { key: uploaded.key })
      ).json()) as GetLink;
      const pending = (await (
        await f.raw(f.guest, media + "/presign-put", input)
      ).json()) as PutLink;
      if (revoke === "leave") await f.api(f.guest).leave(task.sharedTaskId);
      else if (revoke === "close") await f.api(f.host).close(task.sharedTaskId);
      else f.sessions.delete(f.guest.sessionId);
      expect((await fetch(get.getUrl)).status).toBe(403);
      expect(
        (await fetch(pending.putUrl, { method: "PUT", body: "hello" })).status,
      ).toBe(403);
    },
  );
  it("Given 上传中退出，Then 取消流并清理临时字节，不能提交成功对象", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join();
    const put = (await (
      await f.raw(f.guest, media + "/presign-put", {
        sharedTaskId: task.sharedTaskId,
        size: 1000,
        ext: "txt",
        contentType: "text/plain",
      })
    ).json()) as PutLink;
    const req = httpRequest(put.putUrl, { method: "PUT" });
    req.on("error", () => undefined);
    req.on("response", (res) => res.resume());
    req.write("x");
    const files = async () => {
      const root = path.join(f.directory, "shared-task/media");
      const buckets = await readdir(root);
      return (
        await Promise.all(
          buckets.map(async (bucket) =>
            (await readdir(path.join(root, bucket))).map((file) => file),
          ),
        )
      ).flat();
    };
    await vi.waitFor(async () =>
      expect((await files()).some((name) => name.startsWith(".part-"))).toBe(
        true,
      ),
    );
    const closed = new Promise<void>((resolve) => req.once("close", resolve));
    await f.api(f.guest).leave(task.sharedTaskId);
    await closed;
    await vi.waitFor(async () =>
      expect((await files()).some((name) => name.startsWith(".part-"))).toBe(
        false,
      ),
    );
    expect(
      (await f.raw(f.host, media + "/presign-get", { key: put.key })).status,
    ).toBe(404);
  });
  it("Given 新服务重启，Then 对象保留、旧票据失效，当前成员可重新签发", async () => {
    const f = await sharedTaskFixture(),
      task = await f.join();
    const put = (await (
      await f.raw(f.guest, media + "/presign-put", {
        sharedTaskId: task.sharedTaskId,
        size: 5,
        ext: "txt",
        contentType: "text/plain",
      })
    ).json()) as PutLink;
    await fetch(put.putUrl, { method: "PUT", body: "hello" });
    const old = (await (
      await f.raw(f.host, media + "/presign-get", { key: put.key })
    ).json()) as GetLink;
    await f.restart();
    await f.connect(f.host);
    expect((await fetch(old.getUrl)).status).toBe(403);
    const current = (await (
      await f.raw(f.host, media + "/presign-get", { key: put.key })
    ).json()) as GetLink;
    expect(await (await fetch(current.getUrl)).text()).toBe("hello");
  });
  it("Given 公开邀请页，Then 无需登录、拒绝修改方法、不向网络发送fragment", async () => {
    const f = await sharedTaskFixture(),
      response = await fetch(f.base + "/shared-task/join");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain(
      "connect-src 'none'",
    );
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await response.text();
    expect(html).toContain("olume-next://shared-task/join");
    expect(html).not.toMatch(/fetch\(|XMLHttpRequest|localStorage/);
    expect(
      (await fetch(f.base + "/shared-task/join", { method: "POST" })).status,
    ).toBe(405);
  });
});
