/**
 * 被控端任务生命周期收尾：
 *  - 影子工作目录(同步过去的项目与个人说明副本)在任务收尾后删除，替换实例还在用时保留；
 *  - 去重 / 丢弃路径上的上传载荷显式取走，不留着占暂存配额到过期。
 */
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { AgentEvent, AgentSessionHandle } from '@cindy/maker-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteAgentPoller } from '../controller/poller';
import { RemoteAgentRunClient } from '../controller/runClient';
import { createRemoteAgentHost, hostSessionIdFor, type HostedStartInput } from '../host/runHost';

/** 协议层 id 是 36 位 UUID 形态。 */
const RUN_1 = '11111111-1111-4111-8111-111111111111';
const RUN_2 = '22222222-2222-4222-8222-222222222222';
const UPLOAD_1 = 'aaaa1111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UPLOAD_2 = 'bbbb2222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

let root: string;
let runsRoot: string;
let clock = 0;

function idleHandle(input: HostedStartInput): AgentSessionHandle {
  return {
    id: `sdk-${input.hostSessionId}`,
    agentKind: input.kind,
    model: input.options.model,
    async send() {},
    async steer() {},
    async abort() {},
    async close() {},
    events: () => ({
      async *[Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
        // 不产生事件。
      },
    }),
    getUsageSnapshot: () => ({ tokenUsage: 0, contextTokens: 0, contextWindow: 0, costUsd: 0 }),
    setInteractionResolver() {},
  };
}

function makeHost(started: Array<() => void>) {
  return createRemoteAgentHost({
    isAgentAvailable: () => true,
    startHosted: async (input) => {
      started.shift()?.();
      return idleHandle(input);
    },
    isControllerAuthorized: () => true,
    captureOwner: () => 'owner',
    isOwnerCurrent: () => true,
    runsRoot,
    now: () => clock,
  });
}

function openPayload(sessionId: string, projectFiles: Array<{ path: string; data: string }> = []) {
  return {
    sessionId,
    options: { model: 'claude-opus' },
    workspace: { workingDir: '/Users/me/proj', platform: 'darwin', shell: 'bash' },
    projectFiles,
    ancestorFiles: [],
    personal: { files: [] },
    mcpServers: [],
  };
}

/** 把载荷 gzip 后经 upload op 暂存，返回引用(uploadId 分段上传的形态)。 */
async function stageUpload(
  host: ReturnType<typeof createRemoteAgentHost>,
  uploadId: string,
  value: unknown,
): Promise<{ uploadId: string; chunks: number; bytes: number }> {
  const gz = gzipSync(Buffer.from(JSON.stringify(value ?? null), 'utf8'));
  await host.handle('controller-1', {
    op: 'upload',
    uploadId,
    index: 0,
    data: gz.toString('base64'),
  });
  return { uploadId, chunks: 1, bytes: gz.length };
}

function whenStarted(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-ra-host-')));
  runsRoot = path.join(root, 'host');
  clock = 1_000;
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(root, { recursive: true, force: true });
});

function sessionRoot(controller: string, sessionId: string): string {
  const controllerDir = createHash('sha256').update(controller).digest('hex').slice(0, 16);
  return path.join(runsRoot, 'workspaces', controllerDir, hostSessionIdFor(controller, sessionId));
}

describe('hosted shadow workspace cleanup', () => {
  it('authorizes policy updates before persistence and waits for native confirmation', async () => {
    let allowed = false;
    let confirm!: () => void;
    const fastPolicy = vi.fn(async (_origin: string, command: { revision: number; allowFast: boolean }) => {
      await new Promise<void>(resolve => { confirm = resolve; });
      return { revision: command.revision, allowFast: command.allowFast };
    });
    const host = createRemoteAgentHost({ isAgentAvailable: () => true, startHosted: async input => idleHandle(input),
      isControllerAuthorized: () => allowed, captureOwner: () => 'owner', isOwnerCurrent: () => true, runsRoot, fastPolicy });
    try {
      const command = { op: 'fast-policy', group: 'openai', revision: 2, allowFast: false };
      await expect(host.handle('controller-1', command)).rejects.toThrow();
      expect(fastPolicy).not.toHaveBeenCalled();
      allowed = true;
      expect(await host.handle('controller-1', { op: 'caps' })).toHaveProperty('subscriptionFastPolicy', true);
      let acknowledged = false;
      const pending = host.handle('controller-1', command).then(value => { acknowledged = true; return value; });
      await vi.waitFor(() => expect(fastPolicy).toHaveBeenCalledOnce());
      expect(acknowledged).toBe(false);
      confirm();
      await expect(pending).resolves.toEqual({ revision: 2, allowFast: false });
      expect(fastPolicy).toHaveBeenCalledWith('controller-1', expect.objectContaining({ group: 'openai', revision: 2, allowFast: false }));
    } finally { host.dispose(); }
  });
  it('removes the shadow workspace once the run is disposed', async () => {
    const starts: Array<() => void> = [];
    const first = whenStarted();
    starts.push(first.resolve);
    const host = makeHost(starts);
    await host.handle('controller-1', { op: 'open', runId: RUN_1, agentKind: 'claude-code', payload: await stageUpload(host, UPLOAD_1, openPayload('task-1')) });
    await first.promise;
    expect(fs.existsSync(sessionRoot('controller-1', 'task-1'))).toBe(true);

    host.dispose();
    await settle();
    await vi.waitFor(() => expect(fs.existsSync(sessionRoot('controller-1', 'task-1'))).toBe(false));
  });

  it('keeps the workspace of a replacement run and removes it when that run ends', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const starts: Array<() => void> = [];
    const first = whenStarted();
    const second = whenStarted();
    starts.push(first.resolve, second.resolve);
    const host = makeHost(starts);
    await host.handle('controller-1', { op: 'open', runId: RUN_1, agentKind: 'claude-code', payload: await stageUpload(host, UPLOAD_1, openPayload('task-1', [{ path: 'CLAUDE.md', data: Buffer.from('v1').toString('base64') }])) });
    await first.promise;
    // 同一任务重新打开：旧实例让位给新实例，目录按新内容重建。
    await host.handle('controller-1', { op: 'open', runId: RUN_2, agentKind: 'claude-code', payload: await stageUpload(host, UPLOAD_2, openPayload('task-1', [{ path: 'CLAUDE.md', data: Buffer.from('v2').toString('base64') }])) });
    await second.promise;
    const sessionRootPath = sessionRoot('controller-1', 'task-1');
    expect(fs.readFileSync(path.join(sessionRootPath, 'fs', 'Users', 'me', 'proj', 'CLAUDE.md'), 'utf8')).toBe('v2');

    // 旧实例收尾保留期到点后被清理：替换实例还在用，目录必须保留。
    clock += 61_000;
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(fs.existsSync(sessionRootPath)).toBe(true);
    expect(fs.readFileSync(path.join(sessionRootPath, 'fs', 'Users', 'me', 'proj', 'CLAUDE.md'), 'utf8')).toBe('v2');

    // 替换实例也结束后，目录随之删除。
    await host.handle('controller-1', { op: 'close', runId: RUN_2, mode: 'close', reason: 'navigation' });
    clock += 61_000;
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    await vi.waitFor(() => expect(fs.existsSync(sessionRootPath)).toBe(false));
    host.dispose();
  });
});

