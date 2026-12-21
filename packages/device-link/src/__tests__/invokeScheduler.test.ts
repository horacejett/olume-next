import { afterEach, describe, expect, it, vi } from "vitest";
import { InvokeScheduler } from "../invokeScheduler.js";
import { DeviceLinkError } from "../protocol.js";
import { isBackgroundInvoke, bypassInvokeScheduling, isInteractiveInvoke, resolveInvokePriority } from "../invokePolicy.js";
import { sharedTaskGuestPeer, sharedTaskHostPeer } from "../sharedTaskPeer.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const flush = async () => {
  for (let n = 0; n < 8; n++) await Promise.resolve();
};
afterEach(() => vi.useRealTimers());

describe("invoke admission", () => {
  // A pressured peer previously refilled all four background slots. Exercise
  // production admission with deferred reads: foreground/other peers still run.
  it("reduces pressured background concurrency and recovers after delivery", async () => {
    let pressured = true;
    const scheduler = new InvokeScheduler(peer => peer === "slow" && pressured);
    const jobs = Array.from({ length: 6 }, deferred);
    const started: number[] = [];
    const results = jobs.map((job, i) => scheduler.run("slow", true, 30_000, () => {
      started.push(i);
      return job.promise;
    }));
    expect(started).toEqual([0]);
    await expect(scheduler.run("slow", false, 30_000, async () => "preview")).resolves.toBe("preview");
    await expect(scheduler.run("healthy", true, 30_000, async () => "ok")).resolves.toBe("ok");
    jobs[0].resolve();
    await flush();
    expect(started).toEqual([0, 1]);
    pressured = false;
    jobs[1].resolve();
    await flush();
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
    jobs.forEach(job => job.resolve());
    await Promise.all(results);
  });

  const sameHost = ["host", sharedTaskHostPeer("task-a", "host"), sharedTaskGuestPeer("task-b", "member", "host")];

  it.each([false, true])("shares physical-host active and waiting limits across scoped peers (background=%s)", async (background) => {
    const scheduler = new InvokeScheduler();
    const active = deferred();
    const send = vi.fn(() => active.promise);
    const activeLimit = background ? 4 : 12;
    const waitingLimit = background ? 96 : 128;
    const pending = Array.from({ length: activeLimit + waitingLimit }, (_, i) =>
      scheduler.run(sameHost[i % sameHost.length], background, 30_000, send).catch(e => e),
    );
    expect(send).toHaveBeenCalledTimes(activeLimit);
    for (const peer of sameHost) {
      await expect(scheduler.run(peer, background, 30_000, send)).rejects.toMatchObject({ code: "BACKPRESSURE" });
    }
    await expect(scheduler.run(sharedTaskHostPeer("task-c", "other"), background, 30_000, async () => 42)).resolves.toBe(42);
    scheduler.clear(new DeviceLinkError("NOT_CONNECTED", "stop"));
    active.resolve();
    const results = await Promise.all(pending);
    expect(send).toHaveBeenCalledTimes(activeLimit);
    expect(results.slice(activeLimit)).toEqual(Array.from({ length: waitingLimit }, () => expect.objectContaining({ code: "NOT_CONNECTED", inFlight: undefined })));
  });

  it.each(sameHost)("cancels only %s while retaining shared capacity until active work settles", async (cancelledPeer) => {
    const scheduler = new InvokeScheduler();
    const active = deferred();
    const running = Array.from({ length: 12 }, (_, i) => scheduler.run(sameHost[i % sameHost.length], false, 30_000, () => active.promise));
    const started: string[] = [];
    const pending = sameHost.map(peer => scheduler.run(peer, false, 30_000, async () => { started.push(peer); }).catch(e => e));
    const error = new DeviceLinkError("NOT_CONNECTED", "scope closed");
    scheduler.cancel(cancelledPeer, error);
    error.inFlight = true;
    expect(await pending[sameHost.indexOf(cancelledPeer)]).toMatchObject({ code: "NOT_CONNECTED", inFlight: undefined });
    const fresh = scheduler.run(cancelledPeer, false, 30_000, async () => { started.push("fresh"); });
    expect(started).toEqual([]);
    active.resolve();
    await Promise.all([...running, ...pending, fresh]);
    expect(started).toEqual([...sameHost.filter(peer => peer !== cancelledPeer), "fresh"]);
  });

  it("runs a 32-request burst in bounded batches and prioritizes current work", async () => {
    const scheduler = new InvokeScheduler();
    const started: string[] = [];
    const pending = Array.from({ length: 32 }, deferred);
    const results = pending.map((job, index) =>
      scheduler.run("a", true, 30_000, () => {
        started.push(`background-${index}`);
        return job.promise;
      }),
    );
    const foreground = Array.from({ length: 10 }, deferred);
    const foregroundResults = foreground.map((job, index) =>
      scheduler.run("a", false, 30_000, () => {
        started.push(`foreground-${index}`);
        return job.promise;
      }),
    );
    expect(started).toEqual([
      "background-0",
      "background-1",
      "background-2",
      "background-3",
      ...Array.from({ length: 8 }, (_, i) => `foreground-${i}`),
    ]);
    pending[0].resolve();
    await flush();
    expect(started.at(-1)).toBe("foreground-8");
    pending[1].resolve();
    await flush();
    expect(started.at(-1)).toBe("foreground-9");
    for (const job of foreground) job.resolve();
    await flush();
    expect(started.slice(-2)).toEqual(["background-4", "background-5"]);
    for (const job of pending) job.resolve();
    await Promise.all([...results, ...foregroundResults]);
    expect(started).toHaveLength(42);
  });

  it("keeps two peers independent and never sends cancelled queued writes after reconnect", async () => {
    const scheduler = new InvokeScheduler();
    const active = deferred();
    const running = Array.from({ length: 12 }, () =>
      scheduler.run("a", false, 30_000, () => active.promise),
    );
    const write = vi.fn(async () => {});
    const queued = scheduler.run("a", false, 30_000, write);
    const rejected = expect(queued).rejects.toMatchObject({
      code: "NOT_CONNECTED",
      inFlight: undefined,
    });
    const error = new DeviceLinkError("NOT_CONNECTED", "disconnected");
    scheduler.cancel("a", error);
    error.inFlight = true;
    await rejected;
    await expect(
      scheduler.run("b", false, 30_000, async () => 42),
    ).resolves.toBe(42);
    const fresh = vi.fn(async () => {});
    const next = scheduler.run("a", false, 30_000, fresh);
    expect(fresh).not.toHaveBeenCalled();
    active.resolve();
    await Promise.all([...running, next]);
    expect(fresh).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
  });

  it("expires unsent calls without retrying, and bounds queued calls", async () => {
    vi.useFakeTimers();
    const scheduler = new InvokeScheduler();
    const active = deferred();
    const running = Array.from({ length: 12 }, () =>
      scheduler.run("a", false, 30_000, () => active.promise),
    );
    const send = vi.fn(async () => {});
    const queued = Array.from({ length: 128 }, () =>
      scheduler
        .run("a", false, 1000, send)
        .catch((error: DeviceLinkError) => error.code),
    );
    await expect(scheduler.run("a", false, 1000, send)).rejects.toMatchObject({
      code: "BACKPRESSURE",
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await Promise.all(queued)).toEqual(Array(128).fill("BACKPRESSURE"));
    active.resolve();
    await Promise.all(running);
    expect(send).not.toHaveBeenCalled();
  });

  it("checks elapsed queue time before dispatch when timer callbacks have not resumed", async () => {
    vi.useFakeTimers();
    const scheduler = new InvokeScheduler();
    const active = deferred();
    const running = Array.from({ length: 12 }, () =>
      scheduler.run("a", false, 30_000, () => active.promise),
    );
    const send = vi.fn(async () => {});
    const next = scheduler
      .run("a", false, 1000, send)
      .catch((error: DeviceLinkError) => error.code);
    vi.setSystemTime(Date.now() + 2000);
    active.resolve();
    await Promise.all(running);
    expect(await next).toBe("BACKPRESSURE");
    expect(send).not.toHaveBeenCalled();
  });

  it("releases slots after rejection and synchronous throw without retrying", async () => {
    const scheduler = new InvokeScheduler();
    await expect(
      scheduler.run("a", true, 1000, () => {
        throw new Error("sync");
      }),
    ).rejects.toThrow("sync");
    await expect(
      scheduler.run("a", true, 1000, async () => {
        throw new Error("async");
      }),
    ).rejects.toThrow("async");
    await expect(
      scheduler.run("a", true, 1000, async () => "ok"),
    ).resolves.toBe("ok");
  });

  it("reserves waiting positions for user actions when background refreshes fill their queue", async () => {
    const scheduler = new InvokeScheduler();
    const active = deferred();
    const pending = Array.from({ length: 100 }, () =>
      scheduler.run("a", true, 30_000, () => active.promise).catch((e) => e),
    );
    await expect(
      scheduler.run("a", true, 30_000, async () => {}),
    ).rejects.toMatchObject({ code: "BACKPRESSURE" });
    await expect(
      scheduler.run("a", false, 30_000, async () => "tag"),
    ).resolves.toBe("tag");
    scheduler.clear(new DeviceLinkError("NOT_CONNECTED", "stop"));
    active.resolve();
    await Promise.all(pending);
  });

  // A task view keeps up to twelve history/list reads in flight; before the allowance
  // a send queued behind them until one settled (one relay round trip ≈ 0.5 s each).
  it("admits interactive writes beyond the twelve-slot limit and ahead of queued reads", async () => {
    const scheduler = new InvokeScheduler();
    const reads = Array.from({ length: 12 }, deferred);
    const running = reads.map((job) => scheduler.run("a", "foreground", 30_000, () => job.promise));
    const started: string[] = [];
    const queuedRead = scheduler.run("a", "foreground", 30_000, async () => { started.push("read"); });
    const sends = Array.from({ length: 3 }, deferred);
    const sent = sends.map((job, index) => scheduler.run("a", "interactive", 30_000, () => {
      started.push(`send-${index}`);
      return job.promise;
    }));
    // Two extra slots: the third send waits, but still ahead of the queued read.
    expect(started).toEqual(["send-0", "send-1"]);
    sends[0].resolve();
    await flush();
    expect(started).toEqual(["send-0", "send-1", "send-2"]);
    sends[1].resolve();
    sends[2].resolve();
    await flush();
    // Sends never borrow from the read limit: twelve reads are still running.
    expect(started).toEqual(["send-0", "send-1", "send-2"]);
    reads[0].resolve();
    await flush();
    expect(started).toEqual(["send-0", "send-1", "send-2", "read"]);
    reads.forEach((job) => job.resolve());
    await Promise.all([...running, queuedRead, ...sent]);
  });

  it("classifies sends and interaction answers as interactive, never demoted by a background hint", () => {
    for (const channel of ["maker:input:enqueue", "maker:input:steer", "maker:input:stop", "maker:send", "maker:resolve-interaction", "maker:agent-task:stop"]) {
      expect(isInteractiveInvoke(channel)).toBe(true);
      expect(resolveInvokePriority(channel, true)).toBe("interactive");
    }
    // Queue-management edits and reads stay where they were.
    expect(resolveInvokePriority("maker:input:move")).toBe("foreground");
    expect(resolveInvokePriority("local-db:messages:view")).toBe("foreground");
    expect(resolveInvokePriority("local-db:messages:view", true)).toBe("background");
    expect(resolveInvokePriority("git-context:pr-status")).toBe("background");
    expect(resolveInvokePriority("maker:predict-prompt")).toBe("background");
  });

  it("classifies PR reads as background and keeps control/lease maintenance outside the queue", () => {
    expect(isBackgroundInvoke("git-context:pr-refs:list")).toBe(true);
    expect(isBackgroundInvoke("git-context:pr-status")).toBe(true);
    // 远程后台任务状态的定时复查让位于前台操作(停止通道仍是前台)。
    expect(isBackgroundInvoke("maker:session-background-activity")).toBe(true);
    expect(isBackgroundInvoke("maker:session-background-tasks:list")).toBe(true);
    expect(isBackgroundInvoke("maker:agent-task:stop")).toBe(false);
    expect(isBackgroundInvoke("local-db:task-tags:execute")).toBe(false);
    expect(
      bypassInvokeScheduling({ channel: "device-link:subscribe", args: [] }),
    ).toBe(true);
    expect(
      bypassInvokeScheduling({
        channel: "device-link:remote-desktop:v1",
        args: [{ op: "heartbeat" }],
      }),
    ).toBe(true);
    expect(bypassInvokeScheduling({ channel: "maker:send", args: [] })).toBe(
      false,
    );
  });
});

it('leaves room for task reads and interactive sends under file and refresh pressure on one physical host', async () => {
  const scheduler = new InvokeScheduler();
  const files = deferred(), refresh = deferred();
  const pending: Promise<unknown>[] = [];
  const started: number[] = [];
  const queue = (n: number, channel: string) => scheduler.run(n % 2 ? sharedTaskHostPeer('a', 'host') : 'host',
    'foreground', 30_000, () => { started.push(n); return files.promise; }, { channel, request: String(n) });
  try {
    for (let n = 0; n < 4; n++) pending.push(scheduler.run('host', true, 30_000, () => refresh.promise));
    for (let n = 0; n < 100; n++) pending.push(queue(n, n % 2 ? 'file-browser:remote-op' : 'device-link:file-peer'));
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
    pending.push(queue(100, 'local-db:messages:view'), queue(101, 'local-db:sessions:list'));
    expect(started.slice(-2)).toEqual([100, 101]);
    await expect(scheduler.run('host', 'interactive', 30_000, async () => 'sent')).resolves.toBe('sent');
    await expect(scheduler.run('other', false, 30_000, async () => 'free')).resolves.toBe('free');
  } finally {
    files.resolve();
    refresh.resolve();
    await Promise.all(pending);
  }
  expect(started.filter(n => n < 100)).toEqual(Array.from({ length: 100 }, (_, n) => n));
});

it('lets one session list borrow idle capacity behind stuck refreshes without bypassing transport pressure', async () => {
  let pressure = true;
  const scheduler = new InvokeScheduler(() => pressure);
  const gate = deferred();
  const list = vi.fn(() => gate.promise);
  const read = () => scheduler.run('peer', 'background', 12_000, list, { channel: 'local-db:sessions:list', request: 'weak' });
  const refresh = () => scheduler.run('peer', 'background', 30_000, () => gate.promise);
  const pending = [refresh(), refresh(), refresh(), refresh(), read()];
  try {
    expect(list).not.toHaveBeenCalled();
    pressure = false;
    pending.push(refresh(), read());
    expect(list).toHaveBeenCalledOnce();
    expect(scheduler.snapshot('peer')).toMatchObject({ active: 5, queued: 2 });
  } finally {
    gate.resolve();
    await Promise.all(pending);
  }
  expect(list).toHaveBeenCalledTimes(2);
});

it.each(['mobile', 'renderer'] as const)('keeps the latest page and send responsive for %s while prioritizing one detail in the ordinary queue', async source => {
  const scheduler = new InvokeScheduler();
  const gates = Array.from({ length: 12 }, deferred);
  const active = gates.map(gate => scheduler.run('host', 'foreground', 30_000, () => gate.promise));
  const started: string[] = [];
  const gate = deferred();
  const run = (request: string, channel: string, priority: 'foreground' | 'interactive' | 'background' = 'foreground', latestHistory = false) =>
    scheduler.run('host', priority, 30_000, () => { started.push(request); return gate.promise; },
      { channel, request, source, latestHistory });
  const get = 'local-db:sessions:get';
  const view = 'local-db:messages:view';
  const waiting = [run('older', view), run('prefetch', get, 'background'), run('file', 'file-browser:remote-op'),
    run('details', get), run('more details', get), run('latest', view, 'foreground', true), run('send', 'maker:send', 'interactive')];
  try {
    expect(started).toEqual(['latest', 'send']);
    gates.slice(0, 3).forEach(entry => entry.resolve());
    await flush();
    expect(started).toEqual(['latest', 'send', 'details']);
    gates[3]!.resolve();
    await flush();
    expect(started.at(-1)).toBe('older');
  } finally {
    gates.forEach(entry => entry.resolve());
    gate.resolve();
    await Promise.all([...active, ...waiting]);
  }
});

it('gives older work the next free slot even when a promoted detail finishes immediately', async () => {
  const scheduler = new InvokeScheduler();
  const gates = Array.from({ length: 12 }, deferred);
  const active = gates.map(gate => scheduler.run('host', 'foreground', 30_000, () => gate.promise));
  const started: string[] = [];
  const waiting = ['older', 'first', 'second'].map(request => scheduler.run('host', 'foreground', 30_000,
    async () => { started.push(request); }, {
      request, channel: request === 'older' ? 'local-db:messages:view' : 'local-db:sessions:get', source: 'renderer',
    }));
  try {
    gates[0]!.resolve();
    await Promise.all(waiting);
    expect(started).toEqual(['first', 'older', 'second']);
  } finally {
    gates.forEach(gate => gate.resolve());
    await Promise.all(active);
  }
});

it.each(['mobile', 'renderer'] as const)('lets %s switch tasks past an old latest read without giving a duplicate the reserved send slot', async source => {
  const scheduler = new InvokeScheduler();
  const gate = deferred();
  const started: string[] = [];
  const page = (name: string, task: string) => scheduler.run('host', 'foreground', 30_000,
    () => { started.push(name); return gate.promise; },
    { channel: 'local-db:messages:view', request: name, source, latestHistory: true }, undefined, task);
  const active = [page('old', 'A'), ...Array.from({ length: 11 }, () =>
    scheduler.run('host', 'foreground', 30_000, () => gate.promise))];
  const pending = [page('duplicate', 'A'), page('current', 'B'), page('next', 'C'),
    scheduler.run('host', 'interactive', 30_000, () => { started.push('send'); return gate.promise; })];
  try {
    expect(started).toEqual(['old', 'current', 'send']);
    expect(scheduler.snapshot('host')).toMatchObject({ active: 14, queued: 2 });
    expect(JSON.stringify(scheduler.snapshot('host'))).not.toContain('"B"');
  } finally {
    gate.resolve();
    await Promise.all([...active, ...pending]);
  }
});

it('rescues a waiting foreground detail only after the latest page gets first choice, keeping a send slot', async () => {
  vi.useFakeTimers();
  const scheduler = new InvokeScheduler();
  const gate = deferred();
  const started: string[] = [];
  const dump = Array.from({ length: 12 }, () => scheduler.run('host', 'foreground', 30_000, () => gate.promise));
  const detail = (request: string) => scheduler.run('host', 'foreground', 12_000,
    () => { started.push(request); return gate.promise; },
    { channel: 'local-db:sessions:get', source: 'mobile', request });
  const tasks = [detail('active'), detail('second')];
  try {
    await vi.advanceTimersByTimeAsync(249);
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    tasks.push(scheduler.run('host', 'interactive', 12_000, () => { started.push('send'); return gate.promise; }));
    expect(started).toEqual(['active', 'send']);
  } finally {
    gate.resolve();
    await Promise.all([...dump, ...tasks]);
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels a waiting detail without opening the spare slot or leaving its timer behind', async () => {
  vi.useFakeTimers();
  const scheduler = new InvokeScheduler();
  const gate = deferred(), controller = new AbortController();
  const busy = Array.from({ length: 12 }, () => scheduler.run('host', 'foreground', 30_000, () => gate.promise));
  const start = vi.fn(async () => {});
  const detail = scheduler.run('host', 'foreground', 12_000, start,
    { channel: 'local-db:sessions:get', source: 'renderer', request: 'get' }, controller.signal);
  controller.abort();
  await expect(detail).rejects.toBe(controller.signal.reason);
  expect(vi.getTimerCount()).toBe(0);
  gate.resolve();
  await Promise.all(busy);
  expect(start).not.toHaveBeenCalled();
});
