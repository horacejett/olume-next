import { afterEach, expect, it } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createRelaySigningKey,
  issueRelayDeviceCert,
} from "@cindy/device-link";
import { nodeRelayAuthCrypto as crypto } from "@cindy/device-link/node-relay-crypto";
import {
  createDeviceCredential,
  initializeRelay,
  startRelayServer,
} from "../src/index";
import { createDeviceLinkService } from "../../../services/device-link/index";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

it("Given 独立账户中继与上游自建中转，同时运行时不互认凭证或共用设备目录", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "olume-relay-coexist-"));
  cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  const owner = createDeviceCredential();
  const signing = createRelaySigningKey(crypto);
  const relayId = randomUUID();
  await initializeRelay({
    dataDir: path.join(dataDir, "self-hosted"),
    name: "合成自建中转",
    ownerUserId: "test-account",
    ownerDeviceId: "test-owner",
    ownerDeviceName: "合成主人设备",
    ownerCredentialHash: owner.credentialHash,
    relayId,
    ownerPublicKey: signing.publicKey,
    ownerCert: issueRelayDeviceCert(crypto, signing.seed, {
      relayId,
      deviceId: "test-owner",
      publicKey: signing.publicKey,
      role: "owner",
      issuedAt: Date.now(),
    }),
  });
  const relay = await startRelayServer({
    dataDir: path.join(dataDir, "self-hosted"),
    host: "127.0.0.1",
  });
  cleanup.push(() => relay.close());
  const accountToken = "synthetic-account-session";
  const service = createDeviceLinkService({
    dataDirectory: path.join(dataDir, "account"),
    region: "global",
    isSessionActive: (identity) =>
      identity.ownerId === "test-account" &&
      identity.region === "global" &&
      identity.sessionId === "test-session" &&
      identity.deviceId === "test-owner",
    authenticate: async (token) => {
      if (token !== accountToken) throw new Error("合成账户认证拒绝");
      return {
        ownerId: "test-account",
        region: "global",
        sessionId: "test-session",
        deviceId: "test-owner",
        expiresAt: Date.now() + 60_000,
      };
    },
  });
  const server = createServer((req, res) => {
    void service.handleHttp(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  cleanup.push(async () => {
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("测试端口未绑定");
  const accountBase = `http://127.0.0.1:${address.port}`;
  const devices = (base: string, authorization: string) =>
    fetch(`${base}/api/device-link/devices`, { headers: { authorization } });
  expect(address.port).not.toBe(relay.port);
  expect(
    await (await devices(accountBase, `Bearer ${accountToken}`)).json(),
  ).toEqual({ devices: [] });
  const admitted = await devices(
    relay.localUrl,
    `CindyRelay ${owner.credential}`,
  );
  expect(admitted.status).toBe(200);
  expect(await admitted.json()).toMatchObject({
    devices: [{ deviceId: "test-owner", online: false }],
  });
  expect((await devices(relay.localUrl, `Bearer ${accountToken}`)).status).toBe(
    401,
  );
  expect(
    (await devices(accountBase, `CindyRelay ${owner.credential}`)).status,
  ).toBe(401);
  expect(
    (await devices(accountBase, `Bearer ${owner.credential}`)).status,
  ).toBe(401);
  await relay.close();
  expect((await devices(accountBase, `Bearer ${accountToken}`)).status).toBe(
    200,
  );
});
