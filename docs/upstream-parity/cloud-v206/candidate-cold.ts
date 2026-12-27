// 此段仅拼入 --cold 的 Git 导出目录。每个阶段运行在新的 Vitest 进程中。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { drizzle as openDrizzle } from "drizzle-orm/better-sqlite3";
import { Scheduler } from "@cindy/maker-scheduler";
import { DL_SESSION_HANDOFF_CHANNEL } from "@cindy/device-link";
import * as schema from "./src/main/localDb/schema.ts";
import { createBetterSqliteDatabase } from "./src/main/localDb/betterSqliteFactory.ts";
import { loadSqliteVec } from "./src/main/localDb/__tests__/sqliteVecTestUtils.ts";
import { readSchemaVersion, runMigrationReplay } from "./src/main/localDb/migrationRunner.ts";
import { createRemoteSessionHandoff } from "./src/main/mcp-integrations/sessionHandoffRemote.ts";
import { captureAgentRequest } from "./src/main/maker-ipc/forwardedRequest.ts";
import { registerSessionHandoffIpc } from "./src/main/maker-ipc/sessionHandoffIpc.ts";
import { bindTaskActionInput, taskActionInputGuard } from "./src/main/maker-ipc/taskActionAuthorization.ts";
import {
  saveAgentInputQueueSnapshot,
  awaitAgentInputQueueSnapshotPersistence,
  loadAgentInputQueueSnapshot,
} from "./src/main/localDb/agentInputQueueSnapshots.ts";
import type { AgentInputQueuedMessage } from "./src/shared/agentInputQueue.ts";
import { createOfflineInboxIntentStore } from "./src/main/device-link/offlineInboxIntentStore.ts";
import { DeviceLinkError } from "@cindy/device-link";
import type { IpcErrorCode } from "./src/shared/ipc-errors.ts";
import type { DbClient } from "./src/main/localDb/client/DbClient.ts";
import { eq, ne, and, sql, type SQL } from "drizzle-orm";
import { sessions } from "./src/main/localDb/schema.ts";
import { sessionPatchToRow, sessionToCamel } from "./src/main/localDb/mapper.ts";
import { validateInboxHandledPatch, inboxHandledWhere } from "./src/main/localDb/inboxHandled.ts";
import { setDataOwnerGeneration } from "@/contexts/dataOwnerGeneration";
import { remoteProjectsStore } from "@/features/device-link/remoteProjectsStore";
import {
  getOfflineInboxIntent,
  queueOfflineInboxComplete,
  resetOfflineInboxIntents,
  startOfflineInboxIntentsSync,
} from "@/features/device-link/offlineInboxIntentsStore";
import { replayOfflineInboxIntentsForDevice } from "@/features/device-link/offlineInboxReplay";

interface MixedSender {
  createRemoteSessionHandoff(
    deps: Omit<Parameters<typeof createRemoteSessionHandoff>[0], "inboundAccessBlock"> & {
      inboundAccessBlock?(): "remote-control" | null;
    },
  ): ReturnType<typeof createRemoteSessionHandoff>;
  validate(
    context: { controllerDeviceId: string; captureAccess(deviceId: string): () => void },
    value: unknown,
  ): Promise<{ valid: boolean }>;
}
const mixedModule = "./mixed-sender.mjs";
const mixedSender: MixedSender | undefined = process.env.OLUME_COLD_MIXED
  ? await import(mixedModule)
  : undefined;
const firstDevice = "computer-a";
const nextDevice = "computer-b";
const oneWay = process.env.OLUME_COLD_LEASE === "1";
const target = "stub-execution";
const phase = process.env.OLUME_COLD_PHASE;
const epoch = Number(process.env.OLUME_COLD_EPOCH);
const dataPath = (name: string) => join(process.env.HOME!, name);
const taskMessage = "请继续核对本地笔记";
let unregisterHandoff: (() => void) | void;