describe('duplicate op payloads', () => {
  it('discards the staged upload of a duplicate open instead of leaving it until expiry', async () => {
    const starts: Array<() => void> = [];
    const first = whenStarted();
    starts.push(first.resolve);
    const host = makeHost(starts);
    const payload = openPayload('task-1');
    await host.handle('controller-1', { op: 'open', runId: RUN_1, agentKind: 'claude-code', payload: await stageUpload(host, UPLOAD_1, payload) });
    await first.promise;

    // 同一 runId 重发 open(歧义交付后的重试)：按 id 去重，但载荷要取走。
    const ref2 = await stageUpload(host, UPLOAD_2, payload);
    await host.handle('controller-1', { op: 'open', runId: RUN_1, agentKind: 'claude-code', payload: ref2 });
    await expect(host.handle('controller-1', { op: 'open', runId: RUN_2, agentKind: 'claude-code', payload: ref2 }))
      .rejects.toThrow(/upload is missing or expired/);
    host.dispose();
  });
});

/*
 * 测试价值
 * - 生产入口与可观察结果：createRemoteAgentHost 的 handle(open / call / poll / caps)与巡检；控制端读到的事件流收尾行与
 *   caps 声明的闲置收回时长。
 * - Bug／规则依据：provider-sharing.md §3「闲置收回由提供方决定」；闲着的任务一直被拉取，原来的「控制端离开」回收永远不触发。
 * - 现有覆盖缺口：上面只覆盖收尾清理；没有用例证明忙的任务不被收回、闲置满时长才收回、收尾行让旧控制端静默收起。
 * - 最小失败输入：设置 1 分钟；回合在跑 / 后台任务 / 待唤醒续跑 / 控制端报 hold / 回退后下一轮没跑完时各推进 2 分钟。
 * - tier：unit，假时钟 + 假 setInterval，Agent 是内存假句柄。
 */
