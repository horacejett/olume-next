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
  PluginMarketApi: new () => {
    listAll(): Promise<Pick<ListPluginsResponse, "plugins">>;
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

async function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "market-original-"));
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
