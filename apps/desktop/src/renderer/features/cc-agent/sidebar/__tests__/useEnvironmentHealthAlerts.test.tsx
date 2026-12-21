// @vitest-environment jsdom
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PrRefsProvider, usePrActions } from '@/contexts/PrRefsContext';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { NEW_MAKER_DRAFT_KEY } from '@/features/cc-agent/newMakerDraftKeys';
import { clearDraft, getDraft } from '@/lib/composerDraftStore';
import type { Session } from '@/lib/ccAgent.types';
import { EnvironmentHealthStrip } from '../EnvironmentHealthStrip';
import { useEnvironmentHealthAlerts } from '../useEnvironmentHealthAlerts';

const mockNavigate = vi.hoisted(() => vi.fn());
const owner = vi.hoisted(() => ({ dataOwnerId: 'test', dataOwnerGeneration: 1 }));
const providers = vi.hoisted(() => vi.fn((): unknown[] => []));
vi.mock('react-router-dom', async (original) => ({
  ...await original<typeof import('react-router-dom')>(),
  useNavigate: () => mockNavigate,
}));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => owner }));
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: providers() }) }));

beforeEach(() => {
  owner.dataOwnerId = 'test';
  owner.dataOwnerGeneration = 1;
  setDataOwnerGeneration(owner.dataOwnerId, owner.dataOwnerGeneration);
  providers.mockReturnValue([]);
  mockNavigate.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearDraft(NEW_MAKER_DRAFT_KEY);
});

const key = (item: string) => 'ccAgent.sidebar.inbox.health.' + item;
const action = (name: string) => screen.getByRole('button', { name: key('actions.' + name) });
const failed = {
  runId: 'failed-run', scheduleId: 'schedule-1', scheduleName: 'Review',
  scheduleStatus: 'active', status: 'failed', failureKind: 'execution', firedAt: 50, finishedAt: 80,
};
const sessions = [
  { id: 'local' }, { id: 'remote', deviceLinkDeviceId: 'peer' }, { id: 'ssh', remoteHostId: 'host' },
] as Session[];

function Health() {
  const health = useEnvironmentHealthAlerts({ enabled: true, localSessions: sessions });
  return <>
    <EnvironmentHealthStrip alerts={health.alerts} onAction={health.onAction} onDismiss={health.onDismiss} />
    {health.githubSetupDialog}
  </>;
}

// v0.1.198 TaskInbox.test.tsx，保留主机刷新、关闭和恢复的原操作顺序。
it('retains the dismissed worktree group until a successful snapshot changes it or the owner changes', async () => {
  const paused = ['one', 'two'].map((id) => ({
    id, generation: '1', name: id, path: id, state: 'paused' as const, failures: 1, reason: 'storage' as const,
  }));
  let rows = paused;
  const list = vi.fn(async () => rows);
  const off = vi.fn();
  const subscribe = vi.fn(() => off);
  vi.stubGlobal('electronAPI', { worktreeRecycle: { list }, onWorktreeChanged: subscribe });
  try {
    const hook = renderHook(({ enabled }) => useEnvironmentHealthAlerts({ enabled, localSessions: [] }), {
      initialProps: { enabled: true },
    });
    const alerts = () => hook.result.current.alerts;
    const dismiss = () => act(() => hook.result.current.onDismiss(alerts()[0].fingerprint));
    const refresh = () => act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(alerts()).toHaveLength(1));
    dismiss();
    hook.rerender({ enabled: false });
    expect(off).toHaveBeenCalledOnce();
    await refresh();
    expect(list).toHaveBeenCalledTimes(1);
    let resolveList!: (value: typeof paused) => void;
    list.mockImplementationOnce(() => new Promise((resolve) => { resolveList = resolve; }));
    hook.rerender({ enabled: true });
    expect(alerts()).toHaveLength(0);
    await act(async () => resolveList([...paused].reverse()));
    expect(alerts()).toHaveLength(0);
    rows = [];
    await refresh();
    rows = paused;
    await refresh();
    expect(alerts()).toHaveLength(1);
    dismiss();
    rows = paused.map((row) => ({ ...row, generation: '2' }));
    await refresh();
    expect(alerts()).toHaveLength(1);
    dismiss();
    owner.dataOwnerGeneration++;
    await act(async () => hook.rerender({ enabled: true }));
    expect(alerts()).toHaveLength(1);
  } finally {
    owner.dataOwnerGeneration = 1;
    vi.unstubAllGlobals();
  }
});

