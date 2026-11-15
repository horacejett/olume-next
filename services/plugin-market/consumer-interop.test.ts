import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { randomUUID, randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { SignJWT, jwtVerify } from "jose";
import { createPluginMarket } from "./index.ts";
import { sendReviewCommand } from "./review-control.ts";
import { packageHash } from "./package.ts";
import { packageBytes, manifest } from "./testFixtures.ts";
import * as wire from "./upstream/pluginContributionContract.js";
import type {
  ListPluginsResponse,
  VisiblePluginDetail,
  PluginDownloadResponse,
} from "./upstream/protocol/src/delivery.js";
interface OriginalApi {
  preflight(input: {
    pluginId: string | null;
    ghostId: string;
    version: string;
    hasReleaseNotes: boolean;
  }): Promise<wire.ContributionPreflight>;
  operation(id: string): Promise<wire.ContributionOperation>;
  detail(id: string): Promise<ReturnType<typeof wire.myPluginDetail.parse>>;
  setAnonymity(
    id: string,
    anonymous: boolean,
  ): Promise<ReturnType<typeof wire.myPluginDetail.parse>>;
}
interface Transfer {
  stage: string;
  operation: wire.ContributionOperation | null;
  errorCode: string | null;
}
interface Consumer {
  configure(input: Record<string, unknown>): void;
  ContributionApi: new () => OriginalApi;
  PluginMarketApi: new (fetcher?: undefined, clientVersion?: () => string) => {
    listAll(query?: string): Promise<Pick<ListPluginsResponse, "plugins">>;
    detail(id: string): Promise<VisiblePluginDetail>;
    download(
      pluginId: string,
      releaseId: string,
    ): Promise<PluginDownloadResponse>;
  };
  host: {
    prepareContribution(
      id: string,
      source: "manual",
    ): Promise<{ preparedId: string }>;
    submitContribution(id: string): Promise<Transfer>;
    contributionTransferStatus(id: string): Transfer;
  };
  downloadVerifiedPlugin(
    url: string,
    expected: { sizeBytes: number; sha256: string },
    target: string,
  ): Promise<void>;
  ghostInstallApprovalToken(input: { state: string; revision: string }): string;
  validateGhostManifest(value: unknown): { ok: boolean };
}
const source = process.env.OLUME_CLIENT_SOURCE;
let original: Consumer;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/plugin-market/verify-upstream-contributions.ts",
    ],
    { stdio: "pipe" },
  );
  original = (await import(
    path.resolve(".codex-audit/market-contribution-consumer.mjs")
  )) as Consumer;
}, 30_000);

