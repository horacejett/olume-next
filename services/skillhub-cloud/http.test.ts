import { afterEach, describe, expect, it } from "vitest";
import { createServer, request as httpRequest } from "node:http";
import { z } from "zod";
import { mkdtemp, mkdir, cp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  skillHubBackupContract,
  validateSkillHubBackup,
  validateSkillHubBackupInventory,
} from "./backup.ts";
import { createSkillHub } from "./index.ts";
import {
  fixture,
  bytes,
  review,
  cleanupSkillFixtures,
} from "./testFixtures.ts";

const services: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of services.splice(0)) await close();
  await cleanupSkillFixtures();
});
async function serverFixture() {
  const f = await fixture();
  await f.repo.close();
  let service: ReturnType<typeof createSkillHub>;
  let dropCommit = false;
  const server = createServer((request, response) => {
    if (dropCommit && request.url === "/api/skills-hub/skills/publish/commit") {
      dropCommit = false;
      response.end = (() => {
        response.destroy();
        return response;
      }) as typeof response.end;
    }
    void service.handle(request, response).then((handled) => {
      if (!handled) {
        response.writeHead(404);
        response.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("未获得合成监听端口");
  const origin = `http://127.0.0.1:${address.port}`;
  const open = () =>
    createSkillHub({
      ...f.options,
      publicBaseUrl: origin,
      allowLoopbackHttp: true,
    });
  service = open();
  services.push(async () => {
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const request = (route: string, token = "one", body?: unknown) =>
    fetch(origin + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  async function publish(
    version: string,
    presentation: { displayName: string; summary: string; description: string },
  ) {
    const initialized = await request(
      "/api/skills-hub/skills/publish/init",
      "one",
      { slug: "test-skill", version },
    );
    expect(initialized.status).toBe(200);
    const input = z
      .object({
        ossKey: z.string(),
        nextVersion: z.string(),
        uploadUrl: z.string(),
      })
      .parse(await initialized.json());
    expect(
      (
        await fetch(input.uploadUrl, {
          method: "PUT",
          body: new Uint8Array(await bytes(version)),
        })
      ).status,
    ).toBe(200);
    const committed = await request(
      "/api/skills-hub/skills/publish/commit",
      "one",
      {
        ossKey: input.ossKey,
        slug: "test-skill",
        version: input.nextVersion,
        ...presentation,
        ...(version === "1.0.0" ? { visibility: "public", tags: [] } : {}),
      },
    );
    expect(committed.status).toBe(200);
    return z
      .object({
        releaseId: z.string(),
        version: z.string(),
        status: z.string(),
      })
      .parse(await committed.json());
  }
  return {
    f,
    request,
    origin,
    publish,
    get service() {
      return service;
    },
    restart: async () => {
      await service.close();
      service = open();
    },
    dropNextCommit: () => {
      dropCommit = true;
    },
  };
}

describe("SkillHub 实际 HTTP 发布/读取合同", () => {
  it("按完整备份合同冷复制并换会话后，旧 URL 失效而新下载仍是获批原字节", async () => {
    const f = await serverFixture();
    const first = await f.publish("1.0.0", {
      displayName: "冷恢复",
      summary: "已批准",
      description: "备份原字节",
    });
    review(f.service.repository, first.releaseId, "approved");
    const old = z
      .object({ url: z.string() })
      .parse(
        await (
          await f.request(
            "/api/skills-hub/skills/test-skill/download?scope=market",
            "two",
          )
        ).json(),
      );
    const snapshot = f.service.repository.snapshot();
    await f.service.close();
    const destination = await mkdtemp(
      path.join(os.tmpdir(), "olume-skill-http-cold-"),
    );
    services.push(async () => {
      await rm(destination, { recursive: true, force: true });
    });
    const contract = skillHubBackupContract(snapshot, f.f.options);
    validateSkillHubBackupInventory(snapshot, f.f.options, contract.required);
    for (const name of contract.required) {
      await mkdir(path.dirname(path.join(destination, name)), {
        recursive: true,
      });
      await cp(
        path.join(f.f.options.dataDir, name),
        path.join(destination, name),
      );
    }
    await validateSkillHubBackup(snapshot, f.f.options, (id) =>
      readFile(path.join(destination, "objects", `${id}.zip`)),
    );
    f.f.options.dataDir = destination;
    f.f.principals.set("two", {
      ...f.f.principals.get("two")!,
      sessionId: "new-cold-session",
    });
    await f.restart();
    expect((await fetch(old.url)).status).toBe(403);
    const renewed = z
      .object({ url: z.string() })
      .parse(
        await (
          await f.request(
            "/api/skills-hub/skills/test-skill/download?scope=market",
            "two",
          )
        ).json(),
      );
    expect(Buffer.from(await (await fetch(renewed.url)).arrayBuffer())).toEqual(
      await bytes("1.0.0"),
    );
    expect(f.service.repository.snapshot().skills[0].marketReleaseId).toBe(
      first.releaseId,
    );
  });

  it("签名下载交付原字节，重启后旧 PUT/GET 失效但新目录下载正常", async () => {
    const f = await serverFixture();
    const first = await f.publish("1.0.0", {
      displayName: "技能",
      summary: "摘要",
      description: "说明",
    });
    review(f.service.repository, first.releaseId, "approved");
    const response = await f.request(
      "/api/skills-hub/skills/test-skill/download?scope=market",
      "two",
    );
    const info = z
      .object({ url: z.string(), fileSize: z.number(), zipSha256: z.string() })
      .parse(await response.json());
    const downloaded = await fetch(info.url);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(
      await bytes("1.0.0"),
    );
    const initialized = await f.request(
      "/api/skills-hub/skills/publish/init",
      "one",
      { slug: "another" },
    );
    const upload = z
      .object({ uploadUrl: z.string() })
      .parse(await initialized.json());
    await f.restart();
    expect((await fetch(info.url)).status).toBe(403);
    expect(
      (
        await fetch(upload.uploadUrl, {
          method: "PUT",
          body: new Uint8Array(await bytes()),
        })
      ).status,
    ).toBe(403);
    const renewed = z
      .object({ url: z.string() })
      .parse(
        await (
          await f.request(
            "/api/skills-hub/skills/test-skill/download?scope=market",
            "two",
          )
        ).json(),
      );
    expect((await fetch(renewed.url)).status).toBe(200);
  });

  it("票据篡改、跨资源复用、到期和会话撤销均不能交付对象", async () => {
    const f = await serverFixture();
    const first = await f.publish("1.0.0", {
      displayName: "技能",
      summary: "摘要",
      description: "说明",
    });
    review(f.service.repository, first.releaseId, "approved");
    const info = z
      .object({ url: z.string() })
      .parse(
        await (
          await f.request(
            "/api/skills-hub/skills/test-skill/download?scope=market",
            "two",
          )
        ).json(),
      );
    const tampered = new URL(info.url);
    const ticket = tampered.searchParams.get("ticket")!;
    tampered.searchParams.set(
      "ticket",
      (ticket[0] === "a" ? "b" : "a") + ticket.slice(1),
    );
    expect((await fetch(tampered)).status).toBe(403);
    const wrongId = new URL(info.url);
    wrongId.pathname = wrongId.pathname.replace(
      first.releaseId,
      "00000000-0000-4000-8000-000000000000",
    );
    expect((await fetch(wrongId)).status).toBe(403);
    f.f.revoked.add("session-two");
    expect((await fetch(info.url)).status).toBe(401);
    f.f.revoked.clear();
    f.f.advance(5 * 60_000 + 1);
    expect((await fetch(info.url)).status).toBe(403);
  });

  it("旧拒绝 attempt 的 native 票据不能读到同版本新 attempt，公共拒绝/撤回版本不能混入", async () => {
    const f = await serverFixture();
    const first = await f.publish("1.0.0", {
      displayName: "旧待审",
      summary: "旧",
      description: "旧",
    });
    const old = z
      .object({ url: z.string() })
      .parse(
        await (
          await f.request("/api/skills-hub/skills/test-skill/download")
        ).json(),
      );
    review(f.service.repository, first.releaseId, "rejected");
    const second = await f.publish("1.0.0", {
      displayName: "新批准",
      summary: "新",
      description: "新",
    });
    expect(second.releaseId).not.toBe(first.releaseId);
    review(f.service.repository, second.releaseId, "approved");
    expect((await fetch(old.url)).status).toBe(403);
    const visible = z
      .object({ displayName: z.string() })
      .parse(
        await (
          await f.request(
            "/api/skills-hub/skills/test-skill?scope=market",
            "two",
          )
        ).json(),
      );
    expect(visible.displayName).toBe("新批准");
    const current = z
      .object({ url: z.string() })
      .parse(
        await (
          await f.request(
            "/api/skills-hub/skills/test-skill/download?scope=market",
            "two",
          )
        ).json(),
      );
    review(f.service.repository, second.releaseId, "revoked");
    expect((await fetch(current.url)).status).toBe(404);
    expect(
      (
        await f.request("/api/skills-hub/skills/publish/init", "one", {
          slug: "test-skill",
          version: "1.0.0",
        })
      ).status,
    ).toBe(409);
  });

  it("commit 回执网络丢失后，持久 ossKey 经重启回读不重复提审", async () => {
    const f = await serverFixture();
    const input = z
      .object({
        ossKey: z.string(),
        nextVersion: z.string(),
        uploadUrl: z.string(),
      })
      .parse(
        await (
          await f.request("/api/skills-hub/skills/publish/init", "one", {
            slug: "test-skill",
          })
        ).json(),
      );
    expect(
      (
        await fetch(input.uploadUrl, {
          method: "PUT",
          body: new Uint8Array(await bytes()),
        })
      ).status,
    ).toBe(200);
    const body = {
      ossKey: input.ossKey,
      slug: "test-skill",
      version: input.nextVersion,
      visibility: "public",
      tags: [],
    };
    f.dropNextCommit();
    await expect(
      f.request("/api/skills-hub/skills/publish/commit", "one", body),
    ).rejects.toThrow();
    const id = f.service.repository.snapshot().releases[0].id;
    await f.restart();
    expect(
      await (
        await f.request("/api/skills-hub/skills/publish/commit", "one", body)
      ).json(),
    ).toMatchObject({ releaseId: id, status: "pending" });
    expect(f.service.repository.snapshot().releases).toHaveLength(1);
  });

  it("停机主动中断尚未结束的上传请求并清理临时对象", async () => {
    const f = await serverFixture();
    const input = z.object({ uploadUrl: z.string() }).parse(
      await (
        await f.request("/api/skills-hub/skills/publish/init", "one", {
          slug: "test-skill",
        })
      ).json(),
    );
    const request = httpRequest(input.uploadUrl, { method: "PUT" });
    request.on("error", () => {});
    const closed = new Promise<void>((resolve) =>
      request.once("close", resolve),
    );
    request.write(await bytes());
    // 等服务端确实创建未完成对象，再停机；客户端 close 经 TCP 异步传播。
    const objects = path.join(f.f.dataDir, "objects");
    await expect
      .poll(async () =>
        (await readdir(objects)).some((name) => name.endsWith(".tmp")),
      )
      .toBe(true);
    await f.service.close();
    await closed;
    expect(request.destroyed).toBe(true);
    expect(await readdir(objects)).toEqual([]);
    await f.restart();
    expect(f.service.repository.snapshot().releases).toEqual([]);
  });

  it("没有鉴权、组织写入、自报审核与未实现端点不会返回成功", async () => {
    const f = await serverFixture();
    expect((await fetch(f.origin + "/api/skills-hub/skills")).status).toBe(401);
    expect(
      (
        await f.request("/api/skills-hub/admin/review", "one", {
          decision: "approved",
        })
      ).status,
    ).toBe(404);
    expect((await f.request("/api/skills-hub/auto-install")).status).toBe(404);
    f.f.memberships.set("account-one", { id: "member-one", kind: "org" });
    expect(
      (
        await f.request("/api/skills-hub/skills/publish/init", "one", {
          slug: "test-skill",
        })
      ).status,
    ).toBe(403);
  });

  it("批准 v1 后提审 v2 的私有元数据不提前出现在公共详情、列表或搜索", async () => {
    const f = await serverFixture();
    const publicText = {
      displayName: "已批准名称",
      summary: "已批准摘要",
      description: "已批准说明",
    };
    const privateText = {
      displayName: "待审私有名称",
      summary: "待审私有摘要",
      description: "待审私有说明",
    };
    const first = await f.publish("1.0.0", publicText);
    review(f.service.repository, first.releaseId, "approved");
    const before = await (
      await f.request("/api/skills-hub/skills/test-skill?scope=market", "two")
    ).json();
    f.f.advance(10_000);
    const second = await f.publish("2.0.0", privateText);
    for (const rejected of [false, true]) {
      if (rejected) review(f.service.repository, second.releaseId, "rejected");
      const detail = await (
        await f.request("/api/skills-hub/skills/test-skill?scope=market", "two")
      ).json();
      expect(detail).toMatchObject({
        ...publicText,
        version: "1.0.0",
        updatedAt: before.updatedAt,
      });
      const listing = await (
        await f.request("/api/skills-hub/skills?scope=market", "two")
      ).json();
      expect(listing.items[0]).toMatchObject(publicText);
      expect(JSON.stringify(listing)).not.toContain("待审私有");
      const search = await (
        await f.request(
          `/api/skills-hub/skills?scope=market&q=${encodeURIComponent("待审私有")}`,
          "two",
        )
      ).json();
      expect(search).toMatchObject({ items: [], total: 0 });
      const own = await (
        await f.request("/api/skills-hub/skills/test-skill", "one")
      ).json();
      expect(own).toMatchObject(privateText);
    }
  });
});
