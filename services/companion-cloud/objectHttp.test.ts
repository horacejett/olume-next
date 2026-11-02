import { expect, test } from "vitest";
import { get, type ClientRequest, type IncomingMessage } from "node:http";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";

const objects = { publicBaseUrl: "https://objects.test" };
type Harness = Awaited<ReturnType<typeof harness>>;

function transfer(h: Harness, url: string, init?: RequestInit) {
  const target = new URL(url);
  return fetch(h.url + target.pathname + target.search, init);
}

async function privateFile(h: Harness, bytes = Buffer.from("0123456789")) {
  const { room } = await setup(h);
  const prepared = await h.call(`/conversations/${room}/media`, "POST", {
    operationId: "range",
    name: "合成.txt",
    type: "text/plain",
    size: bytes.length,
  });
  const { id, uploadUrl } = prepared.data as unknown as {
    id: string;
    uploadUrl: string;
  };
  expect(
    (
      await transfer(h, uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: bytes,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(`/conversations/${room}/media/${id}/complete`, "POST", {
        operationId: "seal",
      })
    ).status,
  ).toBe(200);
  const metadata = await h.call(`/conversations/${room}/media/${id}`);
  return { id, room, url: (metadata.data as unknown as { url: string }).url };
}

test("Given 完整对象 When 单段、开放尾部及后缀 Range Then 206 精确字节且可拼接恢复", async () => {
  const h = await harness(undefined, { objects });
  const { url } = await privateFile(h);
  const full = await transfer(h, url);
  expect(full.status).toBe(200);
  expect(full.headers.get("accept-ranges")).toBe("bytes");
  const tag = full.headers.get("etag")!;
  expect(tag).toMatch(/^"sha256-[a-f0-9]{64}"$/);
  expect(await full.text()).toBe("0123456789");
  for (const [range, expected, contentRange] of [
    ["bytes=2-5", "2345", "bytes 2-5/10"],
    ["bytes=6-", "6789", "bytes 6-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
    ["bytes=-999999999999999999999999", "0123456789", "bytes 0-9/10"],
    ["bytes=8-999999999999999999999999", "89", "bytes 8-9/10"],
  ]) {
    const response = await transfer(h, url, {
      headers: { Range: range!, "If-Range": tag },
    });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(contentRange);
    expect(response.headers.get("content-length")).toBe(
      String(expected!.length),
    );
    expect(response.headers.get("etag")).toBe(tag);
    expect(await response.text()).toBe(expected);
  }
  const first = await transfer(h, url, { headers: { Range: "bytes=0-3" } });
  const resumed = await transfer(h, url, {
    headers: { Range: "bytes=4-", "If-Range": tag },
  });
  expect((await first.text()) + (await resumed.text())).toBe("0123456789");
});

test("Given 不可满足或未支持的 Range When 请求 Then 416 带总长或退回完整 200", async () => {
  const h = await harness(undefined, { objects });
  const { url } = await privateFile(h);
  for (const range of [
    "bytes=10-",
    "bytes=-0",
    "bytes=999999999999999999999999-",
  ]) {
    const response = await transfer(h, url, { headers: { Range: range } });
    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */10");
    expect(await response.text()).toBe("");
  }
  for (const range of [
    "items=0-1",
    "bytes=3-1",
    "bytes=0-1,4-5",
    "bytes=-",
    "bytes=oops",
  ]) {
    const response = await transfer(h, url, { headers: { Range: range } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-range")).toBeNull();
    expect(await response.text()).toBe("0123456789");
  }
});

test("Given 强摘要与读取票据 When HEAD、条件读取与 If-Range Then 条件先于 Range 且不返回伪分段", async () => {
  const h = await harness(undefined, { objects });
  const { url } = await privateFile(h);
  const head = await transfer(h, url, {
    method: "HEAD",
    headers: { Range: "bytes=1-2" },
  });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-length")).toBe("10");
  expect(head.headers.get("content-range")).toBeNull();
  expect(await head.text()).toBe("");
  const tag = head.headers.get("etag")!;
  for (const ifRange of [
    '"other"',
    `W/${tag}`,
    "Mon, 02 Nov 2026 00:00:00 GMT",
  ]) {
    const response = await transfer(h, url, {
      headers: { Range: "bytes=1-2", "If-Range": ifRange },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("0123456789");
  }
  const unchanged = await transfer(h, url, {
    headers: { Range: "bytes=100-", "If-None-Match": `W/${tag}` },
  });
  expect(unchanged.status).toBe(304);
  expect(await unchanged.text()).toBe("");
  const failed = await transfer(h, url, {
    headers: { Range: "bytes=1-2", "If-Match": '"other"' },
  });
  expect(failed.status).toBe(412);
  expect(await failed.text()).toBe("");
});

test("Given 撤销或字节损坏 When Range/HEAD Then 仍先检查权限与完整对象", async () => {
  const h = await harness(undefined, { objects });
  const { id, url } = await privateFile(h);
  h.revoked.add("one:a");
  for (const method of ["GET", "HEAD"]) {
    const response = await transfer(h, url, {
      method,
      headers: { Range: "bytes=100-" },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("content-range")).toBeNull();
    await response.arrayBuffer();
  }
  h.revoked.clear();
  await writeFile(path.join(h.root, "objects/bytes", id), "012345678X");
  const damaged = await transfer(h, url, { headers: { Range: "bytes=0-1" } });
  expect(damaged.status).toBe(503);
  expect(damaged.headers.get("content-range")).toBeNull();
  await damaged.arrayBuffer();
});

test("Given 四个慢速 Range 下载 When 取消一个 Then 释放流预算并可重新请求同一字节", async () => {
  const h = await harness(undefined, { objects });
  const { url } = await privateFile(h, Buffer.alloc(16 * 1024 ** 2, 65));
  const target = new URL(url);
  const local = h.url + target.pathname + target.search;
  const requests: ClientRequest[] = [];
  const responses: IncomingMessage[] = [];
  try {
    for (let n = 0; n < 4; n++) {
      const response = await new Promise<IncomingMessage>((resolve) => {
        const req = get(local, { headers: { Range: "bytes=1-" } }, (res) => {
          res.pause();
          resolve(res);
        });
        req.on("error", () => {});
        requests.push(req);
      });
      expect(response.statusCode).toBe(206);
      responses.push(response);
    }
    expect((await fetch(local)).status).toBe(429);
    responses[0]!.destroy();
    requests[0]!.destroy();
    await expect
      .poll(async () => {
        const response = await fetch(local, {
          headers: { Range: "bytes=1-2" },
        });
        const body = await response.text();
        return response.status === 206 && body === "AA";
      })
      .toBe(true);
  } finally {
    for (const response of responses) response.destroy();
    for (const req of requests) req.destroy();
  }
}, 10000);

test("Given 下载鉴权等待 When 客户端断开 Then 释放下载槽且晚到结果不发送字节", async () => {
  let blocked = false;
  let waiting = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await harness(undefined, {
    objects,
    authenticate: async () => {
      if (blocked) {
        waiting++;
        await gate;
      }
      return {
        ownerId: "one",
        deviceId: "a",
        sessionId: "s",
        region: "cn",
        expiresAt: Date.now() + 3600000,
      };
    },
  });
  const { url } = await privateFile(h);
  const target = new URL(url);
  const local = h.url + target.pathname + target.search;
  blocked = true;
  const requests = Array.from({ length: 4 }, () => {
    const req = get(local, { headers: { Range: "bytes=0-1" } });
    req.on("error", () => {});
    return req;
  });
  try {
    await expect.poll(() => waiting).toBe(4);
    expect((await fetch(local)).status).toBe(429);
    for (const req of requests) req.destroy();
    blocked = false;
    await expect
      .poll(async () => {
        const response = await fetch(local, {
          headers: { Range: "bytes=0-1" },
        });
        const text = await response.text();
        return response.status === 206 && text === "01";
      })
      .toBe(true);
  } finally {
    for (const req of requests) req.destroy();
    release();
  }
});
