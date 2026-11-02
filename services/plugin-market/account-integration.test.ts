import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { decodeJwt } from "jose";
import { createPluginMarket } from "./index.ts";
import type { CloudAuthenticate, CloudPrincipal } from "../cloud-contract.ts";
import * as wire from "./upstream/pluginContributionContract.js";
import { packageBytes } from "./testFixtures.ts";
import { packageHash } from "./package.ts";
interface Sessions {
  register(input: {
    id: number;
    username: string;
    displayName: string;
    cookie: string;
    apiKey: string;
  }): Promise<string>;
  issue(
    ownerId: string,
    deviceId: string,
  ): Promise<{ accessToken: string; membership: { id: string } }>;
  readIdentityCardProfile(principal: CloudPrincipal): { subject: string };
  readAccountProfile(principal: CloudPrincipal): Promise<{
    ownerId: string;
    region: "cn";
    displayName: string;
    avatarUrl: string | null;
  }>;
  revoke(sessionId: string): Promise<void>;
}
interface AccountCandidate {
  createStateStore(): unknown;
  createSessions(options: {
    store: unknown;
    signingKey: Uint8Array;
    issuer: string;
    region: "cn";
    deployment: { id: string; url: string };
  }): Sessions;
  createCloudAuthenticate(sessions: Sessions): CloudAuthenticate;
}
const accountSource = process.env.OLUME_ACCOUNT_SOURCE;
let account: AccountCandidate;
beforeAll(async () => {
  if (!accountSource) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/plugin-market/verify-account-integration.ts",
    ],
    { stdio: "pipe" },
  );
  account = (await import(
    path.resolve(".codex-audit/market-account-candidate.mjs")
  )) as AccountCandidate;
}, 30_000);

test.skipIf(!accountSource)(
  "真实根 sessions 签发的旧 sub=accountId + membership 附加合同接入市场；业务主体来自可信只读账户正本，撤销会话立即生效",
  async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "market-account-"));
    const issuer = "https://account.example.invalid";
    const sessions = account.createSessions({
      store: account.createStateStore(),
      signingKey: randomBytes(32),
      issuer,
      region: "cn",
      deployment: { id: "synthetic", url: "https://gateway.example.invalid" },
    });
    const ownerId = await sessions.register({
      id: 7,
      username: "market-synthetic",
      displayName: "合成会员",
      cookie: "SYNTHETIC_COOKIE",
      apiKey: "SYNTHETIC_KEY",
    });
    const tokens = await sessions.issue(ownerId, "synthetic-device");
    const claims = decodeJwt(tokens.accessToken); // 仅核验测试签发结果；业务服务不 decode。
    expect(claims.sub).toBe(ownerId);
    expect(claims.membership_id).toBe(tokens.membership.id);
    expect(claims.olume_membership_v).toBe(1);
    expect(ownerId).not.toBe(tokens.membership.id);
    const authenticate = account.createCloudAuthenticate(sessions);
    const principal = await authenticate(tokens.accessToken);
    let service: ReturnType<typeof createPluginMarket>;
    const server = createServer(
      (request, response) => void service.handle(request, response),
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw Error("端口未就绪");
    const origin = `http://127.0.0.1:${address.port}`;
    service = createPluginMarket({
      dataDir: directory,
      authority: issuer,
      region: "cn",
      publicBaseUrl: origin,
      allowLoopbackHttp: true,
      authenticate,
      readSubject: (actor) => sessions.readIdentityCardProfile(actor).subject,
      readAccountProfile: (actor) => sessions.readAccountProfile(actor),
    });
    const call = (
      route: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ) =>
      fetch(origin + route, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${tokens.accessToken}`, ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    try {
      const preflight = wire.contributionPreflight.parse(
        await (
          await call(
            "/api/plugin-contributions/preflight?ghostId=hello-market&version=1.0.0",
          )
        ).json(),
      );
      expect(preflight.subject).toEqual({
        authority: issuer,
        membershipId: tokens.membership.id,
      });
      const bytes = await packageBytes();
      const input: wire.ContributionRequest = {
        source: "manual",
        sizeBytes: bytes.length,
        sha256: packageHash(bytes),
        target: preflight.target,
      };
      const prepared = wire.preparedResponse.parse(
        await (
          await call("/api/plugin-contributions/prepare", input, {
            "Idempotency-Key": randomUUID(),
          })
        ).json(),
      );
      const uploaded = await fetch(prepared.upload!.putUrl, {
        method: "PUT",
        body: new Uint8Array(bytes),
      });
      expect(uploaded.status).toBe(200);
      expect(
        (
          await call(
            `/api/plugin-contributions/operations/${prepared.operationId}/commit`,
            {},
          )
        ).status,
      ).toBe(202);
      const operation = wire.contributionOperation.parse(
        await (
          await call(
            `/api/plugin-contributions/operations/${prepared.operationId}`,
          )
        ).json(),
      );
      expect(operation.status).toBe("succeeded");
      expect(operation.subject.membershipId).toBe(tokens.membership.id);
      const review = service.inspectReview(
        operation.receipt!.pluginId,
        operation.receipt!.releaseId,
      );
      expect(review.accountId).toBe(ownerId);
      expect(review.subject.membershipId).toBe(tokens.membership.id);
      await sessions.revoke(principal.sessionId);
      expect(
        (
          await call(
            `/api/plugin-contributions/operations/${prepared.operationId}`,
          )
        ).status,
      ).toBe(401);
    } finally {
      await service.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
