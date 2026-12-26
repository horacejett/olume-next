// candidate.mjs 将此文件复制到候选 Git 导出目录。Electron、本地身份与任务执行用合成端口。
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterEach, expect, test, vi } from "vitest";
import { fixture, connect } from "../../../cloud.ts";
import { sharedTaskFixture } from "../../../legacy/services/device-link/shared-task/fixture.ts";
import { makeHarness } from "../../packages/maker-scheduler/src/__tests__/candidate-storage.ts";
import { makeForm } from "./src/renderer/features/scheduler/lib/__tests__/candidate-form.ts";
import { buildScheduleInput } from "./src/renderer/features/scheduler/lib/scheduleFormLogic.ts";
import {
  buildPluginScheduleFormOverrides,
  pluginScheduleNavigationState,
  readPluginScheduleCreateIntent,
} from "./src/renderer/features/scheduler/lib/pluginScheduleCreateIntent.ts";
import {
  registerScheduleHandlers,
  setSchedulerReady,
  resetSchedulerReady,
} from "./src/main/maker-ipc/schedule.ts";
import { DrizzleScheduleStorage } from "./src/main/scheduler-host/storage.ts";
import { GhostScheduleSlot } from "./src/main/cindy-brain/scheduleSlot.ts";
import { PluginDeviceSync } from "./src/main/cindy-brain/deviceSyncSlot.ts";
import { createPluginAutomationHostAccess } from "./src/main/cindy-brain/pluginAutomationHostAccessCore.ts";
import { pluginAutomationAccount } from "./src/main/device-link/pluginAutomationHost.desktop.ts";
import { withPluginAutomationHost } from "./src/main/scheduler-host/pluginAutomationHostGuard.ts";
import type { InstalledGhost, GhostScheduleDraftPush } from "./src/shared/ghost.ts";
import type { FireContext, Schedule, ScheduleRunner } from "@cindy/maker-scheduler";

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, input: unknown, extra?: unknown) => Promise<unknown>>(),
  url: "",
  token: "",
  deviceId: "computer-a",
  generation: 1,
  listeners: new Set<() => void>(),
  db: undefined as unknown,
  attempts: [] as string[],
  actions: [] as { action: string; runId: string; status: number; granted: boolean }[],
  refresh: vi.fn(async () => false),
  invalidateSession: vi.fn(),
}));
vi.mock("./src/main/appSessionState.js", () => ({
  activeOwnerScopeKey: () => String(state.generation),
  getActiveAppSession: () => ({ mode: "cloud", dataOwnerId: "test-owner" }),
  isAppSessionBoundaryPending: () => false,
  onAppSessionInvalidated: (listener: () => void) => {
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
  },
}));
vi.mock("./src/main/localDb/ipc/sessions.js", () => ({ broadcastSessionPatched: vi.fn() }));
vi.mock("./src/main/localDb/client/current.js", () => ({
  getCurrentDbClientSnapshot: () => ({
    client: { drizzle: state.db },
    userId: "test-owner",
    clientEpoch: state.generation,
  }),
  getCurrentDbClientUserId: () => "test-owner",
  getDbClient: () => ({ drizzle: state.db }),
}));
vi.mock("./src/main/clientEndpointsService.js", () => ({ getClientEndpoint: () => state.url }));
vi.mock("./src/main/device-link/selfHostedRelayRouting.js", () => ({
  activeSelfHostedRelay: () => {
    throw Error("不能走自建中继");
  },
}));
vi.mock("./src/main/authManager.js", () => ({
  getDeviceId: () => state.deviceId,
  getAccessToken: () => state.token,
  refresh: state.refresh,
  invalidateSession: state.invalidateSession,
}));
vi.mock("./src/main/i18n.js", () => ({ getResolvedMainLocale: () => "zh-CN" }));
vi.mock("./src/main/logger.js", () => ({
  maskPath: (path: string) => path,
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handler: (event: unknown, input: unknown, extra?: unknown) => Promise<unknown>) =>
      state.handlers.set(name, handler),
  },
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => process.env.HOME, getAppPath: () => process.env.HOME, isPackaged: false },
  net: {
    fetch: async (url: string, init: RequestInit) => {
      if (
        !url.startsWith(state.url + "/api/device-link/plugin-automation-host") ||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(state.url)
      )
        throw Error("仅允许隔离回环");
      const run = init.method === "POST" ? JSON.parse(String(init.body)) : null;
      if (run) state.attempts.push(run.action);
      const response = await fetch(url, { ...init, redirect: "error" });
      if (run) {
        const { action, runId } = run;
        const { granted } = await response.clone().json();
        state.actions.push({ action, runId, status: response.status, granted });
      }
      return response;
    },
  },
}));
vi.mock("./src/main/cindy-brain/index.js", () => ({ getGhostManager: () => null }));
vi.mock("./src/main/device-link/broadcast-tap.js", () => ({ tapWindowBroadcast: vi.fn() }));