async function fixture(root = mkdtempSync(path.join(os.tmpdir(), "market-original-"))) {
  const accountId = randomUUID(),
    membershipId = randomUUID(),
    sessionId = randomUUID(),
    deviceId = randomUUID();
  const key = randomBytes(32);
  let service: ReturnType<typeof createPluginMarket>;
  let origin = "";
  let wrongSubject = false;
  let dropCommit = false;
  let puts = 0,
    prepares = 0;
  const server = createServer((request, response) => {
    if (request.url === "/.well-known/openid-configuration") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ issuer: origin }));
      return;
    }
    if (request.method === "PUT") puts++;
    if (request.url === "/api/plugin-contributions/prepare") prepares++;
    if (dropCommit && request.url?.endsWith("/commit")) {
      dropCommit = false;
      response.end = (() => {
        response.destroy();
        return response;
      }) as typeof response.end;
    }
    void service.handle(request, response).then((handled) => {
      if (!handled) {
        response.statusCode = 404;
        response.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("端口未就绪");
  origin = `http://127.0.0.1:${address.port}`;
  const token = await new SignJWT({ ctx: "personal", sid: sessionId, deviceId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(membershipId)
    .setIssuer(origin)
    .setAudience("market-test")
    .setExpirationTime("1h")
    .sign(key);
  const options = {
    dataDir: path.join(root, "server"),
    authority: origin,
    region: "cn" as const,
    publicBaseUrl: origin,
    allowLoopbackHttp: true,
    async authenticate(accessToken: string) {
      const { payload } = await jwtVerify(accessToken, key, {
        issuer: origin,
        audience: "market-test",
        algorithms: ["HS256"],
      });
      if (
        payload.sub !== membershipId ||
        payload.ctx !== "personal" ||
        payload.sid !== sessionId
      )
        throw Error("身份无效");
      return {
        ownerId: accountId,
        sessionId,
        deviceId,
        region: "cn" as const,
        expiresAt: payload.exp! * 1000,
      };
    },
    readSubject: () => (wrongSubject ? accountId : membershipId),
    async readAccountProfile() {
      return {
        ownerId: accountId,
        region: "cn" as const,
        displayName: "真实会员昵称",
        avatarUrl: null,
      };
    },
  };
  service = createPluginMarket(options);
  const bytes = await packageBytes();
  const filePath = path.join(root, "prepared.cindy");
  writeFileSync(filePath, bytes);
  const approved = { state: "approved", revision: randomUUID() };
  const ghost = {
    manifest: { ...manifest, kind: "chip" },
    dir: path.join(root, "installed"),
    enabled: true,
    namespace: null,
    namespaceState: "confirmed",
    publishingSource: { kind: "local", source: "manual" },
    approval: approved,
  };
  mkdirSync(ghost.dir);
  const approvalToken = original.ghostInstallApprovalToken(approved);
  function prepared() {
    return {
      owner: membershipId,
      approvalToken,
      contentSha256: packageHash(bytes),
      installationDir: ghost.dir,
      publishingSourceKey: JSON.stringify(ghost.publishingSource),
      pinned: false,
      directory: root,
      filePath,
      idempotencyKey: randomUUID(),
      expiresAt: Date.now() + 600_000,
      summary: {
        preparedId: randomUUID(),
        instanceId: manifest.id,
        pluginId: null,
        ghostId: manifest.id,
        name: manifest.name,
        description: "",
        version: manifest.version,
        sha256: packageHash(bytes),
        sizeBytes: bytes.length,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    };
  }
  let entry = prepared();
  const configure = (consumer = original) =>
    consumer.configure({
      origin,
      token,
      membershipId,
      root: path.join(root, "client"),
      ghost,
      entry,
    });
  mkdirSync(path.join(root, "client"));
  configure();
  return {
    root,
    origin,
    bytes,
    accountId,
    membershipId,
    options,
    token,
    get service() {
      return service;
    },
    setWrongSubject(value: boolean) {
      wrongSubject = value;
    },
    dropNextCommit() {
      dropCommit = true;
    },
    counts: () => ({ puts, prepares }),
    async restart() {
      await service.close();
      service = createPluginMarket(options);
    },
    resetPrepared(consumer: Consumer) {
      entry = prepared();
      configure(consumer);
    },
    async close() {
      await service.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      rmSync(root, { recursive: true, force: true });
    },
  };
}
async function submitWithHost(consumer: Consumer) {
  const prepared = await consumer.host.prepareContribution(
    manifest.id,
    "manual",
  );
  await consumer.host.submitContribution(prepared.preparedId);
  let transfer = consumer.host.contributionTransferStatus(prepared.preparedId);
  for (let count = 0; count < 100 && transfer.stage !== "complete"; count++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    transfer = consumer.host.contributionTransferStatus(prepared.preparedId);
  }
  expect(transfer.stage).toBe("complete");
  return transfer;
}

test.skipIf(!source)(
  "固定 v121 原 Host→API→PUT→提审→审核上架→市场 API→原下载器；accountId 与 membershipId 不同仍通过主体核对",
  async () => {
    const f = await fixture();
    try {
      expect(f.accountId).not.toBe(f.membershipId);
      const transfer = await submitWithHost(original);
      expect(transfer.errorCode).toBeNull();
      expect(transfer.operation?.subject.membershipId).toBe(f.membershipId);
      const receipt = transfer.operation!.receipt!;
      expect(receipt.outcome).toBe("submitted_for_review");
      const api = new original.ContributionApi();
      expect(
        (await api.detail(receipt.pluginId)).plugin.latestSubmission
          ?.reviewStatus,
      ).toBe("pending");
      expect(
        (await api.setAnonymity(receipt.pluginId, false)).plugin.displayAuthor,
      ).toBeNull();
      const market = new original.PluginMarketApi();
      expect((await market.listAll()).plugins).toHaveLength(0);
      f.service.review({
        pluginId: receipt.pluginId,
        releaseId: receipt.releaseId,
        expectedRelease: receipt.releaseRevision,
        decision: "approved",
        actor: "local-reviewer",
        reason: null,
      });
      expect((await market.listAll()).plugins).toHaveLength(0);
      f.service.setListing({
        pluginId: receipt.pluginId,
        releaseId: receipt.releaseId,
        actor: "local-reviewer",
        reason: null,
      });
      expect((await market.listAll()).plugins[0].id).toBe(receipt.pluginId);
      expect(
        original.validateGhostManifest(
          (await market.detail(receipt.pluginId)).currentRelease.manifest,
        ).ok,
      ).toBe(true);
      await f.restart();
      expect((await api.operation(receipt.operationId)).receipt).toEqual(
        receipt,
      );
      const download = await market.download(
        receipt.pluginId,
        receipt.releaseId,
      );
      const target = path.join(f.root, "downloaded.cindy");
      await original.downloadVerifiedPlugin(download.url, download, target);
      expect(readFileSync(target)).toEqual(f.bytes);
      expect(f.counts()).toEqual({ puts: 1, prepares: 1 });
    } finally {
      await f.close();
    }
  },
  20_000,
);

test.skipIf(!source)(
  "固定原 ContributionApi 拒绝把内部 accountId 回显为 membershipId 的错误宿主接线",
  async () => {
    const f = await fixture();
    try {
      f.setWrongSubject(true);
      const input = {
        pluginId: null,
        ghostId: manifest.id,
        version: manifest.version,
        hasReleaseNotes: false,
      };
      await expect(
        new original.ContributionApi().preflight(input),
      ).rejects.toThrow("subject mismatch");
      f.setWrongSubject(false);
      expect(
        (await new original.ContributionApi().preflight(input)).subject
          .membershipId,
      ).toBe(f.membershipId);
      expect(f.counts()).toEqual({ puts: 0, prepares: 0 });
    } finally {
      await f.close();
    }
  },
);

test.skipIf(!source)(
  "原 Host 冷恢复的版本预检缺口可复现；原 API 按持久 operationId 恢复同回执，不重复 prepare/PUT",
  async () => {
    const f = await fixture();
    try {
      f.dropNextCommit();
      const transfer = await submitWithHost(original);
      expect(transfer.errorCode).not.toBeNull();
      const pendingDir = path.join(f.root, "client/plugin-contributions");
      const pending = JSON.parse(
        readFileSync(path.join(pendingDir, readdirSync(pendingDir)[0]), "utf8"),
      ) as Array<{ operationId: string }>;
      expect(pending).toHaveLength(1);
      await f.restart();
      const copied = path.resolve(
        ".codex-audit",
        `restored-market-consumer-${randomUUID()}.mjs`,
      );
      writeFileSync(
        copied,
        readFileSync(
          path.resolve(".codex-audit/market-contribution-consumer.mjs"),
        ),
      );
      const restored = (await import(copied)) as Consumer;
      f.resetPrepared(restored);
      await expect(submitWithHost(restored)).rejects.toThrow(
        "VERSION_ALREADY_SUBMITTED",
      );
      const resumed = await new restored.ContributionApi().operation(
        pending[0].operationId,
      );
      expect(resumed.status).toBe("succeeded");
      expect(resumed.receipt?.uploadedPackage.sha256).toBe(
        packageHash(f.bytes),
      );
      const repeated = await new restored.ContributionApi().operation(
        pending[0].operationId,
      );
      expect(repeated.receipt).toEqual(resumed.receipt);
      expect(f.counts()).toEqual({ puts: 1, prepares: 1 });
    } finally {
      await f.close();
    }
  },
  20_000,
);

interface CommunityConsumer extends Pick<Consumer, "configure" | "downloadVerifiedPlugin"> {
  installedAppVersion: string;
  PluginMarketApi: new (fetcher?: undefined, clientVersion?: () => string) =>
    InstanceType<Consumer["PluginMarketApi"]> & {
      catalog?(options: { scope: "public"; query: string }): Promise<
        Pick<ListPluginsResponse, "plugins">
      >;
    };
  mutateSnapshot: (request: unknown) => Promise<void>;
  GhostManager: new (options: {
    getRootDir(): string;
    getStateDir(): string;
    mutateSnapshot: CommunityConsumer["mutateSnapshot"];
  }) => {
    inspect(path: string): Promise<
      { canonicalManifest: { id: string; version: string }; packageSha256: string }
      | { rejection: { code: string; reason: string } }
    >;
    install(path: string, options: {
      initiallyEnabled: false;
      expectedPackageSha256: string;
      registrySource: "market";
      pluginId: string;
      namespace: null;
    }): Promise<
      { ghost: { dir: string; enabled: boolean; manifest: { id: string; version: string } } }
      | { rejection: { code: string; reason: string } }
    >;
    list(): Array<{ manifest: { id: string } }>;
  };
}

async function loadCommunityConsumer(generation: "v136" | "olume41"): Promise<CommunityConsumer> {
  execFileSync(process.execPath, ["--experimental-strip-types",
    "services/plugin-market/verify-upstream-contributions.ts", generation], {
    stdio: ["ignore", "ignore", "inherit"], timeout: 60_000,
  });
  return (await import(path.resolve(".codex-audit", `market-consumer-${generation}.mjs`))) as CommunityConsumer;
}

test.skipIf(!source || process.platform === "win32")(
  "精确 OLUME 版本红测与显式兼容旧市场协议｜同UID审核、原客户端安装落盘、撤回后原票据失效",
  async () => {
    const upstream = await loadCommunityConsumer("v136");
    const olume = await loadCommunityConsumer("olume41");
    const f = await fixture(mkdtempSync("/tmp/olume-community-"));
    const realScope = { root: path.join(f.root, "consumer"), origin: f.origin,
      token: f.token, membershipId: f.membershipId };
    const compatibilityVersion = "0.1.121" as const;
    try {
      const receipt = (await submitWithHost(original)).operation!.receipt!;
      const target = { pluginId: receipt.pluginId, releaseId: receipt.releaseId };
      const actor = "synthetic-community-smoke";
      const socket = await f.service.startReviewControl();
      await expect(sendReviewCommand(socket, { action: "inspect", ...target })).resolves.toMatchObject({
        reviewStatus: "pending", sha256: packageHash(f.bytes),
      });
      const illegalReview = await fetch(f.origin + "/api/plugins/" + target.pluginId + "/review", {
        method: "POST", headers: { Authorization: `Bearer ${f.token}` },
      });
      expect(illegalReview.status).toBe(404);

      upstream.configure(realScope);
      const upstreamMarket = new upstream.PluginMarketApi(undefined, () => upstream.installedAppVersion);
      const upstreamCatalog = async () =>
        (await upstreamMarket.catalog!({ scope: "public", query: manifest.id })).plugins;
      expect(await upstreamCatalog()).toHaveLength(0);
      await sendReviewCommand(socket, {
        action: "review", ...target, expectedRelease: receipt.releaseRevision,
        decision: "approved", actor, reason: null,
      });
      expect(await upstreamCatalog()).toHaveLength(0);
      await sendReviewCommand(socket, { action: "listing", ...target, actor, reason: null });
      expect(await upstreamCatalog()).toMatchObject([{ id: target.pluginId }]);

      olume.configure(realScope);
      const released = new olume.PluginMarketApi(undefined, () => olume.installedAppVersion);
      expect(olume.installedAppVersion).toBe("0.0.41");
      expect((await released.listAll(manifest.id)).plugins).toHaveLength(0);
      await expect(released.download(target.pluginId, target.releaseId)).rejects.toMatchObject({
        statusCode: 404,
      });

      const compatible = new olume.PluginMarketApi(undefined, () => compatibilityVersion);
      expect((await compatible.listAll(manifest.id)).plugins).toMatchObject([{ id: target.pluginId }]);
      const downloads = await Promise.all([
        upstreamMarket.download(target.pluginId, target.releaseId),
        compatible.download(target.pluginId, target.releaseId),
      ]);
      for (const [index, consumer] of [upstream, olume].entries()) {
        const download = downloads[index];
        expect(download.sha256).toBe(packageHash(f.bytes));
        const downloadPath = path.join(f.root, `consumer-${index}.cindy`);
        await consumer.downloadVerifiedPlugin(download.url, download, downloadPath);
        expect(readFileSync(downloadPath)).toEqual(f.bytes);
        const manager = new consumer.GhostManager({
          getRootDir: () => path.join(f.root, `ghosts-${index}`),
          getStateDir: () => path.join(f.root, `state-${index}`),
          mutateSnapshot: consumer.mutateSnapshot,
        });
        expect(await manager.inspect(downloadPath)).toMatchObject({
          canonicalManifest: { id: manifest.id, version: manifest.version },
          packageSha256: download.sha256,
        });
        const result = await manager.install(downloadPath, { initiallyEnabled: false,
          expectedPackageSha256: download.sha256, registrySource: "market",
          pluginId: target.pluginId, namespace: null });
        expect(result).toMatchObject({ ghost: { enabled: false, manifest: { id: manifest.id } } });
        if ("rejection" in result) throw Error(result.rejection.reason);
        expect(readFileSync(path.join(result.ghost.dir, "main.js"), "utf8")).toBe("// 合成插件，不执行");
        expect(manager.list()).toMatchObject([{ manifest: { id: manifest.id } }]);
      }

      await sendReviewCommand(socket, { action: "revoke", ...target,
        expectedRelease: receipt.releaseRevision, actor, reason: "隔离撤回验收" });
      for (const download of downloads) expect((await fetch(download.url)).status).toBe(404);
      await f.restart();
      expect((await compatible.listAll(manifest.id)).plugins).toHaveLength(0);
      await expect(compatible.download(target.pluginId, target.releaseId)).rejects.toMatchObject({
        statusCode: 404,
      });
      for (const download of downloads) expect((await fetch(download.url)).status).toBe(403);
    } finally {
      await f.close();
    }
  },
  140_000,
);
