import { expect, test } from "vitest";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { harness, setup, cleanups } from "../../../services/companion-cloud/testHarness.ts";
import { openSqliteModelStorage } from "../../../services/companion-cloud/modelStorage.ts";
import { openCompanionSqliteStore } from "../../../services/companion-cloud/sqlite-store.ts";
import {
  fakeLocal,
  memoryState,
  startCompanionCloud,
  createCompanionHomeRegistry,
  rejection,
} from "./host.ts";
import type { CompanionRuntimeActor } from "./original/runtime.ts";

function sqlite(dir: string) {
  const db = openCompanionSqliteStore(path.join(dir, "state.sqlite"));
  try {
    db.importState({ version: 1, owners: {} });
  } finally {
    db.close();
  }
  return openSqliteModelStorage(dir);
}
const key = "companion.install.v1";
const external = "local-bot";
const ownerA = "10000000-0000-4000-8000-000000000001";
const ownerB = "10000000-0000-4000-8000-000000000002";
// 原版不携带安装条件。模拟接线仅对本机停用开启，显式离线云删仍按原协议。
const guarded = process.env.GUARDED === "1";
interface InstallRow {
  key: string;
  value: { installationId: string; deviceId: string };
  revision: number;
}
interface Condition {
  expectedInstallationId: string;
  expectedInstallRevision: number;
}