vi.mock("./src/main/agent-island/service.js", () => ({ getAgentIslandService: () => null }));
vi.mock("./src/main/maker-host/session-provider-store.js", () => ({ getSessionProvider: vi.fn() }));
vi.mock("./src/main/maker-host/active-catalog.js", () => ({ getActiveCatalog: vi.fn() }));
vi.mock("./src/main/scheduler-host/pre-run-hook.js", () => ({}));
vi.mock("./src/main/scheduler-host/hook-script-generator.js", () => ({}));
vi.mock("./src/main/scheduler-host/script-capability-status.js", () => ({}));

const key = "org.acme/notes";
const ghost = {
  manifest: { id: "notes", name: "Notes", deviceSync: true, agent: { schedule: true } },
  enabled: true,
  namespace: "acme",
  namespaceState: "confirmed",
  instanceKey: "acme-notes",
  approval: { state: "approved", revision: "1" },
} as InstalledGhost;
const schedule = { id: "notes", primaryHostKey: key } as Schedule;
const context = () =>
  ({ signal: new AbortController().signal, runId: "synthetic", firedAt: Date.now() }) as FireContext;
const guard = (fire: ScheduleRunner["fire"]) => withPluginAutomationHost({ fire }, pluginAutomationAccount);
afterEach(() => {
  resetSchedulerReady();
  state.handlers.clear();
  state.actions.length = state.attempts.length = 0;
  state.deviceId = "computer-a";
  state.db = undefined;
  state.generation++;
  state.url = state.token = "";
  vi.clearAllMocks();
  expect(state.listeners.size).toBe(0);
});

async function signedIn(directory?: string) {
  const server = await fixture(directory);
  const alice = await server.login("alice", state.deviceId);
  state.url = server.base;
  state.token = alice.accessToken;
  const socket = await connect(server.base, state.token);
  return { server, socket, account: pluginAutomationAccount(key) };
}

function plugin(db: DatabaseSync, selected: InstalledGhost = ghost) {
  db.exec(
    "CREATE TABLE schedules(id TEXT,name TEXT,status TEXT,primary_host_key TEXT); INSERT INTO schedules VALUES('other','Other','active','public/notes')",
  );
  state.db = drizzle(async (sql, params) => ({
    rows: db
      .prepare(sql)
      .all(...params)
      .map((row) => Object.values(row)),
  }));
  return automationPlugin(selected);
}

function automationPlugin(selected: InstalledGhost) {
  const confirm = vi.fn(async () => true);
  const access = createPluginAutomationHostAccess({ account: pluginAutomationAccount, confirm, t: (s) => s });
  const service = new PluginDeviceSync({
    scope: () => String(state.generation),
    getGhost: () => selected,
    listGhosts: () => [selected],
    keys: { prepare: vi.fn(), getIdentity: vi.fn(), getPeerPublicKey: vi.fn(), pinPeerPublicKey: vi.fn() },
    deliver: vi.fn(),
    automationHost: (...args) => access(...args, true),
  });
  service.setActive(true);
  return {
    service,
    confirm,
    read: () => service.handle(selected.instanceKey!, { op: "automationHost" }),
    choose: (revision: number, useThisDevice: boolean, extra: Record<string, unknown> = {}) =>
      service.handle(selected.instanceKey!, {
        op: "selectAutomationHost",
        revision,
        useThisDevice,
        ...extra,
      }),
  };
}

