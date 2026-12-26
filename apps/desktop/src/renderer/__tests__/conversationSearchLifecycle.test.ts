// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useConversationSearch } from '@/features/cc-agent/sidebar/ConversationSearchBox';
import { searchConversations } from '@/lib/conversationSearchService';
import type { ConversationSearchResponse } from '../../shared/conversationSearch';
import type { ProjectNode } from '@/features/cc-agent/lib/projectGrouping';
import type { Session } from '@/lib/ccAgent.types';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { sessionsStore } from '@/lib/sessionsStore';
import { remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import {
  consumeConversationSearchRequest,
  requestConversationSearch,
  useConversationSearchRequest,
} from '@/state/conversationSearchRequest';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/conversationSearchService', () => ({ searchConversations: vi.fn() }));

function deferred() {
  let resolve!: (value: ConversationSearchResponse) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ConversationSearchResponse>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function page(id?: string, remote = false): ConversationSearchResponse {
  return {
    query: 'needle',
    vectorUsed: false,
    vectorSkipReason: null,
    poolCapped: false,
    results: id
      ? [
          {
            session: {
              id,
              title: id,
              agentKind: 'cc',
              status: 'active',
              workingDir: '/repo',
              workspaceKind: 'project',
              userSendAt: null,
              createdAt: '2026-09-01',
              updatedAt: '2026-09-01',
              ...(remote ? { deviceLinkDeviceId: 'remote' } : {}),
              _count: { messages: 1 },
            },
            matchKind: 'title',
            titleMatchIndices: [],
            titleScore: 1,
            contentHit: null,
            contentHits: [],
            rankScore: 1,
          },
        ]
      : [],
  };
}
const devices = [{ deviceId: 'remote', deviceName: 'Mac', connected: true }];
function mount(machineSelection: 'all' | string[] = 'all') {
  return renderHook(
    ({ projects, searchDevices }) =>
      useConversationSearch({
        enabled: true,
        navigate: vi.fn(),
        allKnownProjects: projects,
        searchDevices,
        machineSelection,
      }),
    { initialProps: { projects: [] as ProjectNode[], searchDevices: devices } },
  );
}
async function start(view: ReturnType<typeof mount>) {
  act(() => view.result.current.setQuery('needle'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(900);
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(searchConversations).mockReset();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { platform: 'darwin' },
  });
});
afterEach(() => {
  cleanup();
  consumeConversationSearchRequest();
  remoteProjectsStore.removeDevice('remote');
  vi.useRealTimers();
  Reflect.deleteProperty(window, 'electronAPI');
});

// Dedicated dialogue menu: the real request store and search hook must send
// explicit group IDs to the correct local/remote origins. Existing lifecycle
// tests only cover global/project searches. Minimal input: one local and one
// remote group member without a project identity. Unit, fake timers.
// Standalone Vitest: 2.79s (1.86s collection).
describe('dialogue group search scope', () => {
  it('keeps mixed group searches scoped through filter reset, then unlocks back to global search', async () => {
    remoteProjectsStore.setDeviceSessions('remote', 'Mac', [{ id: 'remote-dialogue' } as Session]);
    vi.mocked(searchConversations).mockResolvedValue(page());
    const view = renderHook(() => useConversationSearch({
      enabled: true, navigate: vi.fn(), allKnownProjects: [], searchDevices: devices,
      projectFilterRequest: useConversationSearchRequest(),
    }));
    act(() => requestConversationSearch({
      kind: 'session-group', groupName: 'Chat',
      sessionIds: ['remote-dialogue', 'local-dialogue', 'local-dialogue'],
    }));
    expect(view.result.current.lockedProjectKey).toBeNull();
    expect(view.result.current.lockedSessionGroupName).toBe('Chat');
    act(() => view.result.current.resetFilters());
    act(() => view.result.current.setQuery('needle'));
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    const [request, options] = vi.mocked(searchConversations).mock.calls[0];
    expect(request.filters?.sessionIds).toEqual(['local-dialogue', 'remote-dialogue']);
    expect(options?.origins).toMatchObject([
      { kind: 'local', sessionIds: ['local-dialogue'] },
      { kind: 'remote', deviceId: 'remote', deviceName: 'Mac', connected: true, sessionIds: ['remote-dialogue'] },
    ]);
    act(() => view.result.current.clearLock());
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(vi.mocked(searchConversations).mock.lastCall?.[0].filters?.sessionIds).toBeNull();
    expect(view.result.current.lockedSessionGroupName).toBeNull();
  });

  it('does not expand an empty group into a global search and releases its lock when the machine changes', async () => {
    vi.mocked(searchConversations).mockResolvedValue(page());
    const view = renderHook(({ machineSelection }) => useConversationSearch({
      enabled: true, navigate: vi.fn(), allKnownProjects: [], searchDevices: devices,
      machineSelection, projectFilterRequest: useConversationSearchRequest(),
    }), { initialProps: { machineSelection: 'all' as 'all' | string[] } });
    act(() => requestConversationSearch({ kind: 'session-group', groupName: 'Chat', sessionIds: [] }));
    act(() => view.result.current.setQuery('needle'));
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(vi.mocked(searchConversations).mock.lastCall?.[0].filters?.sessionIds).toEqual([]);
    expect(vi.mocked(searchConversations).mock.lastCall?.[1]?.origins).toEqual([]);
    view.rerender({ machineSelection: ['remote'] });
    expect(view.result.current.lockedSessionGroupName).toBeNull();
    expect(view.result.current.query).toBe('');
  });
});

describe('conversation search request lifecycle', () => {
  it.each(['keyword', 'hybrid'])(
    'merges both pages when %s finishes first after both start',
    async (first) => {
      const keyword = deferred();
      const hybrid = deferred();
      vi.mocked(searchConversations).mockImplementation((request) =>
        request.semanticMode === 'keyword' ? keyword.promise : hybrid.promise,
      );
      const view = mount();
      await start(view);
      const keywordPage = page('keyword');
      keywordPage.results.push(...page('remote-hit', true).results);
      await act(async () =>
        (first === 'keyword' ? keyword : hybrid).resolve(
          first === 'keyword' ? keywordPage : page('semantic'),
        ),
      );
      expect(view.result.current.results.map((item) => item.session.id)).toContain(
        first === 'keyword' ? 'keyword' : 'semantic',
      );
      await act(async () =>
        (first === 'keyword' ? hybrid : keyword).resolve(
          first === 'keyword' ? page('semantic') : keywordPage,
        ),
      );
      expect(view.result.current.results.map((item) => item.session.id).sort()).toEqual([
        'remote-hit',
        'semantic',
      ]);
    },
  );
  it('does not publish an empty local hybrid page while remote keyword results are pending', async () => {
    const keyword = deferred();
    vi.mocked(searchConversations).mockImplementation((request) =>
      request.semanticMode === 'keyword' ? keyword.promise : Promise.resolve(page()),
    );
    const view = mount();
    await start(view);
    expect(view.result.current.status).toBe('searching');
    await act(async () => keyword.resolve(page('remote-hit', true)));
    expect(view.result.current.results[0]?.session.id).toBe('remote-hit');
  });
  it('does not run a synthetic hybrid request for a remote-only search', async () => {
    const keyword = deferred();
    vi.mocked(searchConversations).mockReturnValue(keyword.promise);
    const view = mount(['remote']);
    await start(view);
    expect(searchConversations).toHaveBeenCalledTimes(1);
    expect(view.result.current.status).toBe('searching');
    await act(async () => keyword.resolve(page('remote-hit', true)));
    expect(view.result.current.status).toBe('done');
  });
  it.each(['hit', 'empty', 'failure'])(
    'waits for the semantic %s after an early empty keyword page',
    async (outcome) => {
      const hybrid = deferred();
      vi.mocked(searchConversations).mockImplementation((request) =>
        request.semanticMode === 'keyword' ? Promise.resolve(page()) : hybrid.promise,
      );
      const view = mount();
      act(() => view.result.current.setQuery('needle'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(view.result.current.status).toBe('searching');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(650);
      });
      expect(view.result.current.status).toBe('searching');
      await act(async () => {
        if (outcome === 'failure') hybrid.reject(new Error('offline'));
        else hybrid.resolve(page(outcome === 'hit' ? 'semantic' : undefined));
      });
      expect(view.result.current.status).toBe('done');
      expect(view.result.current.results.map((item) => item.session.id)).toEqual(
        outcome === 'hit' ? ['semantic'] : [],
      );
    },
  );
  it('publishes a remote-only empty page without waiting for an inapplicable semantic stage', async () => {
    vi.mocked(searchConversations).mockResolvedValue(page());
    const view = mount(['remote']);
    await start(view);
    expect(view.result.current.status).toBe('done');
    expect(view.result.current.results).toEqual([]);
    expect(searchConversations).toHaveBeenCalledTimes(1);
  });
  it.each(['keyword', 'hybrid'])('retains the successful page when %s fails', async (failed) => {
    vi.mocked(searchConversations).mockImplementation((request) =>
      request.semanticMode === failed
        ? Promise.reject(new Error('offline'))
        : Promise.resolve(page('hit')),
    );
    const view = mount();
    await start(view);
    expect(view.result.current.status).toBe('done');
    expect(view.result.current.results[0]?.session.id).toBe('hit');
  });
  it('reports failure when both pages fail', async () => {
    vi.mocked(searchConversations).mockRejectedValue(new Error('offline'));
    const view = mount();
    await start(view);
    expect(view.result.current.status).toBe('error');
  });
  it('keeps results and request count stable across equivalent device snapshots', async () => {
    vi.mocked(searchConversations).mockResolvedValue(page('hit'));
    const view = mount();
    await start(view);
    view.rerender({ projects: [], searchDevices: devices.map((device) => ({ ...device })) });
    expect(view.result.current.status).toBe('done');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(searchConversations).toHaveBeenCalledTimes(2);
  });
  it('ignores both late pages after the query is cleared', async () => {
    const keyword = deferred();
    const hybrid = deferred();
    vi.mocked(searchConversations).mockImplementation((request) =>
      request.semanticMode === 'keyword' ? keyword.promise : hybrid.promise,
    );
    const view = mount();
    await start(view);
    act(() => view.result.current.setQuery(''));
    await act(async () => {
      keyword.resolve(page('old'));
      hybrid.resolve(page('old'));
    });
    expect(view.result.current.status).toBe('idle');
    expect(view.result.current.results).toEqual([]);
  });
  it('keeps remote project search stable when recent activity reorders selected projects', async () => {
    vi.mocked(searchConversations).mockResolvedValue(page('hit', true));
    const projects = ['a', 'b'].map(
      (name) =>
        ({
          projectKey: `device:remote:/${name}`,
          workingDir: `/${name}`,
          deviceLinkDeviceId: 'remote',
          sessions: [],
          scope: 'local',
        }) as unknown as ProjectNode,
    );
    const view = mount();
    view.rerender({ projects, searchDevices: devices });
    act(() =>
      view.result.current.setProjectSelection(projects.map((project) => project.projectKey)),
    );
    await start(view);
    view.rerender({ projects: [...projects].reverse(), searchDevices: devices });
    expect(view.result.current.status).toBe('done');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(searchConversations).toHaveBeenCalledTimes(1);
  });
  it('keeps project search stable when task activity reorders the same sessions', async () => {
    vi.mocked(searchConversations).mockResolvedValue(page('hit'));
    const project = {
      projectKey: 'local:/repo',
      workingDir: '/repo',
      scope: 'local',
      sessions: [{ id: 'a' }, { id: 'b' }],
    } as ProjectNode;
    const view = mount();
    view.rerender({ projects: [project], searchDevices: devices });
    act(() => view.result.current.setProjectSelection(['local:/repo']));
    await start(view);
    view.rerender({
      projects: [{ ...project, sessions: [...project.sessions].reverse() }],
      searchDevices: devices,
    });
    expect(view.result.current.status).toBe('done');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(searchConversations).toHaveBeenCalledTimes(2);
    view.rerender({
      projects: [{ ...project, sessions: [project.sessions[0]] }],
      searchDevices: devices,
    });
    expect(view.result.current.status).toBe('searching');
  });
});

// 走实际搜索请求和写后补丁。项目锁尚未收到索引、任务重号和过期响应会使检索范围发生偏移。
describe('项目菜单操作后的检索范围', () => {
  const repo = {
    projectKey: 'local:/repo', workingDir: '/repo', scope: 'local', sessions: [{ id: 'same' }],
  } as ProjectNode;
  function mountLocked(projects: ProjectNode[]) {
    const view = renderHook(() => useConversationSearch({
      enabled: true, navigate: vi.fn(), allKnownProjects: projects, searchDevices: devices,
      projectFilterRequest: useConversationSearchRequest(),
    }));
    act(() => requestConversationSearch({
      projectKey: repo.projectKey, projectName: 'repo', sessionIds: ['same'],
    }));
    act(() => view.result.current.setQuery('needle'));
    return view;
  }
  async function tick() {
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
  }

  it('本机项目不因远端同 ID 丢失查询，混合选择保留两台设备', async () => {
    remoteProjectsStore.setDeviceSessions('remote', 'Mac', [{ id: 'same' } as Session]);
    vi.mocked(searchConversations).mockResolvedValue(page());
    const remote = { ...repo, projectKey: 'device:remote:/repo', deviceLinkDeviceId: 'remote' };
    const view = mountLocked([repo, remote]);
    await tick();
    expect(vi.mocked(searchConversations).mock.lastCall?.[1]?.origins)
      .toMatchObject([{ kind: 'local', sessionIds: ['same'] }]);
    act(() => view.result.current.setProjectSelection([repo.projectKey, remote.projectKey]));
    await tick();
    expect(vi.mocked(searchConversations).mock.lastCall?.[1]?.origins).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'local', sessionIds: ['same'] }),
      expect.objectContaining({ kind: 'remote', deviceId: 'remote', workingDirs: ['/repo'] }),
    ]));
  });

  it('空项目索引不复用右键时的旧任务清单', async () => {
    vi.mocked(searchConversations).mockResolvedValue(page());
    mountLocked([{ ...repo, sessions: [] }]);
    await tick();
    expect(vi.mocked(searchConversations).mock.lastCall?.[1]?.origins).toEqual([]);
  });

  it.each([true, false])('改归属后丢弃迟到的语义响应，索引已到达 %s', async (loaded) => {
    const old = deferred();
    vi.mocked(searchConversations).mockResolvedValue(page())
      .mockResolvedValueOnce(page('same')).mockReturnValueOnce(old.promise);
    const view = mountLocked(loaded ? [repo] : []);
    await tick();
    expect(view.result.current.results[0]?.session.id).toBe('same');
    act(() => sessionsStore.patchLocal('same', { workspaceKind: 'dialogue', workingDir: '/repo' }));
    await tick();
    await act(async () => { old.resolve(page('same')); });
    expect(view.result.current.results).toEqual([]);
    expect(vi.mocked(searchConversations).mock.lastCall?.[1]?.origins).toEqual([]);
    act(() => sessionsStore.patchLocal('added', { workspaceKind: 'project', workingDir: '/repo' }));
    await tick();
    expect(vi.mocked(searchConversations).mock.lastCall?.[1]?.origins)
      .toMatchObject([{ kind: 'local', sessionIds: ['added'] }]);
  });

  it('远端项目变更只刷新同设备的筛选，标题变更不触发查询', async () => {
    vi.mocked(searchConversations).mockResolvedValueOnce(page('same', true)).mockResolvedValue(page());
    const remote = { ...repo, projectKey: 'device:remote:/repo', deviceLinkDeviceId: 'remote' };
    const view = mount();
    view.rerender({ projects: [remote], searchDevices: devices });
    act(() => view.result.current.setProjectSelection([remote.projectKey]));
    await start(view);
    act(() => {
      remoteProjectsStore.applyPatch('other', 'same', { workingDir: '/new' });
      remoteProjectsStore.applyPatch('remote', 'same', { title: 'renamed' });
    });
    await tick();
    expect(searchConversations).toHaveBeenCalledTimes(1);
    act(() => remoteProjectsStore.applyPatch('remote', 'same', { workingDir: '/new' }));
    await tick();
    expect(searchConversations).toHaveBeenCalledTimes(2);
    expect(view.result.current.results).toEqual([]);
  });

  it('设备变更只返回权威行而未收到推送时也刷新原项目', async () => {
    vi.mocked(searchConversations).mockResolvedValueOnce(page('same', true)).mockResolvedValue(page());
    const remote = { ...repo, projectKey: 'device:remote:/repo', deviceLinkDeviceId: 'remote' };
    const view = mount();
    view.rerender({ projects: [remote], searchDevices: devices });
    act(() => view.result.current.setProjectSelection([remote.projectKey]));
    await start(view);
    act(() => remoteProjectsStore.notifyProjectMove('remote', {
      id: 'same', workspaceKind: 'project', workingDir: '/elsewhere', status: 'active',
    } as Session));
    await tick();
    expect(view.result.current.results).toEqual([]);
  });

  it('账户代际切换时清空项目和查询并丢弃上个账户的回包', async () => {
    const owner = getDataOwnerGeneration();
    const old = deferred();
    vi.mocked(searchConversations).mockReturnValue(old.promise);
    const view = mountLocked([repo]);
    await tick();
    act(() => setDataOwnerGeneration('next'));
    await act(async () => { old.resolve(page('same')); });
    expect(view.result.current.lockedProjectKey).toBeNull();
    expect(view.result.current.projectSelection).toBe('all');
    expect(view.result.current.query).toBe('');
    expect(view.result.current.results).toEqual([]);
    act(() => setDataOwnerGeneration(owner.dataOwnerId, owner.generation));
  });
});