describe('idle reclaim by the provider', () => {
  interface Busy { turn: boolean; background: number; wake: number }

  function busyHandle(input: HostedStartInput, busy: Busy) {
    const queued: AgentEvent[] = [];
    let wake: (() => void) | null = null;
    const handle: AgentSessionHandle & { emit(event: AgentEvent): void } = {
      ...idleHandle(input),
      isTurnRunning: () => busy.turn,
      listBackgroundTasks: () => Array.from({ length: busy.background }, (_, index) => ({ taskId: `bg-${index}` }) as never),
      countPendingWakeContinuations: () => busy.wake,
      commitRewindFiles: async () => ({ ok: true }) as never,
      events: () => ({
        async *[Symbol.asyncIterator]() {
          for (;;) {
            if (queued.length) { yield queued.shift()!; continue; }
            await new Promise<void>((resolve) => { wake = resolve; });
          }
        },
      }),
      emit(event) { queued.push(event); wake?.(); wake = null; },
    };
    return handle;
  }

  async function openBusy(minutes: number, busy: Busy, kind: 'claude-code' | 'codex' | 'pi' = 'claude-code') {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let handle!: ReturnType<typeof busyHandle>;
    const started = whenStarted();
    const host = createRemoteAgentHost({
      readLimits: () => ({ perDevice: 16, total: 64, idleMinutes: minutes }),
      isAgentAvailable: () => true,
      startHosted: async (input) => { handle = busyHandle(input, busy); started.resolve(); return handle; },
      isControllerAuthorized: () => true, captureOwner: () => 'owner', isOwnerCurrent: () => true, runsRoot,
      now: () => clock,
    });
    await host.handle('controller-1', { op: 'open', runId: RUN_1, agentKind: kind, payload: { json: openPayload('task-1') } });
    await started.promise;
    await settle();
    let cursor = 0;
    const rows: Array<Record<string, unknown>> = [];
    /** 控制端照常拉取(闲着的任务也一直在拉)，推进时钟并跑一轮巡检。 */
    const pass = async (ms: number, hold = false) => {
      clock += ms;
      const result = await host.handle('controller-1', {
        op: 'poll', runs: [{ runId: RUN_1, cursor, ...(hold ? { hold: true } : {}) }], waitMs: 0,
      }) as { runs: Array<{ cursor: number; data?: string }> };
      const entry = result.runs[0];
      if (entry) {
        cursor = entry.cursor;
        if (entry.data) rows.push(...Buffer.from(entry.data, 'base64').toString().trim().split('\n').map((line) => JSON.parse(line)));
      }
      await vi.advanceTimersByTimeAsync(5_000);
      await settle();
    };
    return { host, handle: () => handle, pass, rows, cursor: () => cursor };
  }

  it.each(['turn', 'background', 'wake', 'hold', 'rewind'] as const)('keeps a run while it is busy (%s) and reclaims it after a full idle period', async (reason) => {
    const busy: Busy = { turn: reason === 'turn', background: reason === 'background' ? 1 : 0, wake: reason === 'wake' ? 1 : 0 };
    const { host, handle, pass, rows } = await openBusy(1, busy);
    try {
      if (reason === 'rewind') {
        await host.handle('controller-1', { op: 'call', runId: RUN_1, callId: RUN_2, method: 'commitRewindFiles', payload: { json: ['user-1', 'assistant-1'] } });
        await settle();
      }
      for (let i = 0; i < 3; i += 1) await pass(50_000, reason === 'hold');
      expect(host.runCount()).toBe(1);
      // 忙完之后从这一刻重新计时：再闲置不满 1 分钟不收回。
      busy.turn = false; busy.background = 0; busy.wake = 0;
      if (reason === 'rewind') {
        handle().emit({ type: 'done', data: {}, source: 'claude-code' } as AgentEvent);
        await settle();
      }
      await pass(50_000);
      expect(host.runCount()).toBe(1);
      await pass(20_000);
      await pass(0);
      expect(host.runCount()).toBe(0);
      // 旧控制端按 `ended` 静默收起；新控制端看 idleReclaimed。
      expect(rows.at(-1)).toEqual({ t: 'closed', reason: 'ended', idleReclaimed: true });
    } finally { host.dispose(); }
  });

  // 1000 个任务按批轮询时，同一任务可能超过 1 分钟才再次被拉取。hold 必须在控制端存活窗口内持续保护，
  // 后续 poll 明确不带 hold 时解除，不能把仍在本机执行的进程误当闲置收回。
  it('keeps a held run between poll batches and starts its idle period after the hold is cleared', async () => {
    const { host, pass, rows } = await openBusy(1, { turn: false, background: 0, wake: 0 });
    try {
      await pass(0, true);
      clock += 70_000;
      await vi.advanceTimersByTimeAsync(5_000);
      await settle();
      expect(host.runCount()).toBe(1);
      await pass(0);
      await pass(50_000);
      expect(host.runCount()).toBe(1);
      await pass(20_000);
      await pass(0);
      expect(host.runCount()).toBe(0);
      expect(rows.at(-1)).toEqual({ t: 'closed', reason: 'ended', idleReclaimed: true });
    } finally { host.dispose(); }
  });

  // Unit regression: a Codex process starts just after this run's poll batch. Its push must protect the
  // first 70-second gap before another poll can report hold; a previously waiting poll must not clear it.
  // Real RunClient.push -> Host.handle entry points; the existing held-run test begins after the first hold.
  it.each([false, true])('keeps new local work before its first held poll (older poll waiting: %s)', async (waiting) => {
    const { host, handle, pass, rows, cursor } = await openBusy(1, { turn: false, background: 0, wake: 0 }, 'codex');
    let localBusy = true;
    const client = new RemoteAgentRunClient(RUN_1, new RemoteAgentPoller(args => host.handle('controller-1', args[0])), {
      onEvent() {}, onState() {}, onWs() {}, onClosed() {},
      onRequest: async () => ({ type: 'callback', value: undefined }),
      holdsRemote: () => localBusy,
    }, () => RUN_2);
    const abort = new AbortController();
    let previousPoll: Promise<unknown> | undefined;
    try {
      await pass(0);
      if (waiting) {
        let returned = false;
        previousPoll = host.handle('controller-1', {
          op: 'poll', runs: [{ runId: RUN_1, cursor: cursor() }], waitMs: 10_000,
        }, abort.signal).then(result => { returned = true; return result; });
        await settle();
        expect(returned).toBe(false);
      }
      await client.push([{ connId: 'exec-1', kind: 'message', data: '{"id":1,"result":{}}' }]);
      handle().emit({ type: 'done', data: {}, source: 'codex' } as AgentEvent);
      await previousPoll;
      await settle();
      clock += 70_000;
      await vi.advanceTimersByTimeAsync(5_000);
      await settle();
      expect(host.runCount()).toBe(1);
      localBusy = false;
      await pass(0);
      await pass(50_000);
      expect(host.runCount()).toBe(1);
      await pass(20_000);
      await pass(0);
      expect(host.runCount()).toBe(0);
      expect(rows.at(-1)).toEqual({ t: 'closed', reason: 'ended', idleReclaimed: true });
    } finally {
      abort.abort();
      await previousPoll?.catch(() => undefined);
      client.abandon('test-finished');
      host.dispose();
    }
  });

  // Codex / Pi 在 commitRewindFiles 返回前已经完成原生回退，不需要等待下一次发送保存。
  // 只有 Claude Code 的 pendingRewindTo 要保留进程；否则这两个引擎回退后再也不会被闲置收回。
  it.each(['codex', 'pi'] as const)('reclaims an idle %s run after its rewind has already completed', async kind => {
    const { host, pass } = await openBusy(1, { turn: false, background: 0, wake: 0 }, kind);
    try {
      await host.handle('controller-1', { op: 'call', runId: RUN_1, callId: RUN_2, method: 'commitRewindFiles', payload: { json: ['user-1', 'assistant-1'] } });
      await settle();
      await pass(50_000);
      expect(host.runCount()).toBe(1);
      await pass(20_000);
      await pass(0);
      expect(host.runCount()).toBe(0);
    } finally { host.dispose(); }
  });

  // poller 允许断链后重试 2 分钟：收回通知不能在普通收尾的 60 秒后被删掉，否则连回只读到 missing，
  // 使用方会关闭本应保留的本机部分。用 90 秒无 poll 复现，再确认恢复窗口结束后仍能清理。
  it('retains the idle reclaim notification across a recoverable disconnect and eventually removes it', async () => {
    const { host, pass, rows } = await openBusy(1, { turn: false, background: 0, wake: 0 });
    try {
      await pass(70_000);
      expect(host.runCount()).toBe(0);
      clock += 90_000;
      await vi.advanceTimersByTimeAsync(5_000);
      await settle();
      await pass(0);
      expect(rows.at(-1)).toEqual({ t: 'closed', reason: 'ended', idleReclaimed: true });
      clock += 200_000;
      await vi.advanceTimersByTimeAsync(5_000);
      await settle();
      const result = await host.handle('controller-1', {
        op: 'poll', runs: [{ runId: RUN_1, cursor: 0 }], waitMs: 0,
      });
      expect(result).toMatchObject({ runs: [{ runId: RUN_1, missing: true }] });
    } finally { host.dispose(); }
  });

  it('never reclaims with 0 minutes and declares the setting in caps', async () => {
    const { host, pass } = await openBusy(0, { turn: false, background: 0, wake: 0 });
    try {
      for (let i = 0; i < 4; i += 1) await pass(50_000);
      expect(host.runCount()).toBe(1);
      expect(await host.handle('controller-1', { op: 'caps' })).toMatchObject({ idleReclaimMinutes: 0 });
    } finally { host.dispose(); }
  });
});