function prepareDraft(selected: InstalledGhost, instance: string, preRunCheck: boolean, persistent = false) {
  const drafts: GhostScheduleDraftPush[] = [];
  const slot = new GhostScheduleSlot({
    getGhost: () => selected,
    sendToWindow: (payload) => {
      drafts.push(payload);
      return true;
    },
  });
  expect(
    slot.handleRequest(instance, {
      name: "测试",
      prompt: "核对本地笔记",
      primaryDeviceOnly: true,
      primaryHostKey: "public/other",
      ...(preRunCheck ? { preRunCheck: true } : {}),
    }),
  ).toEqual({ ok: true });
  const intent = readPluginScheduleCreateIntent(
    pluginScheduleNavigationState({ kind: "plugin-schedule-draft", ...drafts[0] }),
  )!;
  const input = buildScheduleInput(
    makeForm({
      ...buildPluginScheduleFormOverrides(intent),
      ...(persistent ? { persistentSession: true, useWorktree: false } : {}),
    }),
  );
  expect(input.primaryHostKey).toBe(key);
  return { input, draft: drafts[0] };
}

async function createFromDraft(input: ReturnType<typeof buildScheduleInput>) {
  return (await state.handlers.get("maker:schedule:create")!({}, input)) as Schedule;
}

async function saveDraft(
  h: ReturnType<typeof makeHarness>,
  selected: InstalledGhost,
  instance: string,
  preRunCheck = false,
) {
  const { input, draft } = prepareDraft(selected, instance, preRunCheck);
  expect(h.storage.schedules.size).toBe(0);
  registerScheduleHandlers();
  // 创建入口只应调用内存调度器。若绕过引擎访问桌面持久库，立即失败。
  setSchedulerReady(
    h.scheduler,
    new DrizzleScheduleStorage(() => {
      throw Error("合成任务禁止访问桌面持久库");
    }),
  );
  const saved = await createFromDraft(input);
  expect(saved.primaryHostKey).toBe(key);
  expect(await h.scheduler.get(saved.id)).toMatchObject({ primaryHostKey: key });
  expect(state.actions).toEqual([]);
  return { saved, draft, input };
}

test("插件确认、草稿、表单、IPC 保存和调度器走同一组织键，实际续租后释放", async () => {
  const { server, account } = await signedIn();
  const db = new DatabaseSync(":memory:");
  const p = plugin(db);
  const runner = guard(async (_s, ctx) => {
    await vi.waitFor(() => expect(state.actions.some((a) => a.action === "renew" && a.granted)).toBe(true), {
      timeout: 16000,
    });
    expect(ctx.canDispatch?.()).toBe(true);
    return { sessionId: "synthetic-task" };
  });
  const h = makeHarness({ runnerImpl: runner.fire });
  try {
    expect(await p.read()).toMatchObject({
      ok: true,
      revision: 0,
      selected: false,
      deviceId: null,
      localSchedule: "none",
    });
    p.confirm.mockResolvedValueOnce(false);
    expect(await p.choose(0, true)).toMatchObject({ ok: false, errorCode: "CANCELLED" });
    expect(await p.choose(0, true)).toMatchObject({
      ok: true,
      revision: 1,
      deviceId: state.deviceId,
      isPrimary: true,
    });
    expect(await p.choose(0, true)).toMatchObject({ ok: false, errorCode: "HOST_CHOICE_CHANGED" });
    expect(await p.choose(1, false, { targetDeviceId: "unregistered" })).toMatchObject({
      ok: false,
      errorCode: "TARGET_UNAVAILABLE",
    });
    const { saved } = await saveDraft(h, ghost, ghost.instanceKey!);
    db.prepare("INSERT INTO schedules VALUES(?,?,?,?)").run(
      saved.id,
      saved.name,
      saved.status,
      saved.primaryHostKey ?? null,
    );
    expect(await p.read()).toMatchObject({ localSchedule: "active" });
    await h.scheduler.runNow(saved.id);
    await vi.waitFor(
      () => expect(state.actions.map((a) => a.action)).toEqual(["acquire", "renew", "release"]),
      { timeout: 18000 },
    );
    expect(state.actions.map((a) => a.granted)).toEqual([true, true, false]);
    expect(new Set(state.actions.map((a) => a.runId)).size).toBe(1);
    expect(h.fireCalls).toHaveLength(1);
    await vi.waitFor(async () =>
      expect(await h.storage.listRuns(saved.id)).toEqual([expect.objectContaining({ status: "success" })]),
    );
    const second = await server.login("alice", "computer-b");
    await connect(server.base, second.accessToken);
    expect(await p.choose(1, false, { targetDeviceId: "computer-b" })).toMatchObject({
      ok: true,
      revision: 2,
      isPrimary: false,
      deviceId: "computer-b",
    });
    expect(await account.run("acquire", "follower")).toMatchObject({ granted: false });
    expect(await p.choose(2, false, { clearAnyDevice: true })).toMatchObject({
      ok: true,
      selected: false,
      deviceId: null,
      revision: 3,
    });
  } finally {
    await h.scheduler.stop();
    p.service.reset();
    db.close();
  }
});

