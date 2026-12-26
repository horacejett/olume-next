// 由 candidate.mjs 仅在新快照中追加。复用原 8 项回环的账户、插件、IPC 和云端工厂。
import { Worker } from "node:worker_threads";
import { GhostSubscriptionGateway } from "./src/main/cindy-brain/subscriptionGateway.ts";
import { screenScheduleRun } from "./src/main/cindy-brain/scheduleControlPointGate.ts";
import { withScheduleLock } from "./src/main/scheduler-host/scheduleLock.ts";
import { installedGhostStoragePart, resolvePluginInstanceQuery } from "./src/shared/pluginIdentity.ts";
import {
  ghostControlPointActive,
  type GhostPipeEventPush,
  type GhostControlPointId,
  type GhostScheduleRunPointData,
  type GhostControlPointFailureAction,
  type GhostControlPointResult,
} from "./src/shared/ghost.ts";
import { onAppSessionInvalidated } from "./src/main/appSessionState.js";
import { throwIpcError } from "./src/main/utils/ipcValidate.ts";

const point = "will-schedule-run";
const authorized: InstalledGhost = {
  ...ghost,
  manifest: { ...ghost.manifest, subscribe: { hooks: [point] } },
  approvedControlPoints: [point],
};
const pluginId = installedGhostStoragePart(authorized);

function controlPorts() {
  const availableGhosts = () => [authorized];
  const getGhostOwnerPushStamp = () => state.generation;
  const isGhostOwnerStampCurrent = (owner: number) => state.generation === owner;
  const log = { warn: vi.fn() };
  const wake = vi.fn(async () => {});
  const sent = Promise.withResolvers<GhostPipeEventPush>();
  const sendToGhost = vi.fn((to: string, msg: GhostPipeEventPush) => {
    if (to !== pluginId) throw Error("投递到了其他插件");
    sent.resolve(msg);
  });
  const gateway = new GhostSubscriptionGateway({
    listGhosts: availableGhosts,
    isRunning: () => false,
    wake,
    sendToGhost,
    now: Date.now,
  });
  const getGhostSubscriptionGateway = () => gateway;
  const notifier = { notify: vi.fn(async (_task: Schedule, _record: unknown) => {}) };
  const promptRunner: ScheduleRunner = { fire: vi.fn(async () => ({ sessionId: "stub-execution" })) };
  const scriptRunner: ScheduleRunner = { fire: vi.fn(async () => ({ sessionId: "stub-script" })) };
  let _scheduler: ReturnType<typeof makeHarness>["scheduler"];
  // @control-hooks
  const deps: Pick<
    import("./src/main/scheduler-host/index.ts").StartSchedulerDeps,
    "screenControlPoint" | "resolvePreRunPlugin"
  > = {
    // @control-deps
  };
  // @control-runner
  return {
    runner,
    resolvePreRunPlugin: deps.resolvePreRunPlugin,
    attach(scheduler: typeof _scheduler) {
      _scheduler = scheduler;
    },
    sent: sent.promise,
    gateway,
    wake,
    sendToGhost,
    promptRunner,
    scriptRunner,
    notifier,
    log,
  };
}
function controlHarness() {
  const ports = controlPorts();
  const h = makeHarness({ runnerImpl: ports.runner.fire, resolvePreRunPlugin: ports.resolvePreRunPlugin });
  ports.attach(h.scheduler);
  return { h, ...ports };
}

// 只运行固定的合成回复。Worker 通过结构化消息接收事件，不执行插件代码。
async function reply(
  gateway: GhostSubscriptionGateway,
  msg: GhostPipeEventPush,
  action: "allow" | "skip" | "block",
) {
  const worker = new Worker(
    `
    const {parentPort}=require("node:worker_threads");
    parentPort.once("message",({msg,action})=>{
      parentPort.postMessage({type:"event-verdict",hookId:msg.hookId,action,reason:"fixture-"+action});
    });`,
    { eval: true },
  );
  try {
    const received = once(worker, "message", { signal: AbortSignal.timeout(3000) });
    worker.postMessage({ msg, action });
    const [verdict] = await received;
    expect(verdict).toMatchObject({ type: "event-verdict", action });
    gateway.handleVerdict(pluginId, verdict);
  } finally {
    await worker.terminate();
  }
}

function waitForCheck(sent: Promise<GhostPipeEventPush>, running: Promise<unknown>) {
  return Promise.race([
    sent,
    running.then(() => {
      throw Error("收到插件检查前调度已结束");
    }),
  ]);
}