async function withDesktop(device: string, run: (desktop: ColdDesktop) => Promise<void>) {
  const sqlite = createBetterSqliteDatabase(dataPath(device + ".db"));
  try {
    loadSqliteVec(sqlite);
    runMigrationReplay(sqlite, { drizzleDir: resolve("drizzle") });
    expect(readSchemaVersion(sqlite)).toBe(136);
    const db = openDrizzle(sqlite, { schema });
    state.db = db;
    const storage = new DrizzleScheduleStorage(() => db);
    const ports = controlPorts();
    const scheduler = new Scheduler({
      storage,
      runner: ports.runner,
      resolvePreRunPlugin: ports.resolvePreRunPlugin,
      tickIntervalMs: 3_600_000,
    });
    ports.attach(scheduler);
    registerScheduleHandlers();
    setSchedulerReady(scheduler, storage);
    try {
      await run({ storage, scheduler, ports, sqlite, db });
    } finally {
      unregisterHandoff?.();
      unregisterHandoff = undefined;
      await scheduler.stop();
      resetSchedulerReady();
      state.handlers.clear();
      state.db = undefined;
    }
  } finally {
    sqlite.close();
  }
}
interface ColdDesktop {
  db: DbClient["drizzle"];
  sqlite: ReturnType<typeof createBetterSqliteDatabase>;
  storage: DrizzleScheduleStorage;
  scheduler: Scheduler;
  ports: ReturnType<typeof controlPorts>;
}