async function beginLongRun() {
  const { server, account } = await signedIn();
  expect(await account.select(0, true)).toMatchObject({ isPrimary: true });
  const started = Promise.withResolvers<FireContext>();
  const pending = guard(async (_s, ctx) => {
    started.resolve(ctx);
    await once(ctx.signal, "abort");
    return { sessionId: "stopped" };
  }).fire(schedule, context());
  const running = await Promise.race([
    started.promise,
    pending.then(() => {
      throw Error("没有启动任务");
    }),
  ]);
  expect(running.canDispatch?.()).toBe(true);
  return { server, account, running, pending };
}

test.each(["登出", "从另一台电脑移除设备"])(
  "%s 后续租失败，守卫终止派发，重新登记不继承旧机位",
  async (action) => {
    const { server, running, pending } = await beginLongRun();
    if (action === "登出") {
      expect((await server.request("/api/auth/logout", state.token, {})).status).toBe(200);
    } else {
      const second = await server.login("alice", "computer-b");
      await connect(server.base, second.accessToken);
      const result = await server.http("/api/device-link/devices/" + state.deviceId, {
        method: "DELETE",
        headers: { Authorization: "Bearer " + second.accessToken },
      });
      expect(await result.json()).toEqual({ deviceId: state.deviceId, deleted: true });
    }
    await pending;
    expect(running.signal.aborted).toBe(true);
    expect(running.canDispatch?.()).toBe(false);
    expect(state.actions.map((a) => [a.action, a.status])).toEqual([
      ["acquire", 200],
      ["renew", 401],
      ["release", 401],
    ]);
    const fresh = await server.login("alice", state.deviceId);
    state.token = fresh.accessToken;
    await connect(server.base, state.token);
    expect(await pluginAutomationAccount(key).read()).toMatchObject({
      selected: false,
      revision: 1,
      deviceId: null,
    });
  },
);

async function takeOver(server: Awaited<ReturnType<typeof fixture>>) {
  const second = await server.login("alice", "computer-b");
  await connect(server.base, second.accessToken);
  // 第二台用独立身份发出 HTTP。第一台继续保持原会话，直到守卫收到续租失败并释放。
  const send = (path: string, method: string, body: object) =>
    server.http("/api/device-link/plugin-automation-host" + path, {
      method,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + second.accessToken },
      body: JSON.stringify({ key, ...body }),
    });
  const selected = await send("", "PUT", { revision: 1, useThisDevice: true });
  expect(await selected.json()).toMatchObject({ deviceId: "computer-b", revision: 2, isPrimary: true });
  const busy = await send("/run", "POST", { action: "acquire", runId: "early" });
  expect(await busy.json()).toMatchObject({ granted: false });
  return second;
}

test("另一台电脑接管后须等旧任务中止并释放，才能执行一次", async () => {
  const { server, running, pending } = await beginLongRun();
  const second = await takeOver(server);
  await pending;
  expect(running.signal.aborted).toBe(true);
  expect(state.actions.map((a) => [a.action, a.granted])).toEqual([
    ["acquire", true],
    ["renew", false],
    ["release", false],
  ]);
  state.token = second.accessToken;
  state.deviceId = "computer-b";
  const fire = vi.fn(async () => ({ sessionId: "second" }));
  expect(await guard(fire).fire(schedule, context())).toEqual({ sessionId: "second" });
  expect(fire).toHaveBeenCalledOnce();
  expect(state.actions.slice(3).map((a) => [a.action, a.granted])).toEqual([
    ["acquire", true],
    ["release", false],
  ]);
});

