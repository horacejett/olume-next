import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createServer,
  request as httpRequest,
  type ServerResponse,
} from "node:http";
import { once } from "node:events";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDeviceLinkService, type DeviceLinkOptions } from "./index.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { MediaStore } from "../../packages/device-link-relay/src/media.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
interface PutLink {
  putUrl: string;
  key: string;
  expiresAt: string;
}
interface GetLink {
  getUrl: string;
  expiresAt: string;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(
  media: DeviceLinkOptions["media"] | null = {
    publicBaseUrl: "https://media.example",
  },
  existingDirectory?: string,
) {
  const dataDirectory =
    existingDirectory ??
    (await mkdtemp(path.join(tmpdir(), "olume-account-media-")));
  if (!existingDirectory)
    cleanup.push(() => rm(dataDirectory, { recursive: true, force: true }));
  const sessions = new Map<string, CloudPrincipal>();
  const token = (
    deviceId = "desktop",
    ownerId = "owner",
    region: CloudPrincipal["region"] = "global",
  ) => {
    const value = `synthetic-${ownerId}-${deviceId}-${region}`;
    sessions.set(value, {
      ownerId,
      deviceId,
      region,
      sessionId: `session-${deviceId}`,
      expiresAt: Date.now() + 3_600_000,
    });
    return value;
  };
  const auth = token();
  let authGate: (() => Promise<void>) | undefined;
  let blobResponse: ServerResponse | undefined;
  const service = createDeviceLinkService({
    dataDirectory,
    region: "global",
    isSessionActive: (identity) =>
      [...sessions.values()].some(
        (saved) =>
          saved.ownerId === identity.ownerId &&
          saved.region === identity.region &&
          saved.deviceId === identity.deviceId &&
          saved.sessionId === identity.sessionId &&
          saved.expiresAt > Date.now(),
      ),
    media: media ?? undefined,
    maintenanceIntervalMs: 20,
    authenticate: async (value) => {
      await authGate?.();
      const principal = sessions.get(value);
      if (!principal) throw new Error("合成撤销");
      return { ...principal };
    },
  });
  const server = createServer((req, res) => {
    if (req.method === "PUT") blobResponse = res;
    void service.handleHttp(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("无测试端口");
  const origin = `http://127.0.0.1:${address.port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanup.push(close);
  const api = (route: string, body: unknown, bearer = auth, method = "POST") =>
    fetch(origin + "/api/device-link/media" + route, {
      method,
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
        "X-Forwarded-Host": "attacker.invalid",
      },
      body: JSON.stringify(body),
    });
  const local = (url: string) => {
    const parsed = new URL(url);
    return origin + parsed.pathname + parsed.search;
  };
  const presign = async (size = 10, bearer = auth): Promise<PutLink> => {
    const response = await api(
      "/presign-put",
      { size, ext: "txt", contentType: "text/plain" },
      bearer,
    );
    expect(response.status).toBe(200);
    return response.json() as Promise<PutLink>;
  };
  const get = async (key: string, bearer = auth): Promise<GetLink> => {
    const response = await api("/presign-get", { key }, bearer);
    expect(response.status).toBe(200);
    return response.json() as Promise<GetLink>;
  };
  const files = async () => {
    const root = path.join(dataDirectory, "media");
    const owners = await readdir(root).catch(() => [] as string[]);
    return (
      await Promise.all(
        owners.map(async (owner) =>
          (await readdir(path.join(root, owner))).map((name) =>
            path.join(root, owner, name),
          ),
        ),
      )
    ).flat();
  };
  const pendingUpload = async (put: PutLink) => {
    const req = httpRequest(local(put.putUrl), { method: "PUT" });
    req.on("error", () => undefined);
    req.on("response", (response) => response.resume());
    req.write("x");
    await vi.waitFor(async () =>
      expect(
        (await files()).some((file) =>
          path.basename(file).startsWith(".part-"),
        ),
      ).toBe(true),
    );
    return req;
  };
  return {
    service,
    gateAuthentication(gate?: () => Promise<void>) {
      authGate = gate;
    },
    get blobResponse() {
      return blobResponse;
    },
    sessions,
    token,
    auth,
    dataDirectory,
    close,
    api,
    local,
    presign,
    get,
    files,
    pendingUpload,
  };
}

describe("账户媒体 / 固定 v121 MediaStore 行为适配", () => {
  // 移植原 relay.test.ts 的 media relay 两项断言；来源见专项映射，内核逐字节保留。
  it("Given 固定公共地址，When 裸上传和 Range/HEAD，Then 保持原合同且 PUT 不可重放", async () => {
    const f = await fixture();
    const put = await f.presign();
    expect(
      put.putUrl.startsWith(
        "https://media.example/api/device-link/relay/blob/",
      ),
    ).toBe(true);
    expect(
      (
        await fetch(f.local(put.putUrl), {
          method: "PUT",
          headers: { "x-oss-object-acl": "private" },
          body: "hello self",
        })
      ).status,
    ).toBe(200);
    expect(
      (await fetch(f.local(put.putUrl), { method: "PUT", body: "hello self" }))
        .status,
    ).toBe(409);
    const get = await f.get(put.key);
    const full = await fetch(f.local(get.getUrl));
    expect(full.headers.get("content-type")).toBe("text/plain");
    expect(await full.text()).toBe("hello self");
    const range = await fetch(f.local(get.getUrl), {
      headers: { Range: "bytes=6-9" },
    });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe("bytes 6-9/10");
    expect(await range.text()).toBe("self");
    const head = await fetch(f.local(get.getUrl), { method: "HEAD" });
    expect(head.headers.get("content-length")).toBe("10");
    expect(await head.text()).toBe("");
    expect(
      (await fetch(f.local(get.getUrl), { headers: { Range: "bytes=20-" } }))
        .status,
    ).toBe(416);
    const tampered = new URL(get.getUrl);
    tampered.searchParams.set("sig", "0".repeat(64));
    expect((await fetch(f.local(tampered.href))).status).toBe(403);
  });

  it("Given 超过预约大小，When PUT，Then 拒绝且没有半成品", async () => {
    const f = await fixture();
    const put = await f.presign(4);
    expect(
      (
        await fetch(f.local(put.putUrl), {
          method: "PUT",
          body: "too much content",
        })
      ).status,
    ).toBe(413);
    expect((await f.api("/presign-get", { key: put.key })).status).toBe(404);
    expect(await f.files()).toEqual([]);
  });

  it("Given 无配置，Then 预签名诚实返回不支持", async () => {
    const f = await fixture(null);
    expect(
      (
        await f.api("/presign-put", {
          size: 10,
          ext: "txt",
          contentType: "text/plain",
        })
      ).status,
    ).toBe(501);
    expect(await f.files()).toEqual([]);
  });

  it("Given 同账户其他设备与不同账户，Then 仅同账户能重新预签名且自报 owner 无效", async () => {
    const f = await fixture();
    const put = await f.presign();
    await fetch(f.local(put.putUrl), { method: "PUT", body: "hello self" });
    const phone = f.token("phone");
    const outsider = f.token("other", "another");
    const get = await f.get(put.key, phone);
    expect(await (await fetch(f.local(get.getUrl))).text()).toBe("hello self");
    expect(
      (
        await f.api(
          "/presign-get",
          { key: put.key, ownerId: "owner" },
          outsider,
        )
      ).status,
    ).toBe(404);
    expect((await f.api("", { key: put.key }, outsider, "DELETE")).status).toBe(
      200,
    );
    expect(
      (
        await f.api(
          "/presign-get",
          { key: put.key },
          f.token("cn", "owner", "cn"),
        )
      ).status,
    ).toBe(401);
    expect((await fetch(f.local(get.getUrl))).status).toBe(200);
    const otherPut = await f.presign(10, outsider);
    const swapped = new URL(put.putUrl);
    swapped.searchParams.set(
      "ticket",
      new URL(otherPut.putUrl).searchParams.get("ticket")!,
    );
    expect(
      (await fetch(f.local(swapped.href), { method: "PUT", body: "x" })).status,
    ).toBe(403);
    expect(
      (await fetch(f.local(get.getUrl), { method: "PUT", body: "x" })).status,
    ).toBe(403);
  });

  it.each([
    "ownerId",
    "deviceId",
    "sessionId",
    "region",
    "expiresAt",
    "revoked",
  ])("Given 签发会话 %s 变化，Then 裸链接拒绝", async (field) => {
    const f = await fixture();
    const put = await f.presign();
    const original = f.sessions.get(f.auth)!;
    if (field === "revoked") f.sessions.delete(f.auth);
    else
      f.sessions.set(f.auth, {
        ...original,
        [field]:
          field === "expiresAt"
            ? Date.now() - 1
            : field === "region"
              ? "cn"
              : "changed",
      });
    expect(
      (await fetch(f.local(put.putUrl), { method: "PUT", body: "x" })).status,
    ).toBe(403);
    expect(await f.files()).toEqual([]);
  });

  it.each(["abort", "delete", "revoke", "shutdown"])(
    "Given 在途上传，When %s，Then 清理临时文件且不会迟到提交",
    async (action) => {
      const f = await fixture();
      const put = await f.presign();
      const req = await f.pendingUpload(put);
      if (action === "abort") req.destroy();
      if (action === "delete")
        expect(
          (await f.api("", { key: put.key }, f.auth, "DELETE")).status,
        ).toBe(200);
      if (action === "revoke") f.sessions.delete(f.auth);
      if (action === "shutdown") await f.close();
      await vi.waitFor(async () => expect(await f.files()).toEqual([]));
      if (action !== "shutdown") {
        expect(
          (await f.api("/presign-get", { key: put.key }, f.token())).status,
        ).toBe(404);
        const fresh = await f.presign();
        expect(
          (await fetch(f.local(fresh.putUrl), { method: "PUT", body: "new" }))
            .status,
        ).toBe(200);
      }
      req.destroy();
    },
  );

  it("Given 上传已返回 200，When 立即停机再恢复，Then 成功对象和内容仍存在", async () => {
    const f = await fixture();
    const put = await f.presign();
    const response = await fetch(f.local(put.putUrl), {
      method: "PUT",
      body: "hello self",
    });
    expect(response.status).toBe(200);
    await f.close();
    const restored = await fixture(
      { publicBaseUrl: "https://media.example" },
      f.dataDirectory,
    );
    const get = await restored.get(put.key);
    expect(await (await fetch(restored.local(get.getUrl))).text()).toBe(
      "hello self",
    );
  });

  it.each(["commit", "shutdown", "revoke", "delete"])(
    "Given 文件落盘但最终鉴权挂起，When %s，Then 未提前返回成功且取消无迟到对象",
    async (action) => {
      const f = await fixture();
      const put = await f.presign();
      const entered = deferred();
      const release = deferred();
      const original = MediaStore.prototype.handleBlobRequest;
      vi.spyOn(MediaStore.prototype, "handleBlobRequest").mockImplementation(
        async function (this: MediaStore, req, res, url) {
          await original.call(this, req, res, url);
          if (req.method === "PUT")
            f.gateAuthentication(async () => {
              entered.resolve();
              await release.promise;
            });
        },
      );
      const upload = fetch(f.local(put.putUrl), {
        method: "PUT",
        body: "hello self",
      }).then(
        (response) => response.status,
        () => 0,
      );
      let closing: Promise<void> | undefined;
      let deleting: Promise<Response> | undefined;
      try {
        await entered.promise;
        expect(f.blobResponse?.headersSent).toBe(false);
        // 原内核已经完成两个文件；对外成功仍须等待账户最终复核。
        expect(
          (await f.files()).map((file) => path.basename(file)).sort(),
        ).toEqual([put.key, put.key + ".meta.json"].sort());
        f.gateAuthentication();
        expect((await f.api("/presign-get", { key: put.key })).status).toBe(
          404,
        );
        if (action === "shutdown") closing = f.close();
        if (action === "revoke") f.sessions.delete(f.auth);
        if (action === "delete") {
          deleting = f.api("", { key: put.key }, f.auth, "DELETE");
          await once(f.blobResponse!, "close");
        }
        release.resolve();
        const status = await upload;
        if (action === "commit") {
          expect(status).toBe(200);
          await f.close();
          const restored = await fixture(
            { publicBaseUrl: "https://media.example" },
            f.dataDirectory,
          );
          const get = await restored.get(put.key);
          expect(await (await fetch(restored.local(get.getUrl))).text()).toBe(
            "hello self",
          );
        } else {
          expect([0, 403]).toContain(status);
          await closing;
          if (deleting) expect((await deleting).status).toBe(200);
          await vi.waitFor(async () => expect(await f.files()).toEqual([]));
        }
      } finally {
        f.gateAuthentication();
        release.resolve();
        await upload;
        await closing;
        await deleting;
      }
    },
  );

  it.each(["shutdown", "revoke"])(
    "Given 维护鉴权跨越上传成功边界，When %s，Then 迟到维护结果不删除已确认对象",
    async (action) => {
      const f = await fixture();
      const put = await f.presign();
      const req = await f.pendingUpload(put);
      const entered = deferred();
      const release = deferred();
      let checks = 0;
      f.gateAuthentication(async () => {
        checks++;
        if (checks === 1) {
          entered.resolve();
          await release.promise;
        }
      });
      let closing: Promise<void> | undefined;
      try {
        await entered.promise;
        const response = once(req, "response");
        req.end("hello");
        expect((await response)[0].statusCode).toBe(200);
        if (action === "revoke") f.sessions.delete(f.auth);
        closing = f.close();
        release.resolve();
        await closing;
        const restored = await fixture(
          { publicBaseUrl: "https://media.example" },
          f.dataDirectory,
        );
        const get = await restored.get(put.key);
        expect(await (await fetch(restored.local(get.getUrl))).text()).toBe(
          "xhello",
        );
      } finally {
        release.resolve();
        await closing;
        req.destroy();
      }
    },
  );

  it("Given owner/global 预约预算，Then 并发不可超卖，删除释放且跨账户仍隔离", async () => {
    const f = await fixture({
      publicBaseUrl: "https://media.example",
      maxOwnerBytes: 10,
      maxTotalBytes: 15,
      maxObjectBytes: 10,
    });
    const put = await f.presign();
    expect(
      (
        await f.api("/presign-put", {
          size: 1,
          ext: "txt",
          contentType: "text/plain",
        })
      ).status,
    ).toBe(507);
    const other = f.token("phone", "other");
    const attempts = await Promise.all(
      [1, 2].map(() =>
        f.api(
          "/presign-put",
          { size: 5, ext: "txt", contentType: "text/plain" },
          other,
        ),
      ),
    );
    expect(attempts.map((response) => response.status).sort()).toEqual([
      200, 507,
    ]);
    await f.api("", { key: put.key }, f.auth, "DELETE");
    expect(
      (await fetch(f.local(put.putUrl), { method: "PUT", body: "x" })).status,
    ).toBe(403);
    await f.presign();
  });

  it("Given 重启，Then 文件和总预算恢复，旧链接与预约失效，重新签名可 Range", async () => {
    const options = {
      publicBaseUrl: "https://media.example",
      maxOwnerBytes: 20,
      maxTotalBytes: 12,
    };
    const f = await fixture(options);
    const put = await f.presign();
    await fetch(f.local(put.putUrl), { method: "PUT", body: "hello self" });
    const get = await f.get(put.key);
    const pending = await f.presign(2);
    await f.close();
    const restored = await fixture(options, f.dataDirectory);
    expect((await fetch(restored.local(get.getUrl))).status).toBe(403);
    expect(
      (
        await fetch(restored.local(pending.putUrl), {
          method: "PUT",
          body: "xx",
        })
      ).status,
    ).toBe(403);
    const fresh = await restored.get(put.key);
    expect(
      await (
        await fetch(restored.local(fresh.getUrl), {
          headers: { Range: "bytes=-4" },
        })
      ).text(),
    ).toBe("self");
    const outsider = restored.token("phone", "other");
    expect(
      (
        await restored.api(
          "/presign-put",
          { size: 3, ext: "txt", contentType: "text/plain" },
          outsider,
        )
      ).status,
    ).toBe(507);
    await restored.presign(2, outsider);
    const contents = await Promise.all(
      (await restored.files()).map((file) => readFile(file, "utf8")),
    );
    expect(contents.join("\n")).not.toContain(f.auth);
    expect(contents.join("\n")).not.toContain(
      new URL(get.getUrl).searchParams.get("ticket"),
    );
  });

  it("Given 链接/对象过期与遗留文件，Then 定期清理并释放预算", async () => {
    let now = Date.now();
    const f = await fixture({
      publicBaseUrl: "https://media.example",
      now: () => now,
      urlTtlMs: 1000,
      objectTtlMs: 2000,
      maxOwnerBytes: 20,
    });
    const put = await f.presign();
    await fetch(f.local(put.putUrl), { method: "PUT", body: "hello self" });
    const get = await f.get(put.key);
    const reserved = await f.presign();
    const dir = path.dirname((await f.files())[0]!);
    const orphan = path.join(dir, ".part-synthetic-orphan");
    await writeFile(orphan, "x");
    await utimes(orphan, new Date(now - 10_000), new Date(now - 10_000));
    now += 70_000;
    expect((await fetch(f.local(get.getUrl))).status).toBe(403);
    expect(
      (await fetch(f.local(reserved.putUrl), { method: "PUT", body: "x" }))
        .status,
    ).toBe(403);
    await vi.waitFor(async () => expect(await f.files()).toEqual([]));
    await f.presign(20);
  });

  it("Given 共享任务、无效参数或未认证，Then 保留明确失败而不冒充支持", async () => {
    const f = await fixture();
    for (const size of [0, -1, 1.5, "1"])
      expect(
        (
          await f.api("/presign-put", {
            size,
            ext: "txt",
            contentType: "text/plain",
          })
        ).status,
      ).toBe(400);
    expect(
      (
        await f.api("/presign-put", {
          size: 1,
          ext: "txt",
          contentType: "text/plain",
          sharedTaskId: "shared",
        })
      ).status,
    ).toBe(501);
    expect((await f.api("/presign-put", {}, "missing")).status).toBe(401);
    expect((await f.api("/presign-get", { key: "../../unsafe" })).status).toBe(
      400,
    );
    expect(
      (await f.api("", { key: "../../unsafe" }, f.auth, "DELETE")).status,
    ).toBe(400);
  });

  it.each([
    "http://media.example",
    "https://user:secret@media.example",
    "https://media.example/path",
    "https://media.example/?token=x",
  ])("Given 无效公共地址 %s，Then 启动拒绝", async (publicBaseUrl) => {
    await expect(fixture({ publicBaseUrl })).rejects.toThrow(
      "媒体公共地址必须是无路径和凭据的 HTTPS origin",
    );
  });

  it("Given 在途预约占满预算，Then 并发 PUT 不覆盖且过大声明不落盘", async () => {
    const f = await fixture({
      publicBaseUrl: "https://media.example",
      maxObjectBytes: 10,
      maxTotalBytes: 15,
    });
    expect(
      (
        await f.api("/presign-put", {
          size: 11,
          ext: "txt",
          contentType: "text/plain",
        })
      ).status,
    ).toBe(413);
    const put = await f.presign();
    const req = await f.pendingUpload(put);
    expect(
      (await fetch(f.local(put.putUrl), { method: "PUT", body: "x" })).status,
    ).toBe(409);
    expect(
      (
        await f.api(
          "/presign-put",
          { size: 6, ext: "txt", contentType: "text/plain" },
          f.token("other", "other"),
        )
      ).status,
    ).toBe(507);
    req.destroy();
    await vi.waitFor(async () => expect(await f.files()).toEqual([]));
    await f.presign();
  });

  it("Given chunked 超额上传，Then 断流清理后可重新申请", async () => {
    const f = await fixture();
    const put = await f.presign(4);
    const req = await f.pendingUpload(put);
    const closed = new Promise<void>((resolve) => req.once("close", resolve));
    req.end("more than reserved");
    await closed;
    await vi.waitFor(async () => expect(await f.files()).toEqual([]));
    expect((await f.api("/presign-get", { key: put.key })).status).toBe(404);
    await f.presign();
  });

  it("Given 客户端中止下载，Then 文件保留且后续 Range 可用", async () => {
    const f = await fixture();
    const put = await f.presign(16 * 1024 * 1024);
    expect(
      (
        await fetch(f.local(put.putUrl), {
          method: "PUT",
          body: Buffer.alloc(16 * 1024 * 1024, 1),
        })
      ).status,
    ).toBe(200);
    const get = await f.get(put.key);
    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(f.local(get.getUrl), (response) => {
        response.once("error", () => undefined);
        response.once("data", () => {
          response.destroy();
          resolve();
        });
      });
      req.once("error", reject);
      req.end();
    });
    const next = await f.get(put.key);
    const range = await fetch(f.local(next.getUrl), {
      headers: { Range: "bytes=-4" },
    });
    expect(range.status).toBe(206);
    expect(Buffer.from(await range.arrayBuffer())).toEqual(Buffer.alloc(4, 1));
  });
});
