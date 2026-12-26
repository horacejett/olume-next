import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent, AgentSessionHandle, BaseAgent, StartSessionOptions } from '@cindy/maker-core';
import type { ProviderView } from '@cindy/model-providers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { modelGroupsStore } from '../../model-groups/store.js';
import { setModelVisibilityMirror } from '../../maker-host/model-visibility-mirror.js';
import { confirmLocalGroupSession, runLocalGroupBeforeSend } from '../../model-groups/localSession.js';
import { availableLocalModelGroups, previewLocalBotModelGroup, readBotDispatchSelection } from '../../maker-host/bot-model-chain-settings-store.js';
import { withLocalSubscriptionAccounts } from '../localAgent.js';
import { localLoad, resetLocalLoad } from '../localLoad.js';
import { readSubscriptionPool } from '../runtime.js';
import { updatePool } from '../store.js';

const mock = vi.hoisted(() => ({
  root: '', owner: 0, views: [] as ProviderView[],
  codex: vi.fn<(id: string) => Promise<unknown>>(),
  claude: vi.fn<() => Promise<unknown>>(),
}));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ dataOwnerId: 'fixture', generation: mock.owner }),
  activeOwnerScopeKey: () => String(mock.owner),
  ownerScopedUserDataPath: (...parts: string[]) => path.join(mock.root, ...parts),
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../usageBroadcaster.js', () => ({
  readCodexAccountUsageSnapshot: mock.codex, readClaudeSubscriptionUsageSnapshot: mock.claude,
}));
vi.mock('../../maker-host/createDesktopProviderService.js', () => ({
  getDesktopProviderService: () => ({ listProviders: async () => mock.views }),
}));
vi.mock('../../maker-host/index.js', () => ({ getMakerIfReady: () => ({ listAvailableAgents: () => ['claude-code', 'codex', 'pi'] }) }));

const first = { agentKind: 'codex', providerId: 'openai', model: 'gpt-5' } as const;
const second = { ...first, providerId: 'custom-independent' };
const other = { ...first, model: 'gpt-6' };
const claude = { agentKind: 'cc', providerId: 'anthropic', model: 'claude-opus-4-6' } as const;
const options = { workingDir: '/fixture', model: first.model, providerId: first.providerId };
const saved = { modelChainOverride: [{ harness: 'codex', modelGroup: 'work', ...options, effort: '', fastMode: false }] };
const lookup = (id: string) => mock.views.find(view => view.id === id);
const makeSource = (id: string, kind = 'codex', models = ['gpt-5', 'gpt-6']) => ({
  id, name: id, connected: true, source: id === second.providerId ? 'user' : 'builtin',
  agents: [kind], routing: { [kind]: {} }, auth: { method: 'oauth', ...(id === second.providerId ? { native: 'codex' } : {}) },
  models: { [kind]: models.map(model => ({ id: model, name: model, defaultEnabled: true, efforts: [] })) },
}) as unknown as ProviderView;
const bucket = (usedPercent: number, updatedAt = Date.now()) => ({
  updatedAt, primary: { usedPercent, windowMinutes: 300, resetsAt: (updatedAt + 3600000) / 1000 },
});
const save = async (candidates: Array<typeof first | typeof second | typeof other | typeof claude>, reservePercent = 0) =>
  modelGroupsStore().writePatchAtomic({ routes: [{ id: 'work', name: 'Work', strategy: 'order', candidates, reservePercent }] });
const dispatch = async () => (await readBotDispatchSelection(saved)).chain.map(route => route.providerId);
function synthetic(events: unknown[] = []) {
  const handle = {
    send: vi.fn(async () => {}), setModel: vi.fn(async () => {}),
    events: async function* () { for (const event of events) yield event as AgentEvent; },
    close: vi.fn(async () => {}), detach: vi.fn(async () => {}),
  };
  const startSession = vi.fn<(opts: StartSessionOptions) => Promise<AgentSessionHandle>>(async () => handle as unknown as AgentSessionHandle);
  const agent = withLocalSubscriptionAccounts({ startSession, kind: 'codex' } as unknown as BaseAgent, lookup);
  return { agent, handle, startSession };
}