async function fixture(mode: string) {
  const h = await harness(undefined, {
    companionInstallRetirement: guarded,
    readAccountAuthorization: () => ({ active: true, generation: 1 }),
    ...(mode === "sqlite" ? { openStorage: sqlite } : {}),
  });
  const { bot, human } = await setup(h);
  expect((await h.call("/me")).data.capabilities.companionInstallRetirementVersion).toBe(
    guarded ? 1 : undefined,
  );
  const marker = "companion.deleted.v2:" + bot;
  const readMarker = async () => (await h.call("/preferences?key=" + marker)).data;
  const actor = async () =>
    ((await h.call("/actors")).data as unknown as CompanionRuntimeActor[]).find((a) => a.id === bot)!;
  const register = async (installationId: string, expectedRevision: number, deviceId = "a") => {
    const result = await h.call(
      "/preferences",
      "POST",
      {
        key,
        operationId: "cinstall:" + bot + ":" + installationId + ":" + expectedRevision,
        expectedRevision,
        value: { installationId, deviceId },
      },
      bot,
      "one:" + deviceId,
    );
    expect(result.status).toBe(200);
    expect(result.data.revision).toBe(expectedRevision + 1);
    return result.data;
  };
  const trace: string[] = [];
  const actors = [await actor()];
  const hooks: { afterRead?: () => Promise<unknown>; afterMarker?: () => Promise<unknown> } = {};
  let frozen: Readonly<Condition> | undefined;
  let localRetire = false;
  const errors: string[] = [];
  const wires: Record<string, unknown>[] = [];
  const remember = (row: InstallRow | undefined) => {
    if (row?.key === key && row.value.installationId === ownerA && row.value.deviceId === "a" && !frozen) {
      frozen = Object.freeze({
        expectedInstallationId: row.value.installationId,
        expectedInstallRevision: row.revision,
      });
    }
  };
  const api = async <T>(route: string, method = "GET", body?: unknown, actorId?: string): Promise<T> => {
    const pref = (body as { key?: string } | undefined)?.key;
    const patch = method === "PATCH" && route === "/actors/" + bot;
    const deletion = patch || pref === marker;
    const wire = { ...(body as Record<string, unknown>) };
    if (deletion) {
      if (patch)
        expect(Object.keys(wire).sort()).toEqual(
          [
            "deleteDisposition",
            "disabled",
            ...(localRetire ? ["expectedHomeDeviceId"] : []),
            "homeDeviceId",
          ].sort(),
        );
      if (guarded && localRetire) {
        if (!frozen) throw Error("本机尚未确认安装归属");
        Object.assign(wire, frozen);
      }
      wires.push(wire);
    }
    const res = await h.call(route, method, deletion ? wire : body, actorId);
    trace.push(
      [
        method,
        patch ? "actor" : pref === marker ? "marker" : pref === key ? "install" : route,
        res.status,
      ].join(" "),
    );
    if (res.status >= 400) {
      const { code, details } = res.data.error as { code: string; details?: Record<string, unknown> };
      errors.push(code);
      throw rejection(res.status, code, details);
    }
    if (route === "/preferences?key=" + key) {
      remember((res.data as unknown as InstallRow[]).find((row) => row.key === key));
      await hooks.afterRead?.();
    }
    if (pref === key) remember(res.data as unknown as InstallRow);
    if (pref === marker) await hooks.afterMarker?.();
    return res.data as T;
  };
  const { state } = memoryState();
  const client = startCompanionCloud({
    api,
    endpoint: h.url,
    humanActorId: human,
    selfDeviceId: "a",
    current: () => true,
    actors: () => actors,
    bots: () => [],
    initialKick: false,
    deleteDisposition: () => true,
    host: {
      homes: createCompanionHomeRegistry(),
      openState: () => state,
      installationId: () => ownerA,
      readValues: async () => [],
      canonicalSession: async () => null,
      rowsAfter: async () => [],
      latestRows: async () => [],
      deliverToCanonical: async () => ({ ok: true as const }),
    },
  });
  cleanups.push(async () => client.dispose());
  const retire = async (keepLocalProject = false) => {
    localRetire = true;
    try {
      return await client.retire(external, { keepLocalProject });
    } finally {
      localRetire = false;
    }
  };
  const confirm = async () => {
    await client.reconcile([{ id: external, status: "active" }]);
    await client.waitForInstallCheck(external, bot);
    expect(client.installConfirmed(external, bot)).toBe(true);
  };

  const handOver = async () => {
    // 第二个安装用原 takeOver 执行同机 CAS 及原 claimInstall，资料与本地落盘由合成宿主隔离。
    const secondActors = [await actor()];
    const secondState = memoryState().state;
    const secondApi = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actorId?: string,
    ): Promise<T> => {
      const res = await h.call(route, method, body, actorId);
      if (method !== "GET")
        trace.push(["B", method, route === "/preferences" ? "install" : "home", res.status].join(" "));
      if (res.status >= 400) throw rejection(res.status, res.data.error.code);
      return res.data as T;
    };
    const second = startCompanionCloud({
      api: secondApi,
      endpoint: h.url,
      humanActorId: human,
      selfDeviceId: "a",
      current: () => true,
      actors: () => secondActors,
      bots: () => [],
      initialKick: false,
      deleteDisposition: () => true,
      host: {
        homes: createCompanionHomeRegistry(),
        openState: () => secondState,
        installationId: () => ownerB,
        readValues: async () => [],
        canonicalSession: async () => null,
        rowsAfter: async () => [],
        latestRows: async () => [],
        deliverToCanonical: async () => ({ ok: true as const }),
        materializer: fakeLocal().host,
      },
    });
    cleanups.push(async () => second.dispose());
    expect(await second.takeOver(external)).toEqual({ ok: true });
    expect(second.installConfirmed(external, bot)).toBe(true);
    expect((await h.call("/preferences?key=" + key, "GET", undefined, bot)).data).toEqual([
      { key, value: { installationId: ownerB, deviceId: "a" }, revision: 2 },
    ]);
    trace.push("B revision 2");
  };
  const profile = async () => {
    const value = { name: "n", description: "", soul: "", systemPrompt: "", user: "" };
    expect(
      (
        await h.call(
          "/preferences",
          "POST",
          { key: "companion.profile.v1", operationId: randomUUID(), expectedRevision: 0, value },
          bot,
        )
      ).status,
    ).toBe(200);
  };
  return {
    h,
    bot,
    marker,
    profile,
    retire,
    errors,
    wires,
    handOver,
    actor,
    readMarker,
    register,
    trace,
    client,
    hooks,
    confirm,
    state,
  };
}

