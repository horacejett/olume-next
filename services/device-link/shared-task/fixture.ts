import { afterEach, expect, vi } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import WebSocket from "ws";
import type { CloudPrincipal } from "../../cloud-contract.ts";
import type { Envelope } from "../../../packages/device-link-protocol/src/index.ts";
import { createSharedTaskApi } from "../../../packages/device-link/src/sharedTaskApi.ts";
import { createDeviceLinkService } from "../index.ts";
const closes: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closes.splice(0).reverse()) await close();
});
export async function sharedTaskFixture(enabled = true) {
  const directory = await mkdtemp(path.join(tmpdir(), "olume-task-wire-"));
  closes.push(() => rm(directory, { recursive: true, force: true }));
  let now = Date.now(),
    locked = true;
  const sessions = new Map<string, CloudPrincipal>(),
    accounts = new Map<string, { active: boolean; generation: string }>();
  const actor = (ownerId: string, deviceId = ownerId + "-desktop") => {
    const value: CloudPrincipal = {
      ownerId,
      deviceId,
      region: "global",
      sessionId: ownerId + ":" + deviceId,
      expiresAt: Date.now() + 3_600_000,
    };
    sessions.set(value.sessionId, value);
    accounts.set(
      ownerId,
      accounts.get(ownerId) ?? { active: true, generation: "1" },
    );
    return value;
  };
  const host = actor("host"),
    guest = actor("guest"),
    outsider = actor("outsider");
  const isSessionActive = (
    who: Pick<CloudPrincipal, "ownerId" | "region" | "deviceId" | "sessionId">,
  ) => {
    const saved = sessions.get(who.sessionId);
    return (
      !!saved &&
      accounts.get(saved.ownerId)?.active === true &&
      saved.ownerId === who.ownerId &&
      saved.region === who.region &&
      saved.deviceId === who.deviceId &&
      saved.expiresAt > Date.now()
    );
  };
  const authenticate = vi.fn(async (token: string) => {
    const principal = sessions.get(token);
    if (!principal || !isSessionActive(principal)) throw Error("UNAUTHORIZED");
    return { ...principal };
  });
  let service: ReturnType<typeof createDeviceLinkService>;
  const server = createServer((request, response) => {
    void service.handleHttp(request, response).then((handled) => {
      if (!handled) {
        response.writeHead(404);
        response.end();
      }
    });
  });
  server.on("upgrade", (request, socket, head) => {
    void service.handleUpgrade(request, socket, head);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("合成端口无效");
  const base = "http://127.0.0.1:" + address.port;
  const options = {
    authenticate,
    isSessionActive,
    dataDirectory: directory,
    region: "global" as const,
    maintenanceIntervalMs: 60_000,
    revokeDeviceSessions: async (who: CloudPrincipal, deviceId: string) => {
      for (const [id, saved] of sessions)
        if (saved.ownerId === who.ownerId && saved.deviceId === deviceId)
          sessions.delete(id);
    },
    media: {
      publicBaseUrl: base,
      allowLoopback: true,
      maxObjectBytes: 1024 * 1024,
      maxOwnerBytes: 2 * 1024 * 1024,
      maxTotalBytes: 4 * 1024 * 1024,
    },
    ...(enabled
      ? {
          sharedTasks: {
            assertLocked() {
              if (!locked) throw Error("合成锁已释放");
            },
            readSubject: (who: CloudPrincipal) => "membership-" + who.ownerId,
            readAccountStatus: (
              who: Pick<CloudPrincipal, "ownerId" | "region">,
            ) =>
              who.region === "global"
                ? (accounts.get(who.ownerId) ?? null)
                : null,
            now: () => now,
          },
        }
      : {}),
  };
  service = createDeviceLinkService(options);
  closes.push(async () => {
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const raw = (
    who: CloudPrincipal,
    route: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) =>
    fetch(base + route, {
      method,
      headers: {
        Authorization: "Bearer " + who.sessionId,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(5000),
    });
  const api = (who: CloudPrincipal) =>
    createSharedTaskApi({
      captureScope: () => ({ isCurrent: () => true }),
      request: async (route, input) => {
        const response = await raw(who, route, input.body, input.method),
          body: unknown = await response.json();
        if (!response.ok) throw Error(JSON.stringify(body));
        return body;
      },
    });
  const connect = async (who: CloudPrincipal, capable = true) => {
    const ws = new WebSocket(
      base.replace("http:", "ws:") + "/api/device-link/ws",
      { headers: { Authorization: "Bearer " + who.sessionId } },
    );
    const frames: Envelope[] = [],
      closed: number[] = [];
    ws.on("message", (bytes) => frames.push(JSON.parse(bytes.toString())));
    ws.on("close", (code) => closed.push(code));
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        v: 1,
        kind: "hello",
        payload: {
          deviceName: who.deviceId,
          platform: "darwin",
          appVersion: "synthetic",
          remoteControlEnabled: false,
          busy: false,
          capabilities: capable ? ["shared-task-v2"] : [],
        },
      }),
    );
    await vi.waitFor(() =>
      expect(frames.some((frame) => frame.kind === "hello-ack")).toBe(true),
    );
    return {
      ws,
      frames,
      closed,
      send(frame: Envelope) {
        ws.send(JSON.stringify(frame));
      },
    };
  };
  const join = async () => {
    const connection = await connect(host);
    const task = await api(host).create("local-session", "共同任务"),
      invite = await api(host).invite(task.sharedTaskId),
      member = await api(guest).join(invite.invitation, "访客");
    return { ...task, invite, member, connection };
  };
  return {
    directory,
    base,
    options,
    authenticate,
    sessions,
    accounts,
    host,
    guest,
    outsider,
    actor,
    raw,
    api,
    connect,
    join,
    advance(ms: number) {
      now += ms;
    },
    unlock() {
      locked = false;
    },
    async restart() {
      await service.close();
      service = createDeviceLinkService(options);
    },
  };
}
