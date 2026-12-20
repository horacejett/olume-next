// 由 verify.mjs 放入一次性目录。两个客户端的请求都走本地真实 HTTP，仅在指定位置中断传输。
import { afterEach, describe, expect, it, vi } from "vitest";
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
const bot = "mixed_bot";
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllGlobals();
});

interface Write {
  method: string;
  body: Record<string, unknown>;
}

async function fixture(sqlite: boolean, startOld = false) {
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
  let service = await open(true);
  const restart = async (enabled: boolean) => {
    await service.close();
    service = await open(enabled, service.root);
  };
  const writes: Write[] = [];
  const hooks: { beforePatch?: () => Promise<void>; loseReply?: string } = {};
  const send = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const { origin, pathname, search } = new URL(url);
    expect(origin).toBe(process.env.OLUME_CHAT_LOOPBACK_URL);
    const body = options.body ? (JSON.parse(String(options.body)) as Record<string, unknown>) : {};
    const method = options.method!;
    const patch = method === "PATCH" && body.disabled === true;
    if (patch || String(body.key).startsWith("companion.deleted.v2:")) writes.push({ method, body });
    if (patch) await hooks.beforePatch?.();
    const response = await send(service.url + pathname + search, { ...options, redirect: "error" });
    if (patch && hooks.loseReply) {
      expect(response.status).toBe(200);
      await response.text();
      throw new Error(hooks.loseReply);
    }
    return response;
  });
  const first = await (startOld ? oldDevice : createDevice)("studio", () => [], { installationId: "A" });
  stops.push(first.stop);
  first.profiles.set(bot, { ...profile });
  await first.refresh();
  await waitFor(() => first.runtime.installConfirmed(bot), "确认 A");
  await first.runtime.syncNow();
  const actorId = first.actor(bot)!.id;
  const actor = async () => (await first.api<Array<{ id: string }>>("/actors")).find((a) => a.id === actorId);
  const markers = () => first.api("/preferences?key=companion.deleted.v2%3A" + actorId);
  const competitor = async () => {
    const next = await (startOld ? createDevice : oldDevice)("studio", () => [], { installationId: "B" });
    stops.push(next.stop);
    next.profiles.set(bot, { ...profile });
    await next.refresh();
    await waitFor(() => next.runtime.isShadowed(bot), "B 识别 A");
    return async () => {
      expect(await next.runtime.takeOver(bot)).toEqual({ ok: true });
      expect(next.runtime.installConfirmed(bot)).toBe(true);
    };
  };
  const resume = async (enabled: boolean) => {
    first.stop();
    await restart(enabled);
    first.restart();
    await first.refresh();
  };
  return { first, hooks, actor, markers, writes, resume, competitor };
}

describe.each(["json", "sqlite"])("%s", (format) => {
  it.each([false, true])("双方同机，另一版在最后一步前接管，旧版先启动 %s", async (old) => {
    const { first, hooks, actor, markers, competitor, writes, resume } = await fixture(
      format === "sqlite",
      old,
    );
    hooks.beforePatch = await competitor();
    first.profiles.delete(bot);
    await first.runtime.retire(bot);
    expect(writes.map((w) => w.method)).toEqual(old ? ["PATCH"] : ["POST", "PATCH"]);
    expect(first.runtime.state.bot(bot)?.retirePending).toBeUndefined();
    expect(await actor()).toMatchObject({ disabled: false, homeDeviceId: "studio" });
    expect(await markers()).toEqual([]);
    delete hooks.beforePatch;
    await resume(false);
    expect(await actor()).toMatchObject({ disabled: false, homeDeviceId: "studio" });
    expect(writes).toHaveLength(old ? 1 : 2);
  });

  it("写标记后断网，关闭能力保留原意图，重新开启后仍用原版本", async () => {
    const { first, hooks, actor, markers, writes, resume } = await fixture(format === "sqlite");
    hooks.beforePatch = async () => {
      throw new Error("ECONNRESET");
    };
    first.profiles.delete(bot);
    await expect(first.runtime.retire(bot)).rejects.toThrow("ECONNRESET");
    expect(await markers()).toHaveLength(1);
    delete hooks.beforePatch;
    await resume(false);
    const guard = { expectedInstallationId: "A", expectedInstallRevision: 1 };
    expect(first.runtime.state.bot(bot)?.retireInstall).toMatchObject(guard);
    expect(await actor()).toMatchObject({ disabled: false });
    expect(writes).toHaveLength(2);
    await resume(true);
    await waitFor(() => !first.runtime.state.bot(bot)?.retirePending, "恢复退休");
    expect(writes.map((w) => w.method)).toEqual(["POST", "PATCH", "POST", "PATCH"]);
    for (const write of writes) expect(write.body).toMatchObject(guard);
    expect(await actor()).toMatchObject({
      disabled: true,
      homeDeviceId: null,
      deleteDisposition: "keep_project",
    });
  });

  it("未归类的 fetch failed 先保留待确认状态，重连读到终态后清除", async () => {
    const { first, hooks, actor, writes, resume } = await fixture(format === "sqlite");
    first.profiles.delete(bot);
    hooks.loseReply = "fetch failed";
    await expect(first.runtime.retire(bot)).rejects.toThrow("fetch failed");
    expect(first.runtime.state.bot(bot)?.retirePending).toBe(true);
    await resume(true);
    expect(first.runtime.state.bot(bot)?.retirePending).toBeUndefined();
    expect(writes).toHaveLength(2);
    expect(await actor()).toMatchObject({
      disabled: true,
      homeDeviceId: null,
      deleteDisposition: "keep_project",
    });
  });

  it("停用已提交但回执丢失，复读含处置的 actor 后不再重发", async () => {
    const { first, hooks, actor, markers, writes, resume } = await fixture(format === "sqlite");
    first.profiles.delete(bot);
    hooks.loseReply = "ECONNRESET";
    await first.runtime.retire(bot);
    expect(first.runtime.state.bot(bot)?.retirePending).toBeUndefined();
    expect(first.calls.at(-1)).toEqual({ route: "/actors", method: "GET" });
    await resume(false);
    expect(writes).toHaveLength(2);
    expect(await actor()).toMatchObject({
      disabled: true,
      homeDeviceId: null,
      deleteDisposition: "keep_project",
    });
    expect(await markers()).toHaveLength(1);
  });
});
