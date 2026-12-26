// @vitest-environment jsdom
// 移植 Cindy v0.1.206 同名测试。搜索不固定设备来源，未核实或离线时只允许复制和重试。
// 本专项不覆盖拖动、组合键新窗和标为未读。
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';

import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { Tooltip } from '@/components/ui/tooltip';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import { resetTaskTagCatalogCache } from '@/features/task-tags/taskTagEvents';
import type { DeviceLinkConnectionStatus, Session } from '@/lib/ccAgent.types';
import { buildSessionDeepLink } from '@/lib/deepLink';
import { searchSessionKey } from '@/lib/conversationSearchFanout';
import { sessionsStore } from '@/lib/sessionsStore';
import type {
  ConversationSearchResultItem,
  ConversationSearchSessionSummary,
  ConversationSearchStatusFilter,
} from '../../../../../shared/conversationSearch';
import { SearchResultsBody } from '../ConversationSearchBox';
import { useTaskProjectMove } from '../useTaskProjectMove';
import type { FolderPickerOption } from '@/components/new-chat/FolderPickerPopover';
import {
  buildFallbackSessionFromSearchSummary,
  CONVERSATION_SEARCH_KEEPALIVE_SELECTOR,
  createSearchResultTaskMenuActions,
} from '../SearchResultTaskMenu';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  searchConversations: vi.fn(),
  hostSharedTask: vi.fn(),
  accountSharedTask: vi.fn(),
  deviceLinkInvoke: vi.fn(),
  taskMigration: vi.fn(),
  deviceLinkOpenLink: vi.fn(),
  deviceLinkCloseLink: vi.fn(),
  openSessionInNewWindow: vi.fn(),
  worktreeRemovalPreview: vi.fn(),
  taskTagsExecute: vi.fn(),
  writeClipboard: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/hooks/useProjectPickerOptions', () => ({ useProjectPickerOptions: () => [] }));

vi.mock('@/lib/conversationSearchService', () => ({
  searchConversations: (...args: unknown[]) => mocks.searchConversations(...args),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string) => key.split('.').at(-1) ?? key,
  }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ dataOwnerId: 'owner-1', isAuthenticated: true }),
}));

vi.mock('@/lib/makerChatStore', () => ({
  makerChatStore: { getRunningSnapshot: () => new Map(), subscribeAll: () => () => {}, stopSession: vi.fn() },
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
  },
}));

function makeSummary(
  overrides: Partial<ConversationSearchSessionSummary> = {},
): ConversationSearchSessionSummary {
  return {
    id: 'task-1',
    title: 'Deploy search feature',
    workingDir: '/repo/cindy',
    workspaceKind: 'project',
    agentKind: 'cc',
    status: 'active',
    userSendAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-01T10:00:00.000Z',
    createdAt: '2026-09-01T09:00:00.000Z',
    _count: { messages: 4 },
    ...overrides,
  };
}

function makeResult(
  summaryOverrides: Partial<ConversationSearchSessionSummary> = {},
  itemOverrides: Partial<ConversationSearchResultItem> = {},
): ConversationSearchResultItem {
  return {
    session: makeSummary(summaryOverrides),
    matchKind: 'title',
    titleMatchIndices: [0, 1, 2, 3, 4, 5],
    titleScore: 1,
    contentHit: null,
    contentHits: [],
    rankScore: 1,
    ...itemOverrides,
  };
}

function renderSearchResults({
  results,
  liveSessions = [],
  remoteStatuses = {},
  statusFilter = 'all',
  onSelect = vi.fn(),
  onAction = vi.fn(),
  onRename = vi.fn(),
  onTogglePin = vi.fn(),
  onMoveSession = vi.fn(),
  projectOptions = [],
}: {
  results: ConversationSearchResultItem[];
  liveSessions?: Session[];
  remoteStatuses?: Record<string, DeviceLinkConnectionStatus>;
  statusFilter?: ConversationSearchStatusFilter;
  onSelect?: ReturnType<typeof vi.fn>;
  onAction?: ReturnType<typeof vi.fn>;
  onRename?: ReturnType<typeof vi.fn>;
  onTogglePin?: ReturnType<typeof vi.fn>;
  onMoveSession?: ReturnType<typeof vi.fn>;
  projectOptions?: FolderPickerOption[];
}) {
  const liveByKey = new Map(
    liveSessions.map((session) => [searchSessionKey(session), session]),
  );
  const taskMenu = createSearchResultTaskMenuActions({
    resolveSession: (summary) => liveByKey.get(searchSessionKey(summary)) ?? null,
    getRemoteConnectionStatus: (deviceId) => remoteStatuses[deviceId] ?? null,
    onAction,
    onRename,
    onTogglePin,
    onMoveSession,
    projectOptions,
  });
  const view = render(
    <MemoryRouter>
      <Tooltip.Provider>
        <SearchResultsBody
          trimmed="Deploy"
          status="done"
          results={results}
          statusFilter={statusFilter}
          taskMenu={taskMenu}
          onSelect={onSelect}
        />
      </Tooltip.Provider>
    </MemoryRouter>,
  );
  return { view, onSelect, onAction, onRename, onTogglePin, onMoveSession };
}

