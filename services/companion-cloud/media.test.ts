import { expect, test } from "vitest";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import type { ObjectOptions } from "./objects.ts";
const settings: ObjectOptions = {
  publicBaseUrl: "https://objects.test",
  ownerBytes: 10000,
  totalBytes: 20000,
  uploadLifetimeMs: 1000,
  orphanLifetimeMs: 2000,
};
async function create(dir?: string, extra: Partial<ObjectOptions> = {}) {
  return harness(dir, { objects: { ...settings, ...extra } });
}

test("显式本地模式兼容账户原有的三种回环地址，公网 HTTP 始终拒绝", async () => {
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
    const h = await create(undefined, { publicBaseUrl: `http://${host}:8787`, allowLoopback: true });
    await h.close();
  }
  await expect(create(undefined, { publicBaseUrl: "http://public.example", allowLoopback: true })).rejects.toThrow();
  await expect(create(undefined, { publicBaseUrl: "http://localhost:8787" })).rejects.toThrow();
});

type H = Awaited<ReturnType<typeof harness>>;
interface Prepared {
  id: string;
  uploadUrl: string;
}
async function prepare(
  h: H,
  room: string,
  actor?: string,
  operationId = "file",
  size = 5,
) {
  const result = await h.call(
    `/conversations/${room}/media`,
    "POST",
    { operationId, name: "../你好.txt", type: "text/plain", size },
    actor,
  );
  expect(result.status).toBe(200);
  return result.data as unknown as Prepared;
}
function transfer(h: H, url: string, init?: RequestInit) {
  const target = new URL(url);
  return fetch(h.url + target.pathname + target.search, init);
}
async function upload(h: H, room: string, actor?: string, op = "file") {
  const file = await prepare(h, room, actor, op);
  expect(
    (
      await transfer(h, file.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "hello",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}/media/${file.id}/complete`,
        "POST",
        { operationId: "seal" },
        actor,
      )
    ).status,
  ).toBe(200);
  return file;
}

test("Given 私有附件 When prepare/PUT/seal/引用与重启 Then 相同字节、幂等和房间隔离", async () => {
  const h = await create();
  const { room, bot } = await setup(h);
  const file = await upload(h, room, bot);
  expect((await prepare(h, room, bot)).id).toBe(file.id);
  const content = [{ type: "media", mediaId: file.id, caption: "你好.txt" }];
  expect(
    (
      await h.call(`/conversations/${room}/import`, "POST", {
        operationId: "mirror",
        messages: [
          {
            sourceId: "reply",
            authorId: bot,
            createdAt: new Date().toISOString(),
            content,
          },
        ],
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}/media/${file.id}`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await h.call(`/conversations/${room}/messages`, "POST", {
        operationId: "bad",
        content: [{ type: "media", mediaId: "../../secret" }],
      })
    ).status,
  ).toBe(404);
  await h.close();
  const again = await create(h.root);
  again.advance(10000);
  again.service.collectObjects();
  const result = await again.call(`/conversations/${room}/media/${file.id}`);
  expect(result.status).toBe(200);
  const metadata = result.data as unknown as { url: string };
  expect(await (await transfer(again, metadata.url)).text()).toBe("hello");
  expect(
    (await transfer(again, file.uploadUrl, { method: "PUT" })).status,
  ).toBe(403);
});

test("Given 未完成或错误大小上传 When seal/重传/撤销 Then 不留假消息或部分文件", async () => {
  const h = await create();
  const { room } = await setup(h);
  const file = await prepare(h, room);
  expect(
    (
      await h.call(`/conversations/${room}/media/${file.id}/complete`, "POST", {
        operationId: "seal",
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await transfer(h, file.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "bad",
      })
    ).status,
  ).toBe(400);
  expect(await readdir(path.join(h.root, "objects/bytes"))).toEqual([]);
  h.revoked.add("one:a");
  expect(
    (
      await transfer(h, file.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "hello",
      })
    ).status,
  ).toBe(401);
  h.revoked.delete("one:a");
  await upload(h, room);
  expect(
    (
      await transfer(h, file.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "other",
      })
    ).status,
  ).toBe(409);
  const metadata = (await h.call(`/conversations/${room}/media/${file.id}`))
    .data as unknown as { url: string };
  h.revoked.add("one:a");
  expect((await transfer(h, metadata.url)).status).toBe(401);
});

