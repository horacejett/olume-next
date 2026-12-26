// 由 verify.mjs 放入一次性目录。两个客户端的请求都走本地真实 HTTP，仅在指定位置中断传输。
import { afterEach, expect, vi } from "vitest";
import { join } from "node:path";
import { harness } from "../../services/companion-cloud/testHarness.ts";
import { openCompanionSqliteStore } from "../../services/companion-cloud/sqlite-store.ts";
import { openSqliteModelStorage } from "../../services/companion-cloud/modelStorage.ts";
import { createDevice, waitFor } from "./current/apps/desktop/src/main/companion-cloud/__tests__/device.ts";
import { createDevice as oldDevice } from "./legacy/apps/desktop/src/main/companion-cloud/__tests__/device.ts";

const profile = {
  status: "active",
  displayName: "Local",
  description: "",
  soul: "cloud",
  user: "",
  systemPrompt: "",
};
export const bot = "mixed_bot";
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllGlobals();
});

interface Write {
  method: string;
  body: Record<string, unknown>;
  route: string;
  headers: HeadersInit | undefined;
  status?: number;
  error?: string;
}

export { createDevice, oldDevice, waitFor };

export async function fixture(sqlite: boolean, start = createDevice, other = oldDevice, enabled = true) {
  const access = { active: true, generation: 1 };
  function init(dir: string) {
    const db = openCompanionSqliteStore(join(dir, "state.sqlite"));
    try {
      db.importState({ version: 1, owners: {} });
    } finally {
      db.close();
    }
    return openSqliteModelStorage(dir);
  }
  const open = (enabled: boolean, root?: string) =>
    harness(root, {
      companionInstallRetirement: enabled,
      readAccountAuthorization: () => ({ ...access }),
      openStorage: sqlite ? (root ? openSqliteModelStorage : init) : undefined,
      authenticate: async (token) => {
        if (token !== "e2emixed@studio") throw Error("拒绝");
        return {
          ownerId: "e2emixed",
          deviceId: "studio",
          sessionId: "test",
          region: "cn",
          expiresAt: Date.now() + 3600000,
        };
      },
    });
  let service = await open(enabled);
  const restart = async (enabled: boolean) => {
    await service.close();
    service = await open(enabled, service.root);
  };
  const writes: Write[] = [];
  const claims: Write[] = [];
  const hooks: {
    beforeClaim?: () => Promise<unknown>;
    beforePatch?: () => Promise<unknown>;
    beforeMarker?: () => Promise<unknown>;
    loseReply?: string;
  } = {};
  const send = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const { origin, pathname, search } = new URL(url);
    expect(origin).toBe(process.env.OLUME_CHAT_LOOPBACK_URL);
    const body = options.body ? (JSON.parse(String(options.body)) as Record<string, unknown>) : {};
    const method = options.method!;
    const patch = method === "PATCH" && body.disabled === true;
    const marker = String(body.key).startsWith("companion.deleted.v2:");
    const write: Write = { method, body, route: pathname + search, headers: options.headers };
    const claim = body.key === "companion.install.v1";
    if (claim) claims.push(write);
    if (patch || marker) writes.push(write);
    if (claim) await hooks.beforeClaim?.();
    if (marker) await hooks.beforeMarker?.();
    if (patch) await hooks.beforePatch?.();
    const response = await send(service.url + pathname + search, { ...options, redirect: "error" });
    if (patch || marker || claim) {
      write.status = response.status;
      if (!response.ok) write.error = (await response.clone().json()).error.code;
    }
    if (patch && hooks.loseReply) {
      expect(response.status).toBe(200);
      await response.text();
      throw new Error(hooks.loseReply);
    }
    return response;
  });
  const first = await start("studio", () => [], { installationId: "A" });
  stops.push(first.stop);
  first.profiles.set(bot, { ...profile });
  await first.refresh();
  await waitFor(() => first.runtime.installConfirmed(bot), "确认 A");
  await first.runtime.syncNow();
  const actorId = first.actor(bot)!.id;
  const actor = async () => (await first.api<Array<{ id: string }>>("/actors")).find((a) => a.id === actorId);
  const markers = () => first.api("/preferences?key=companion.deleted.v2%3A" + actorId);
  const installation = () => first.api("/preferences?key=companion.install.v1", "GET", undefined, actorId);
  const competitor = async (installationId = "B") => {
    const next = await other("studio", () => [], { installationId });
    stops.push(next.stop);
    next.profiles.set(bot, { ...profile });
    await next.refresh();
    await waitFor(
      () => (installationId === "A" ? next.runtime.installConfirmed(bot) : next.runtime.isShadowed(bot)),
      "识别现有认领",
    );
    return async (expected = true) => {
      const result = await next.runtime.takeOver(bot);
      expect(result).toEqual(expected ? { ok: true } : { ok: false, code: "FAILED" });
      expect(next.runtime.installConfirmed(bot)).toBe(expected);
      return next;
    };
  };
  const resume = async (enabled: boolean) => {
    first.stop();
    await restart(enabled);
    first.restart();
    await first.refresh();
  };
  return {
    first,
    hooks,
    actor,
    actorId,
    markers,
    writes,
    claims,
    resume,
    restart,
    competitor,
    access,
    installation,
  };
}