// #6412: asynchronous source reads used to lose the final image when the native stream ended.
it.each([false, true])('drains image preparation and forwards the controller receipt capability (%s)', async (receipts) => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const entered = whenStarted();
  const host = createRemoteAgentHost({
    isAgentAvailable: () => true, isControllerAuthorized: () => true,
    captureOwner: () => 'owner', isOwnerCurrent: () => true, runsRoot,
    startHosted: async (input) => ({ ...idleHandle(input), events: () => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'image', source: 'codex', data: { kind: 'generation', blockId: 'native', path: '/linux/image.png' } } as AgentEvent;
        yield { type: 'done', source: 'codex', data: {} } as AgentEvent;
      },
    }) }),
    prepareImageEvent: async (_id, event, _upstream, retainForRecovery) => { expect(retainForRecovery).toBe(receipts); expect(event.data).toMatchObject({ deliveryEpoch: 321 }); entered.resolve(); await waiting; return { ...event, data: { kind: 'generation', blockId: 'native', url: 'data:image/png;base64,bytes' } }; },
  });
  try {
    await host.handle('controller', { op: 'open', runId: RUN_1, agentKind: 'codex', payload: { json: { ...openPayload('task-1'), imageDeliveryEpoch: 321, ...(receipts ? { acceptsImageDeliveryReceipts: true } : {}) } } });
    await entered.promise;
    await settle();
    let closeFinished = false;
    const closing = host.handle('controller', { op: 'close', runId: RUN_1, mode: 'close', reason: 'navigation' }).then(() => { closeFinished = true; });
    await settle();
    expect(closeFinished).toBe(false);
    release();
    await closing;
    await settle();
    const result = await host.handle('controller', { op: 'poll', runs: [{ runId: RUN_1, cursor: 0 }], waitMs: 0 }) as { runs: Array<{ data?: string; done?: boolean }> };
    const rows = Buffer.from(result.runs[0].data!, 'base64').toString().trim().split('\n').map((line) => JSON.parse(line));
    expect(rows.filter((row) => row.t === 'event').map((row) => row.event.type)).toEqual(['image', 'done']);
    expect(rows.find((row) => row.t === 'event').event.data).not.toHaveProperty('path');
    expect(rows.at(-1)).toMatchObject({ t: 'closed' });
    expect(result.runs[0].done).toBe(true);
  } finally { release(); host.dispose(); }
});