test("Given 配额和过期上传 When 重试或回收 Then 限额执行且孤立字节释放", async () => {
  const h = await create(undefined, { ownerBytes: 5 });
  const { room } = await setup(h);
  await upload(h, room);
  expect(
    (
      await h.call(`/conversations/${room}/media`, "POST", {
        operationId: "next",
        name: "f",
        type: "text/plain",
        size: 1,
      })
    ).status,
  ).toBe(507);
  h.advance(2100);
  h.service.collectObjects();
  expect(await readdir(path.join(h.root, "objects/bytes"))).toEqual([]);
  await prepare(h, room, undefined, "abandoned");
  h.advance(1100);
  expect(
    (
      await h.call(`/conversations/${room}/media`, "POST", {
        operationId: "abandoned",
        name: "../你好.txt",
        type: "text/plain",
        size: 5,
      })
    ).data.error.code,
  ).toBe("UPLOAD_EXPIRED");
  h.service.collectObjects();
  await prepare(h, room, undefined, "fresh");
});

test("Given 可注入账户资料与设备资格 When refresh/主力切换 Then 绑定可信 owner、失败不覆写", async () => {
  let fail = false;
  const h = await harness(undefined, {
    readAccountProfile: async (p) => {
      if (fail) throw Error("读取失败");
      return {
        ownerId: p.ownerId,
        region: p.region,
        displayName: "账户昵称",
        avatarUrl: null,
      };
    },
    canUseHomeDevice: async (_p, id) => id === "b",
  });
  const { room, bot, human } = await setup(h);
  await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: "before",
    content: [{ type: "text", text: "旧昵称快照" }],
  });
  expect((await h.call("/profile/refresh", "POST", {})).status).toBe(200);
  expect((await h.call("/me")).data.actor.id).toBe(human);
  fail = true;
  expect((await h.call("/profile/refresh", "POST", {})).status).toBe(503);
  fail = false;
  const me = (await h.call("/me")).data as unknown as {
    actor: { name: string };
  };
  expect(me.actor.name).toBe("账户昵称");
  await h.call(
    "/preferences",
    "POST",
    {
      operationId: "p",
      key: "companion.profile.v1",
      expectedRevision: 0,
      value: {
        name: "b",
        description: "",
        soul: "",
        systemPrompt: "",
        user: "",
      },
    },
    bot,
  );
  expect(
    (
      await h.call(`/actors/${bot}`, "PATCH", {
        homeDeviceId: "stranger",
        expectedHomeDeviceId: "a",
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await h.call(`/actors/${bot}`, "PATCH", {
        homeDeviceId: "b",
        expectedHomeDeviceId: "a",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        "/executions/claim",
        "POST",
        { operationId: "old", executorId: "x", directRoomVersion: 1 },
        bot,
      )
    ).status,
  ).toBe(403);
});

test("Given 分块上传中断或服务关闭 When 请求未完整落盘 Then 临时文件清除且可重开写锁", async () => {
  const { request } = await import("node:http");
  const h = await create();
  const { room } = await setup(h);
  const file = await prepare(h, room);
  const target = new URL(file.uploadUrl);
  const req = request(h.url + target.pathname + target.search, {
    method: "PUT",
    headers: { "Content-Type": "text/plain", "Content-Length": "5" },
  });
  req.on("error", () => {});
  req.write("he");
  await expect
    .poll(async () =>
      (await readdir(path.join(h.root, "objects/bytes"))).some((name) =>
        name.endsWith(".part"),
      ),
    )
    .toBe(true);
  req.destroy();
  await expect
    .poll(
      async () => (await readdir(path.join(h.root, "objects/bytes"))).length,
    )
    .toBe(0);
  const pending = request(h.url + target.pathname + target.search, {
    method: "PUT",
    headers: { "Content-Type": "text/plain", "Content-Length": "5" },
  });
  pending.on("error", () => {});
  pending.write("he");
  await expect
    .poll(
      async () => (await readdir(path.join(h.root, "objects/bytes"))).length,
    )
    .toBe(1);
  await h.close();
  const again = await create(h.root);
  expect(await readdir(path.join(h.root, "objects/bytes"))).toEqual([]);
  await upload(again, room);
});

test("Given 慢速下载 When 四个流占满预算 Then 第五个被拒绝且断开后可用", async () => {
  const { get } = await import("node:http");
  const h = await create(undefined, {
    ownerBytes: 32 * 1024 ** 2,
    totalBytes: 32 * 1024 ** 2,
  });
  const { room } = await setup(h);
  const file = await prepare(h, room, undefined, "large", 16 * 1024 ** 2);
  expect(
    (
      await transfer(h, file.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: Buffer.alloc(16 * 1024 ** 2, 65),
      })
    ).status,
  ).toBe(200);
  await h.call(`/conversations/${room}/media/${file.id}/complete`, "POST", {
    operationId: "seal",
  });
  const metadata = (await h.call(`/conversations/${room}/media/${file.id}`))
    .data as unknown as { url: string };
  const target = new URL(metadata.url);
  const url = h.url + target.pathname + target.search;
  const requests: Array<
    import("node:http").ClientRequest | import("node:http").IncomingMessage
  > = [];
  for (let n = 0; n < 4; n++) {
    const response = await new Promise<import("node:http").IncomingMessage>(
      (resolve) => {
        const req = get(url, (res) => {
          res.pause();
          resolve(res);
        });
        req.on("error", () => {});
        requests.push(req);
      },
    );
    expect(response.statusCode).toBe(200);
    requests.push(response);
  }
  expect((await fetch(url)).status).toBe(429);
  for (const item of requests) item.destroy();
  await h.close();
}, 10000);