it('dismisses the automation alert box after clicking View and skips restarts, overloads, and superseded auto-resume failures', async () => {
  mockNavigate.mockReset();
  const prevElectronApi = (window as unknown as { electronAPI?: unknown }).electronAPI;
  (window as unknown as { electronAPI?: unknown }).electronAPI = {
    maker: {
      schedule: {
        listSidebarIndexRuns: vi.fn().mockResolvedValue({
          runs: [
            {
              runId: 'run-restarted',
              scheduleId: 'sched-restart',
              scheduleName: 'PR #13855',
              scheduleStatus: 'active',
              status: 'interrupted',
              failureKind: 'execution',
              errorMsg: 'app restarted',
              firedAt: 200,
            },
            {
              runId: 'run-overload',
              scheduleId: 'sched-overload',
              scheduleName: 'PR #14128',
              scheduleStatus: 'active',
              status: 'failed',
              failureKind: 'execution',
              errorMsg: 'scheduled task auto-resume failed: Selected model is at capacity. Please try a different model.',
              firedAt: 210,
              finishedAt: 220,
            },
            {
              runId: 'run-superseded',
              scheduleId: 'sched-superseded',
              scheduleName: 'PR #14139',
              scheduleStatus: 'active',
              sessionId: 'sess-superseded',
              status: 'failed',
              failureKind: 'execution',
              errorMsg: 'scheduled task auto-resume failed: upstream 503',
              firedAt: 210,
              finishedAt: 220,
            },
            {
              runId: 'run-failed',
              scheduleId: 'sched-broken',
              scheduleName: 'Daily Check',
              scheduleStatus: 'active',
              status: 'failed',
              failureKind: 'execution',
              firedAt: 100,
            },
          ],
          inflightRunIds: [],
          inflightPolicies: [],
        }),
        onEvent: () => () => {},
      },
    },
  };
  try {
    const supersededSession = {
      id: 'sess-superseded',
      title: 'PR #14139',
      status: 'active',
      userSendAt: new Date(200).toISOString(),
      activeTurnStartedAt: 223,
      lastTurnEndedAt: 290,
    } as Session;
    const scheduleSessions = [supersededSession];
    const errorSessionIds = new Set<string>();
    function Harness() {
      const health = useEnvironmentHealthAlerts({
        enabled: true,
        localSessions: [],
        scheduleSessions,
        errorSessionIds,
      });
      return (
        <EnvironmentHealthStrip
          alerts={health.alerts}
          onAction={health.onAction}
          onDismiss={health.onDismiss}
        />
      );
    }

    render(<Harness />);
    const viewButton = await screen.findByRole('button', {
      name: 'ccAgent.sidebar.inbox.health.actions.inspectAutomation',
    });
    expect(screen.getByTestId('inbox-environment-health')).toBeTruthy();

    fireEvent.click(viewButton);
    expect(mockNavigate).toHaveBeenCalledWith('/cc-agent/scheduled?focus=sched-broken');
    await waitFor(() => {
      expect(screen.queryByTestId('inbox-environment-health')).toBeNull();
    });
  } finally {
    (window as unknown as { electronAPI?: unknown }).electronAPI = prevElectronApi;
  }
});

it('支持键盘展开，供应商重新连接和工作树处理跳转到各自入口，手动关闭后恢复再失败可见', async () => {
  const user = userEvent.setup();
  const broken = { id: 'one/2', name: 'Example', openAiAccount: { reconnectRequired: true } };
  providers.mockReturnValue([broken]);
  const paused = { id: 'one', name: 'Paused', state: 'paused', generation: '1', reason: 'storage' };
  vi.stubGlobal('electronAPI', { worktreeRecycle: { list: async () => [paused] } });
  const view = render(<Health />);
  const toggle = await screen.findByRole('button', { name: key('summaryTitle') });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  toggle.focus();
  await user.keyboard('{Enter}');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBeTruthy();
  await user.click(action('reconnect'));
  expect(mockNavigate).toHaveBeenCalledWith('/settings?tab=providers&connect=one%2F2');
  await user.click(action('openWorktreeCleanup'));
  expect(mockNavigate).toHaveBeenCalledWith('/settings?tab=storage');
  await user.click(screen.getAllByRole('button', { name: key('dismiss') })[0]);
  expect(screen.queryByText(key('providerAuthSingleTitle'))).toBeNull();
  view.rerender(<Health />);
  expect(screen.queryByText(key('providerAuthSingleTitle'))).toBeNull();
  providers.mockReturnValue([]);
  view.rerender(<Health />);
  providers.mockReturnValue([broken]);
  view.rerender(<Health />);
  expect(screen.getByText(key('providerAuthSingleTitle'))).toBeTruthy();
});

it('冷启动不填入草稿，显式操作后才预填并关闭当前自动化提醒', async () => {
  vi.stubGlobal('electronAPI', { maker: { schedule: { listSidebarIndexRuns: async () => ({ runs: [failed] }) } } });
  render(<Health />);
  const resolve = await screen.findByRole('button', { name: key('actions.resolveWithAi') });
  expect(getDraft(NEW_MAKER_DRAFT_KEY)).toBeUndefined();
  fireEvent.click(resolve);
  expect(mockNavigate).toHaveBeenCalledExactlyOnceWith('/cc-agent/new');
  expect(JSON.stringify(getDraft(NEW_MAKER_DRAFT_KEY)?.text)).toContain('scheduler.aiResolve.singlePrompt');
  expect(screen.queryByRole('region')).toBeNull();
});