for (const mode of ["json", "sqlite"]) {
  test(mode + " 同机 B 已持有安装，A 冷启动本机删除不写标记或停用", async () => {
    const f = await fixture(mode);
    await f.register(ownerB, 0);
    await f.retire();
    expect(f.trace).toEqual(["GET /preferences?key=" + key + " 200"]);
    expect(f.state.bot(external)?.retirePending).toBeUndefined();
    expect(await f.readMarker()).toEqual([]);
    expect(await f.actor()).toMatchObject({ disabled: false, homeDeviceId: "a" });
  });
  test(mode + " 同时争领时 B 抢先，A 安装 CAS 失败后停止", async () => {
    const f = await fixture(mode);
    f.hooks.afterRead = () => f.register(ownerB, 0);
    await f.retire();
    expect(f.trace).toEqual(["GET /preferences?key=" + key + " 200", "POST install 409"]);
    expect(f.state.bot(external)?.retirePending).toBeUndefined();
    expect(await f.readMarker()).toEqual([]);
    expect(await f.actor()).toMatchObject({ disabled: false, homeDeviceId: "a" });
  });
  test(mode + " A 仍持有安装时可正常本机停用", async () => {
    const f = await fixture(mode);
    await f.retire();
    expect(f.trace).toEqual([
      "GET /preferences?key=" + key + " 200",
      "POST install 200",
      "POST marker 200",
      "PATCH actor 200",
    ]);
    expect(f.wires).toHaveLength(2);
    if (guarded)
      for (const body of f.wires)
        expect(body).toMatchObject({ expectedInstallationId: ownerA, expectedInstallRevision: 1 });
    expect(await f.actor()).toMatchObject({ disabled: true, homeDeviceId: null, deleteDisposition: "purge" });
  });
  for (const timing of ["缓存已确认后", "读安装后写标记前", "写标记后停用前"]) {
    test(mode + " 复现同设备更换安装窗口 " + timing, async () => {
      const f = await fixture(mode);
      await f.register(ownerA, 0);
      await f.profile();
      if (timing === "缓存已确认后") {
        await f.confirm();
        await f.handOver();
      } else if (timing === "读安装后写标记前") f.hooks.afterRead = f.handOver;
      else f.hooks.afterMarker = f.handOver;
      const result = await f.retire(true).then(
        () => null,
        (e: Error) => e.message,
      );
      const actor = await f.actor();
      expect(f.trace).toContain("B revision 2");
      expect(f.trace.filter((row) => row.startsWith("GET"))).toHaveLength(1);
      if (guarded) {
        const after = timing === "写标记后停用前";
        expect(f.trace.at(-1)).toBe(after ? "PATCH actor 409" : "POST marker 409");
        expect(f.errors).toEqual(["INSTALLATION_CONFLICT"]);
        expect(result).toBe("INSTALLATION_CONFLICT");
        expect(f.wires).toHaveLength(after ? 2 : 1);
        for (const body of f.wires)
          expect(body).toMatchObject({ expectedInstallationId: ownerA, expectedInstallRevision: 1 });
        expect(actor).toMatchObject({ disabled: false, homeDeviceId: "a" });
        expect(await f.readMarker()).toEqual([]);
      } else {
        expect(result).toBeNull();
        expect(f.wires).toHaveLength(2);
        for (const body of f.wires) {
          expect(body).not.toHaveProperty("expectedInstallationId");
          expect(body).not.toHaveProperty("expectedInstallRevision");
        }
        expect(f.trace.at(-1)).toBe("PATCH actor 200");
        expect(actor).toMatchObject({
          disabled: true,
          homeDeviceId: null,
          deleteDisposition: "keep_project",
        });
      }
    });
  }
  test(mode + " 对照识别到新安装后，原本机删除被拦，显式云端删除仍可用", async () => {
    const f = await fixture(mode);
    await f.register(ownerB, 0);
    await f.client.reconcile([{ id: external, status: "active" }]);
    await f.client.waitForInstallCheck(external, f.bot);
    expect(f.client.isShadowed(external)).toBe(true);
    expect(await f.client.retireHere(external, f.bot)).toBe(false);
    expect(await f.readMarker()).toEqual([]);
    expect(await f.actor()).toMatchObject({ disabled: false, homeDeviceId: "a" });
    const outcome = await f.client.deleteCompanion(external);
    expect(outcome).toEqual({ ok: true });
    for (const body of f.wires) {
      expect(body).not.toHaveProperty("expectedInstallationId");
      expect(body).not.toHaveProperty("expectedInstallRevision");
    }
    expect(await f.actor()).toMatchObject({ disabled: true, homeDeviceId: null, deleteDisposition: "purge" });
  });
  test(mode + " 对照更换设备，A 的旧 PATCH 遭主力冲突", async () => {
    const f = await fixture(mode);
    await f.register(ownerA, 0);
    await f.profile();
    f.hooks.afterMarker = async () => {
      expect(
        (
          await f.h.call(
            "/actors/" + f.bot,
            "PATCH",
            { homeDeviceId: "b", expectedHomeDeviceId: "a" },
            undefined,
            "one:b",
          )
        ).status,
      ).toBe(200);
      await f.register(ownerB, 1, "b");
    };
    await f.retire();
    expect(f.trace.at(-1)).toBe("PATCH actor 409");
    expect(f.errors).toEqual(["HOME_DEVICE_CONFLICT"]);
    expect(f.state.bot(external)?.retirePending).toBeUndefined();
    expect(await f.readMarker()).toEqual([]);
    expect(await f.actor()).toMatchObject({ disabled: false, homeDeviceId: "b" });
  });
}