beforeEach(async () => {
  mock.root = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-test-local-scheduling-'));
  mock.owner++;
  setModelVisibilityMirror({}, { fallback: true });
  mock.views = [makeSource('openai'), makeSource(second.providerId), makeSource('anthropic', 'claude-code', [claude.model])];
  mock.codex.mockReset().mockResolvedValue(null);
  mock.claude.mockReset().mockResolvedValue(null);
});
afterEach(async () => {
  vi.useRealTimers();
  await fs.rm(mock.root, { recursive: true, force: true });
});

describe('本机独立订阅的实际模型组入口', () => {
  it('预览与 BOT 派发按账号读取额度，同一账号只读一次；备用链不重新加入达到预留线的账号', async () => {
    await save([first, second, other], 10);
    mock.codex.mockImplementation(async id => bucket(id === first.providerId ? 90 : 40));
    expect(await previewLocalBotModelGroup('work')).toMatchObject({ outcome: 'routed', route: second });
    expect(mock.codex.mock.calls).toEqual([['openai'], [second.providerId]]);
    expect(await dispatch()).toEqual([second.providerId]);
    mock.codex.mockResolvedValue(bucket(95));
    expect(await dispatch()).toEqual([]);
    mock.codex.mockResolvedValue(bucket(95, Date.now() - 3600000));
    expect((await dispatch())[0]).toBe('openai');
  });

  it('已暂停的订阅不会被原始路由或重试链重新选中', async () => {
    await save([first, second]);
    await updatePool('openai', pool => ({
      ...pool, accounts: pool.accounts.map(account => ({ ...account, paused: true })),
    }));
    expect(await previewLocalBotModelGroup('work')).toMatchObject({ outcome: 'routed', route: second });
    expect(await dispatch()).toEqual([second.providerId]);
    await save([first]);
    expect(await previewLocalBotModelGroup('work')).toMatchObject({ outcome: 'unavailable' });
    expect(await dispatch()).toEqual([]);
  });

  it('切入分时组后的备用链也遵守原组的预留额度', async () => {
    const hour = new Date().getHours();
    await modelGroupsStore().writePatchAtomic({ routes: [
      { id: 'work', name: 'Work', strategy: 'order', candidates: [first], reservePercent: 10,
        exceptions: [{ when: { type: 'hours', from: hour, to: (hour + 2) % 24 }, use: { type: 'route', routeId: 'day' } }] },
      { id: 'day', name: 'Day', strategy: 'order', candidates: [second] },
    ] });
    mock.codex.mockImplementation(async id => bucket(id === first.providerId ? 92 : 0));
    expect(await dispatch()).toEqual([second.providerId]);
    mock.codex.mockResolvedValue(bucket(5));
    expect(await dispatch()).toEqual([second.providerId, first.providerId]);
  });

  it('同一任务发送前重新读取现有订阅快照，不切换任何系统默认登录', async () => {
    await save([first, second], 10);
    const current = {
      ...first, status: 'active', source: 'desktop', effort: 'medium', fastMode: false,
      contextWindow: 0, contextTokens: 0, sdkSessionId: null, lastTurnEndedAt: null, scheduledModelBaseline: null,
      remoteHostId: null, agentDeviceId: null, orcaRole: null, orcaRemoteLead: null,
    } as const;
    const sessionId = 'local-task';
    confirmLocalGroupSession(sessionId, { route: first, selection: { type: 'route', id: 'work' }, confirmBinding: true }, current);
    let row: typeof current | (Omit<typeof current, 'providerId'> & { providerId: string }) = current;
    const apply = vi.fn(async () => {
      row = { ...current, ...second };
      return 'applied' as const;
    });
    const ports: Parameters<typeof runLocalGroupBeforeSend>[1] = {
      read: async () => row, apply, ready: () => true,
      available: (owner, facts) => availableLocalModelGroups(owner, undefined, facts),
    };
    mock.codex.mockImplementation(async id => bucket(id === first.providerId ? 91 : 0));
    await runLocalGroupBeforeSend(sessionId, ports);
    expect(apply).toHaveBeenCalledWith(expect.objectContaining(second), 'codex');
    mock.codex.mockResolvedValue(bucket(100));
    await expect(runLocalGroupBeforeSend(sessionId, ports)).rejects.toThrow('预留额度');
  });

  it('Claude 周额度只作用于它自己的来源，等待期间换号拒绝旧结果', async () => {
    await save([claude, first], 10);
    mock.claude.mockResolvedValue({ updatedAt: Date.now(), sevenDay: { utilization: 95, resetsAt: Date.now() / 1000 + 3600 } });
    expect(await dispatch()).toEqual(['openai']);
    mock.claude.mockImplementation(async () => { mock.owner++; });
    await expect(dispatch()).rejects.toThrow('changed');
  });

  it('登录替换时旧快照失效，不拿其他账号的用量代替', async () => {
    await save([first, second], 10);
    mock.codex.mockImplementation(async id => { resetLocalLoad(id); return bucket(90); });
    await expect(dispatch()).rejects.toThrow('changed');
  });

  it('429 只冷却该账号的当前模型，失败后收回运行名额，过期恢复', async () => {
    await save([first, second]);
    vi.useFakeTimers({ toFake: ['Date'] });
    const events = [{ type: 'error', data: { errorStatus: 429, message: 'rate limited' } }];
    const { agent, startSession } = synthetic(events);
    const handle = await agent.startSession(options);
    expect(startSession).toHaveBeenCalledWith(options);
    await handle.send({ type: 'user', content: 'fixture' });
    expect((await readSubscriptionPool('openai')).accounts[0]?.running).toBe(1);
    for await (const event of handle.events()) expect(event).toBe(events[0]);
    expect((await readSubscriptionPool('openai')).accounts[0]?.running).toBe(0);
    expect(await dispatch()).toEqual([second.providerId]);
    await save([other, second]);
    expect((await dispatch())[0]).toBe('openai');
    await save([first, second]);
    vi.setSystemTime(Date.now() + 31 * 60000);
    expect((await dispatch())[0]).toBe('openai');
  });

  it('同一连接两次并行发送各占一个名额，后台事件与非终态错误不提前释放', async () => {
    const { agent } = synthetic([
      { type: 'error', data: { errorStatus: 429, willRetry: true } },
      { type: 'done', turnScope: 'background' }, { type: 'done' },
    ]);
    const a = await agent.startSession(options);
    const b = await agent.startSession(options);
    await a.send({ type: 'user', content: 'fixture' });
    await b.send({ type: 'user', content: 'fixture' });
    const stream = a.events()[Symbol.asyncIterator]();
    await stream.next();
    await stream.next();
    expect(localLoad('openai').running.size).toBe(2);
    await stream.next();
    expect(localLoad('openai').running.size).toBe(1);
    await b.detach?.();
    await b.close();
    expect(localLoad('openai').running.size).toBe(0);
    expect(localLoad('openai').cooling).toEqual({});
  });

  it('启动和发送错误都交回名额，换号后旧实例不影响新登录', async () => {
    const { agent, handle, startSession } = synthetic();
    startSession.mockRejectedValueOnce(new Error('context window exceeded'));
    await expect(agent.startSession(options)).rejects.toThrow('context');
    expect(localLoad('openai').running.size).toBe(0);
    expect(localLoad('openai').cooling).toEqual({});
    const wrapped = await agent.startSession(options);
    handle.send.mockRejectedValue({ errorStatus: 529 });
    await expect(wrapped.send({ type: 'user', content: 'fixture' })).rejects.toMatchObject({ errorStatus: 529 });
    expect(localLoad('openai').running.size).toBe(0);
    expect(localLoad('openai').cooling['']).toBeGreaterThan(Date.now());
    resetLocalLoad('openai');
    await expect(wrapped.send({ type: 'user', content: 'fixture' })).rejects.toMatchObject({ errorStatus: 529 });
    expect(localLoad('openai').cooling).toEqual({});
  });

  it('未指定来源、组织、远端、官方、API Key 和共享运行均原样交给现有引擎', async () => {
    mock.views.push(
      { ...makeSource('xd'), auth: { method: 'apiKey' } },
      { ...makeSource('custom'), auth: { method: 'apiKey' } },
      { ...makeSource('org'), source: 'organization' },
    );
    const { agent, handle } = synthetic();
    for (const opts of [{ providerId: undefined }, { remoteHostId: 'ssh' }, { deviceHosted: {} as never },
      { providerId: 'xd' }, { providerId: 'custom' }, { providerId: 'org' }]) {
      expect(await agent.startSession({ ...options, ...opts })).toBe(handle);
    }
  });
});