it.each(['authorization', 'owner'])('scopes image recovery to the caller and rejects %s changes during a read', async (boundary) => {
  let allowed = true;
  let ownerCurrent = true;
  const imageArtifacts = vi.fn(async () => { if (boundary === 'owner') ownerCurrent = false; else allowed = false; return { images: [] }; });
  const host = createRemoteAgentHost({
    isAgentAvailable: () => true, startHosted: async (input) => idleHandle(input),
    isControllerAuthorized: () => allowed, captureOwner: () => 'owner', isOwnerCurrent: () => ownerCurrent,
    runsRoot, imageArtifacts,
  });
  try {
    await expect(host.handle('caller', { op: 'images', sessionId: RUN_1, action: 'list' })).rejects.toThrow('REMOTE_AGENT_UNAVAILABLE');
    expect(imageArtifacts.mock.calls[0]).toEqual([hostSessionIdFor('caller', RUN_1), { op: 'images', sessionId: RUN_1, action: 'list', offset: 0 }]);
    allowed = false;
    await expect(host.handle('other', { op: 'images', sessionId: RUN_1, action: 'list' })).rejects.toThrow('REMOTE_AGENT_UNAVAILABLE');
    expect(imageArtifacts).toHaveBeenCalledTimes(1);
  } finally { host.dispose(); }
});