async function createPersistentTask() {
  const { input } = prepareDraft(authorized, pluginId, true, true);
  const saved = await createFromDraft(input);
  expect(saved).toMatchObject({
    status: "active",
    persistentSession: true,
    primaryHostKey: key,
    preRunPlugin: { pluginId },
  });
  return saved;
}
function handoffReceiver({ a, b }: LocalLink) {
  const send = vi.fn<Parameters<typeof registerSessionHandoffIpc>[0]["send"]>(async (params) => {
    expect(params.targetSessionId).toBe(target);
    expect(params.forceQueue).toBe(true);
    const item: AgentInputQueuedMessage = {
      ...queued(params.message, params.clientId!),
      origin: params.origin,
    };
    bindTaskActionInput(target, item, params.taskActionDeliveryGuard);
    // @lease-queue
    await taskActionInputGuard(target, item)!();
    await saveAgentInputQueueSnapshot(target, [item]);
    await awaitAgentInputQueueSnapshotPersistence(target);
    return { ok: true, agentKind: "pi", wakeKind: "queued", targetTitle: null, targetLastUserSendAt: null };
  });
  const invokeBotPeer = (device: string, channel: string, args: unknown[]) =>
    b.invoke(device, { channel, args });
  unregisterHandoff = registerSessionHandoffIpc({
    send,
    // @lease-target
    // @validate-handoff
  });
  return {
    send,
    handle: (body: unknown) => a.invoke(nextDevice, { channel: DL_SESSION_HANDOFF_CHANNEL, args: [body] }),
  };
}
async function queueHandoff(link: LocalLink) {
  const receiver = handoffReceiver(link);
  const createSender = mixedSender?.createRemoteSessionHandoff ?? createRemoteSessionHandoff;
  if (mixedSender) {
    const probe = vi.fn(receiver.handle);
    const restricted = mixedSender.createRemoteSessionHandoff({
      captureAccess: () => () => {},
      inboundAccessBlock: () => "remote-control",
      invoke: (_device, _channel, args) => probe(args[0]),
    });
    expect(
      await restricted(
        { deviceId: nextDevice, sessionId: target },
        { message: taskMessage, sender: async () => ({ sessionId: "sender" }) },
      ),
    ).toMatchObject({ ok: false, errorCode: "UNSUPPORTED_CAPABILITY", replyAccess: "remote-control" });
    expect(probe).toHaveBeenCalledExactlyOnceWith({ action: "task-action-capability", sessionId: target });
    expect(receiver.send).not.toHaveBeenCalled();
    expect(await loadAgentInputQueueSnapshot(target)).toEqual([]);
  }
  const send = createSender({
    captureAccess: () => () => {},
    // @lease-inbound
    captureRequest: (sessionId, message) =>
      captureAgentRequest(
        sessionId,
        message,
        { clientId: "owner-input", authoredText: "核对笔记", originKind: "scheduler" },
        async () => [],
        true,
      ),
    invoke: async (device, channel, args, options) => {
      expect([device, channel]).toEqual([nextDevice, DL_SESSION_HANDOFF_CHANNEL]);
      const result = await link.a.invoke(device, { channel, args }, 4000, options);
      if ((args[0] as { action?: string }).action === "task-action-capability") {
        expect(result).toEqual({
          ok: true,
          result: { taskActionVersion: 1, ...(oneWay ? { taskActionLease: 1 } : {}) },
        });
        return result;
      }
      const wire = structuredClone(args[0]);
      if (oneWay) expect(wire).toMatchObject({ taskActionLease: 1, sender: { replyUnavailable: true } });
      else expect(wire).not.toHaveProperty("taskActionLease");
      expect(await receiver.handle(wire)).toMatchObject({
        ok: true,
        result: { ok: false, errorCode: "DELIVERY_UNKNOWN" },
      });
      // 只保留合成请求以复现迟到重投，发送端回执表不会跨进程传递。
      if (!oneWay) writeFileSync(dataPath("synthetic-request.json"), JSON.stringify(wire));
      return result;
    },
  });
  expect(
    await send(
      { deviceId: nextDevice, sessionId: target },
      { message: taskMessage, sender: async () => ({ sessionId: "sender" }) },
    ),
  ).toMatchObject({ ok: true, wakeKind: "queued", ...(oneWay ? { replyAccess: "remote-control" } : {}) });
  // @lease-renew
  expect(receiver.send).toHaveBeenCalledOnce();
}
async function checkStaleHandoff(link: LocalLink) {
  const items = await loadAgentInputQueueSnapshot(target);
  expect(items).toMatchObject([
    {
      text: taskMessage,
      taskActionRequiresAuthorization: true,
      origin: { kind: "session", senderSessionId: firstDevice + "::sender" },
    },
  ]);
  const item = items[0];
  await expect(taskActionInputGuard(target, item)!()).rejects.toThrow("TASK_ACTION_AUTHORIZATION_REQUIRED");
  const receiver = handoffReceiver(link);
  if (oneWay) {
    expect(item.origin).toMatchObject({ replyUnavailable: true });
    const renewal = JSON.parse(readFileSync(dataPath("renewal.json"), "utf8"));
    expect(item.clientId).toBe("remote-task-action:" + renewal.renew[0]);
    expect(await receiver.handle(renewal)).toEqual({
      ok: true,
      result: { settled: [], unknown: renewal.renew },
    });
    await expect(taskActionInputGuard(target, item)!()).rejects.toThrow("TASK_ACTION_AUTHORIZATION_REQUIRED");
  } else {
    const wire = JSON.parse(readFileSync(dataPath("synthetic-request.json"), "utf8"));
    expect(item.clientId).toBe("remote-task-action:" + wire.taskActionReceipt);
    expect(await receiver.handle(wire)).toMatchObject({
      ok: true,
      result: { ok: false, errorCode: "UNSUPPORTED_CAPABILITY" },
    });
  }
  expect(receiver.send).not.toHaveBeenCalled();
  expect(await loadAgentInputQueueSnapshot(target)).toEqual(items);
}

