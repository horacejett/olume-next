import { afterEach, expect } from "vitest";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCompanionCloud, type CompanionCloudOptions } from "./index.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";

interface ReplyMessage {
  seq: string;
  content: Array<{ text: string }>;
  sourceId?: string;
}
interface Reply {
  id: string;
  actor: { id: string };
  revision: number;
  execution: { id: string; epoch: number; status: string };
  error: { code: string };
  [key: number]: ReplyMessage;
}
export const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
export async function harness(
  dir?: string,
  overrides: Partial<CompanionCloudOptions> = {},
) {
  const root =
    dir ?? (await mkdtemp(path.join(os.tmpdir(), "olume-companion-")));
  if (!dir) cleanups.push(() => rm(root, { recursive: true, force: true }));
  let clock = Date.now();
  const revoked = new Set<string>();
  const service = createCompanionCloud({
    dataDir: root,
    region: "cn",
    now: () => clock,
    // 测试专用正本：合成账户均处于同一有效代次；负向测试显式覆盖。
    readAccountAuthorization: () => ({ active: true, generation: 1 }),
    authenticate: async (token) => {
      if (
        revoked.has(token) ||
        !["one:a", "one:b", "two:a", "global:a"].includes(token)
      )
        throw Error("拒绝");
      const [owner, device] = token.split(":");
      return {
        ownerId: owner!,
        deviceId: device!,
        region: owner === "global" ? "global" : "cn",
        sessionId: token,
        expiresAt: clock + 3600000,
      } satisfies CloudPrincipal;
    },
    ...overrides,
  });
  const server = createServer((req, res) => {
    void service.handleHttp(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    void service.handleUpgrade(req, socket, head).then((handled) => {
      if (!handled) socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("地址");
  const url = `http://127.0.0.1:${address.port}`;
  let stopped = false;
  const close = async () => {
    if (stopped) return;
    stopped = true;
    await service.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  async function call(
    route: string,
    method = "GET",
    body?: unknown,
    actor?: string,
    token = "one:a",
  ) {
    const response = await fetch(url + "/v1" + route, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(actor ? { "X-Chat-Actor": actor } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: (await response.json()) as Reply };
  }
  return {
    service,
    root,
    url,
    call,
    close,
    revoked,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}
export async function setup(h: Awaited<ReturnType<typeof harness>>) {
  const human = (await h.call("/me")).data.actor.id as string;
  const bot = (
    await h.call("/actors", "POST", {
      operationId: "bot",
      kind: "bot",
      externalId: "local-bot",
      name: "合成伙伴",
    })
  ).data.id as string;
  expect(
    (
      await h.call(`/actors/${bot}`, "PATCH", {
        homeDeviceId: "a",
        expectedHomeDeviceId: null,
      })
    ).status,
  ).toBe(200);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: "room",
      kind: "direct",
      name: "合成对话",
      participants: [bot],
      sourceId: bot,
    })
  ).data.id as string;
  return { human, bot, room };
}
