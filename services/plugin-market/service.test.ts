import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import os from "node:os";
import { sendReviewCommand } from "./review-control.ts";
import {
  marketClientCompatibility,
  supportsMarketRelease,
} from "./clientCompatibility.ts";
import { statSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createPluginMarket, type PluginMarketOptions } from "./index.ts";
import {
  assertPluginMarketRestorePreservesSecurity,
  validatePluginMarketBackup,
  validatePluginMarketBackupEntries,
} from "./backup.ts";
import { packageBytes } from "./testFixtures.ts";
import { packageHash } from "./package.ts";
import * as wire from "./upstream/pluginContributionContract.js";
import {
  parseListPluginsResponse,
  parseGetPluginResponse,
  parsePluginDownloadResponse,
} from "./upstream/protocol/src/delivery.js";

let directory: string;
let service: ReturnType<typeof createPluginMarket>;
let server: Server;
let origin: string;
let clock: number;
let options: PluginMarketOptions;
let revoked: Set<string>;
let profileUnavailable: boolean;

beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "olume-market-"));
  clock = Date.parse("2026-11-03T00:00:00.000Z");
  revoked = new Set();
  profileUnavailable = false;
  server = createServer(
    (request, response) =>
      void service.handle(request, response).then((handled) => {
        if (!handled) {
          response.writeHead(404);
          response.end();
        }
      }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("测试端口未就绪");
  origin = `http://127.0.0.1:${address.port}`;
  options = {
    dataDir: directory,
    region: "cn",
    authority: "https://auth.example.test",
    publicBaseUrl: origin,
    allowLoopbackHttp: true,
    now: () => clock,
    async authenticate(token) {
      if (!["alice", "bob", "carol"].includes(token) || revoked.has(token))
        throw Object.assign(Error("未授权"), { status: 401 });
      return {
        ownerId: token,
        region: "cn",
        sessionId: `session-${token}`,
        deviceId: `device-${token}`,
        expiresAt: clock + 3600_000,
      };
    },
    readSubject: (principal) => `membership-${principal.ownerId}`,
    async readAccountProfile(principal) {
      if (revoked.has(principal.ownerId))
        throw Object.assign(Error("已撤销"), { status: 401 });
      if (profileUnavailable)
        throw Object.assign(Error("暂不可用"), { status: 503 });
      return {
        ownerId: principal.ownerId,
        region: "cn",
        displayName: `真实昵称-${principal.ownerId}`,
        avatarUrl: null,
      };
    },
  };
  service = createPluginMarket(options);
});
afterEach(async () => {
  await service.close();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  rmSync(directory, { recursive: true, force: true });
});
function request(
  route: string,
  method = "GET",
  body?: unknown,
  owner = "alice",
  headers: Record<string, string> = {},
) {
  return fetch(origin + route, {
    method,
    headers: {
      Authorization: `Bearer ${owner}`,
      "x-olume-version": "0.1.121",
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function prepare(
  bytes: Buffer,
  version = "1.0.0",
  pluginId: string | null = null,
  key = randomUUID(),
  owner = "alice",
  ghostId = "hello-market",
) {
  const input: wire.ContributionRequest = {
    sizeBytes: bytes.length,
    sha256: packageHash(bytes),
    source: "manual",
    target: { pluginId, ghostId, version, expectedRelease: null },
  };
  const response = await request(
    "/api/plugin-contributions/prepare",
    "POST",
    input,
    owner,
    { "Idempotency-Key": key },
  );
  expect([200, 201]).toContain(response.status);
  return {
    prepared: wire.preparedResponse.parse(await response.json()),
    input,
    key,
    status: response.status,
  };
}
async function upload(
  prepared: ReturnType<typeof wire.preparedResponse.parse>,
  bytes: Buffer,
) {
  expect(prepared.upload).not.toBeNull();
  return fetch(prepared.upload!.putUrl, {
    method: "PUT",
    headers: prepared.upload!.headers,
    body: new Uint8Array(bytes),
  });
}
async function operation(id: string, owner = "alice") {
  const response = await request(
    `/api/plugin-contributions/operations/${id}`,
    "GET",
    undefined,
    owner,
  );
  expect(response.status).toBe(200);
  return wire.contributionOperation.parse(await response.json());
}
async function submit(
  fields: Record<string, unknown> = {},
  pluginId: string | null = null,
  owner = "alice",
) {
  const bytes = await packageBytes(fields);
  const version = typeof fields.version === "string" ? fields.version : "1.0.0";
  const ghostId = typeof fields.id === "string" ? fields.id : "hello-market";
  const { prepared } = await prepare(
    bytes,
    version,
    pluginId,
    undefined,
    owner,
    ghostId,
  );
  expect((await upload(prepared, bytes)).status).toBe(200);
  const response = await request(
    `/api/plugin-contributions/operations/${prepared.operationId}/commit`,
    "POST",
    {},
    owner,
  );
  expect(response.status).toBe(202);
  wire.commitResponse.parse(await response.json());
  const result = await operation(prepared.operationId, owner);
  expect(result.status).toBe("succeeded");
  return { result, bytes, receipt: result.receipt!, prepared };
}
async function market() {
  const response = await request("/api/plugins?scope=all");
  expect(response.status).toBe(200);
  return parseListPluginsResponse(await response.json(), {
    developmentObjectOrigin: origin,
  });
}
function approve(receipt: NonNullable<wire.ContributionOperation["receipt"]>) {
  service.review({
    pluginId: receipt.pluginId,
    releaseId: receipt.releaseId,
    expectedRelease: receipt.releaseRevision,
    actor: "local-reviewer",
    decision: "approved",
    reason: null,
  });
}
function list(receipt: NonNullable<wire.ContributionOperation["receipt"]>) {
  service.setListing({
    pluginId: receipt.pluginId,
    releaseId: receipt.releaseId,
    actor: "local-reviewer",
    reason: null,
  });
}
async function errorCode(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

describe("个人社区投稿 HTTP 行为", () => {
  it.skipIf(process.platform === "win32")(
    "公开分类由运营按已批准版本设置，联合校验两种目录响应及历史兼容版本",
    async () => {
      const { receipt } = await submit({ marketCategory: "development" });
      const socketPath = await service.startReviewControl();
      const listing = {
        action: "listing",
        pluginId: receipt.pluginId,
        releaseId: receipt.releaseId,
        marketCategory: "creative",
        actor: "reviewer",
        reason: null,
      } as const;
      const detailPath = `/api/plugins/${receipt.pluginId}`;
      await expect(sendReviewCommand(socketPath, listing)).rejects.toThrow(
        "RELEASE_UNAVAILABLE",
      );
      expect((await market()).plugins).toHaveLength(0);
      expect((await request(detailPath)).status).toBe(404);

      approve(receipt);
      expect((await market()).plugins).toHaveLength(0);
      list(receipt);
      expect((await market()).plugins[0]).not.toHaveProperty("marketCategory");
      await sendReviewCommand(socketPath, listing);
      expect((await market()).plugins[0].marketCategory).toBe("creative");

      const next = await submit(
        {
          version: "2.0.0",
          minCindyVersion: "0.1.166",
          releaseNotes: "合成发行说明",
        },
        receipt.pluginId,
      );
      expect((await market()).plugins[0].marketCategory).toBe("creative");
      approve(next.receipt);
      await sendReviewCommand(socketPath, {
        ...listing,
        releaseId: next.receipt.releaseId,
        marketCategory: "knowledge",
      });
      const modern = await request(detailPath, "GET", undefined, "bob", {
        "x-olume-version": "0.1.166",
      });
      expect(modern.status).toBe(200);
      const expected = { developmentObjectOrigin: origin };
      const modernDetail = parseGetPluginResponse(await modern.json(), expected);
      expect(modernDetail.plugin.marketCategory).toBe("knowledge");
      expect(modernDetail.plugin.currentRelease.id).toBe(next.receipt.releaseId);
      const modernMarket = await request("/api/plugins", "GET", undefined, "bob", {
        "x-olume-version": "0.1.166",
      });
      expect(modernMarket.status).toBe(200);
      expect(
        parseListPluginsResponse(await modernMarket.json(), expected).plugins[0]
          .marketCategory,
      ).toBe("knowledge");
      const legacy = await fetch(origin + detailPath, {
        headers: { Authorization: "Bearer bob", "x-cindy-version": "0.1.121" },
      });
      expect(legacy.status).toBe(200);
      const legacyDetail = parseGetPluginResponse(await legacy.json(), expected);
      expect(legacyDetail.plugin.marketCategory).toBe("creative");
      expect(legacyDetail.plugin.currentRelease.id).toBe(receipt.releaseId);
      expect((await market()).plugins[0].marketCategory).toBe("creative");

      await service.close();
      service = createPluginMarket(options);
      expect((await market()).plugins[0].marketCategory).toBe("creative");
      service.setListing({ ...listing, releaseId: null, marketCategory: undefined });
      expect((await market()).plugins).toHaveLength(0);
      expect((await request(detailPath)).status).toBe(404);
      list(receipt);
      expect((await market()).plugins[0].marketCategory).toBe("creative");
      service.revoke({
        pluginId: receipt.pluginId,
        releaseId: receipt.releaseId,
        expectedRelease: receipt.releaseRevision,
        actor: "reviewer",
        reason: "合成撤回",
      });
      expect((await market()).plugins).toHaveLength(0);
      expect((await request(detailPath)).status).toBe(404);
    },
  );

  it.skipIf(!process.env.OLUME_TEST_PRE_CATEGORY_BUNDLE)(
    "旧发布包可读取分类后的原库并继续写入，升级后分类和新写入均保留",
    async () => {
      const { receipt } = await submit();
      approve(receipt);
      service.setListing({
        pluginId: receipt.pluginId,
        releaseId: receipt.releaseId,
        actor: "reviewer",
        reason: null,
        marketCategory: "creative",
      });
      const {
        createPluginMarket: createOldMarket,
        parseListPluginsResponse: parseOldMarket,
      } = await import(process.env.OLUME_TEST_PRE_CATEGORY_BUNDLE!);
      const modern = await request("/api/plugins");
      const readOld = parseOldMarket(await modern.json(), {
        developmentObjectOrigin: origin,
      });
      expect(readOld.plugins[0]).toMatchObject({ id: receipt.pluginId });
      expect(readOld.plugins[0]).not.toHaveProperty("marketCategory");
      await service.close();
      service = createOldMarket(options);
      expect((await market()).plugins[0]).not.toHaveProperty("marketCategory");
      const oldWrite = await submit({ id: "rollback-plugin" });
      approve(oldWrite.receipt);
      list(oldWrite.receipt);
      await service.close();
      service = createPluginMarket(options);
      const items = (await market()).plugins;
      expect(items).toHaveLength(2);
      expect(items.find((item) => item.id === receipt.pluginId)?.marketCategory)
        .toBe("creative");
      expect(items.find((item) => item.id === oldWrite.receipt.pluginId))
        .not.toHaveProperty("marketCategory");
    },
  );

  it("上传最终异步身份复核期间到期时不发布对象", async () => {
    const bytes = await packageBytes();
    const { prepared } = await prepare(bytes);
    const readProfile = options.readAccountProfile;
    let calls = 0;
    options.readAccountProfile = async (principal) => {
      const result = await readProfile(principal);
      if (++calls === 2) clock += 11 * 60_000;
      return result;
    };
    await errorCode(await upload(prepared, bytes), 403, "UPLOAD_EXPIRED");
    expect(calls).toBe(2);
    expect(
      existsSync(
        path.join(directory, "objects", `${prepared.operationId}.olume`),
      ),
    ).toBe(false);
    expect((await operation(prepared.operationId)).status).toBe(
      "awaiting_upload",
    );
  });
  it.each(["session", "permission"] as const)(
    "上传异步验证期间 %s 改变，最后落盘须重读当前操作和授权",
    async (change) => {
      const { receipt } = await submit();
      approve(receipt);
      service.setSubmitPermission({
        pluginId: receipt.pluginId,
        ownerId: "bob",
        allowed: true,
        actor: "reviewer",
      });
      const bytes = await packageBytes({ version: "2.0.0" });
      const pending = await prepare(
        bytes,
        "2.0.0",
        receipt.pluginId,
        undefined,
        "bob",
      );
      const readProfile = options.readAccountProfile;
      const authenticate = options.authenticate;
      let calls = 0;
      options.readAccountProfile = async (principal) => {
        const result = await readProfile(principal);
        if (++calls === 2) {
          if (change === "permission")
            service.setSubmitPermission({
              pluginId: receipt.pluginId,
              ownerId: "bob",
              allowed: false,
              actor: "reviewer",
            });
          else {
            options.authenticate = async (token) => ({
              ...(await authenticate(token)),
              sessionId: "new-session",
            });
            await prepare(bytes, "2.0.0", receipt.pluginId, pending.key, "bob");
          }
        }
        return result;
      };
      await errorCode(
        await upload(pending.prepared, bytes),
        change === "session" ? 403 : 409,
        change === "session" ? "UPLOAD_EXPIRED" : "CONTRIBUTION_NOT_AUTHORIZED",
      );
      expect(
        existsSync(
          path.join(
            directory,
            "objects",
            `${pending.prepared.operationId}.olume`,
          ),
        ),
      ).toBe(false);
    },
  );
  it("下载最后异步 membership 复核期间到期时不交付字节", async () => {
    const { receipt } = await submit();
    approve(receipt);
    list(receipt);
    const ticket = (await (
      await request(
        `/api/plugins/${receipt.pluginId}/releases/${receipt.releaseId}/download`,
      )
    ).json()) as { url: string };
    const readSubject = options.readSubject;
    let calls = 0;
    options.readSubject = async (principal) => {
      const result = await readSubject(principal);
      if (++calls === 2) clock += 6 * 60_000;
      return result;
    };
    await errorCode(await fetch(ticket.url), 403, "DOWNLOAD_EXPIRED");
    expect(calls).toBe(2);
  });
  it("生产 URL 生成固定上传路径，原 loopback 路径只用于本地", async () => {
    await service.close();
    service = createPluginMarket({
      ...options,
      publicBaseUrl: "https://cloud.example.test",
    });
    const bytes = await packageBytes();
    const { prepared } = await prepare(bytes);
    expect(new URL(prepared.upload!.putUrl).pathname).toBe(
      "/api/plugin-uploads",
    );
    const uploadUrl = new URL(prepared.upload!.putUrl);
    const response = await fetch(
      origin + uploadUrl.pathname + uploadUrl.search,
      { method: "PUT", body: new Uint8Array(bytes) },
    );
    expect(response.status).toBe(200);
  });
  it("正常重启不复活旧票据，撤回持续拒绝新票据；未提交操作可同键刷新票据", async () => {
    const { receipt } = await submit();
    approve(receipt);
    list(receipt);
    const oldDownload = (await (
      await request(
        `/api/plugins/${receipt.pluginId}/releases/${receipt.releaseId}/download`,
      )
    ).json()) as { url: string };
    const bytes = await packageBytes({ id: "second-package" });
    const pending = await prepare(
      bytes,
      "1.0.0",
      null,
      undefined,
      "alice",
      "second-package",
    );
    service.revoke({
      pluginId: receipt.pluginId,
      releaseId: receipt.releaseId,
      expectedRelease: receipt.releaseRevision,
      actor: "reviewer",
      reason: "撤回",
    });
    await service.close();
    service = createPluginMarket(options);
    await errorCode(await fetch(oldDownload.url), 403, "DOWNLOAD_EXPIRED");
    await errorCode(
      await upload(pending.prepared, bytes),
      403,
      "UPLOAD_EXPIRED",
    );
    expect(
      (
        await request(
          `/api/plugins/${receipt.pluginId}/releases/${receipt.releaseId}/download`,
        )
      ).status,
    ).toBe(404);
    const refreshed = await prepare(
      bytes,
      "1.0.0",
      null,
      pending.key,
      "alice",
      "second-package",
    );
    expect(refreshed.prepared.operationId).toBe(pending.prepared.operationId);
    expect((await upload(refreshed.prepared, bytes)).status).toBe(200);
  });
  it.each(["revoke", "unlist", "permission"] as const)(
    "已有目标恢复拒绝回退 %s 决策，原文件保持不变",
    async (action) => {
      const { receipt } = await submit();
      approve(receipt);
      list(receipt);
      service.setSubmitPermission({
        pluginId: receipt.pluginId,
        ownerId: "bob",
        allowed: true,
        actor: "reviewer",
      });
      const filename = path.join(directory, "state.json");
      const oldSnapshot = JSON.parse(readFileSync(filename, "utf8")) as unknown;
      if (action === "revoke")
        service.revoke({
          pluginId: receipt.pluginId,
          releaseId: receipt.releaseId,
          expectedRelease: receipt.releaseRevision,
          actor: "reviewer",
          reason: "撤回",
        });
      if (action === "unlist")
        service.setListing({
          pluginId: receipt.pluginId,
          releaseId: null,
          actor: "reviewer",
          reason: "下架",
        });
      if (action === "permission")
        service.setSubmitPermission({
          pluginId: receipt.pluginId,
          ownerId: "bob",
          allowed: false,
          actor: "reviewer",
        });
      const bytes = readFileSync(filename);
      const current = JSON.parse(bytes.toString()) as unknown;
      expect(() =>
        assertPluginMarketRestorePreservesSecurity(
          current,
          oldSnapshot,
          options,
        ),
      ).toThrow("RESTORE_WOULD_WEAKEN_PLUGIN_MARKET_SECURITY");
      expect(() =>
        assertPluginMarketRestorePreservesSecurity(current, current, options),
      ).not.toThrow();
      expect(readFileSync(filename)).toEqual(bytes);
    },
  );
  it("空目录恢复不能推断快照之后的撤回；旧票据失效，但新会话仍可读取快照中上架包", async () => {
    const { receipt, bytes } = await submit();
    approve(receipt);
    service.setListing({
      pluginId: receipt.pluginId,
      releaseId: receipt.releaseId,
      marketCategory: "productivity",
      actor: "reviewer",
      reason: null,
    });
    const snapshot = readFileSync(path.join(directory, "state.json"));
    const oldTicket = (await (
      await request(
        `/api/plugins/${receipt.pluginId}/releases/${receipt.releaseId}/download`,
      )
    ).json()) as { url: string };
    service.revoke({
      pluginId: receipt.pluginId,
      releaseId: receipt.releaseId,
      expectedRelease: receipt.releaseRevision,
      actor: "reviewer",
      reason: "快照后的撤回",
    });
    await service.close();
    const restored = mkdtempSync(
      path.join(os.tmpdir(), "olume-market-restored-"),
    );
    try {
      assertPluginMarketRestorePreservesSecurity(
        undefined,
        JSON.parse(snapshot.toString()),
        options,
      );
      writeFileSync(path.join(restored, "state.json"), snapshot);
      service = createPluginMarket({ ...options, dataDir: restored });
      writeFileSync(
        path.join(restored, "objects", `${receipt.operationId}.olume`),
        bytes,
      );
      expect((await market()).plugins[0].marketCategory).toBe("productivity");
      await errorCode(await fetch(oldTicket.url), 403, "DOWNLOAD_EXPIRED");
      const newTicket = (await (
        await request(
          `/api/plugins/${receipt.pluginId}/releases/${receipt.releaseId}/download`,
        )
      ).json()) as { url: string };
      expect((await fetch(newTicket.url)).status).toBe(200);
    } finally {
      await service.close();
      rmSync(restored, { recursive: true, force: true });
      service = createPluginMarket(options);
    }
  });
  it("备份验证拒绝缺包和坏 SHA，未上传操作允许为空", async () => {
    await prepare(
      await packageBytes({ id: "pending-package" }),
      "1.0.0",
      null,
      undefined,
      "alice",
      "pending-package",
    );
    const { receipt, bytes } = await submit();
    const snapshot = JSON.parse(
      readFileSync(path.join(directory, "state.json"), "utf8"),
    ) as unknown;
    const readObject = (id: string, kind: "package" | "icon") => {
      const file = path.join(
        directory,
        "objects",
        `${id}.${kind === "package" ? "olume" : "icon"}`,
      );
      return existsSync(file) ? readFileSync(file) : null;
    };
    expect(() =>
      validatePluginMarketBackup(snapshot, options, readObject),
    ).not.toThrow();
    const readMetadata = (id: string, kind: "package" | "icon") => {
      const bytes = readObject(id, kind);
      return bytes === null
        ? null
        : { sizeBytes: bytes.length, sha256: packageHash(bytes) };
    };
    expect(() =>
      validatePluginMarketBackupEntries(snapshot, options, readMetadata),
    ).not.toThrow();
    expect(() =>
      validatePluginMarketBackupEntries(snapshot, options, () => null),
    ).toThrow("MARKET_BACKUP_OBJECT_MISSING");
    expect(() =>
      validatePluginMarketBackupEntries(snapshot, options, (id, kind) => {
        const metadata = readMetadata(id, kind);
        return metadata && { ...metadata, sha256: "0".repeat(64) };
      }),
    ).toThrow("MARKET_BACKUP_OBJECT_MISMATCH");

    expect(() =>
      validatePluginMarketBackup(snapshot, options, () => null),
    ).toThrow("MARKET_BACKUP_OBJECT_MISSING");
    expect(() =>
      validatePluginMarketBackup(snapshot, options, (id, kind) =>
        id === receipt.operationId && kind === "package"
          ? Buffer.alloc(bytes.length)
          : readObject(id, kind),
      ),
    ).toThrow("MARKET_BACKUP_OBJECT_MISMATCH");
  });
  it("预检不占号；真实上传只产生待审回执，批准与上架独立；冷恢复下载字节完全一致", async () => {
    const preflight = await request(
      "/api/plugin-contributions/preflight?ghostId=hello-market&version=1.0.0",
    );
    expect(
      wire.contributionPreflight.parse(await preflight.json()).actions
        .canSubmit,
    ).toBe(true);
    expect((await market()).plugins).toHaveLength(0);
    const { receipt, result, bytes } = await submit({ author: "包内自报作者" });
    expect(result.subject.membershipId).toBe("membership-alice");
    expect(receipt.outcome).toBe("submitted_for_review");
    expect(result.submission?.reviewStatus).toBe("pending");
    expect((await market()).plugins).toHaveLength(0);
    approve(receipt);
    expect((await market()).plugins).toHaveLength(0);
    list(receipt);
    expect((await market()).plugins).toHaveLength(1);
    const detail = await request(`/api/plugins/${receipt.pluginId}`);
    const parsed = parseGetPluginResponse(await detail.json(), {
      developmentObjectOrigin: origin,
    });
    expect(parsed.plugin.author).toBeNull();
    expect(parsed.plugin.currentRelease.manifest.author).toBeUndefined();
    const own = wire.myPluginDetail.parse(
      await (
        await request(`/api/plugin-contributions/plugins/${receipt.pluginId}`)
      ).json(),
    );
    expect(own.latestSubmissionContent?.manifest.author).toBeUndefined();
    await service.close();
    service = createPluginMarket(options);
    expect((await operation(receipt.operationId)).receipt).toEqual(receipt);
    const ticket = parsePluginDownloadResponse(
      await (
        await request(
          `/api/plugins/${receipt.pluginId}/releases/${receipt.releaseId}/download`,
        )
      ).json(),
      { developmentObjectOrigin: origin },
    );
    const downloaded = await fetch(ticket.url);
    expect(downloaded.status).toBe(200);
    expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(bytes);
    expect(readFileSync(path.join(directory, "state.json"), "utf8")).toContain(
      "真实昵称-alice",
    );
  });
  it("prepare 严格幂等，重复 commit 返回同一回执，键不能换包", async () => {
    const bytes = await packageBytes();
    const first = await prepare(bytes);
    const replay = await prepare(bytes, "1.0.0", null, first.key);
    expect(replay.status).toBe(200);
    expect(replay.prepared.operationId).toBe(first.prepared.operationId);
    await errorCode(
      await request(
        "/api/plugin-contributions/prepare",
        "POST",
        { ...first.input, sizeBytes: bytes.length + 1 },
        "alice",
        { "Idempotency-Key": first.key },
      ),
      409,
      "CONTRIBUTION_IDEMPOTENCY_CONFLICT",
    );
    expect((await upload(first.prepared, bytes)).status).toBe(200);
    await request(
      `/api/plugin-contributions/operations/${first.prepared.operationId}/commit`,
      "POST",
      {},
    );
    const committed = await operation(first.prepared.operationId);
    await request(
      `/api/plugin-contributions/operations/${first.prepared.operationId}/commit`,
      "POST",
      {},
    );
    expect((await operation(first.prepared.operationId)).receipt).toEqual(
      committed.receipt,
    );
  });
  it("实际坏包不占版本，下一合法包可用同版本重新提审", async () => {
    const bytes = Buffer.from("不是 ZIP");
    const { prepared } = await prepare(bytes);
    expect((await upload(prepared, bytes)).status).toBe(200);
    expect(
      (
        await request(
          `/api/plugin-contributions/operations/${prepared.operationId}/commit`,
          "POST",
          {},
        )
      ).status,
    ).toBe(202);
    expect((await operation(prepared.operationId)).failure?.code).toBe(
      "PLUGIN_PACKAGE_INVALID",
    );
    await submit();
  });
  it.each([
    [{ minCindyVersion: undefined }, "schemaVersion 3 必须声明最低客户端版本"],
    [{ cindy: { image: [] } }, "宿主能力 image 必须是非空数组"],
    [
      { schemaVersion: 2, slots: ["card"], cindy: { image: ["generate"] } },
      "声明了宿主能力详单，slots 也必须包含宿主能力",
    ],
  ])("投稿校验失败返回面向作者的提示 %j", async (fields, message) => {
    const bytes = await packageBytes(fields);
    const { prepared } = await prepare(bytes);
    expect((await upload(prepared, bytes)).status).toBe(200);
    expect((await request(
      `/api/plugin-contributions/operations/${prepared.operationId}/commit`,
      "POST",
      {},
    )).status).toBe(202);
    expect((await operation(prepared.operationId)).failure).toEqual({
      code: "PLUGIN_PACKAGE_INVALID",
      message: `清单不合格:${message}`,
    });
  });
  it("大小/SHA 不匹配不落有效对象，上传断点保留同操作", async () => {
    const bytes = await packageBytes();
    const { prepared } = await prepare(bytes);
    await errorCode(
      await upload(prepared, Buffer.alloc(bytes.length)),
      400,
      "UPLOAD_SHA256_MISMATCH",
    );
    await errorCode(
      await upload(prepared, bytes.subarray(1)),
      400,
      "UPLOAD_SIZE_MISMATCH",
    );
    expect((await operation(prepared.operationId)).status).toBe(
      "awaiting_upload",
    );
    expect((await upload(prepared, bytes)).status).toBe(200);
    expect(
      (
        await request(
          `/api/plugin-contributions/operations/${prepared.operationId}/commit`,
          "POST",
          {},
        )
      ).status,
    ).toBe(202);
  });
  it("他人不能读取、提交、取消或认领同名；包 author 不授予权限", async () => {
    const { receipt } = await submit({ author: "bob" });
    await errorCode(
      await request(
        `/api/plugin-contributions/operations/${receipt.operationId}`,
        "GET",
        undefined,
        "bob",
      ),
      404,
      "CONTRIBUTION_OPERATION_NOT_FOUND",
    );
    await errorCode(
      await request(
        `/api/plugin-contributions/plugins/${receipt.pluginId}`,
        "GET",
        undefined,
        "bob",
      ),
      404,
      "PLUGIN_NOT_FOUND",
    );
    const other = wire.contributionPreflight.parse(
      await (
        await request(
          "/api/plugin-contributions/preflight?ghostId=hello-market&version=2.0.0",
          "GET",
          undefined,
          "bob",
        )
      ).json(),
    );
    expect(other.actions.canSubmit).toBe(false);
    expect(other.target.pluginId).toBeNull();
    expect(other.pendingRelease).toBeNull();
    expect(other.blockers.map((row) => row.code)).toContain(
      "PLUGIN_GHOST_ID_CONFLICT",
    );
  });
  it("取消审核用精确修订、重复不新增事件，版本永久占用", async () => {
    const { receipt } = await submit();
    const route = `/api/plugin-contributions/plugins/${receipt.pluginId}/releases/${receipt.releaseId}/cancel-review`;
    await errorCode(
      await request(route, "POST", {
        expectedRelease: { ...receipt.releaseRevision, sha256: "a".repeat(64) },
      }),
      409,
      "CONTRIBUTION_REVISION_STALE",
    );
    const cancelled = wire.cancelledReview.parse(
      await (
        await request(route, "POST", {
          expectedRelease: receipt.releaseRevision,
        })
      ).json(),
    );
    expect(cancelled.submission.reviewStatus).toBe("cancelled");
    clock += 1000;
    const repeated = wire.cancelledReview.parse(
      await (
        await request(route, "POST", {
          expectedRelease: receipt.releaseRevision,
        })
      ).json(),
    );
    expect(repeated.submission.cancelledAt).toBe(
      cancelled.submission.cancelledAt,
    );
    const detail = wire.myPluginDetail.parse(
      await (
        await request(`/api/plugin-contributions/plugins/${receipt.pluginId}`)
      ).json(),
    );
    expect(
      detail.history.events.filter((row) => row.type === "cancelled"),
    ).toHaveLength(1);
    const preflight = wire.contributionPreflight.parse(
      await (
        await request(
          "/api/plugin-contributions/preflight?ghostId=hello-market&version=1.0.0",
        )
      ).json(),
    );
    expect(preflight.blockers.map((row) => row.code)).toContain(
      "VERSION_ALREADY_SUBMITTED",
    );
    await submit({ version: "2.0.0" }, receipt.pluginId);
  });
  it("批准先于取消时返回真实 approved，不能声称取消", async () => {
    const { receipt } = await submit();
    approve(receipt);
    const response = await request(
      `/api/plugin-contributions/plugins/${receipt.pluginId}/releases/${receipt.releaseId}/cancel-review`,
      "POST",
      { expectedRelease: receipt.releaseRevision },
    );
    expect(
      wire.cancelledReview.parse(await response.json()).submission.reviewStatus,
    ).toBe("approved");
  });
  it("已上架后必须校验包内 releaseNotes，预检声明不能绕过；待审不遮蔽现行包", async () => {
    const first = await submit();
    approve(first.receipt);
    list(first.receipt);
    const bytes = await packageBytes({ version: "2.0.0" });
    const { prepared } = await prepare(bytes, "2.0.0", first.receipt.pluginId);
    await upload(prepared, bytes);
    await request(
      `/api/plugin-contributions/operations/${prepared.operationId}/commit`,
      "POST",
      {},
    );
    expect((await operation(prepared.operationId)).failure?.code).toBe(
      "RELEASE_NOTES_REQUIRED",
    );
    await submit(
      { version: "2.0.0", releaseNotes: "修正行为" },
      first.receipt.pluginId,
    );
    expect((await market()).plugins[0].currentRelease.id).toBe(
      first.receipt.releaseId,
    );
  });
  it("暂态资料服务失败和冷重启保留同操作，退避后不重新上传即可成功", async () => {
    const bytes = await packageBytes();
    const { prepared } = await prepare(bytes);
    await upload(prepared, bytes);
    profileUnavailable = true;
    await errorCode(
      await request(
        `/api/plugin-contributions/operations/${prepared.operationId}/commit`,
        "POST",
        {},
      ),
      503,
      "STORAGE_UNAVAILABLE",
    );
    expect((await operation(prepared.operationId)).receipt).toBeNull();
    await service.close();
    service = createPluginMarket(options);
    profileUnavailable = false;
    await errorCode(
      await request(
        `/api/plugin-contributions/operations/${prepared.operationId}/commit`,
        "POST",
        {},
      ),
      503,
      "PUBLISH_STORAGE_UNAVAILABLE",
    );
    clock += 5001;
    expect(
      (
        await request(
          `/api/plugin-contributions/operations/${prepared.operationId}/commit`,
          "POST",
          {},
        )
      ).status,
    ).toBe(202);
    expect((await operation(prepared.operationId)).status).toBe("succeeded");
  });
  it("撤销会话立即封住已签发上传及下载票据；下架也封住旧下载票据", async () => {
    const bytes = await packageBytes();
    const pending = await prepare(bytes);
    revoked.add("alice");
    await errorCode(await upload(pending.prepared, bytes), 401, "UNAUTHORIZED");
    revoked.clear();
    const first = await submit();
    approve(first.receipt);
    list(first.receipt);
    const ticket = parsePluginDownloadResponse(
      await (
        await request(
          `/api/plugins/${first.receipt.pluginId}/releases/${first.receipt.releaseId}/download`,
        )
      ).json(),
      { developmentObjectOrigin: origin },
    );
    revoked.add("alice");
    await errorCode(await fetch(ticket.url), 401, "UNAUTHORIZED");
    revoked.clear();
    service.setListing({
      pluginId: first.receipt.pluginId,
      releaseId: null,
      actor: "reviewer",
      reason: "维护下架",
    });
    await errorCode(await fetch(ticket.url), 404, "RELEASE_UNAVAILABLE");
    expect((await market()).plugins).toHaveLength(0);
  });
  it("已撤销提交权仅保留本人回执，不泄漏其他维护者后续待审内容；作者偏好不随 ACL 转让", async () => {
    const first = await submit();
    approve(first.receipt);
    service.setSubmitPermission({
      pluginId: first.receipt.pluginId,
      ownerId: "bob",
      allowed: true,
      actor: "reviewer",
    });
    service.setSubmitPermission({
      pluginId: first.receipt.pluginId,
      ownerId: "alice",
      allowed: false,
      actor: "reviewer",
    });
    const second = await submit(
      { version: "2.0.0", name: "后续私有待审" },
      first.receipt.pluginId,
      "bob",
    );
    const original = wire.myPluginDetail.parse(
      await (
        await request(
          `/api/plugin-contributions/plugins/${first.receipt.pluginId}`,
        )
      ).json(),
    );
    expect(original.plugin.latestSubmission?.version).toBe("1.0.0");
    expect(original.latestSubmissionContent?.manifest.name).not.toBe(
      "后续私有待审",
    );
    await errorCode(
      await request(
        `/api/plugin-contributions/plugins/${first.receipt.pluginId}/submissions/${second.receipt.submissionId}`,
      ),
      404,
      "CONTRIBUTION_SUBMISSION_NOT_FOUND",
    );
    await errorCode(
      await request(
        `/api/plugin-contributions/plugins/${first.receipt.pluginId}/author-settings`,
        "PATCH",
        { anonymous: false },
        "bob",
      ),
      403,
      "CONTRIBUTION_NOT_AUTHORIZED",
    );
    const author = wire.myPluginDetail.parse(
      await (
        await request(
          `/api/plugin-contributions/plugins/${first.receipt.pluginId}/author-settings`,
          "PATCH",
          { anonymous: false },
        )
      ).json(),
    );
    expect(author.plugin.authorSettings).toEqual({
      anonymous: false,
      canEdit: true,
    });
    expect(author.plugin.displayAuthor).toBeNull();
  });
  it("两个并发新版本提交最多产生一个实际 pending，另一版本未被消费", async () => {
    const bytes1 = await packageBytes();
    const a = await prepare(bytes1);
    const bytes2 = await packageBytes({ version: "2.0.0" });
    const b = await prepare(bytes2, "2.0.0");
    expect((await upload(a.prepared, bytes1)).status).toBe(200);
    await upload(b.prepared, bytes2);
    const responses = await Promise.all(
      [a, b].map((item) =>
        request(
          `/api/plugin-contributions/operations/${item.prepared.operationId}/commit`,
          "POST",
          {},
        ),
      ),
    );
    expect(responses.every((response) => response.status === 202)).toBe(true);
    const states = await Promise.all(
      [a, b].map((item) => operation(item.prepared.operationId)),
    );
    expect(states.filter((row) => row.status === "succeeded")).toHaveLength(1);
    expect(
      states.filter(
        (row) => row.failure?.code === "PLUGIN_PENDING_RELEASE_EXISTS",
      ),
    ).toHaveLength(1);
  });
  it("兼容版本回落仅选择曾上架版本，不给旧客户端返回未知新能力包", async () => {
    const first = await submit({ minCindyVersion: "0.1.1" });
    approve(first.receipt);
    list(first.receipt);
    const second = await submit(
      {
        version: "2.0.0",
        minCindyVersion: "0.1.121",
        releaseNotes: "新增能力",
      },
      first.receipt.pluginId,
    );
    approve(second.receipt);
    list(second.receipt);
    const response = await request(
      `/api/plugins/${first.receipt.pluginId}`,
      "GET",
      undefined,
      "alice",
      { "x-olume-version": "0.1.100" },
    );
    expect(
      parseGetPluginResponse(await response.json()).plugin.currentRelease.id,
    ).toBe(first.receipt.releaseId);
  });
  it("三个正式插件按宿主能力分流，目录、详情、下载和分页一致", async () => {
    const releasePlans = [
      {
        pluginId: "c3145fa38bd1e7f8e5ed081a1",
        id: "olume-meetings",
        oldVersion: "0.1.1",
        newVersion: "0.2.0",
      },
      {
        pluginId: "cfbf4fd96b76d1aefd9770310",
        id: "olume-knowledge",
        oldVersion: "0.1.0",
        newVersion: "0.2.1",
      },
      {
        pluginId: "cf56e1fe6715100c79160fb8d",
        id: "olume-connectors",
        oldVersion: "0.1.1",
        newVersion: "0.2.0-candidate.1",
      },
    ];
    const fixtures = [];
    for (const plan of releasePlans) {
      const old = await submit({
        id: plan.id,
        version: plan.oldVersion,
        minCindyVersion: "0.0.55",
      });
      approve(old.receipt);
      list(old.receipt);
      const current = await submit(
        {
          id: plan.id,
          version: plan.newVersion,
          minCindyVersion: "0.0.64",
          releaseNotes: "合成更新",
        },
        old.receipt.pluginId,
      );
      approve(current.receipt);
      list(current.receipt);
      fixtures.push({ ...plan, old, current });
    }
    // Keep the actual submissions and bytes. Map only these temporary fixture IDs to ledger IDs.
    await service.close();
    const filename = path.join(directory, "state.json");
    let serialized = readFileSync(filename, "utf8");
    for (const fixture of fixtures)
      serialized = serialized.replaceAll(
        fixture.old.receipt.pluginId,
        fixture.pluginId,
      );
    writeFileSync(filename, serialized);
    service = createPluginMarket(options);

    const clientOptions = { developmentObjectOrigin: origin };
    const modern = {
      "x-olume-host-features": "unknown-feature, legacy-desktop-plugins-v1",
    };
    const headers = [{}, modern] as const;
    for (const [i, header] of headers.entries()) {
      const catalog = await request(
        "/api/plugins?scope=public",
        "GET",
        undefined,
        "bob",
        header,
      );
      expect(catalog.status).toBe(200);
      const { plugins } = parseListPluginsResponse(
        await catalog.json(),
        clientOptions,
      );
      expect(plugins).toHaveLength(3);
      for (const fixture of fixtures) {
        const expected = i === 0 ? fixture.old : fixture.current;
        const prefix = `/api/plugins/${fixture.pluginId}`;
        expect(
          plugins.find((plugin) => plugin.id === fixture.pluginId)
            ?.currentRelease.id,
        ).toBe(expected.receipt.releaseId);
        const detail = await request(prefix, "GET", undefined, "bob", header);
        expect(detail.status).toBe(200);
        expect(
          parseGetPluginResponse(await detail.json(), clientOptions).plugin
            .currentRelease.id,
        ).toBe(expected.receipt.releaseId);
        const download = await request(
          `${prefix}/releases/${expected.receipt.releaseId}/download`,
          "GET",
          undefined,
          "bob",
          header,
        );
        expect(download.status).toBe(200);
        const ticket = parsePluginDownloadResponse(
          await download.json(),
          clientOptions,
        );
        expect(ticket.sha256).toBe(expected.receipt.releaseRevision.sha256);
        const object = await fetch(ticket.url);
        expect(object.status).toBe(200);
        expect(Buffer.from(await object.arrayBuffer())).toEqual(expected.bytes);
      }
    }
    for (const fixture of fixtures) {
      const prefix = `/api/plugins/${fixture.pluginId}/releases/`;
      await errorCode(
        await request(
          prefix + fixture.current.receipt.releaseId + "/download",
          "GET",
          undefined,
          "bob",
        ),
        404,
        "RELEASE_UNAVAILABLE",
      );
      expect(
        (
          await request(
            prefix + fixture.old.receipt.releaseId + "/download",
            "GET",
            undefined,
            "bob",
            modern,
          )
        ).status,
      ).toBe(200);
    }
    const page = await request(
      "/api/plugins?limit=1",
      "GET",
      undefined,
      "bob",
      modern,
    );
    const cursor = parseListPluginsResponse(
      await page.json(),
      clientOptions,
    ).nextCursor;
    expect(cursor).toBeTruthy();
    const next = "/api/plugins?limit=1&cursor=" + encodeURIComponent(cursor!);
    await errorCode(
      await request(next, "GET", undefined, "bob"),
      400,
      "INVALID_CURSOR",
    );
    expect((await request(next, "GET", undefined, "bob", modern)).status).toBe(
      200,
    );
  });

  it("独立市场身份不被官方插件门混淆，协议最低版本仍有效", () => {
    const legacy = marketClientCompatibility({ "x-olume-version": "0.1.121" });
    const feature = "legacy-desktop-plugins-v1";
    const modern = marketClientCompatibility({
      "x-olume-version": "0.1.121",
      "x-olume-host-features": feature,
    });
    const official = {
      pluginId: "cf56e1fe6715100c79160fb8d",
      version: "0.2.0-candidate.1",
      manifest: { minCindyVersion: "0.0.64", id: "olume-connectors" },
    };
    const independent = { ...official, pluginId: "c000000000000000000000000" };
    expect(supportsMarketRelease(legacy, independent)).toBe(true);
    expect(supportsMarketRelease(legacy, official)).toBe(false);
    expect(supportsMarketRelease(modern, official)).toBe(true);
    expect(
      supportsMarketRelease(modern, {
        ...official,
        manifest: { minCindyVersion: "0.1.122" },
      }),
    ).toBe(false);
    expect(
      marketClientCompatibility({
        "x-cindy-version": "0.1.200",
        "x-olume-host-features": feature,
      }).legacyDesktopPlugins,
    ).toBe(false);
    expect(
      marketClientCompatibility({
        "x-olume-version": "0.1.121",
        "x-olume-host-features": feature + "-ignored",
      }).legacyDesktopPlugins,
    ).toBe(false);
  });

  it("受理旧客户端版本头并可发布已有旧后缀的对象", async () => {
    const { receipt } = await submit({ minCindyVersion: "0.1.1" });
    const current = path.join(directory, "objects", `${receipt.operationId}.olume`);
    const legacy = path.join(directory, "objects", `${receipt.operationId}.cindy`);
    expect(existsSync(current)).toBe(true);
    renameSync(current, legacy);
    approve(receipt);
    list(receipt);
    const res = await fetch(origin + `/api/plugins/${receipt.pluginId}`, {
      headers: { Authorization: "Bearer alice", "x-cindy-version": "0.1.121" },
    });
    expect(parseGetPluginResponse(await res.json()).plugin.currentRelease.id)
      .toBe(receipt.releaseId);
  });
  it("未知端点无管理写入口，严格字段拒绝自报作者、审核状态或主体", async () => {
    expect(
      (await request("/api/plugin-contributions/review", "POST", {})).status,
    ).toBe(404);
    const bytes = await packageBytes();
    const { input } = await prepare(bytes);
    await errorCode(
      await request(
        "/api/plugin-contributions/prepare",
        "POST",
        { ...input, authorId: "bob", status: "approved" },
        "alice",
        { "Idempotency-Key": randomUUID() },
      ),
      400,
      "INVALID_INPUT",
    );
    expect(
      (await request("/api/plugins", "GET", undefined, "connection-token"))
        .status,
    ).toBe(401);
  });
  it("冷恢复拒绝 receipt 和实际包引用不一致，不能恢复出假成功", async () => {
    const { receipt } = await submit();
    await service.close();
    const filename = path.join(directory, "state.json");
    const state: { releases: Array<{ sha256: string }> } = JSON.parse(
      readFileSync(filename, "utf8"),
    );
    state.releases[0].sha256 = "0".repeat(64);
    writeFileSync(filename, JSON.stringify(state));
    expect(() => createPluginMarket(options)).toThrow();
    rmSync(filename);
    service = createPluginMarket(options);
    await errorCode(
      await request(
        `/api/plugin-contributions/operations/${receipt.operationId}`,
      ),
      404,
      "CONTRIBUTION_OPERATION_NOT_FOUND",
    );
  });
  it.skipIf(process.platform === "win32")(
    "受控本机审核入口用 0600 socket，精确修订批准与上架分开，撤回立即收回字节票据",
    async () => {
      const { receipt } = await submit();
      const socketPath = await service.startReviewControl();
      expect(statSync(socketPath).mode & 0o777).toBe(0o600);
      const pending = (await sendReviewCommand(socketPath, {
        action: "pending",
      })) as {
        releases: Array<{
          subject: { membershipId: string };
          revision: unknown;
          packageFile: string;
        }>;
      };
      expect(pending.releases).toHaveLength(1);
      expect(pending.releases[0].subject.membershipId).toBe("membership-alice");
      expect(pending.releases[0].revision).toEqual(receipt.releaseRevision);
      expect(readFileSync(pending.releases[0].packageFile).length).toBe(
        receipt.uploadedPackage.sizeBytes,
      );
      await expect(
        sendReviewCommand(socketPath, {
          action: "review",
          pluginId: receipt.pluginId,
          releaseId: receipt.releaseId,
          expectedRelease: {
            ...receipt.releaseRevision,
            displayUpdatedAt: "2000-01-01T00:00:00.000Z",
          },
          decision: "approved",
          actor: "reviewer",
          reason: null,
        }),
      ).rejects.toThrow("PLUGIN_REVIEW_STALE");
      await sendReviewCommand(socketPath, {
        action: "review",
        pluginId: receipt.pluginId,
        releaseId: receipt.releaseId,
        expectedRelease: receipt.releaseRevision,
        decision: "approved",
        actor: "reviewer",
        reason: null,
      });
      expect((await market()).plugins).toHaveLength(0);
      await sendReviewCommand(socketPath, {
        action: "listing",
        pluginId: receipt.pluginId,
        releaseId: receipt.releaseId,
        actor: "reviewer",
        reason: null,
      });
      const ticket = parsePluginDownloadResponse(
        await (
          await request(
            `/api/plugins/${receipt.pluginId}/releases/${receipt.releaseId}/download`,
          )
        ).json(),
        { developmentObjectOrigin: origin },
      );
      await sendReviewCommand(socketPath, {
        action: "revoke",
        pluginId: receipt.pluginId,
        releaseId: receipt.releaseId,
        expectedRelease: receipt.releaseRevision,
        actor: "reviewer",
        reason: "人工复核撤回",
      });
      await errorCode(await fetch(ticket.url), 404, "RELEASE_UNAVAILABLE");
      expect((await market()).plugins).toHaveLength(0);
      await service.close();
      service = createPluginMarket(options);
      const restored = await service.startReviewControl();
      expect(restored).toBe(socketPath);
      expect((await operation(receipt.operationId)).receipt).toEqual(receipt);
    },
  );
  it("个人分页游标不能跨主体，公开目录变化返回原消费者可重试的 PLUGIN_LIST_CHANGED", async () => {
    const first = await submit();
    approve(first.receipt);
    list(first.receipt);
    const second = await submit({ id: "second-plugin" });
    approve(second.receipt);
    list(second.receipt);
    const response = await request("/api/plugins?scope=all&limit=1");
    const page = parseListPluginsResponse(await response.json());
    expect(page.nextCursor).not.toBeNull();
    await errorCode(
      await request(
        `/api/plugins?scope=all&limit=1&cursor=${encodeURIComponent(page.nextCursor!)}`,
        "GET",
        undefined,
        "bob",
      ),
      400,
      "INVALID_CURSOR",
    );
    service.setListing({
      pluginId: second.receipt.pluginId,
      releaseId: null,
      actor: "reviewer",
      reason: "撤架",
    });
    await errorCode(
      await request(
        `/api/plugins?scope=all&limit=1&cursor=${encodeURIComponent(page.nextCursor!)}`,
      ),
      409,
      "PLUGIN_LIST_CHANGED",
    );
  });
  it("详情内的历史游标能继续真实 history 路由，历史事件不截断或重排", async () => {
    const { receipt } = await submit();
    approve(receipt);
    for (let index = 0; index < 12; index++) {
      list(receipt);
      service.setListing({
        pluginId: receipt.pluginId,
        releaseId: null,
        actor: "reviewer",
        reason: "演练",
      });
    }
    const detail = wire.myPluginDetail.parse(
      await (
        await request(`/api/plugin-contributions/plugins/${receipt.pluginId}`)
      ).json(),
    );
    expect(detail.history.events).toHaveLength(20);
    expect(detail.history.nextCursor).not.toBeNull();
    const next = wire.myPluginHistory.parse(
      await (
        await request(
          `/api/plugin-contributions/plugins/${receipt.pluginId}/history?limit=20&cursor=${encodeURIComponent(detail.history.nextCursor!)}`,
        )
      ).json(),
    );
    expect(next.events.length).toBeGreaterThan(0);
    expect(
      new Set(
        [...detail.history.events, ...next.events].map((row) => row.eventId),
      ).size,
    ).toBe(26);
  });
  it("上传票据过期后不落文件，同键仍可在当前会话取新票据；操作过期不消费版本", async () => {
    const bytes = await packageBytes();
    const first = await prepare(bytes);
    clock += 601_000;
    await errorCode(await upload(first.prepared, bytes), 403, "UPLOAD_EXPIRED");
    const refreshed = await prepare(bytes, "1.0.0", null, first.key);
    expect(refreshed.prepared.operationId).toBe(first.prepared.operationId);
    expect((await upload(refreshed.prepared, bytes)).status).toBe(200);
    clock += 24 * 3600_000;
    expect((await operation(first.prepared.operationId)).status).toBe(
      "expired",
    );
    await submit();
  });
  it("社区入口沿原保留前缀判据拒绝 cindy- 标识，不把包昵称当官方身份", async () => {
    const response = await request(
      "/api/plugin-contributions/preflight?ghostId=cindy-private&version=1.0.0",
    );
    const preflight = wire.contributionPreflight.parse(await response.json());
    expect(preflight.actions.canSubmit).toBe(false);
    expect(preflight.blockers.map((row) => row.code)).toContain(
      "CONTRIBUTION_NOT_AUTHORIZED",
    );
  });
});