async function writeState() {
  mkdirSync(dataPath("cloud"), { mode: 0o700 });
  const { server } = await signedIn(dataPath("cloud"));
  await withDesktop("live-a", async ({ sqlite, storage, scheduler, ports }) => {
    expect(await automationPlugin(authorized).choose(0, true)).toMatchObject({
      ok: true,
      revision: 1,
      isPrimary: true,
    });
    const saved = await createPersistentTask();
    const running = scheduler.runNow(saved.id);
    const msg = await waitForCheck(ports.sent, running);
    try {
      expect(state.actions).toMatchObject([{ action: "acquire", granted: true }]);
      expect(await storage.listRuns(saved.id)).toMatchObject([{ status: "running" }]);
      // 快照只含提交过的状态，不把测试收尾用的取消操作带入下一次启动。
      await sqlite.backup(dataPath(firstDevice + ".db"));
    } finally {
      await server.runtime.close();
      await scheduler.pause(saved.id);
      await running;
      await reply(ports.gateway, msg, "allow");
    }
    expect(ports.promptRunner.fire).not.toHaveBeenCalled();
    expect(state.attempts).toEqual(["acquire", "release"]);
    expect(state.actions).toHaveLength(1);
  });
  // B 在本机独立配置同键日程，未跨机复制 A 的数据库。
  state.deviceId = nextDevice;
  state.token = "";
  await withDesktop(nextDevice, async () => {
    await createPersistentTask();
  });
}

async function takeOverTask(link: LocalLink) {
  await withDesktop(nextDevice, async ({ sqlite, scheduler, ports, storage, db }) => {
    await scheduler.start();
    const [saved] = await scheduler.list();
    expect(saved).toMatchObject({
      primaryHostKey: key,
      preRunPlugin: { pluginId },
      persistentSession: true,
      status: "active",
    });
    const plugin = automationPlugin(authorized);
    expect(await plugin.read()).toMatchObject({ revision: 1, isPrimary: false, localSchedule: "active" });
    expect(await plugin.choose(1, true)).toMatchObject({ ok: true, revision: 2, isPrimary: true });
    await scheduler.runNow(saved.id);
    expect(await storage.listRuns(saved.id)).toMatchObject([
      { status: "skipped", preRunHookResult: { automationHost: { reason: "HOST_LEASE_DENIED" } } },
    ]);
    expect(ports.sendToGhost).not.toHaveBeenCalled();
    expect(ports.promptRunner.fire).not.toHaveBeenCalled();
    vi.setSystemTime(epoch + 31000);
    // 模型执行器是合成端口，使用 runner.ts 的持续会话绑定调用。
    vi.mocked(ports.promptRunner.fire).mockImplementationOnce(async () => {
      sqlite
        .prepare("INSERT INTO sessions (id,created_at,updated_at,last_activity_at) VALUES (?,?,?,?)")
        .run(target, epoch, Date.now(), Date.now());
      await scheduler.update(saved.id, { targetSessionId: target });
      return { sessionId: target };
    });
    const running = scheduler.runNow(saved.id);
    const msg = await waitForCheck(ports.sent, running);
    expect(msg).toMatchObject({ name: point, data: { scheduleId: saved.id } });
    await reply(ports.gateway, msg, "allow");
    await running;
    await vi.waitFor(() =>
      expect(state.actions.map((a) => [a.action, a.granted])).toEqual([
        ["acquire", false],
        ["acquire", true],
        ["release", false],
      ]),
    );
    expect(ports.sendToGhost).toHaveBeenCalledOnce();
    expect(ports.promptRunner.fire).toHaveBeenCalledOnce();
    expect(await storage.listRuns(saved.id)).toMatchObject([
      { status: "success", sessionId: target },
      { status: "skipped" },
    ]);
    expect(await scheduler.get(saved.id)).toMatchObject({ targetSessionId: target });
    expect(state.actions[1].runId).toBe(state.actions[2].runId);
    expect(state.actions[0].runId).not.toBe(state.actions[1].runId);
    await queueHandoff(link);
    await offlineStep(db, link);
  });
}

