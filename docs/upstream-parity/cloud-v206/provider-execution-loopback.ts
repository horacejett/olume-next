// Copyright 2026 XD Inc. Apache-2.0。测试装配改编自 makecindy/cindy v0.1.206 的
// provider-share-{task-executor,direct-allocation,delegation}.test.ts，详见同目录专项说明。
// 运行器将本文件放进 v206 的 apps/host。只用合成目录、成员、设备及无模型的能力响应。
import { join } from "node:path";
import WebSocket from "ws";
import { expect, test, vi } from "vitest";
import {
  DeviceLinkClient,
  REMOTE_AGENT_CHANNEL,
  computeAllowlistHash,
  createProviderShareApi,
  parseRemoteAgentRequest,
  providerShareGuestPeer,
  providerShareHostPeer,
  type InvokePayload,
  type RemoteAgentRequest,
} from "@cindy/device-link";
import {
  assertRevocationCurrent,
  captureRevocation,
  DEVICE_LINK_REVOCATION_COUNTS_V1,
} from "@cindy/maker-shared/device-link-revocation";
import {
  closes,
  sharingFixture,
  scopeCapability,
} from "../../../../../services/device-link/provider-sharing-fixture.ts";
import { createProviderShareUsageStore } from "../desktop/src/main/device-link/providerShareUsageStore.ts";
import {
  createHostOwnedShareSnapshot,
  providerShareOwnedReadSequence,
} from "./src/agent/provider-share-owned.ts";
import { createHostShareDirectory } from "./src/agent/provider-share-directory.ts";
import { createHostShareTaskExecutor } from "./src/assembly/provider-share-task-executor.ts";
import { createHostShareDirectAllocation } from "./src/assembly/provider-share-direct-allocation.ts";
import { createHostShareDirectJournal } from "./src/assembly/provider-share-direct-journal.ts";
import { createHostShareDelegation } from "./src/assembly/provider-share-delegation.ts";
import type { DelegationScope } from "./src/agent/wave4/providerShareDelegationCore.ts";
import type { HostShareExecutorLink } from "./src/agent/wave4/providerShareExecutorLinkContract.ts";
import { createProviderShareReconnectGate } from "./src/agent/wave4/providerShareReconnectGateCore.ts";

type Server = Awaited<ReturnType<typeof sharingFixture>>;
type Principal = Server["host"];
const endpoint = "/api/device-link/provider-shares/delegations";
const ownerScope = "global:owner";
const task = { agentKind: "codex", model: "synthetic" } as const;
const caps = {
  version: 1,
  maxRuns: 4,
  uploadChunkBytes: 1024,
  maxPayloadBytes: 1 << 20,
  directGuestExecution: true,
  guestRelay: true,
  agents: [{ kind: task.agentKind, available: true }],
};
const offer = { controllerName: "合成来宾", protocolVersion: 1, appVersion: "test" };
const minute = 60_000;
function unexpected(): never {
  throw Error("本轮不应进入该路径");
}

function directoryApi(f: Server, who: Principal) {
  return createProviderShareApi({
    captureScope: () => ({ isCurrent: () => f.sessions.has(who.sessionId) }),
    async request(url, input) {
      const response = await f.raw(who, url, input.body, input.method);
      if (!response.ok) throw Error("分享目录读取失败 " + response.status);
      return response.json();
    },
  });
}