test("Given 对象元数据损坏 When 构造失败 Then 两层写锁释放且恢复后可启动", async () => {
  const { writeFile, access } = await import("node:fs/promises");
  const { createCompanionCloud } = await import("./index.ts");
  const h = await create();
  await setup(h);
  await h.close();
  const state = path.join(h.root, "objects/state.json");
  await writeFile(state, JSON.stringify({ version: 2, objects: [] }));
  expect(() =>
    createCompanionCloud({
      dataDir: h.root,
      region: "cn",
      objects: settings,
      authenticate: async () => {
        throw Error("不可达");
      },
    }),
  ).toThrow();
  await expect(access(path.join(h.root, ".writer.lock"))).rejects.toThrow();
  await expect(
    access(path.join(h.root, "objects/.writer.lock")),
  ).rejects.toThrow();
  await writeFile(state, JSON.stringify({ version: 1, objects: [] }));
  const reopened = await create(h.root);
  expect((await reopened.call("/me")).status).toBe(200);
});

test("Given 对象鉴权阻塞 When 关闭服务 Then 立即中断等待且晚到鉴权不能写盘", async () => {
  let blocked = false;
  let waiting = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await harness(undefined, {
    objects: settings,
    authenticate: async () => {
      if (blocked) {
        waiting = true;
        await gate;
      }
      return {
        ownerId: "one",
        region: "cn",
        deviceId: "a",
        sessionId: "s",
        expiresAt: Date.now() + 3600000,
      };
    },
  });
  const { room } = await setup(h);
  const file = await prepare(h, room);
  blocked = true;
  const response = transfer(h, file.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": "text/plain" },
    body: "hello",
  });
  await expect.poll(() => waiting).toBe(true);
  await h.service.close();
  expect((await response).status).toBe(503);
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(await readdir(path.join(h.root, "objects/bytes"))).toEqual([]);
});

test("Given 群附件与伙伴读票据 When 成员被移除 Then 旧下载票据撤权而主人保留可见性", async () => {
  const h = await create();
  const { bot } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: "group",
      kind: "group",
      name: "附件群",
      participants: [bot],
    })
  ).data.id;
  const file = await upload(h, room);
  const old = (
    await h.call(
      `/conversations/${room}/media/${file.id}`,
      "GET",
      undefined,
      bot,
    )
  ).data as unknown as { url: string };
  expect((await transfer(h, old.url)).status).toBe(200);
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        operationId: "remove",
        actorId: bot,
        action: "remove",
      })
    ).status,
  ).toBe(200);
  expect((await transfer(h, old.url)).status).toBe(403);
  expect(
    (
      await h.call(
        `/conversations/${room}/media/${file.id}`,
        "GET",
        undefined,
        bot,
      )
    ).status,
  ).toBe(403);
  const owner = (await h.call(`/conversations/${room}/media/${file.id}`))
    .data as unknown as { url: string };
  expect(await (await transfer(h, owner.url)).text()).toBe("hello");
  expect(
    (
      await h.call(
        `/conversations/${room}/media/${file.id}`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(404);
});