const cases = [
  { mode: "allow", status: "success" },
  { mode: "skip", status: "skipped" },
  { mode: "block", status: "failed" },
  { mode: "pause", status: "aborted" },
  { mode: "move", status: "aborted" },
] as const;

test.each(cases)("运行前插件检查与云端租约 $mode → $status", async ({ mode, status }) => {
  const { server, account } = await signedIn();
  const db = new DatabaseSync(":memory:");
  const p = plugin(db, authorized);
  const { h, sent, gateway, wake, sendToGhost, promptRunner, scriptRunner, notifier, log } = controlHarness();
  try {
    expect(await p.choose(0, true)).toMatchObject({ ok: true, isPrimary: true, revision: 1 });
    const { saved, draft, input } = await saveDraft(h, authorized, pluginId, true);
    const preRunPlugin = { pluginId, onFailure: "allow" };
    expect(input.preRunPlugin).toEqual(preRunPlugin);
    expect(await h.scheduler.get(saved.id)).toMatchObject({ primaryHostKey: key, preRunPlugin });
    const running = h.scheduler.runNow(saved.id);
    const msg = await waitForCheck(sent, running);
    expect(msg).toMatchObject({
      name: point,
      hookId: expect.any(String),
      data: { scheduleId: saved.id, prompt: draft.prompt },
    });
    expect(promptRunner.fire).not.toHaveBeenCalled();
    expect(state.actions).toEqual([
      { action: "acquire", runId: expect.any(String), status: 200, granted: true },
    ]);
    const runId = state.actions[0].runId;
    // 同一 runId 重放和另一运行争抢都不能成为第二个持有者。
    for (const duplicate of [runId, "duplicate-while-waiting"]) {
      expect(await account.run("acquire", duplicate)).toEqual({ granted: false, validForMs: 0 });
    }
    const second = mode === "move" ? await takeOver(server) : undefined;
    const lease = () =>
      state.actions.filter((a) => a.runId === runId).map((a) => [a.action, a.status, a.granted]);
    const expected: Array<[string, number, boolean]> = [
      ["acquire", 200, true],
      ["acquire", 200, false],
    ];
    if (mode === "allow" || mode === "move") {
      const renewal: [string, number, boolean] = ["renew", 200, mode === "allow"];
      expected.push(renewal);
      await vi.waitFor(() => expect(lease()).toContainEqual(renewal), { timeout: 16000 });
    }
    if (mode === "pause") expect((await h.scheduler.pause(saved.id)).status).toBe("paused");
    const late = mode === "pause" || mode === "move";
    if (!late) await reply(gateway, msg, mode);
    await running;
    expected.push(["release", 200, false]);
    await vi.waitFor(() => expect(lease()).toEqual(expected), { timeout: 4000 });
    // 在暂停或换机之后才到达的放行回执不能重新启动任务。
    if (late) await reply(gateway, msg, "allow");
    await vi.waitFor(() => expect(h.scheduler.getInflightCount(saved.id)).toBe(0));
    expect(wake).toHaveBeenCalledOnce();
    expect(sendToGhost).toHaveBeenCalledExactlyOnceWith(pluginId, msg);
    expect(promptRunner.fire).toHaveBeenCalledTimes(mode === "allow" ? 1 : 0);
    expect(scriptRunner.fire).not.toHaveBeenCalled();
    expect(notifier.notify).toHaveBeenCalledTimes(mode === "block" ? 1 : 0);
    const records = await h.storage.listRuns(saved.id);
    expect(records).toMatchObject([{ status }]);
    if (mode === "block" || mode === "skip")
      expect(records[0].preRunHookResult).toMatchObject({
        checkSource: "plugin",
        decision: mode,
        automationHost: { reason: "HOST_VERIFIED" },
      });
    expect(log.warn).not.toHaveBeenCalled();
    expect(await account.run("acquire", runId)).toEqual({ granted: false, validForMs: 0 });
    if (second) {
      expect(await account.run("acquire", "former-host")).toMatchObject({ granted: false });
      state.token = second.accessToken;
      state.deviceId = "computer-b";
    }
    const next = pluginAutomationAccount(key);
    const nextId = "post-release-" + mode;
    expect(nextId).not.toBe(runId);
    expect(await next.run("acquire", nextId)).toMatchObject({ granted: true });
    await next.run("release", nextId);
    expect(state.actions.slice(-2)).toEqual([
      { action: "acquire", runId: nextId, status: 200, granted: true },
      { action: "release", runId: nextId, status: 200, granted: false },
    ]);
  } finally {
    await h.scheduler.stop();
    p.service.reset();
    db.close();
  }
});