// 按 Host 原测的 legacy 端口绑定现有三个 HTTP 合同，限定为既有同区域 Device Link。
function delegation(f: Server, who: Principal) {
  const calls: string[] = [];
  const post = async (
    suffix: string,
    body: unknown,
    gate: Parameters<DelegationScope["legacy"]["check"]>[1],
  ) => {
    gate.beforeSend();
    const headers = { Authorization: "Bearer " + who.sessionId, "Content-Type": "application/json" };
    calls.push(suffix);
    const response = await fetch(f.base + endpoint + suffix, {
      method: "POST",
      body: JSON.stringify(body),
      headers,
      signal: AbortSignal.any([gate.signal, AbortSignal.timeout(gate.timeoutMs)]),
      redirect: "error",
    });
    if (!response.ok) throw Error("委派请求失败 " + response.status);
    return response.json();
  };
  const scope: DelegationScope = {
    owner: ownerScope,
    device: who.deviceId,
    revision: 1,
    allowLegacy: () => true,
    legacyEndpoint: () => f.base,
    capture: () => ({ current: () => f.sessions.has(who.sessionId), admit: () => {} }),
    origin: () => null,
    writer: () => ({
      private: { grant: async () => null, revoke: unexpected },
      linked: { grant: unexpected, revoke: unexpected },
    }),
    private: { proof: () => null, wait: async () => null },
    linked: { connected: () => false, proof: () => null, wait: unexpected },
    routes: { proof: () => null, check: async () => null },
    legacy: {
      grant: (input, guard) => post("", input, guard),
      check: (input, guard) => post("/check", input, guard),
      revoke: async (input, guard) => {
        await post("/revoke", input, guard);
      },
    },
    cleanup: unexpected,
  };
  const api = createHostShareDelegation(() => scope);
  closes.push(async () => {
    api.clear();
  });
  return { api, calls };
}