if (phase)
  test("冷恢复 " + phase, async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(
      epoch + ({ write: 0, takeover: 1000, disconnect: 32000, replay: 34000, verify: 61000 }[phase] ?? 0),
    );
    try {
      if (phase === "write") return await writeState();
      await withRelay(async (link) => {
        if (phase === "takeover") return takeOverTask(link);
        await withDesktop(nextDevice, async ({ db }) => {
          await checkStaleHandoff(link);
          await offlineStep(db, link);
        });
      });
      if (phase === "verify") {
        await withDesktop(firstDevice, async ({ storage, scheduler, ports }) => {
          const [task] = await scheduler.list();
          const original = await storage.listRuns(task.id);
          expect(original).toMatchObject([{ status: "running" }]);
          await scheduler.start();
          expect(await storage.listRuns(task.id)).toMatchObject([
            { id: original[0].id, status: "interrupted" },
          ]);
          expect(ports.promptRunner.fire).not.toHaveBeenCalled();
        });
      }
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      resetOfflineInboxIntents();
      remoteProjectsStore.clear();
    }
  });

function hostSession(db: DbClient["drizzle"]) {
  const row = db.select().from(sessions).where(eq(sessions.id, target)).get();
  if (!row) throw Error("缺少调度会话");
  return { ...sessionToCamel({ ...row, messageCount: 0 }), imAttached: false };
}

const patchChannel = "local-db:sessions:patch-meta";
function offlineBridge(db: ColdDesktop["db"], link: LocalLink) {
  const store = createOfflineInboxIntentStore(() => dataPath("a-offline.json"));
  const session = hostSession(db);
  expect(session.status).toBe("active");
  state.handlers.set("local-db:sessions:get", async (_event, id) => {
    expect(id).toBe(target);
    return hostSession(db);
  });
  state.handlers.set(patchChannel, async (_event, id, patch) => {
    expect(id).toBe(target);
    expect(patch).toEqual({ inboxHandled: session.lastActivityAt });
    const input = patch as { inboxHandled: string | null };
    validateInboxHandledPatch(input);
    await writeSessionPatch(
      db,
      target,
      sessionPatchToRow(input, { bumpUpdatedAt: false }),
      undefined,
      input.inboxHandled,
    );
    return hostSession(db);
  });
  state.handlers.set("notification:clear-session-attention", async () => undefined);
  if (phase === "disconnect") link.dropNextReadAck();
  const invoke = vi.fn(async (device: string, channel: string, args: unknown[]) => {
    expect(device).toBe(nextDevice);
    const response = await link.a.invoke(device, { channel, args }).catch(rethrowDeviceLinkError);
    if (!response.ok) throw Error(response.error.message);
    return response.result;
  });
  vi.stubGlobal("window", {
    electronAPI: {
      deviceLink: {
        invoke,
        offlineInboxIntents: {
          list: () => store.list(),
          upsert: store.upsert,
          remove: (device: string, id: string, _owner: unknown, expected: unknown) =>
            store.remove(device, id, expected),
        },
      },
    },
  });
  setDataOwnerGeneration("test-owner", 1);
  remoteProjectsStore.hydrateFromCache([{ deviceId: nextDevice, deviceName: "B", sessions: [session] }]);
  remoteProjectsStore.markDeviceDisconnected(nextDevice);
  return { store, session, invoke };
}