it('切换账号后丢弃旧索引与过期事件，失败读取后可由新一轮事件恢复', async () => {
  const pending = Promise.withResolvers<unknown>();
  const list = vi.fn().mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ runs: [failed] }).mockResolvedValue({ runs: [] });
  const subscribe = vi.fn<(listener: (event: unknown, stamp?: unknown) => void) => () => void>(() => vi.fn());
  vi.stubGlobal('electronAPI', { maker: { schedule: { listSidebarIndexRuns: list, onEvent: subscribe } } });
  const view = render(<Health />);
  owner.dataOwnerId = 'second';
  owner.dataOwnerGeneration++;
  setDataOwnerGeneration('second', 2);
  view.rerender(<Health />);
  await act(async () => pending.resolve({ runs: [failed] }));
  expect(screen.queryByRole('region')).toBeNull();
  const receive = subscribe.mock.calls.at(-1)![0];
  await act(async () => receive({ type: 'failed' }, { dataOwnerId: 'test', ownerGeneration: 1 }));
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => receive({ type: 'failed' }));
  expect(screen.getByText(key('automationSingleTitle'))).toBeTruthy();
  await act(async () => receive({ type: 'completed' }));
  expect(screen.queryByRole('region')).toBeNull();
});

function ActivePrConsumer() {
  const { registerPrConsumer } = usePrActions();
  useEffect(() => registerPrConsumer('local'), [registerPrConsumer]);
  return <Health />;
}

it('只读 PR 缓存提示 GitHub 连接，允许关闭和访问插件，状态恢复后自动清除', async () => {
  const ref = { id: 'ref', sessionId: 'local', owner: 'owner', repo: 'repo', prNumber: 1 };
  let authenticated = false;
  let refs = [ref];
  let refsChanged!: (payload: { sessionId: string }) => void;
  const connected = new Set<() => void>();
  const githubConnection = vi.fn(async () => ({ status: 'auth' }));
  vi.stubGlobal('electronAPI', { gitContext: {
    listAllPrRefs: async () => [ref],
    listPrRefs: async () => refs,
    getPrStatuses: async () => [{ ...ref, ok: authenticated, reason: 'gh-not-logged-in', status: 'open' }],
    onPrRefsChanged: (listener: typeof refsChanged) => {
      refsChanged = listener;
      return () => {};
    },
    onGithubConnected: (listener: () => void) => {
      connected.add(listener);
      return () => { connected.delete(listener); };
    },
    githubConnection,
  } });
  render(<PrRefsProvider><ActivePrConsumer /></PrRefsProvider>);
  await screen.findByText(key('githubNotLoggedInTitle'));
  expect(githubConnection).not.toHaveBeenCalled();
  fireEvent.click(action('connectGithub'));
  expect(await screen.findByRole('dialog', { name: 'GitHub' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'ccAgent.gitContext.pr.setup.connection.close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(action('connectGithub'));
  fireEvent.click(action('openGithubPlugin'));
  expect(mockNavigate).toHaveBeenCalledWith('/plugins?ghost=cindy-github');
  expect(screen.queryByRole('dialog')).toBeNull();
  refs = [];
  await act(async () => refsChanged({ sessionId: 'local' }));
  expect(screen.queryByRole('region')).toBeNull();
  refs = [ref];
  await act(async () => refsChanged({ sessionId: 'local' }));
  expect(screen.getByText(key('githubNotLoggedInTitle'))).toBeTruthy();
  authenticated = true;
  await act(async () => { for (const listener of connected) listener(); });
  expect(screen.queryByRole('region')).toBeNull();
});

it('切换账号到界面更新之间，旧告警不能向新草稿写入内容', async () => {
  vi.stubGlobal('electronAPI', { maker: { schedule: { listSidebarIndexRuns: async () => ({ runs: [failed] }) } } });
  render(<Health />);
  const resolve = await screen.findByRole('button', { name: key('actions.resolveWithAi') });
  setDataOwnerGeneration('next', 2);
  fireEvent.click(resolve);
  expect(getDraft(NEW_MAKER_DRAFT_KEY)).toBeUndefined();
  expect(mockNavigate).not.toHaveBeenCalled();
});

it('合并在途的刷新，忽略错误账号和过时结果，读取失败时保留最近的成功快照', async () => {
  const pending = Promise.withResolvers<unknown>();
  const list = vi.fn().mockResolvedValueOnce({ runs: [failed] })
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error('storage unavailable'))
    .mockResolvedValue({ runs: [] });
  const subscribe = vi.fn<(listener: (event: unknown) => void) => () => void>(() => vi.fn());
  vi.stubGlobal('electronAPI', { maker: { schedule: { listSidebarIndexRuns: list, onEvent: subscribe } } });
  render(<Health />);
  await screen.findByText(key('automationSingleTitle'));
  const receive = subscribe.mock.calls[0][0];
  act(() => {
    receive({ type: 'read' });
    receive({ type: 'changed' });
    receive({ type: 'completed' });
  });
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => pending.resolve({ runs: [] }));
  expect(list).toHaveBeenCalledTimes(3);
  expect(screen.getByText(key('automationSingleTitle'))).toBeTruthy();
  await act(async () => receive({ type: 'skipped', preRunCheckSucceeded: true }));
  expect(screen.queryByRole('region')).toBeNull();
});
