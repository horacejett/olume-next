import { afterEach } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import WebSocket from "ws";
import { createDeviceLinkService } from "./index.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { createProviderShareApi } from "../../packages/device-link/src/providerShareApi.ts";

export const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const scopeCapability = "provider-share-v1";

export async function sharingFixture(direct = false) {
  let now = Date.now();
  const directory = await mkdtemp(path.join(tmpdir(), "olume-sharing-"));
  closes.push(() => rm(directory, { recursive: true, force: true }));
  const keys = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "synthetic" };
  const issuer = "https://synthetic.invalid";
  const sessions = new Map<string, CloudPrincipal>();
  const disabledOwners = new Set<string>();
  const accountGenerations = new Map<string, number>();
  const actor = (ownerId: string, deviceId: string, incarnation = "") => {
    const value = {
      ownerId,
      deviceId,
      sessionId: ownerId + ":" + deviceId + incarnation,
      region: "global" as const,
      expiresAt: Date.now() + 3600_000,
    };
    sessions.set(value.sessionId, value);
    if (!accountGenerations.has(ownerId)) accountGenerations.set(ownerId, 1);
    return value;
  };
  const host = actor("owner", "desktop"),
    guest = actor("guest", "desktop"),
    sibling = actor("owner", "sibling"),
    outsider = actor("outsider", "desktop");
  const options = {
    dataDirectory: directory,
    region: "global" as const,
    authenticate: async (token: string) => {
      const result = sessions.get(token);
      if (!result || disabledOwners.has(result.ownerId))
        throw Error("UNAUTHORIZED");
      return { ...result };
    },
    revokeDeviceSessions: async (who: CloudPrincipal, deviceId: string) => {
      for (const [id, value] of sessions)
        if (value.ownerId === who.ownerId && value.deviceId === deviceId)
          sessions.delete(id);
    },
    providerSharing: {
      readAccountStatus: (owner: Pick<CloudPrincipal, "ownerId" | "region">) =>
        owner.region === "global" && accountGenerations.has(owner.ownerId)
          ? {
              active: !disabledOwners.has(owner.ownerId),
              generation: String(accountGenerations.get(owner.ownerId)),
            }
          : null,
      publicBaseUrl: "https://sharing.example.invalid",
      now: () => now,
      ...(direct
        ? {
            direct: {
              isSessionActive(
                identity: Pick<
                  CloudPrincipal,
                  "ownerId" | "region" | "deviceId" | "sessionId"
                >,
              ) {
                const saved = sessions.get(identity.sessionId);
                return (
                  !!saved &&
                  !disabledOwners.has(saved.ownerId) &&
                  saved.ownerId === identity.ownerId &&
                  saved.region === identity.region &&
                  saved.deviceId === identity.deviceId &&
                  saved.expiresAt > now
                );
              },
            },
          }
        : {}),
      identity: {
        issuer,
        readKeys: () => ({ keys: [jwk] }),
        readSubject: async (who: CloudPrincipal) => {
          if (!sessions.has(who.sessionId)) throw Error("UNAUTHORIZED");
          return "membership:" + who.ownerId;
        },
      },
    },
  };
  let service = createDeviceLinkService(options);
  const server = createServer((req, res) => {
    void service.handleHttp(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    void service.handleUpgrade(req, socket, head);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("无合成端口");
  const base = `http://127.0.0.1:${address.port}`;
  closes.push(async () => {
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const raw = (
    who: CloudPrincipal,
    url: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) =>
    fetch(base + url, {
      method,
      headers: {
        Authorization: `Bearer ${who.sessionId}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const api = (who: CloudPrincipal) =>
    createProviderShareApi({
      captureScope: () => ({ isCurrent: () => true }),
      request: async (url, input) => {
        const response = await raw(who, url, input.body, input.method);
        const result = await response.json();
        if (!response.ok) throw Error(JSON.stringify(result));
        return result;
      },
    });
  const card = async (
    who: CloudPrincipal,
    purpose: string,
    nonce: string,
    overrides: Record<string, unknown> = {},
  ) =>
    new SignJWT({
      typ: "identity-card",
      name: who.ownerId,
      picture: null,
      region: who.region,
      purpose,
      nonce,
      ...overrides,
    })
      .setProtectedHeader({ alg: "RS256", kid: "synthetic" })
      .setIssuer(issuer)
      .setAudience("cindy-provider-share")
      .setSubject("membership:" + who.ownerId)
      .setIssuedAt(Math.floor(now / 1000))
      .setExpirationTime(Math.floor(now / 1000) + 300)
      .sign(keys.privateKey);
  const link = async () =>
    api(host).createLink({
      providerId: "provider",
      providerLabel: "Shared provider",
      deviceName: "Shared computer",
      identityCard: await card(
        host,
        "share-link",
        digest(host.deviceId + ":provider"),
      ),
    });
  const apply = async (invitation: string, who = guest) =>
    api(who).sendRequest(
      invitation,
      await card(who, "share-request", digest(invitation)),
    );
  const connect = async (
    who: CloudPrincipal,
    capabilities = [scopeCapability],
  ) => {
    const ws = new WebSocket(
      base.replace("http:", "ws:") + "/api/device-link/ws",
      { headers: { Authorization: `Bearer ${who.sessionId}` } },
    );
    const messages: unknown[] = [];
    ws.on("message", (bytes) => messages.push(JSON.parse(bytes.toString())));
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        v: 1,
        kind: "hello",
        payload: {
          deviceName: who.deviceId,
          platform: "darwin",
          appVersion: "test",
          remoteControlEnabled: true,
          busy: false,
          capabilities,
        },
      }),
    );
    const hello = await next(ws, messages, "hello-ack");
    return { ws, messages, hello };
  };
  return {
    directory,
    base,
    host,
    guest,
    sibling,
    outsider,
    options,
    sessions,
    disabledOwners,
    accountGenerations,
    changeStatus(ownerId: string, active: boolean) {
      if (active) disabledOwners.delete(ownerId);
      else disabledOwners.add(ownerId);
      accountGenerations.set(ownerId, accountGenerations.get(ownerId)! + 1);
    },
    actor,
    api,
    raw,
    card,
    link,
    apply,
    connect,
    clock(milliseconds: number) {
      now += milliseconds;
    },
    async restart() {
      await service.close();
      service = createDeviceLinkService(options);
    },
  };
}
export async function next(
  ws: WebSocket,
  messages: unknown[],
  kind: string,
): Promise<Record<string, unknown>> {
  const take = () => {
    const index = messages.findIndex(
      (value) => (value as { kind?: string }).kind === kind,
    );
    return index < 0
      ? undefined
      : (messages.splice(index, 1)[0] as Record<string, unknown>);
  };
  const ready = take();
  if (ready) return ready;
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      ws.off("message", receive);
    };
    const receive = () => {
      const value = take();
      if (value) {
        finish();
        resolve(value);
      }
    };
    const timer = setTimeout(() => {
      finish();
      reject(Error("未收到合成帧 " + kind));
    }, 2000);
    ws.on("message", receive);
  });
}