describe('hosted MCP session teardown during run close', () => {
  type StreamRow = Record<string, unknown>;

  function liveHandle(
    input: HostedStartInput,
    onClose?: () => Promise<void>,
  ): { handle: AgentSessionHandle; endEvents: () => void } {
    const ended = whenStarted();
    const handle: AgentSessionHandle = {
      ...idleHandle(input),
      async close() {
        ended.resolve();
        await onClose?.();
      },
      events: () => ({
        [Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
          return { next: async () => { await ended.promise; return { done: true, value: undefined }; } };
        },
      }),
    };
    return { handle, endEvents: ended.resolve };
  }

  async function waitUntilStarted(
    host: ReturnType<typeof createRemoteAgentHost>,
    runId: string,
  ): Promise<number> {
    let cursor = 0;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const polled = await host.handle('controller-1', {
        op: 'poll',
        runs: [{ runId, cursor }],
        waitMs: 500,
      }) as { runs: Array<{ cursor: number; data?: string }> };
      const entry = polled.runs[0];
      if (!entry) break;
      cursor = entry.cursor;
      const text = entry.data ? Buffer.from(entry.data, 'base64').toString('utf8') : '';
      for (const line of text.split('\n')) {
        if (!line) continue;
        const row = JSON.parse(line) as StreamRow;
        if (row.t === 'started') return cursor;
      }
    }
    throw new Error(`run ${runId} did not emit started`);
  }

  async function readRequestsUntil(
    host: ReturnType<typeof createRemoteAgentHost>,
    runId: string,
    count: number,
    startCursor = 0,
  ): Promise<Array<{ requestId: string; request: { type: string; method: string; path: string } }>> {
    let cursor = startCursor;
    const requests: Array<{ requestId: string; request: { type: string; method: string; path: string } }> = [];
    for (let attempt = 0; attempt < 20 && requests.length < count; attempt += 1) {
      const polled = await host.handle('controller-1', {
        op: 'poll',
        runs: [{ runId, cursor }],
        waitMs: 500,
      }) as { runs: Array<{ cursor: number; data?: string }> };
      const entry = polled.runs[0];
      if (!entry) break;
      cursor = entry.cursor;
      const text = entry.data ? Buffer.from(entry.data, 'base64').toString('utf8') : '';
      for (const line of text.split('\n')) {
        if (!line) continue;
        const row = JSON.parse(line) as StreamRow;
        if (row.t === 'request' && typeof row.requestId === 'string' && row.request && typeof row.request === 'object') {
          requests.push({
            requestId: row.requestId,
            request: row.request as { type: string; method: string; path: string },
          });
        }
      }
    }
    return requests;
  }

  it('answers closing MCP DELETE requests with 204 while preserving 502 for other methods/paths and 401 without auth', async () => {
    const closeEntered = whenStarted();
    const releaseClose = whenStarted();
    let endEvents: (() => void) | undefined;
    let tunnelInfo: { url: string; token: string } | undefined;
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true,
      startHosted: async (input) => {
        tunnelInfo = { url: input.tunnel.url, token: input.tunnel.token };
        const live = liveHandle(input, async () => {
          closeEntered.resolve();
          await releaseClose.promise;
        });
        endEvents = live.endEvents;
        return live.handle;
      },
      isControllerAuthorized: () => true,
      captureOwner: () => 'owner',
      isOwnerCurrent: () => true,
      runsRoot,
    });
    let closeCall: Promise<unknown> | undefined;
    try {
      await host.handle('controller-1', {
        op: 'open',
        runId: RUN_1,
        agentKind: 'codex',
        payload: { json: { ...openPayload('task-mcp-close'), mcpServers: ['cindy_helper', 'cindy_exec'] } },
      });
      await waitUntilStarted(host, RUN_1);
      const { url, token } = tunnelInfo!;
      const auth = { authorization: `Bearer ${token}` };

      closeCall = host.handle('controller-1', { op: 'close', runId: RUN_1, mode: 'close', reason: 'navigation' });
      await closeEntered.promise;

      const codexDelete = await fetch(`${url}/t/${encodeURIComponent(token)}/mcp/cindy_helper`, {
        method: 'DELETE',
        headers: { 'mcp-session-id': 'sess-1' },
      });
      expect(codexDelete.status).toBe(204);
      expect(await codexDelete.text()).toBe('');

      const bearerDelete = await fetch(`${url}/mcp/cindy_exec`, { method: 'DELETE', headers: auth });
      expect(bearerDelete.status).toBe(204);

      const queryDelete = await fetch(`${url}/mcp/cindy_helper?session=1`, { method: 'DELETE', headers: auth });
      expect(queryDelete.status).toBe(204);

      const mcpPost = await fetch(`${url}/mcp/cindy_helper`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(mcpPost.status).toBe(502);

      const mcpGet = await fetch(`${url}/mcp/cindy_helper`, { method: 'GET', headers: auth });
      expect(mcpGet.status).toBe(502);

      const execPost = await fetch(`${url}/exec/fs.read`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(execPost.status).toBe(502);

      const execDelete = await fetch(`${url}/exec/fs.read`, { method: 'DELETE', headers: auth });
      expect(execDelete.status).toBe(502);

      const nestedMcpDelete = await fetch(`${url}/mcp/cindy_helper/extra`, { method: 'DELETE', headers: auth });
      expect(nestedMcpDelete.status).toBe(502);

      const unauthorizedDelete = await fetch(`${url}/mcp/cindy_helper`, { method: 'DELETE' });
      expect(unauthorizedDelete.status).toBe(401);

      releaseClose.resolve();
      await closeCall;
    } finally {
      endEvents?.();
      releaseClose.resolve();
      await closeCall?.catch(() => undefined);
      await host.dispose();
    }
  });

  it('settles in-flight MCP DELETE as 204 when finishRun rejects pending requests, while in-flight POST still gets 502', async () => {
    const closeEntered = whenStarted();
    const releaseClose = whenStarted();
    let endEvents: (() => void) | undefined;
    let tunnelInfo: { url: string; token: string } | undefined;
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true,
      startHosted: async (input) => {
        tunnelInfo = { url: input.tunnel.url, token: input.tunnel.token };
        const live = liveHandle(input, async () => {
          closeEntered.resolve();
          await releaseClose.promise;
        });
        endEvents = live.endEvents;
        return live.handle;
      },
      isControllerAuthorized: () => true,
      captureOwner: () => 'owner',
      isOwnerCurrent: () => true,
      runsRoot,
    });
    let closeCall: Promise<unknown> | undefined;
    let inFlightDelete: Promise<Response> | undefined;
    let inFlightPost: Promise<Response> | undefined;
    try {
      await host.handle('controller-1', {
        op: 'open',
        runId: RUN_1,
        agentKind: 'codex',
        payload: { json: { ...openPayload('task-mcp-inflight'), mcpServers: ['cindy_helper'] } },
      });
      const startedCursor = await waitUntilStarted(host, RUN_1);
      const { url, token } = tunnelInfo!;

      inFlightDelete = fetch(`${url}/t/${encodeURIComponent(token)}/mcp/cindy_helper`, {
        method: 'DELETE',
        headers: { 'mcp-session-id': 'sess-inflight' },
      });
      void inFlightDelete.catch(() => undefined);
      inFlightPost = fetch(`${url}/mcp/cindy_helper`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: '{}',
      });
      void inFlightPost.catch(() => undefined);

      const pendingRequests = await readRequestsUntil(host, RUN_1, 2, startedCursor);
      expect(pendingRequests.map((item) => `${item.request.method} ${item.request.path}`).sort()).toEqual([
        'DELETE /mcp/cindy_helper',
        'POST /mcp/cindy_helper',
      ]);

      closeCall = host.handle('controller-1', { op: 'close', runId: RUN_1, mode: 'close', reason: 'navigation' });
      await closeEntered.promise;

      expect((await inFlightDelete).status).toBe(204);
      expect((await inFlightPost).status).toBe(502);

      releaseClose.resolve();
      await closeCall;
    } finally {
      endEvents?.();
      releaseClose.resolve();
      await closeCall?.catch(() => undefined);
      await host.dispose();
      await inFlightDelete?.catch(() => undefined);
      await inFlightPost?.catch(() => undefined);
    }
  });

  it('keeps active-run MCP DELETE tunnel errors as 502', async () => {
    let endEvents: (() => void) | undefined;
    let tunnelInfo: { url: string; token: string } | undefined;
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true,
      startHosted: async (input) => {
        tunnelInfo = { url: input.tunnel.url, token: input.tunnel.token };
        const live = liveHandle(input);
        endEvents = live.endEvents;
        return live.handle;
      },
      isControllerAuthorized: () => true,
      captureOwner: () => 'owner',
      isOwnerCurrent: () => true,
      runsRoot,
    });
    let activeDelete: Promise<Response> | undefined;
    try {
      await host.handle('controller-1', {
        op: 'open',
        runId: RUN_1,
        agentKind: 'codex',
        payload: { json: { ...openPayload('task-mcp-active-error'), mcpServers: ['cindy_helper'] } },
      });
      const startedCursor = await waitUntilStarted(host, RUN_1);
      const { url, token } = tunnelInfo!;

      activeDelete = fetch(`${url}/t/${encodeURIComponent(token)}/mcp/cindy_helper`, {
        method: 'DELETE',
        headers: { 'mcp-session-id': 'sess-active' },
      });
      void activeDelete.catch(() => undefined);
      const [pending] = await readRequestsUntil(host, RUN_1, 1, startedCursor);
      expect(pending.request).toMatchObject({ type: 'http', method: 'DELETE', path: '/mcp/cindy_helper' });

      await host.handle('controller-1', {
        op: 'reply',
        runId: RUN_1,
        requestId: pending.requestId,
        payload: { json: { type: 'error', error: { code: 'CONTROLLER_ERROR', message: 'bridge failed' } } },
      });

      const response = await activeDelete;
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: { code: 'CONTROLLER_ERROR', message: 'bridge failed' } });
    } finally {
      endEvents?.();
      await host.dispose();
      await activeDelete?.catch(() => undefined);
    }
  });

  it('settles closing MCP DELETE as 204 when the controller replies with error after close begins', async () => {
    const closeEntered = whenStarted();
    const releaseClose = whenStarted();
    let endEvents: (() => void) | undefined;
    let tunnelInfo: { url: string; token: string } | undefined;
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true,
      startHosted: async (input) => {
        tunnelInfo = { url: input.tunnel.url, token: input.tunnel.token };
        const live = liveHandle(input, async () => {
          closeEntered.resolve();
          await releaseClose.promise;
        });
        endEvents = live.endEvents;
        return live.handle;
      },
      isControllerAuthorized: () => true,
      captureOwner: () => 'owner',
      isOwnerCurrent: () => true,
      runsRoot,
    });
    let closeCall: Promise<unknown> | undefined;
    let inFlightDelete: Promise<Response> | undefined;
    try {
      await host.handle('controller-1', {
        op: 'open',
        runId: RUN_1,
        agentKind: 'codex',
        payload: { json: { ...openPayload('task-mcp-closing-error-reply'), mcpServers: ['cindy_helper'] } },
      });
      const startedCursor = await waitUntilStarted(host, RUN_1);
      const { url, token } = tunnelInfo!;

      inFlightDelete = fetch(`${url}/t/${encodeURIComponent(token)}/mcp/cindy_helper`, {
        method: 'DELETE',
        headers: { 'mcp-session-id': 'sess-closing-reply' },
      });
      void inFlightDelete.catch(() => undefined);
      const [pending] = await readRequestsUntil(host, RUN_1, 1, startedCursor);

      const replyCall = host.handle('controller-1', {
        op: 'reply',
        runId: RUN_1,
        requestId: pending.requestId,
        payload: { json: { type: 'error', error: { code: 'CONTROLLER_ERROR', message: 'bridge already closed' } } },
      });
      closeCall = host.handle('controller-1', { op: 'close', runId: RUN_1, mode: 'close', reason: 'navigation' });
      await Promise.all([replyCall, closeEntered.promise]);

      expect((await inFlightDelete).status).toBe(204);

      releaseClose.resolve();
      await closeCall;
    } finally {
      endEvents?.();
      releaseClose.resolve();
      await closeCall?.catch(() => undefined);
      await host.dispose();
      await inFlightDelete?.catch(() => undefined);
    }
  });

  it('cancels an aborted in-flight MCP DELETE cleanly without stalling tunnel activity', async () => {
    let endEvents: (() => void) | undefined;
    let tunnelInfo: HostedStartInput['tunnel'] | undefined;
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true,
      startHosted: async (input) => {
        tunnelInfo = input.tunnel;
        const live = liveHandle(input);
        endEvents = live.endEvents;
        return live.handle;
      },
      isControllerAuthorized: () => true,
      captureOwner: () => 'owner',
      isOwnerCurrent: () => true,
      runsRoot,
    });
    const abort = new AbortController();
    try {
      await host.handle('controller-1', {
        op: 'open',
        runId: RUN_1,
        agentKind: 'codex',
        payload: { json: { ...openPayload('task-mcp-aborted-delete'), mcpServers: ['cindy_helper'] } },
      });
      const startedCursor = await waitUntilStarted(host, RUN_1);
      const { url, token } = tunnelInfo!;

      const abortedDelete = fetch(`${url}/t/${encodeURIComponent(token)}/mcp/cindy_helper`, {
        method: 'DELETE',
        headers: { 'mcp-session-id': 'sess-aborted' },
        signal: abort.signal,
      });
      const [pending] = await readRequestsUntil(host, RUN_1, 1, startedCursor);
      expect(pending.request).toMatchObject({ type: 'http', method: 'DELETE', path: '/mcp/cindy_helper' });

      abort.abort();
      await expect(abortedDelete).rejects.toThrow();
      await vi.waitFor(() => expect(tunnelInfo!.linkActivity?.().httpInFlight).toBe(0));
    } finally {
      abort.abort();
      endEvents?.();
      await host.dispose();
    }
  });

  it('answers configured MCP GET stream and OAuth discovery probes locally without crossing device-link', async () => {
    let tunnel: HostedStartInput['tunnel'] | undefined;
    let endEvents: (() => void) | undefined;
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true,
      startHosted: async (start) => {
        tunnel = start.tunnel;
        const live = liveHandle(start);
        endEvents = live.endEvents;
        return live.handle;
      },
      isControllerAuthorized: () => true,
      captureOwner: () => 'owner',
      isOwnerCurrent: () => true,
      runsRoot,
    });
    try {
      await host.handle('controller-1', {
        op: 'open',
        runId: RUN_1,
        agentKind: 'codex',
        payload: {
          json: {
            ...openPayload('task-local-mcp-get-short-circuit'),
            mcpServers: ['cindy_helper'],
          },
        },
      });
      await waitUntilStarted(host, RUN_1);
      const auth = { authorization: `Bearer ${tunnel!.token}` };

      const [helperGet, execGet, oauthGet, rootOauthGet, suffixedOauthGet] = await Promise.all([
        fetch(`${tunnel!.url}/mcp/cindy_helper`, { headers: auth, signal: AbortSignal.timeout(500) }),
        fetch(`${tunnel!.url}/mcp/cindy_exec`, { headers: auth, signal: AbortSignal.timeout(500) }),
        fetch(`${tunnel!.url}/mcp/cindy_helper/.well-known/oauth-protected-resource`, { headers: auth, signal: AbortSignal.timeout(500) }),
        fetch(`${tunnel!.url}/.well-known/oauth-protected-resource`, { headers: auth, signal: AbortSignal.timeout(500) }),
        fetch(`${tunnel!.url}/.well-known/oauth-protected-resource/t/${encodeURIComponent(tunnel!.token)}/mcp/cindy_helper`, { headers: auth, signal: AbortSignal.timeout(500) }),
      ]);

      expect(helperGet.status).toBe(405);
      expect(helperGet.headers.get('allow')).toBe('POST, DELETE');
      expect(execGet.status).toBe(405);
      expect(execGet.headers.get('allow')).toBe('POST');
      expect(oauthGet.status).toBe(404);
      expect(rootOauthGet.status).toBe(404);
      expect(suffixedOauthGet.status).toBe(404);

      expect((await fetch(`${tunnel!.url}/mcp/cindy_helper`)).status).toBe(401);
      expect((await fetch(`${tunnel!.url}/.well-known/oauth-protected-resource`)).status).toBe(401);

      const polledBeforePost = await host.handle('controller-1', {
        op: 'poll',
        runs: [{ runId: RUN_1, cursor: 0 }],
        waitMs: 50,
      }) as { runs: Array<{ data?: string; cursor: number }> };
      const rowsBeforePost = Buffer.from(polledBeforePost.runs[0]?.data ?? '', 'base64')
        .toString('utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { t?: string; request?: { method?: string; path?: string } });
      expect(rowsBeforePost.filter((row) => row.t === 'request')).toEqual([]);

      const unknownGetPromise = fetch(`${tunnel!.url}/mcp/unlisted_server`, { headers: auth });
      const [unknownReq] = await readRequestsUntil(host, RUN_1, 1, polledBeforePost.runs[0]!.cursor);
      expect(unknownReq?.request.path).toBe('/mcp/unlisted_server');
      await host.handle('controller-1', {
        op: 'reply',
        runId: RUN_1,
        requestId: unknownReq!.requestId,
        payload: {
          json: {
            type: 'http',
            status: 404,
            headers: [['content-type', 'application/json']],
            body: Buffer.from(JSON.stringify({ error: { code: 'NOT_FOUND' } })).toString('base64'),
          },
        },
      });
      const unknownGet = await unknownGetPromise;
      expect(unknownGet.status).toBe(404);
    } finally {
      endEvents?.();
      await host.dispose();
    }
  });

  it('preserves controller 403 enforcement for hostToolsOnly built-in runs on cindy_exec and .well-known GET probes', async () => {
    let tunnel: HostedStartInput['tunnel'] | undefined;
    let endEvents: (() => void) | undefined;
    const host = createRemoteAgentHost({
      isAgentAvailable: () => true,
      startHosted: async (start) => {
        tunnel = start.tunnel;
        const live = liveHandle(start);
        endEvents = live.endEvents;
        return live.handle;
      },
      isControllerAuthorized: () => true,
      captureOwner: () => 'owner',
      isOwnerCurrent: () => true,
      runsRoot,
    });
    try {
      await host.handle('controller-1', {
        op: 'open',
        runId: RUN_1,
        agentKind: 'codex',
        payload: {
          json: {
            ...openPayload('task-host-tools-only-get'),
            mcpServers: ['app_tools'],
            options: {
              model: 'default',
              localApplication: {
                mcpName: 'app_tools',
                storageKey: 'a'.repeat(64),
                hostToolsOnly: true,
              },
            },
          },
        },
      });
      await waitUntilStarted(host, RUN_1);
      const auth = { authorization: `Bearer ${tunnel!.token}` };

      const appGet = await fetch(`${tunnel!.url}/mcp/app_tools`, { headers: auth, signal: AbortSignal.timeout(500) });
      expect(appGet.status).toBe(405);
      expect(appGet.headers.get('allow')).toBe('POST, DELETE');

      const execGetPromise = fetch(`${tunnel!.url}/mcp/cindy_exec`, { headers: auth });
      const wellKnownPromise = fetch(`${tunnel!.url}/.well-known/oauth-protected-resource`, { headers: auth });
      const forwarded = await readRequestsUntil(host, RUN_1, 2);
      expect(forwarded.map((item) => item.request.path).sort()).toEqual([
        '/.well-known/oauth-protected-resource',
        '/mcp/cindy_exec',
      ]);
      for (const item of forwarded) {
        await host.handle('controller-1', {
          op: 'reply',
          runId: RUN_1,
          requestId: item.requestId,
          payload: {
            json: {
              type: 'http',
              status: 403,
              headers: [['content-type', 'application/json']],
              body: Buffer.from(JSON.stringify({ error: { code: 'EACCES' } })).toString('base64'),
            },
          },
        });
      }
      expect((await execGetPromise).status).toBe(403);
      expect((await wellKnownPromise).status).toBe(403);
    } finally {
      endEvents?.();
      await host.dispose();
    }
  });
});