beforeEach(() => {
  resetTaskTagCatalogCache();
  remoteProjectsStore.clear();
  setDataOwnerGeneration('owner-1');
  vi.clearAllMocks();

  mocks.hostSharedTask.mockResolvedValue({ available: false, detail: null });
  mocks.accountSharedTask.mockResolvedValue([]);
  mocks.deviceLinkInvoke.mockResolvedValue(null);
  mocks.deviceLinkOpenLink.mockResolvedValue(undefined);
  mocks.deviceLinkCloseLink.mockResolvedValue(undefined);
  mocks.openSessionInNewWindow.mockResolvedValue(undefined);
  mocks.worktreeRemovalPreview.mockResolvedValue({ hasWorktree: false, dirty: false });
  mocks.taskTagsExecute.mockResolvedValue({ tags: [], sessions: [] });
  mocks.writeClipboard.mockResolvedValue(undefined);
  mocks.getSession.mockResolvedValue(null);
  mocks.searchConversations.mockResolvedValue({
    query: '',
    results: [],
    vectorUsed: false,
    vectorSkipReason: null,
    poolCapped: false,
  });

  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mocks.writeClipboard },
  });
  Object.assign(window, {
    electronAPI: {
      platform: 'darwin',
      worktreeRemovalPreview: mocks.worktreeRemovalPreview,
      maker: {
        openSessionInNewWindow: mocks.openSessionInNewWindow,
      },
      sharedTask: {
        host: mocks.hostSharedTask,
        account: mocks.accountSharedTask,
      },
      deviceLink: {
        listDevices: async () => ({ devices: [] }),
        invoke: mocks.deviceLinkInvoke,
        taskMigration: mocks.taskMigration,
        openLink: mocks.deviceLinkOpenLink,
        closeLink: mocks.deviceLinkCloseLink,
      },
      localDb: {
        sessions: { get: mocks.getSession },
        taskTags: {
          execute: mocks.taskTagsExecute,
        },
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  remoteProjectsStore.clear();
});

describe('SearchResultTaskMenu', () => {
  it('opens the standard task menu when right-clicking a row or nested content hit without navigating', async () => {
    const hit = {
      messageId: 'msg-1',
      messageClientId: 'client-1',
      role: 'assistant' as const,
      createdAt: '2026-09-01T10:00:00.000Z',
      snippet: null,
      preview: 'Deploy preview snippet',
      score: 1,
      ftsRank: 1,
      vectorRank: null,
    };
    const item = makeResult({}, { matchKind: 'both', contentHit: hit, contentHits: [hit] });
    const live = buildFallbackSessionFromSearchSummary(item.session);
    const { onSelect } = renderSearchResults({ results: [item], liveSessions: [live] });

    const hitButton = screen.getByRole('button', { name: /Deploy preview snippet/ });
    fireEvent.contextMenu(hitButton, { clientX: 120, clientY: 90 });

    const menu = await screen.findByRole('menu');
    const labels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(
      (node) => node.textContent,
    );
    expect(labels).toEqual([
      'pin',
      'rename',
      'copySessionLink',
      'title',
      'moveToProject',
      'exportShare',
      'openInNewWindow',
      'archived',
      'delete',
    ]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('excludes personal BOT conversations and BOT tasks without a verified public role', () => {
    const canonical = makeResult({
      id: 'bot-canonical',
      title: 'Deploy canonical chat',
      source: 'bot',
      companion: { id: 'bot-1', name: 'Melody', role: 'canonical', readOnly: false },
    });
    const history = makeResult({
      id: 'bot-history',
      title: 'Deploy archived chat',
      status: 'archived',
      source: 'bot',
      companion: { id: 'bot-1', name: 'Melody', role: 'history', readOnly: true },
    });
    const channel = makeResult({
      id: 'bot-channel',
      title: 'Deploy channel task',
      source: 'bot',
    });

    renderSearchResults({
      results: [canonical, history, channel],
      liveSessions: [
        buildFallbackSessionFromSearchSummary(canonical.session),
        buildFallbackSessionFromSearchSummary(history.session),
        buildFallbackSessionFromSearchSummary(channel.session),
      ],
    });

    for (const id of ['bot-canonical', 'bot-history']) {
      const row = document.querySelector(`[data-session-id="${id}"]`) as HTMLElement;
      fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
      expect(screen.queryByRole('menu')).toBeNull();
    }

    const channelRow = document.querySelector('[data-session-id="bot-channel"]') as HTMLElement;
    fireEvent.contextMenu(channelRow, { clientX: 40, clientY: 40 });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('dispatches pin, archive, delete, unarchive, open in new window, and deep-link copy actions', async () => {
    const activeItem = makeResult({ id: 'task-active', title: 'Deploy active' });
    const archivedItem = makeResult({
      id: 'task-archived',
      title: 'Deploy archived',
      status: 'archived',
    });
    const activeSession = buildFallbackSessionFromSearchSummary(activeItem.session);
    const archivedSession = buildFallbackSessionFromSearchSummary(archivedItem.session);

    const { onAction, onTogglePin } = renderSearchResults({
      results: [activeItem, archivedItem],
      liveSessions: [activeSession, archivedSession],
    });

    const activeRow = document.querySelector('[data-session-id="task-active"]') as HTMLElement;
    fireEvent.contextMenu(activeRow, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'pin' }));
    expect(onTogglePin).toHaveBeenCalledWith('task-active', false, activeSession);

    fireEvent.contextMenu(activeRow, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'archived' }));
    expect(onAction).toHaveBeenCalledWith('task-active', 'archive', activeSession);

    fireEvent.contextMenu(activeRow, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'delete' }));
    expect(onAction).toHaveBeenCalledWith('task-active', 'delete', activeSession);

    fireEvent.contextMenu(activeRow, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'openInNewWindow' }));
    expect(mocks.openSessionInNewWindow).toHaveBeenCalledWith('task-active', undefined);

    fireEvent.contextMenu(activeRow, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'copySessionLink' }));
    await waitFor(() =>
      expect(mocks.writeClipboard).toHaveBeenCalledWith(buildSessionDeepLink('task-active')),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith('copied');

    const archivedRow = document.querySelector('[data-session-id="task-archived"]') as HTMLElement;
    fireEvent.contextMenu(archivedRow, { clientX: 40, clientY: 80 });
    expect(screen.queryByRole('menuitem', { name: 'moveToProject' })).toBeNull();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'unarchive' }));
    expect(onAction).toHaveBeenCalledWith('task-archived', 'unarchive', archivedSession);
  });

  it('supports inline rename, cancels on Escape, commits on Enter, and clears stale title highlights', async () => {
    const item = makeResult({ id: 'task-rename', title: 'Deploy search feature' });
    const onRenameSpy = vi.fn();

    function RenameHarness() {
      const [live, setLive] = useState<Session>(() =>
        buildFallbackSessionFromSearchSummary(item.session),
      );
      const taskMenu = createSearchResultTaskMenuActions({
        resolveSession: (summary) => (summary.id === live.id ? live : null),
        onAction: vi.fn(),
        onRename: async (sessionId, newTitle, session) => {
          onRenameSpy(sessionId, newTitle, session);
          setLive((prev) => ({ ...prev, title: newTitle }));
          return true;
        },
        onTogglePin: vi.fn(),
      });
      return (
        <MemoryRouter>
          <Tooltip.Provider>
            <SearchResultsBody
              trimmed="Deploy"
              status="done"
              results={[item]}
              taskMenu={taskMenu}
              onSelect={vi.fn()}
            />
          </Tooltip.Provider>
        </MemoryRouter>
      );
    }

    render(<RenameHarness />);
    const row = document.querySelector('[data-session-id="task-rename"]') as HTMLElement;
    expect(row.querySelector('mark')?.textContent).toBe('Deploy');

    await act(async () => { fireEvent.contextMenu(row, { clientX: 50, clientY: 50 }); });
    fireEvent.click(screen.getByRole('menuitem', { name: 'rename' }));
    const cancelInput = screen.getByRole('textbox') as HTMLInputElement;
    expect(cancelInput.value).toBe('Deploy search feature');
    fireEvent.change(cancelInput, { target: { value: 'Temporary draft' } });
    await act(async () => { fireEvent.keyDown(cancelInput, { key: 'Escape' }); });
    expect(onRenameSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();

    await act(async () => { fireEvent.contextMenu(row, { clientX: 50, clientY: 50 }); });
    fireEvent.click(screen.getByRole('menuitem', { name: 'rename' }));
    const commitInput = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(commitInput, { target: { value: 'Shipped search menu' } });
    await act(async () => { fireEvent.keyDown(commitInput, { key: 'Enter' }); });
    expect(screen.queryByRole('menu')).toBeNull();

    expect(onRenameSpy).toHaveBeenCalledWith(
      'task-rename',
      'Shipped search menu',
      expect.objectContaining({ id: 'task-rename' }),
    );
    expect(screen.getByText('Shipped search menu')).toBeTruthy();
    expect(row.querySelector('mark')).toBeNull();
  });

  it('does not pin remote origin on right-click and only allows copying for offline and shared rows', async () => {
    const pinSpy = vi.spyOn(remoteProjectsStore, 'pinSessionOrigin');
    const onlineRemote = makeResult({
      id: 'remote-online',
      title: 'Deploy on Studio',
      deviceLinkDeviceId: 'dev-online',
      deviceLinkDeviceName: 'Studio',
    });
    const offlineRemote = makeResult({
      id: 'remote-offline',
      title: 'Deploy offline',
      deviceLinkDeviceId: 'dev-offline',
      deviceLinkDeviceName: 'Offline Mac',
    });
    const sharedPeer = sharedTaskHostPeer('share-1', 'dev-host');
    const sharedGuest = makeResult({
      id: 'remote-shared',
      title: 'Deploy shared task',
      deviceLinkDeviceId: sharedPeer,
      deviceLinkDeviceName: 'Teammate Mac',
    });

    renderSearchResults({
      results: [onlineRemote, offlineRemote, sharedGuest],
      liveSessions: [
        buildFallbackSessionFromSearchSummary(onlineRemote.session, 'connected'),
        buildFallbackSessionFromSearchSummary(offlineRemote.session, 'disconnected'),
        buildFallbackSessionFromSearchSummary(sharedGuest.session, 'connected'),
      ],
      remoteStatuses: {
        'dev-online': 'connected',
        'dev-offline': 'disconnected',
      },
    });

    const onlineRow = document.querySelector('[data-session-id="remote-online"]') as HTMLElement;
    fireEvent.contextMenu(onlineRow, { clientX: 40, clientY: 40 });
    expect(pinSpy).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'openInNewWindow' }));
    expect(mocks.openSessionInNewWindow).toHaveBeenCalledWith('remote-online', 'dev-online');

    const offlineRow = document.querySelector('[data-session-id="remote-offline"]') as HTMLElement;
    fireEvent.contextMenu(offlineRow, { clientX: 40, clientY: 80 });
    await screen.findByRole('menu');
    expect(screen.getAllByRole('menuitem').map((node) => node.textContent)).toEqual(['copySessionLink']);
    expect(
      screen.getByRole('menuitem', { name: 'copySessionLink' }).getAttribute('aria-disabled'),
    ).not.toBe('true');
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    mocks.worktreeRemovalPreview.mockClear();
    const sharedRow = document.querySelector('[data-session-id="remote-shared"]') as HTMLElement;
    fireEvent.contextMenu(sharedRow, { clientX: 40, clientY: 120 });
    const guestMenu = await screen.findByRole('menu');
    const guestLabels = Array.from(guestMenu.querySelectorAll('[role="menuitem"]')).map(
      (node) => node.textContent,
    );
    expect(guestLabels).toEqual(['copySessionLink']);
    expect(mocks.worktreeRemovalPreview).not.toHaveBeenCalled();
  });

  it('blocks mutations while out-of-window hydration is pending and unlocks with authoritative state', async () => {
    const outOfWindow = makeResult({ id: 'old-local', title: 'Deploy legacy task' });
    let resolveSession!: (session: Session | null) => void;
    mocks.getSession.mockReturnValueOnce(
      new Promise<Session | null>((resolve) => {
        resolveSession = resolve;
      }),
    );

    const { onTogglePin, onAction } = renderSearchResults({ results: [outOfWindow], liveSessions: [] });
    const row = document.querySelector('[data-session-id="old-local"]') as HTMLElement;
    fireEvent.contextMenu(row, { clientX: 50, clientY: 50 });

    await screen.findByRole('status');
    expect(screen.getByRole('status').textContent).toBe('loading');
    expect(screen.getAllByRole('menuitem').map((node) => node.textContent)).toEqual(['copySessionLink']);
    expect(mocks.hostSharedTask).not.toHaveBeenCalled();
    expect(mocks.taskTagsExecute).not.toHaveBeenCalled();
    expect(onTogglePin).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();

    await act(async () => {
      resolveSession({
        ...buildFallbackSessionFromSearchSummary(outOfWindow.session),
        pinnedAt: '2026-09-01T12:00:00.000Z',
        remoteHostId: 'ssh-prod',
      });
    });

    const unpinItem = await screen.findByRole('menuitem', { name: 'unpin' });
    expect(unpinItem.getAttribute('aria-disabled')).not.toBe('true');
    expect(mocks.getSession).toHaveBeenCalledWith('old-local');
    expect(screen.queryByRole('menuitem', { name: 'moveToProject' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'exportShare' })).toBeNull();
  });

  it('keeps out-of-window mutations disabled after hydration failure and recovers via retry', async () => {
    const outOfWindow = makeResult({ id: 'old-retry', title: 'Deploy flaky task' });
    mocks.getSession
      .mockRejectedValueOnce(new Error('db busy'))
      .mockResolvedValueOnce({
        ...buildFallbackSessionFromSearchSummary(outOfWindow.session),
        pinnedAt: '2026-09-02T00:00:00.000Z',
      });

    renderSearchResults({ results: [outOfWindow], liveSessions: [] });
    const row = document.querySelector('[data-session-id="old-retry"]') as HTMLElement;
    fireEvent.contextMenu(row, { clientX: 50, clientY: 50 });

    const retryItem = await screen.findByRole('menuitem', { name: 'retry' });
    expect(screen.getAllByRole('menuitem').map((node) => node.textContent)).toEqual(['retry', 'copySessionLink']);
    expect(mocks.hostSharedTask).not.toHaveBeenCalled();
    expect(mocks.taskTagsExecute).not.toHaveBeenCalled();
    expect(
      screen.getByRole('menuitem', { name: 'copySessionLink' }).getAttribute('aria-disabled'),
    ).not.toBe('true');

    fireEvent.click(retryItem);
    const unpinItem = await screen.findByRole('menuitem', { name: 'unpin' });
    expect(unpinItem.getAttribute('aria-disabled')).not.toBe('true');
    expect(mocks.getSession).toHaveBeenCalledTimes(2);
  });

  it('syncs out-of-window remote archive/unarchive outcomes into results and leaves cancelled transitions intact', async () => {
    const remoteActive = makeResult({
      id: 'remote-oow-active',
      title: 'Deploy remote archive',
      status: 'active',
      deviceLinkDeviceId: 'dev-oow',
      deviceLinkDeviceName: 'Studio',
    });
    const remoteArchived = makeResult({
      id: 'remote-oow-archived',
      title: 'Deploy remote restore',
      status: 'archived',
      deviceLinkDeviceId: 'dev-oow',
      deviceLinkDeviceName: 'Studio',
    });
    mocks.deviceLinkInvoke.mockImplementation(async (_device, channel, [id]) => {
      if (channel !== 'local-db:sessions:get') return null;
      const target = id === remoteActive.session.id ? remoteActive.session : remoteArchived.session;
      return buildFallbackSessionFromSearchSummary(target, 'connected');
    });

    const activeView = renderSearchResults({
      results: [remoteActive],
      liveSessions: [],
      remoteStatuses: { 'dev-oow': 'connected' },
      statusFilter: 'active',
    });
    expect(document.querySelector('[data-session-id="remote-oow-active"]')).not.toBeNull();
    act(() => {
      const cancelled = remoteProjectsStore.beginPendingStatus('dev-oow', 'remote-oow-active', 'archived');
      remoteProjectsStore.rollbackPendingStatus(cancelled);
    });
    expect(document.querySelector('[data-session-id="remote-oow-active"]')).not.toBeNull();
    act(() => {
      const confirmed = remoteProjectsStore.beginPendingStatus('dev-oow', 'remote-oow-active', 'archived');
      remoteProjectsStore.completePendingStatus(confirmed, { status: 'archived', pinnedAt: null });
    });
    expect(document.querySelector('[data-session-id="remote-oow-active"]')).toBeNull();
    activeView.view.unmount();

    const allView = renderSearchResults({
      results: [remoteActive],
      liveSessions: [],
      remoteStatuses: { 'dev-oow': 'connected' },
      statusFilter: 'all',
    });
    act(() => {
      const confirmed = remoteProjectsStore.beginPendingStatus('dev-oow', 'remote-oow-active', 'archived');
      remoteProjectsStore.completePendingStatus(confirmed, { status: 'archived', pinnedAt: null });
    });
    const stayedRow = document.querySelector('[data-session-id="remote-oow-active"]') as HTMLElement;
    expect(stayedRow).not.toBeNull();
    fireEvent.contextMenu(stayedRow, { clientX: 50, clientY: 50 });
    expect(await screen.findByRole('menuitem', { name: 'unarchive' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'archived' })).toBeNull();
    allView.view.unmount();

    renderSearchResults({
      results: [remoteArchived],
      liveSessions: [],
      remoteStatuses: { 'dev-oow': 'connected' },
      statusFilter: 'archived',
    });
    expect(document.querySelector('[data-session-id="remote-oow-archived"]')).not.toBeNull();
    act(() => {
      const restored = remoteProjectsStore.beginPendingStatus('dev-oow', 'remote-oow-archived', 'active');
      remoteProjectsStore.completePendingStatus(restored, { status: 'active' });
    });
    expect(document.querySelector('[data-session-id="remote-oow-archived"]')).toBeNull();
  });

  it('removes deleted local/remote rows immediately and filters archived rows when statusFilter is active', () => {
    const localItem = makeResult({ id: 'local-del', title: 'Deploy local' });
    const remoteItem = makeResult({
      id: 'remote-del',
      title: 'Deploy remote',
      deviceLinkDeviceId: 'dev-b',
      deviceLinkDeviceName: 'Remote Box',
    });
    const archiveItem = makeResult({ id: 'local-arch', title: 'Deploy archive candidate' });

    renderSearchResults({
      results: [localItem, remoteItem, archiveItem],
      liveSessions: [],
      statusFilter: 'active',
    });

    expect(document.querySelector('[data-session-id="local-del"]')).not.toBeNull();
    expect(document.querySelector('[data-session-id="remote-del"]')).not.toBeNull();
    expect(document.querySelector('[data-session-id="local-arch"]')).not.toBeNull();

    act(() => {
      sessionsStore.patchLocal('local-del', { status: 'deleted' });
      remoteProjectsStore.applyPatch('dev-b', 'remote-del', { status: 'deleted' });
      sessionsStore.patchLocal('local-arch', { status: 'archived' });
    });

    expect(document.querySelector('[data-session-id="local-del"]')).toBeNull();
    expect(document.querySelector('[data-session-id="remote-del"]')).toBeNull();
    expect(document.querySelector('[data-session-id="local-arch"]')).toBeNull();
  });

  it('keeps tag editor and export dialogs inside the conversation search keepalive selector', async () => {
    const item = makeResult({ id: 'task-dialogs', title: 'Deploy dialog task' });
    const live = buildFallbackSessionFromSearchSummary(item.session);
    renderSearchResults({ results: [item], liveSessions: [live] });

    const row = document.querySelector('[data-session-id="task-dialogs"]') as HTMLElement;
    fireEvent.contextMenu(row, { clientX: 50, clientY: 50 });
    fireEvent.click(await screen.findByRole('button', { name: 'more' }));
    const tagDialog = await screen.findByRole('dialog');
    expect(tagDialog.closest(CONVERSATION_SEARCH_KEEPALIVE_SELECTOR)).not.toBeNull();
    fireEvent.keyDown(tagDialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.contextMenu(row, { clientX: 50, clientY: 50 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'exportShare' }));
    const exportDialog = await screen.findByRole('alertdialog');
    expect(exportDialog.closest(CONVERSATION_SEARCH_KEEPALIVE_SELECTOR)).not.toBeNull();
  });

  it('moves a local result to a visible project alias by directory and offers creating a project', async () => {
    const item = makeResult({ id: 'local-project' });
    const session = buildFallbackSessionFromSearchSummary(item.session);
    const { onMoveSession } = renderSearchResults({
      results: [item],
      liveSessions: [session],
      projectOptions: [{ name: '文档别名', path: '/work/notes' }],
    });
    const row = document.querySelector('[data-session-id="local-project"]') as HTMLElement;
    const openMove = async () => {
      fireEvent.contextMenu(row);
      const move = await screen.findByRole('menuitem', { name: 'moveToProject' });
      await act(async () => { fireEvent.keyDown(move, { key: 'ArrowRight' }); });
    };
    await openMove();
    fireEvent.click(await screen.findByRole('menuitem', { name: '文档别名' }));
    expect(onMoveSession).toHaveBeenCalledWith(session.id, { kind: 'project', workingDir: '/work/notes' }, session);
    await openMove();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'newProject' }));
    expect(onMoveSession).toHaveBeenCalledWith(
      session.id, { kind: 'newProject', returnFocus: expect.any(Function) }, session,
    );
  });

  it.each([
    { source: 'review' },
    { orcaRole: 'worker' },
  ] as const)('rejects non-task search identities %j', (override) => {
    const item = makeResult(override);
    renderSearchResults({ results: [item], liveSessions: [buildFallbackSessionFromSearchSummary(item.session)] });
    const row = document.querySelector('[data-session-id="task-1"]');
    if (row) fireEvent.contextMenu(row);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it.each(['ready', 'failed'])('restores row focus on keyboard dismissal of a %s menu', async (status) => {
    const item = makeResult();
    const liveSessions = status === 'ready' ? [buildFallbackSessionFromSearchSummary(item.session)] : [];
    renderSearchResults({ results: [item], liveSessions });
    const row = screen.getByRole('button', { name: /Deploy/ });
    act(() => row.focus());
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    const action = await screen.findByRole('menuitem', { name: status === 'ready' ? 'rename' : 'retry' });
    fireEvent.keyDown(action, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('restores result focus when Escape closes the move submenu', async () => {
    const item = makeResult();
    const { onMoveSession } = renderSearchResults({
      results: [item], liveSessions: [buildFallbackSessionFromSearchSummary(item.session)],
    });
    const row = screen.getByRole('button', { name: /Deploy/ });
    fireEvent.contextMenu(row);
    const move = await screen.findByRole('menuitem', { name: 'moveToProject' });
    await act(async () => { fireEvent.keyDown(move, { key: 'ArrowRight' }); });
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'newProject' }), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onMoveSession).not.toHaveBeenCalled();
  });

  it('returns focus to an out-of-window result after cancelling the new project dialog', async () => {
    const item = makeResult();
    mocks.getSession.mockResolvedValueOnce(buildFallbackSessionFromSearchSummary(item.session));
    Object.assign(window.electronAPI, {
      binding: { resolveSession: async () => ({ attached: false }) },
      createProjectFromTask: {
        prepare: async () => ({
          suggestedName: '周报', root: { path: '/projects', source: 'setting', exists: true },
          movesFiles: false,
        }),
      },
    });
    function ProjectHarness() {
      const { moveSession, projectDialog } = useTaskProjectMove(vi.fn(), new Set());
      const taskMenu = createSearchResultTaskMenuActions({
        resolveSession: () => null,
        onAction: vi.fn(),
        onRename: vi.fn(),
        onTogglePin: vi.fn(),
        onMoveSession: (_id, target, session) => session && moveSession(session, target),
      });
      return (
        <>
          <SearchResultsBody trimmed="Deploy" status="done" results={[item]} taskMenu={taskMenu} onSelect={vi.fn()} />
          {projectDialog}
        </>
      );
    }
    render(
      <ConfirmDialogProvider>
        <MemoryRouter>
          <Tooltip.Provider><ProjectHarness /></Tooltip.Provider>
        </MemoryRouter>
      </ConfirmDialogProvider>,
    );
    const row = screen.getByRole('button', { name: /Deploy/ });
    fireEvent.contextMenu(row);
    const move = await screen.findByRole('menuitem', { name: 'moveToProject' });
    await act(async () => { fireEvent.keyDown(move, { key: 'ArrowRight' }); });
    fireEvent.click(screen.getByRole('menuitem', { name: 'newProject' }));
    const input = await screen.findByDisplayValue('周报');
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('moves a remote result through its source device without exposing local destinations', async () => {
    const item = makeResult({ deviceLinkDeviceId: 'studio' });
    const session = buildFallbackSessionFromSearchSummary(item.session, 'connected');
    const target = '/source/design';
    mocks.deviceLinkInvoke.mockImplementation(async (_device, channel) => {
      if (channel === 'local-db:recent-workdirs:list') return [{ path: target, lastUsedAt: '' }];
      if (channel === 'local-db:sessions:get') return { ...session, workingDir: target };
      return null;
    });
    mocks.taskMigration.mockResolvedValue({ deviceId: 'studio', projectMove: { sessionId: session.id } });
    const { onMoveSession } = renderSearchResults({
      results: [item],
      liveSessions: [session],
      remoteStatuses: { studio: 'connected' },
      projectOptions: [{ name: '本机目录', path: '/local/notes' }],
    });
    fireEvent.contextMenu(screen.getByRole('button', { name: /Deploy/ }));
    const move = await screen.findByRole('menuitem', { name: 'moveToProject' });
    await act(async () => { fireEvent.keyDown(move, { key: 'ArrowRight' }); });
    expect(screen.queryByRole('menuitem', { name: '本机目录' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'newProject' })).toBeNull();
    const destination = await screen.findByRole('menuitem', { name: /design/ });
    await act(async () => { fireEvent.click(destination); });
    expect(mocks.taskMigration).toHaveBeenCalledWith('studio', {
      action: 'move-project', sessionId: session.id, workingDir: target,
    });
    expect(onMoveSession).not.toHaveBeenCalled();
    expect(remoteProjectsStore.getDeviceSessions('studio').find(row => row.id === session.id)?.workingDir)
      .toBe(target);
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it('drops a pending local read after switching account and releases the menu', async () => {
    const item = makeResult();
    let resolve!: (session: Session) => void;
    mocks.getSession.mockReturnValueOnce(new Promise<Session>((done) => { resolve = done; }));
    renderSearchResults({ results: [item] });
    const row = screen.getByRole('button', { name: /Deploy/ });
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    expect(await screen.findByRole('status')).toBeTruthy();
    act(() => setDataOwnerGeneration('owner-2'));
    await act(async () => { resolve(buildFallbackSessionFromSearchSummary(item.session)); });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(mocks.hostSharedTask).not.toHaveBeenCalled();
    expect(mocks.taskTagsExecute).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'wrong-id' },
    { deviceLinkDeviceId: 'unexpected-device' },
  ])('keeps a mismatched read %j in retry mode', async (override) => {
    const item = makeResult();
    mocks.getSession.mockResolvedValueOnce({
      ...buildFallbackSessionFromSearchSummary(item.session), ...override,
    });
    renderSearchResults({ results: [item] });
    fireEvent.contextMenu(screen.getByRole('button', { name: /Deploy/ }));
    await screen.findByRole('menuitem', { name: 'retry' });
    expect(screen.getAllByRole('menuitem').map((node) => node.textContent)).toEqual(['retry', 'copySessionLink']);
    expect(mocks.hostSharedTask).not.toHaveBeenCalled();
    expect(mocks.taskTagsExecute).not.toHaveBeenCalled();
  });

  it('never enables mutations on a device with unknown current connection status', async () => {
    const item = makeResult({ id: 'unknown', deviceLinkDeviceId: 'device' });
    renderSearchResults({
      results: [item],
      liveSessions: [buildFallbackSessionFromSearchSummary(item.session, 'connected')],
    });
    fireEvent.contextMenu(document.querySelector('[data-session-id="unknown"]') as HTMLElement);
    await screen.findByRole('menu');
    expect(screen.getAllByRole('menuitem').map((node) => node.textContent)).toEqual(['copySessionLink']);
    expect(mocks.deviceLinkInvoke).not.toHaveBeenCalled();
  });
});

it('renders an indexed archived Worker even if the remote roster still says active', () => {
  const indexed = makeResult({
    id: 'archived-worker', title: 'Deploy archived Worker', status: 'archived',
    deviceLinkDeviceId: 'exec', orcaRole: null,
  });
  const cached: Session = {
    ...buildFallbackSessionFromSearchSummary(indexed.session),
    status: 'active',
    orcaRemoteLead: { leadDeviceId: 'lead-computer', leadDeviceName: 'Lead computer', leadSessionId: 'lead',
      leadTitle: 'Lead task', workerLabel: 'developer' },
  };
  renderSearchResults({ results: [indexed], liveSessions: [cached], statusFilter: 'archived' });
  const row = document.querySelector('[data-session-id="archived-worker"]');
  expect(row).not.toBeNull();
  fireEvent.contextMenu(row!, { clientX: 40, clientY: 40 });
  expect(screen.queryByRole('menu')).toBeNull();
});