function connect(
  f: Server,
  who: Principal,
  receive?: (src: string, request: RemoteAgentRequest) => Promise<unknown>,
) {
  const sockets: WebSocket[] = [];
  const client = new DeviceLinkClient({
    getWsUrl: () => f.base.replace("http:", "ws:") + "/api/device-link/ws",
    getToken: async () => who.sessionId,
    getHello: () => ({
      deviceName: who.deviceId,
      platform: "darwin",
      appVersion: "test",
      busy: false,
      remoteControlEnabled: true,
      capabilities: [scopeCapability],
    }),
    createWebSocket(url, headers) {
      const socket = new WebSocket(url, { headers });
      sockets.push(socket);
      return socket;
    },
    timing: { requestTimeoutMs: 4000, transportRetryIntervalMs: 100 },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  client.onFrame((frame) => {
    const { src, id } = frame;
    if (!src || !id) return;
    if (frame.kind === "link-open")
      client.sendLinkAccept(src, id, { appVersion: "test", allowlistHash: computeAllowlistHash() });
    if (frame.kind !== "invoke") return;
    const { channel, args } = frame.payload as InvokePayload;
    async function deliver(peer: string) {
      if (channel !== REMOTE_AGENT_CHANNEL || !receive || args.length !== 1) return unexpected();
      return receive(peer, parseRemoteAgentRequest(args[0]));
    }
    void deliver(src).then(
      (result) => client.sendInvokeResult(src, id, { ok: true, result }),
      (error) =>
        client.sendInvokeResult(src, id, { ok: false, error: { code: "IPC_ERROR", message: String(error) } }),
    );
  });
  closes.push(async () => {
    client.stop();
    for (const socket of sockets) socket.terminate();
  });
  client.start();
  return client;
}

function guestLink(client: DeviceLinkClient): HostShareExecutorLink {
  const connectionStamp = (peer: string) =>
    client.isLinkReady(peer)
      ? JSON.stringify([client.getConnectionEpoch(), client.getPeerLinkGeneration(peer)])
      : null;
  return {
    connectionStamp,
    async connect(target, signal) {
      signal.throwIfAborted();
      if (!client.isLinkReady(target.wirePeer)) await client.openLink(target.wirePeer, offer);
      signal.throwIfAborted();
      return connectionStamp(target.wirePeer) ?? unexpected();
    },
    send(target, args, options) {
      if (target.role === "executor" && target.grant.phase === "pending")
        expect(args).toEqual([{ op: "caps" }]);
      return client.invoke(target.wirePeer, { channel: REMOTE_AGENT_CHANNEL, args }, 4000, options);
    },
    onPeerClosed: () => () => {},
  };
}

// 只触发 Host 注入的计时器。网络仍用真实回环，服务和 Host 同步推进业务时间。
function clock(f: Server) {
  // Host 的 now 和 monotonic 使用同一虚拟进度，避免把机器耗时叠加到到期边界。
  const wall = Date.now;
  const start = wall();
  let elapsed = 0;
  const spy = vi.spyOn(Date, "now").mockImplementation(() => wall() + elapsed);
  closes.push(async () => {
    spy.mockRestore();
  });
  const due = new Set<{ at: number; fire: () => void }>();
  function setTimer(ms: number, fire: () => void) {
    const row = { at: elapsed + Math.max(0, Math.ceil(ms)), fire };
    due.add(row);
    return () => {
      due.delete(row);
    };
  }
  function advance(ms: number) {
    f.clock(ms);
    elapsed += ms;
  }
  function next() {
    const row = [...due].sort((a, b) => a.at - b.at)[0] ?? unexpected();
    const ms = row.at - elapsed;
    due.delete(row);
    advance(ms);
    row.fire();
    return ms;
  }
  return {
    setTimer,
    next,
    advance,
    now: () => start + elapsed,
    monotonic: () => elapsed,
    pending: () => due.size,
  };
}

async function roster(
  f: Server,
  owner: DeviceLinkClient,
  failAborts: number,
  time: ReturnType<typeof clock>,
) {
  const api = directoryApi(f, f.host);
  const reads = vi.fn(() => api.listOwned());
  const snapshot = createHostOwnedShareSnapshot({
    listOwned: reads,
    ownerScopeKey: () => ownerScope,
    ownerLifetime: () => 1,
    shareOwnerKey: () => ownerScope,
    isAuthenticated: () => true,
    isBoundaryPending: () => false,
    isProfileHeld: () => false,
    profileHoldGeneration: () => 0,
    selfDeviceId: () => f.host.deviceId,
    remoteControlEnabled: () => true,
    providerRemote: () => true,
    memberReady: () => true,
  });
  function capture(peer: string) {
    const result = snapshot.guestAccess(peer);
    if (!("access" in result)) throw Error(result.denied);
    const revision = snapshot.revision();
    return {
      access: result.access,
      assertCurrent() {
        if (revision !== snapshot.revision() || !("access" in snapshot.guestAccess(peer)))
          throw Error("名单已变化");
      },
    };
  }
  const lifecycle = {
    ...snapshot,
    captureGuest: capture,
    captureExecutionGuest: capture,
    accessStamp: () => String(snapshot.revision()),
  };
  const abortGuests = vi.fn(async () => {
    if (failAborts > 0) {
      failAborts--;
      throw Error("合成中止失败");
    }
  });
  const gate = createProviderShareReconnectGate(lifecycle, {
    online: () => owner.getStatus() === "online",
    onOnlineChanged: (listener) => owner.onStatusChange(() => listener()),
    readSequence: providerShareOwnedReadSequence,
    abortGuests,
    warn: vi.fn(),
    timers: {
      set: (work, ms) => time.setTimer(ms, work),
      clear: (cancel) => {
        if (typeof cancel === "function") cancel();
      },
    },
  });
  closes.push(async () => {
    gate.stop();
    snapshot.stop();
  });
  await snapshot.refresh("startup");
  expect(gate.open()).toBe(true);
  return { view: gate.view(lifecycle), gate, reads, abortGuests };
}

async function guestDirectory(f: Server, guest: Principal) {
  const directory = directoryApi(f, guest);
  let received = await directory.listReceived();
  const identity = { ownerId: guest.ownerId, profileKey: "synthetic" };
  const settings = {
    ...identity,
    status: "ready" as const,
    disabledControlDeviceIds: [],
    evidence: { format: DEVICE_LINK_REVOCATION_COUNTS_V1, counts: {} },
  };
  const shareDirectory = createHostShareDirectory({
    ownerKey: () => guest.ownerId,
    isBoundaryPending: () => false,
    holdGeneration: () => 0,
    shares: { list: () => received, accessEpoch: () => 1, refreshAfterAccessFailure: unexpected },
    revocation: () => ({
      capture: (target) => captureRevocation(target, settings, identity),
      assertCurrent: (captured) => assertRevocationCurrent(captured, settings, identity),
    }),
    read: unexpected,
  });
  return {
    shareDirectory,
    refresh: async () => {
      received = await directory.listReceived();
    },
  };
}

async function ownerAllocation(
  f: Server,
  view: Awaited<ReturnType<typeof roster>>["view"],
  issue: ReturnType<typeof delegation>["api"],
  check: (generation?: string) => Promise<unknown>,
) {
  const executorDeviceId = f.sibling.deviceId;
  const openUsage = (transactionCheck?: () => void) =>
    createProviderShareUsageStore(join(f.directory, "usage.json"), { transactionCheck });
  const shares = view.complete() ?? unexpected();
  await openUsage().reconcileMemberGenerations(ownerScope, f.host.deviceId, shares);
  const access = (peer: string) => {
    const result = view.guestAccess(peer);
    return "access" in result ? result.access : null;
  };
  const stop = new AbortController();
  const choice = { executorDeviceId, executorProviderId: "local", memberKey: "device:" + executorDeviceId };
  // 只开放一个本机候选和一个名额。真实云端核验两次，执行机策略和模型运行留在本机替身。
  async function verifyGeneration(route: { generation: string }) {
    expect(await check(route.generation)).toMatchObject({ active: true, generation: route.generation });
  }
  const journal = createHostShareDirectJournal({
    ownerScope,
    ownerDeviceId: f.host.deviceId,
    signal: stop.signal,
    openUsage,
    captureOwner: () => () => {},
    captureWritable: () => () => {},
    policyRevision: () => 1,
    withWriter: (work) => work(() => {}),
    executorAllowed: (id) => id === executorDeviceId,
    targetAllowed: (route) => route.executorDeviceId === executorDeviceId,
    standbyLimit: () => undefined,
    access: { guestAccess: access, modelAllowed: () => true },
    lifecycle: view,
    transport: {
      async renew(route, guard) {
        return issue.authorize(route, false, guard);
      },
      grant: verifyGeneration,
      revoke: issue.revoke,
      async revokePair() {},
      async disarm() {},
      async forget() {
        return true;
      },
    },
  });
  const track = () => ({ release() {}, setRunning() {} });
  const allocation = createHostShareDirectAllocation(
    journal.journal,
    {
      delegated: () => true,
      group: () => ({ active: [choice], autoSwitch: true }),
      sharing: () => false,
      async plan() {
        return { ...choice, sameAccount: true, load: track() };
      },
      track,
      caps: async () => caps,
      authorize: issue.authorize,
      verify: verifyGeneration,
      async bindPolicy() {},
      temporary: () => false,
    },
    { routes: 1 },
  );
  closes.push(async () => {
    stop.abort();
  });
  return { allocation, shares, active: () => openUsage().listActiveDirectReceiptRoutes(ownerScope) };
}

async function setup(failAborts = 0) {
  const f = await sharingFixture(true);
  const guest = f.actor("guest", "guest-pc");
  const invite = await f.link();
  const request = await f.apply(invite.invitation, guest);
  const ownerApi = directoryApi(f, f.host);
  const { shareId, memberId } = await ownerApi.approve(request.requestId);
  const guestPeer = providerShareGuestPeer(shareId, memberId, guest.deviceId);
  const executorDeviceId = f.sibling.deviceId;
  const executorPeer = providerShareHostPeer(shareId, executorDeviceId);
  const input = { shareId, memberId, guestDeviceId: guest.deviceId, executorDeviceId };
  const issue = delegation(f, f.host);
  const verify = delegation(f, f.sibling);
  const check = (generation?: string) => verify.api.check(input, generation);
  const inbound: RemoteAgentRequest[] = [];
  let supported = true;
  const capabilities = vi.fn(async (peer: string, request: RemoteAgentRequest) => {
    expect(peer).toBe(guestPeer);
    expect(request.op).toBe("caps");
    expect(await check()).toMatchObject({ active: true, ownerDeviceId: f.host.deviceId });
    return { ...caps, directGuestExecution: supported };
  });
  const executor = connect(f, f.sibling, capabilities);
  const owner = connect(f, f.host, async (peer, row) => {
    expect(peer).toBe(guestPeer);
    inbound.push(row);
    if (row.op === "allocate") return allocation.direct.allocate(peer, row);
    if (row.op === "direct-release") {
      await allocation.direct.release(peer, row);
      return {};
    }
    return unexpected();
  });
  const visitor = connect(f, guest);
  const online = () =>
    vi.waitFor(
      () => {
        for (const client of [owner, visitor, executor]) expect(client.getStatus()).toBe("online");
      },
      { timeout: 8000 },
    );
  await online();
  const time = clock(f);
  const { view, gate, reads, abortGuests } = await roster(f, owner, failAborts, time);
  const { shareDirectory, refresh } = await guestDirectory(f, guest);
  const { allocation, active, shares } = await ownerAllocation(f, view, issue.api, check);
  const link = guestLink(visitor);
  let wanted = true;
  const runtime = createHostShareTaskExecutor({
    writable: () => true,
    shareDirectory: () => shareDirectory,
    link: () => link,
    sameRegion: () => true,
    wanted: () => wanted,
    setTimer: time.setTimer,
    now: time.now,
    monotonic: time.monotonic,
    log: { warn: vi.fn() },
  });
  closes.push(() => runtime.dispose());
  const target = {
    memberKey: "share:" + memberId,
    shareId,
    providerId: shares[0]!.providerId,
    agentDeviceId: "share:" + shareId,
  };
  const handoff = (session = "session-one") =>
    runtime.handoff(session, target, () => {}, new AbortController().signal, task);
  const grant = () => runtime.authorization("session-one", target.memberKey);
  const staleRevoke = async (generation: string) => {
    const response = await f.raw(f.host, endpoint + "/revoke", { ...input, generation });
    expect(response.status).toBe(200);
  };
  return {
    owner,
    visitor,
    restart: async () => {
      await f.restart();
      await online();
    },
    executorPeer,
    ownerApi,
    guestPeer,
    memberId,
    view,
    gate,
    reads,
    abortGuests,
    capabilities,
    link,
    time,
    check,
    issue,
    inbound,
    grant,
    handoff,
    active,
    staleRevoke,
    refresh,
    idle: (value: boolean) => {
      wanted = !value;
    },
    unsupported: () => {
      supported = false;
    },
    release: () => runtime.release("session-one", target),
  };
}

test("名额由属主分配，执行机先核权再回答能力，释放后回收同代委派", async () => {
  const s = await setup();
  expect(await s.check()).toEqual({ active: false });
  await expect(s.visitor.openLink(s.executorPeer, offer)).rejects.toMatchObject({ code: "DEVICE_OFFLINE" });
  expect(s.capabilities).not.toHaveBeenCalled();
  await s.handoff();
  const grant = s.grant() ?? unexpected();
  expect(grant.phase).toBe("granted");
  expect(grant.executorPeer).toBe(s.executorPeer);
  expect(s.active()).toMatchObject([{ generation: grant.generation, committedAt: expect.any(Number) }]);
  expect(s.inbound).toEqual([{ op: "allocate", sessionId: "session-one", ...task }]);
  expect(s.capabilities).toHaveBeenCalledOnce();
  await s.release();
  expect(s.inbound.at(-1)).toEqual({
    op: "direct-release",
    sessionId: "session-one",
    generation: grant.generation,
  });
  expect(s.active()).toEqual([]);
  expect(s.issue.calls).toEqual(["", "/revoke"]);
  expect(await s.check()).toEqual({ active: false });
  expect(s.time.pending()).toBe(0);
});

test("属主临时失联期间不签发名额，重连并读完新名单后可以重试", async () => {
  const s = await setup();
  const before = s.view.lastReadFinished();
  s.owner.stop();
  await vi.waitFor(() => expect(s.abortGuests).toHaveBeenCalledOnce());
  expect(s.gate.open()).toBe(false);
  await expect(s.handoff()).rejects.toThrow();
  expect(s.issue.calls).toEqual([]);
  expect(s.active()).toEqual([]);
  expect(s.grant()).toBeNull();
  s.owner.start();
  await vi.waitFor(
    () => {
      expect(s.view.lastReadFinished()).toBeGreaterThan(before);
      expect(s.gate.open()).toBe(true);
    },
    { timeout: 5000 },
  );
  await s.handoff();
  expect(s.grant()?.phase).toBe("granted");
  expect(s.issue.calls).toEqual([""]);
  await s.release();
  expect(await s.check()).toEqual({ active: false });
});

// 属主保留不同代次的回执记录，执行权只认云端当前代。释放最新代时一并清理。
async function checkReplacement(s: Awaited<ReturnType<typeof setup>>, previous: string) {
  const current = s.grant() ?? unexpected();
  current.assertCurrent();
  expect(current.generation).not.toBe(previous);
  expect(
    s
      .active()
      .map((row) => row.generation)
      .sort(),
  ).toEqual([previous, current.generation].sort());
  expect(await s.check(previous)).toEqual({ active: false });
  expect(await s.check(current.generation)).toMatchObject({ active: true, generation: current.generation });
  return current;
}

test("同一会话重复交接沿用原电脑，只有新代可执行，重复释放只回收一次", async () => {
  const s = await setup();
  await s.handoff();
  const first = s.grant() ?? unexpected();
  await s.handoff();
  const current = await checkReplacement(s, first.generation);
  expect(s.inbound.at(-1)).toMatchObject({
    op: "allocate",
    preferredExecutorDeviceId: first.executorDeviceId,
  });
  expect(current.executorPeer).toBe(first.executorPeer);
  expect(() => first.assertCurrent()).toThrow();
  await s.release();
  await s.release();
  expect(s.inbound.filter((row) => row.op === "direct-release")).toEqual([
    { op: "direct-release", sessionId: "session-one", generation: current.generation },
  ]);
  expect(s.active()).toEqual([]);
  expect(await s.check()).toEqual({ active: false });
  expect(s.time.pending()).toBe(0);
});

test("首次交接回包晚于第二次，撤回旧代不能覆盖新授权", async () => {
  const s = await setup();
  // 在实际 WS 回包送到来宾后暂缓交给执行器，避免网络超时被误判为迟到。
  const send = s.link.send.bind(s.link);
  const held = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  vi.spyOn(s.link, "send").mockImplementationOnce(async (...args) => {
    const result = await send(...args);
    held.resolve();
    await reply.promise;
    return result;
  });
  const pending = expect(s.handoff()).rejects.toThrow();
  await held.promise;
  const first = s.active()[0] ?? unexpected();
  try {
    await s.handoff();
  } finally {
    reply.resolve();
  }
  await pending;
  expect(s.inbound.at(-1)).toMatchObject({ op: "direct-release", generation: first.generation });
  await checkReplacement(s, first.generation);
  await s.release();
  expect(s.active()).toEqual([]);
  expect(await s.check()).toEqual({ active: false });
});

test("一个名额用满后拒绝第二个会话，空闲只复查需求，恢复后按原电脑续租，旧撤销不伤新代", async () => {
  const s = await setup();
  await s.handoff();
  const first = s.grant() ?? unexpected();
  await expect(s.handoff("session-two")).rejects.toThrow(/SHARED_TASK_RECOVERY|REMOTE_AGENT/);
  expect(s.issue.calls).toEqual([""]);
  expect(s.active()).toHaveLength(1);
  expect(s.grant()?.generation).toBe(first.generation);
  s.idle(true);
  const renewal = s.time.next();
  expect(renewal).toBeGreaterThan(19 * minute);
  expect(renewal).toBeLessThanOrEqual(20 * minute);
  await vi.waitFor(() => expect(s.time.pending()).toBe(2));
  expect(s.inbound).toHaveLength(2);
  s.idle(false);
  expect(s.time.next()).toBe(minute);
  await vi.waitFor(
    () => {
      expect(s.grant()?.phase).toBe("granted");
      expect(s.grant()?.generation).not.toBe(first.generation);
    },
    { timeout: 6000 },
  );
  const second = s.grant() ?? unexpected();
  expect(s.inbound.at(-1)).toEqual({
    op: "allocate",
    sessionId: "session-one",
    ...task,
    preferredExecutorDeviceId: first.executorDeviceId,
  });
  expect(s.issue.calls.filter((action) => !action)).toHaveLength(2);
  expect(second.executorPeer).toBe(first.executorPeer);
  await s.staleRevoke(first.generation);
  expect(await s.check(first.generation)).toEqual({ active: false });
  expect(await s.check(second.generation)).toMatchObject({ active: true, generation: second.generation });
  await s.release();
  expect(await s.check()).toEqual({ active: false });
});

test("持续休眠跨过期限不续租，客户端凭据与云端委派均失效，旧链路不能再探测能力", async () => {
  const s = await setup();
  await s.handoff();
  const before = s.grant() ?? unexpected();
  s.idle(true);
  for (let i = 0; i < 13 && s.time.pending(); i++) {
    s.time.next();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  expect(s.time.pending()).toBe(0);
  expect(s.grant()).toBeNull();
  expect(() => before.assertCurrent()).toThrow();
  expect(s.inbound).toHaveLength(1);
  expect(s.issue.calls).toEqual([""]);
  // 来宾以收到的剩余时长保守计时，云端从实际签发开始计满 30 分钟。
  s.time.advance(minute);
  expect(await s.check()).toEqual({ active: false });
  await expect(
    s.visitor.invoke(s.executorPeer, { channel: REMOTE_AGENT_CHANNEL, args: [{ op: "caps" }] }, 4000),
  ).rejects.toMatchObject({ code: "DEVICE_OFFLINE" });
  expect(s.capabilities).toHaveBeenCalledOnce();
});

test("服务重启后名单和属主日志仍在，三端重连不能恢复旧委派", async () => {
  const s = await setup();
  await s.handoff();
  const grant = s.grant() ?? unexpected();
  const previous = s.view.lastReadFinished();
  await s.restart();
  await vi.waitFor(() => expect(s.gate.open()).toBe(true), { timeout: 4000 });
  expect(s.view.lastReadFinished()).toBeGreaterThan(previous);
  expect(s.view.guestAccess(s.guestPeer)).toHaveProperty("access");
  expect(s.active()).toMatchObject([{ generation: grant.generation }]);
  expect(() => grant.assertCurrent()).toThrow();
  expect(s.grant()).toBeNull();
  expect(await s.check()).toEqual({ active: false });
  await expect(s.visitor.openLink(s.executorPeer, offer)).rejects.toMatchObject({ code: "DEVICE_OFFLINE" });
  expect(s.capabilities).toHaveBeenCalledOnce();
  expect(s.issue.calls).toEqual([""]);
});

test("成员暂停后收件目录和云端均撤权，恢复成员不恢复旧委派", async () => {
  const s = await setup();
  await s.handoff();
  const grant = s.grant() ?? unexpected();
  await s.ownerApi.setMember(s.memberId, "pause");
  await s.refresh();
  expect(() => grant.assertCurrent()).toThrow();
  expect(s.grant()).toBeNull();
  expect(await s.check()).toEqual({ active: false });
  await s.ownerApi.setMember(s.memberId, "resume");
  expect(await s.check(grant.generation)).toEqual({ active: false });
  await expect(
    s.visitor.invoke(s.executorPeer, { channel: REMOTE_AGENT_CHANNEL, args: [{ op: "caps" }] }, 4000),
  ).rejects.toMatchObject({ code: "DEVICE_OFFLINE" });
  expect(s.capabilities).toHaveBeenCalledOnce();
});

test("真实属主连接断开，重连后新名单先到，中止按 1 秒、2 秒退避，完成才放行", async () => {
  const s = await setup(3);
  const old = s.view.captureExecutionGuest(s.guestPeer);
  const mark = s.view.lastReadFinished();
  s.owner.stop();
  await vi.waitFor(() => expect(s.abortGuests).toHaveBeenCalledOnce());
  expect(s.gate.open()).toBe(false);
  expect(() => old.assertCurrent()).toThrow();
  s.owner.start();
  await vi.waitFor(
    () => {
      expect(s.owner.getStatus()).toBe("online");
      expect(s.reads).toHaveBeenCalledTimes(3);
      expect(s.view.lastReadFinished()).toBeGreaterThan(mark);
      expect(s.time.pending()).toBe(1);
    },
    { timeout: 5000 },
  );
  expect(s.view.accessStamp()).toBeNull();
  expect(s.view.guestAccess(s.guestPeer)).toMatchObject({ denied: "host-not-running" });
  expect(() => s.view.captureGuest(s.guestPeer)).toThrow();
  expect(() => s.view.captureExecutionGuest(s.guestPeer)).toThrow();
  await expect(s.handoff("gated")).rejects.toThrow();
  expect(s.inbound).toHaveLength(1);
  expect(s.issue.calls).toEqual([]);
  expect(s.time.next()).toBe(1000);
  await vi.waitFor(() => expect(s.time.pending()).toBe(1));
  expect(s.gate.open()).toBe(false);
  expect(s.time.next()).toBe(2000);
  await vi.waitFor(() => expect(s.gate.open()).toBe(true));
  expect(s.time.pending()).toBe(0);
  expect(s.abortGuests).toHaveBeenCalledTimes(4);
  expect(s.reads).toHaveBeenCalledTimes(3);
  expect(() => old.assertCurrent()).toThrow();
  s.view.captureExecutionGuest(s.guestPeer).assertCurrent();
  await s.handoff();
  expect(s.grant()?.phase).toBe("granted");
  await s.release();
});

test("执行机拒绝直接执行时原申请回滚，属主收回已签发的名额", async () => {
  const s = await setup();
  s.unsupported();
  await expect(s.handoff()).rejects.toThrow(/unsupported/);
  expect(s.capabilities).toHaveBeenCalledOnce();
  expect(s.grant()).toBeNull();
  expect(s.inbound.map((row) => row.op)).toEqual(["allocate", "direct-release"]);
  expect(s.issue.calls).toEqual(["", "/revoke"]);
  expect(s.active()).toEqual([]);
  expect(await s.check()).toEqual({ active: false });
});

test("来宾已中止，重连前开始的名单迟到仍不放行，须等重连后开始的完整读取", async () => {
  const s = await setup();
  const read = s.reads.getMockImplementation() ?? unexpected();
  const stale = Promise.withResolvers<void>();
  const fresh = Promise.withResolvers<void>();
  s.reads
    .mockImplementationOnce(async () => {
      const rows = await read();
      await stale.promise;
      return rows;
    })
    .mockImplementationOnce(async () => {
      const rows = await read();
      await fresh.promise;
      return rows;
    });
  const before = s.view.refresh("poll");
  const mark = providerShareOwnedReadSequence();
  s.owner.stop();
  await vi.waitFor(() => expect(s.abortGuests).toHaveBeenCalledOnce());
  s.owner.start();
  await vi.waitFor(() => expect(s.owner.getStatus()).toBe("online"));
  expect(s.gate.open()).toBe(false);
  stale.resolve();
  await before;
  await vi.waitFor(() => expect(s.reads).toHaveBeenCalledTimes(3));
  expect(s.view.lastReadFinished()).toBe(mark);
  expect(s.gate.open()).toBe(false);
  fresh.resolve();
  await vi.waitFor(() => expect(s.gate.open()).toBe(true));
  expect(s.view.lastReadFinished()).toBeGreaterThan(mark);
  expect(s.abortGuests).toHaveBeenCalledOnce();
  expect(s.time.pending()).toBe(0);
});