async function offlineStep(db: ColdDesktop["db"], link: LocalLink) {
  const { store, session, invoke } = offlineBridge(db, link);
  const read = () =>
    db
      .select({ id: schema.scheduleRuns.id, readAt: schema.scheduleRuns.readAt })
      .from(schema.scheduleRuns)
      .where(and(eq(schema.scheduleRuns.sessionId, target), eq(schema.scheduleRuns.status, "success")))
      .get()!;
  const before = read();
  const pending = () => getOfflineInboxIntent(nextDevice, target);
  const replay = () => replayOfflineInboxIntentsForDevice(nextDevice, undefined, firstDevice);
  if (phase === "verify") {
    const receipt = JSON.parse(readFileSync(dataPath("receipt.json"), "utf8"));
    expect({ run: before, handled: session.inboxHandledAt }).toEqual(receipt);
    expect(await store.list()).toEqual([]);
    // 离线期间出现新活动。按旧时间提交的完成操作不能覆盖新活动。
    const stale = { inboxHandled: session.lastActivityAt };
    const next = Date.now();
    await db.update(sessions).set({ lastActivityAt: next }).where(eq(sessions.id, target));
    await expect(invoke(nextDevice, patchChannel, [target, stale])).rejects.toThrow("PRECONDITION_FAILED");
    expect(hostSession(db)).toMatchObject({
      status: "active",
      lastActivityAt: new Date(next).toISOString(),
      inboxHandledAt: receipt.handled,
    });
    expect(read()).toEqual(before);
    return;
  }
  expect(session.inboxHandledAt).toBeNull();
  if (phase === "takeover") {
    expect(before.readAt).toBeNull();
    await queueOfflineInboxComplete(nextDevice, target, session);
    await replay();
    expect(invoke).not.toHaveBeenCalled();
    expect(await store.list()).toMatchObject([{ kind: "complete", sessionId: target, deviceId: nextDevice }]);
    return;
  }
  expect(pending()).toBeUndefined();
  const unsubscribe = startOfflineInboxIntentsSync();
  try {
    await vi.waitFor(() => expect(pending()?.kind).toBe("complete"));
    remoteProjectsStore.setDeviceSessions(nextDevice, "B", [session], "active");
    const operation = replay();
    expect(replay()).toBe(operation);
    await operation;
    const channels = invoke.mock.calls.map(([, channel]) => channel);
    expect(channels.filter((channel) => channel === "local-db:sessions:get")).toHaveLength(1);
    expect(channels).toContain("maker:schedule:list");
    expect(channels).toContain("maker:schedule:list-sidebar-index-runs");

    const mark = "maker:schedule:mark-run-read";
    const clear = "notification:clear-session-attention";
    if (phase === "disconnect") {
      expect(before.readAt).toBeNull();
      expect(invoke).toHaveBeenCalledWith(nextDevice, mark, [before.id]);
      expect(channels.filter((channel) => channel === mark)).toHaveLength(1);
      await expect(invoke.mock.results[channels.indexOf(mark)].value).rejects.toThrow(
        "DEVICE_LINK_NOT_CONNECTED",
      );
      expect(read().readAt).toBeGreaterThanOrEqual(epoch + 32000);
      writeFileSync(dataPath("read.json"), JSON.stringify(read()));
      expect(channels).not.toContain(clear);
      expect(channels).not.toContain(patchChannel);
      expect(hostSession(db).inboxHandledAt).toBeNull();
      expect(pending()?.kind).toBe("complete");
      expect(await store.list()).toEqual([pending()]);
    } else {
      expect(before).toEqual(JSON.parse(readFileSync(dataPath("read.json"), "utf8")));
      expect(read()).toEqual(before);
      expect(channels).not.toContain(mark);
      expect(invoke).toHaveBeenCalledWith(nextDevice, clear, [target, "explicit"]);
      expect(channels.filter((channel) => channel === clear)).toHaveLength(1);
      expect(channels.filter((channel) => channel === patchChannel)).toHaveLength(1);
      const handled = hostSession(db).inboxHandledAt;
      expect(handled).toEqual(expect.any(String));
      expect(remoteProjectsStore.getDeviceSessions(nextDevice)[0]?.inboxHandledAt).toBe(handled);
      writeFileSync(dataPath("receipt.json"), JSON.stringify({ run: before, handled }));
      expect(pending()).toBeUndefined();
      expect(await store.list()).toEqual([]);
      await replay();
      expect(invoke).toHaveBeenCalledTimes(channels.length);
    }
    expect(remoteProjectsStore.getDeviceSessions(nextDevice)[0]?.status).toBe("active");
  } finally {
    unsubscribe();
  }
}