test("运行中服务停机，续租失败则中止，释放未送达时重启仍拒绝重复执行", async () => {
  const { server, account, running, pending } = await beginLongRun();
  await server.runtime.close();
  await pending;
  expect(running.signal.aborted).toBe(true);
  expect(running.canDispatch?.()).toBe(false);
  expect(state.attempts).toEqual(["acquire", "renew", "release"]);
  expect(state.actions.map((a) => a.action)).toEqual(["acquire"]);
  const after = await fixture(server.root);
  state.url = after.base;
  expect(await account.run("acquire", "early")).toMatchObject({ granted: false });
});

test("桌面账户切换时立即停止派发，不借新账户释放原租约", async () => {
  const { account, running, pending } = await beginLongRun();
  state.generation++;
  for (const notify of state.listeners) notify();
  expect(running.signal.aborted).toBe(true);
  await pending;
  expect(account.accountCurrent()).toBe(false);
  expect(running.canDispatch?.()).toBe(false);
  expect(state.attempts).toEqual(["acquire"]);
});

test("仅 WS 断开时官方 HTTP 可用，丧失本机持有权后同步停用，云端停机时跳过", async () => {
  const { server, account, socket } = await signedIn();
  await account.select(0, true);
  const db = new DatabaseSync(":memory:");
  const p = plugin(db);
  try {
    const closed = once(socket, "close");
    socket.close();
    await closed;
    expect(await p.read()).toMatchObject({ ok: true, isPrimary: true, revision: 1 });
    // 仅失去持有权或登出会调用 teardownActiveLink，普通 WS 断线不会。
    p.service.reset();
    expect(await p.read()).toMatchObject({ ok: false, errorCode: "SYNC_OFFLINE" });
    expect(await account.read()).toMatchObject({ isPrimary: true, revision: 1 });
    await connect(server.base, state.token);
    p.service.setActive(true);
    expect(await p.read()).toMatchObject({ ok: true, isPrimary: true, revision: 1 });
    expect(await account.run("acquire", "held")).toMatchObject({ granted: true });
    await server.runtime.close();
    const fire = vi.fn(async () => ({ sessionId: "unexpected" }));
    expect(await guard(fire).fire(schedule, context())).toMatchObject({ skipped: true });
    expect(fire).not.toHaveBeenCalled();
    const after = await fixture(server.root);
    state.url = after.base;
    expect(await account.run("acquire", "duplicate")).toMatchObject({ granted: false });
    expect(await account.run("renew", "held")).toMatchObject({ granted: true });
    await account.run("release", "held");
    expect(await account.run("acquire", "after-release")).toMatchObject({ granted: true });
    await account.run("release", "after-release");
  } finally {
    p.service.reset();
    db.close();
  }
});

test("原云版本不支持选机，绑定任务跳过；无绑定旧任务照常运行；旧响应缺设备 ID 时禁用跨机变更", async () => {
  const legacy = await sharedTaskFixture(false);
  await legacy.connect(legacy.host, false);
  state.url = legacy.base;
  state.token = legacy.host.sessionId;
  state.deviceId = legacy.host.deviceId;
  const account = pluginAutomationAccount(key);
  await expect(account.read()).rejects.toMatchObject({ statusCode: 501 });
  const db = new DatabaseSync(":memory:");
  const p = plugin(db);
  try {
    expect(await p.read()).toMatchObject({ ok: false, errorCode: "AUTOMATION_HOST_UNAVAILABLE" });
  } finally {
    p.service.reset();
    db.close();
  }
  const fire = vi.fn(async () => ({ sessionId: "legacy" }));
  const runner = guard(fire);
  expect(await runner.fire(schedule, context())).toMatchObject({ skipped: true });
  expect(fire).not.toHaveBeenCalled();
  expect(await runner.fire({ ...schedule, primaryHostKey: undefined }, context())).toEqual({
    sessionId: "legacy",
  });
  expect(fire).toHaveBeenCalledOnce();
  expect(
    account.prepareCrossDeviceSelection(
      { revision: 1, selected: true, isPrimary: false, deviceName: "Old" },
      { targetDeviceId: "pc" },
    ),
  ).toBeNull();
  expect(state.actions.map((a) => a.status)).toEqual([501]);
});
