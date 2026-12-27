// @vitest-environment jsdom
import { useRef, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sharedTaskGuestPeer, sharedTaskHostPeer } from '@cindy/device-link';
import type { HostProjectAliasesSnapshot } from '@cindy/maker-shared/project-alias-sync';
import type { Session } from '@/lib/ccAgent.types';
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SessionTaskMenu, SidebarOfflineArchive } from '../SessionTaskMenu';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';

const state = vi.hoisted(() => ({
  host: vi.fn(),
  rowClick: vi.fn(),
  rename: vi.fn(),
  unarchive: vi.fn(),
  complete: vi.fn(),
  account: vi.fn(),
  closeLink: vi.fn(),
  openLink: vi.fn(),
  invoke: vi.fn(),
  removeDevice: vi.fn(),
  writeClipboard: vi.fn(),
}));
const projectInfo = vi.hoisted(() => ({
  local: undefined as HostProjectAliasesSnapshot | undefined,
  remote: new Map<string, HostProjectAliasesSnapshot>(),
}));
vi.mock('../../hooks/useProjectInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useProjectInfo')>()),
  useAllProjectInfo: () => projectInfo,
}));
vi.mock('../SessionProjectMenuButton', () => ({
  SessionProjectSettingsDialog: ({ session: target, onClose }: { session: Session; onClose(): void }) => (
    <div role="dialog" aria-label={`project settings ${target.id}`}>
      <button onClick={onClose}>Close project settings</button>
    </div>
  ),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string, values?: { title: string; link: string }) => key === 'sharedTask.invitationMessage' ? `Join ${values?.title}\n${values?.link}\nOpen Cindy on mobile.` : key === 'projectSettings.title' ? 'projectSettings' : key.startsWith('taskMigration.') ? key : key.split('.').at(-1) }),
}));
vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  remoteProjectsStore: { removeDevice: state.removeDevice, getDeviceName: () => undefined },
  isRemoteDeviceMarkedDisconnected: () => false,
}));
vi.mock('@/features/device-link/useDeviceLinkDeviceList', () => ({
  useDeviceLinkDeviceList: () => [],
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ dataOwnerId: 'owner', isAuthenticated: true }) }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/device-link/JoinSharedTaskDialog', () => ({
  JoinSharedTaskDialog: ({ onOpenChange }: { onOpenChange: (open: boolean) => void }) => (
    <div role="dialog" aria-label="join">
      <button onClick={() => onOpenChange(false)}>Cancel join</button>
    </div>
  ),
}));

const session = { id: 'task', title: 'Task', status: 'active' } as Session;
function Harness({
  target = session, blocked = false, snooze = false, allowSnoozeWhenWriteBlocked = false,
  allowUnarchiveWhenWriteBlocked = false, inbox = false, working = false,
}: {
  target?: Session;
  blocked?: boolean;
  snooze?: boolean;
  allowSnoozeWhenWriteBlocked?: boolean;
  allowUnarchiveWhenWriteBlocked?: boolean;
  inbox?: boolean;
  working?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const slot = (text: string) => <DropdownMenuItem>{text}</DropdownMenuItem>;
  return (
    <MemoryRouter><div onClick={state.rowClick}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger ref={trigger}>More</DropdownMenuTrigger>
        <SessionTaskMenu
          session={target}
          open={open}
          writeBlocked={blocked}
          returnFocus={() => trigger.current?.focus()}
          onRename={state.rename}
          onPin={vi.fn()}
          onArchive={vi.fn()}
          onUnarchive={state.unarchive}
          snoozeAction={snooze ? { snooze: async () => {}, saving: false } : undefined}
          allowSnoozeWhenWriteBlocked={allowSnoozeWhenWriteBlocked}
          allowUnarchiveWhenWriteBlocked={allowUnarchiveWhenWriteBlocked}
          onComplete={inbox ? state.complete : undefined}
          inboxActionBlocked={working}
          onDelete={vi.fn()}
          onOpenInNewWindow={vi.fn()}
          move={target.status === 'active' ? slot('move') : null}
          tags={slot('tags')}
          copy={slot('copy')}
          exportShare={slot('export')}
        />
      </DropdownMenu>
    </div></MemoryRouter>
  );
}
function openMenu() {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More' }), { key: 'Enter' });
}
function labels() {
  return screen.getAllByRole('menuitem').map((item) => item.textContent);
}
async function openSharingSubmenu() {
  const trigger = await screen.findByRole('menuitem', { name: 'manageSharing' });
  fireEvent.keyDown(trigger, { key: 'ArrowRight' });
  await screen.findByRole('menuitem', { name: 'manageMembers' });
}
beforeEach(() => {
  vi.clearAllMocks();
  projectInfo.local = undefined;
  projectInfo.remote.clear();
  setDataOwnerGeneration('owner');
  state.host.mockResolvedValue({ available: false, detail: null });
  state.account.mockImplementation(async ({ action, sharedTaskId }) => action === 'close' ? { closed: [sharedTaskId], failed: [] } : []);
  state.closeLink.mockResolvedValue(undefined);
  state.openLink.mockResolvedValue(undefined);
  state.writeClipboard.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: state.writeClipboard } });
  Object.assign(window, {
    electronAPI: { sharedTask: { host: state.host, account: state.account }, deviceLink: { openLink: state.openLink, closeLink: state.closeLink, invoke: state.invoke } },
  });
});
afterEach(cleanup);

it('loads only on open and groups task organization, sharing, viewing and removal in order', () => {
  render(<Harness />);
  expect(state.host).not.toHaveBeenCalled();
  openMenu();
  expect(labels()).toEqual([
    'pin',
    'muteNotifications',
    'rename',
    'tags',
    'copy',
    'title',
    'moveToProject',
    'export',
    'openInNewWindow',
    'archived',
    'delete',
  ]);
  expect(screen.getAllByRole('separator')).toHaveLength(3);
  expect(state.host).toHaveBeenCalledWith({ action: 'state', sessionId: 'task' });
  fireEvent.click(screen.getByRole('menuitem', { name: 'rename' }));
  expect(state.rename).toHaveBeenCalledTimes(1);
  expect(state.rowClick).not.toHaveBeenCalled();
});

it('offers moving a task whose agent runs on another computer to another project', () => {
  render(<Harness target={{ ...session, agentDeviceId: 'device-b' } as Session} />);
  openMenu();
  expect(labels()).toContain('moveToProject');
  expect(labels()).toContain('openInNewWindow');
});

it('shows unpin without a branch entry even for a forked Pi task', () => {
  render(
    <Harness
      target={{ ...session, pinnedAt: '2026-09-23', agentKind: 'pi', parentSessionId: 'parent' }}
    />,
  );
  openMenu();
  expect(labels()).toEqual([
    'unpin',
    'muteNotifications',
    'rename',
    'tags',
    'copy',
    'title',
    'moveToProject',
    'export',
    'openInNewWindow',
    'archived',
    'delete',
  ]);
});

it('keeps restore and delete last for archived tasks and does not expose sharing', () => {
  render(<Harness target={{ ...session, status: 'archived' }} />);
  openMenu();
  expect(labels()).toEqual(['rename', 'tags', 'copy', 'export', 'unarchive', 'delete']);
});

it('shows only leave sharing for guests without disabled actions or separators', () => {
  render(
    <Harness target={{ ...session, deviceLinkDeviceId: sharedTaskHostPeer('share', 'device') }} />,
  );
  openMenu();
  expect(labels()).toEqual(['leaveShort']);
  expect(screen.queryByRole('separator')).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'leaveShort' }).getAttribute('aria-disabled')).not.toBe('true');
});

it('opens only a leave confirmation for guests and preserves the task on cancel', async () => {
  render(
    <Harness target={{ ...session, deviceLinkDeviceId: sharedTaskHostPeer('share', 'device') }} />,
  );
  const more = screen.getByRole('button', { name: 'More' });
  openMenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'leaveShort' }));
  expect(screen.getByRole('alertdialog', { name: 'leaveTitle' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'leaveKeep' }));
  fireEvent.click(screen.getByRole('button', { name: 'leaveKeep' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(more));
  expect(state.account).not.toHaveBeenCalled();
  expect(state.removeDevice).not.toHaveBeenCalled();
  expect(state.rowClick).not.toHaveBeenCalled();
});

it('disables mutations while retaining read-only actions for an unavailable remote task', () => {
  render(<Harness blocked />);
  openMenu();
  for (const name of ['pin', 'rename', 'openInNewWindow', 'archived', 'delete']) {
    expect(screen.getByRole('menuitem', { name }).getAttribute('aria-disabled')).toBe('true');
  }
  expect(screen.getByRole('menuitem', { name: 'copy' }).getAttribute('aria-disabled')).not.toBe(
    'true',
  );
});

it('断开设备的任务菜单只开放离线归档，不放开改名或删除', () => {
  const target: Session = { ...session, deviceLinkDeviceId: 'studio', deviceLinkConnectionStatus: 'disconnected' };
  const archive = vi.fn();
  render(<SidebarOfflineArchive.Provider value={archive}><Harness target={target} blocked /></SidebarOfflineArchive.Provider>);
  openMenu();
  for (const name of ['rename', 'delete']) {
    expect(screen.getByRole('menuitem', { name }).getAttribute('aria-disabled')).toBe('true');
  }
  fireEvent.click(screen.getByRole('menuitem', { name: 'archived' }));
  expect(archive).toHaveBeenCalledExactlyOnceWith(target.id, 'archive', target);
});

it('keeps the shared dialog after closing the menu and isolates its clicks from the row', async () => {
  render(<Harness />);
  const more = screen.getByRole('button', { name: 'More' });
  openMenu();
  await waitFor(() => expect(screen.getByRole('menuitem', { name: 'title' }).getAttribute('aria-disabled')).not.toBe('true'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'title' }));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  const dialog = screen.getByRole('dialog');
  expect(dialog.contains(document.activeElement)).toBe(true);
  fireEvent.click(within(dialog).getByRole('button', { name: 'dismiss' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(more));
  expect(state.rowClick).not.toHaveBeenCalled();
});

it('shows stop sharing for an active host and closes only after confirmation', async () => {
  state.host.mockResolvedValue({ available: true, detail: { sharedTaskId: 'share', status: 'active' } });
  render(<Harness />); openMenu();
  await screen.findByRole('menuitem', { name: 'manageSharing' });
  expect(labels()).toEqual(['pin', 'muteNotifications', 'rename', 'tags', 'copy', 'manageSharing', 'moveToProject', 'export', 'openInNewWindow', 'archived', 'delete']);
  expect(screen.queryByRole('menuitem', { name: 'cancelSharing' })).toBeNull();
  await openSharingSubmenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'cancelSharing' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(state.account).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'closeAllKeep' }));
  fireEvent.click(screen.getByRole('button', { name: 'cancelSharing' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(state.account).toHaveBeenCalledWith({ action: 'close', sharedTaskId: 'share' });
  expect(state.rowClick).not.toHaveBeenCalled();
});

it('routes the state lookup through the owning remote computer', async () => {
  state.invoke.mockResolvedValue({ available: true, detail: { sharedTaskId: 'remote-share', status: 'active' } });
  render(<Harness target={{ ...session, deviceLinkDeviceId: 'own-computer' }} />); openMenu();
  await screen.findByRole('menuitem', { name: 'manageSharing' });
  expect(state.invoke).toHaveBeenCalledWith('own-computer', 'maker:shared-task', [{ action: 'state', sessionId: 'task' }]);
  expect(state.host).not.toHaveBeenCalled();
});

it('opens management while the remote menu lookup is pending and offers retry there', async () => {
  state.invoke.mockReturnValueOnce(new Promise(() => {}))
    .mockRejectedValueOnce(new Error('[DEVICE_LINK_TIMEOUT] timeout'))
    .mockResolvedValue({ available: false, detail: null });
  render(<Harness target={{ ...session, deviceLinkDeviceId: 'own-computer' }} />); openMenu();
  const entry = screen.getByRole('menuitem', { name: 'title' });
  expect(entry.getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(entry);
  await screen.findByText('requestTimedOut');
  fireEvent.click(screen.getByRole('button', { name: 'retryAction' }));
  await screen.findByText('upgrade');
  expect(state.openLink).toHaveBeenCalledWith('own-computer');
  expect(state.account).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'close' }));
});

it('waits for the remote host close acknowledgment without using the local account close API', async () => {
  let finish!: (value: unknown) => void;
  state.invoke.mockImplementation(async (_device, _channel, [command]) => command.action === 'close'
    ? new Promise(resolve => { finish = resolve; })
    : { available: true, detail: { sharedTaskId: 'remote-share', status: 'active' } });
  render(<Harness target={{ ...session, deviceLinkDeviceId: 'own-computer' }} />); openMenu();
  await openSharingSubmenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'cancelSharing' }));
  fireEvent.click(screen.getByRole('button', { name: 'cancelSharing' }));
  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith('own-computer', 'maker:shared-task', [{ action: 'close', sharedTaskId: 'remote-share' }]));
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  expect(state.openLink).toHaveBeenCalledWith('own-computer');
  expect(state.account).not.toHaveBeenCalled();
  await act(async () => finish({ ok: true }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

it.each(['connect', 'close'])('keeps remote cancellation retryable after %s failure without account fallback', async failure => {
  state.invoke.mockImplementation(async (_device, _channel, [command]) => {
    if (command.action === 'close') throw new Error('[DEVICE_LINK_TIMEOUT] timeout');
    return { available: true, detail: { sharedTaskId: 'remote-share', status: 'active' } };
  });
  if (failure === 'connect') state.openLink.mockRejectedValue(new Error('[DEVICE_LINK_TIMEOUT] timeout'));
  render(<Harness target={{ ...session, deviceLinkDeviceId: 'own-computer' }} />); openMenu();
  await openSharingSubmenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'cancelSharing' }));
  fireEvent.click(screen.getByRole('button', { name: 'cancelSharing' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('requestTimedOut'));
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  expect(state.account).not.toHaveBeenCalled();
  if (failure === 'connect') expect(state.invoke.mock.calls.every(([, , [command]]) => command.action === 'state')).toBe(true);
  state.openLink.mockResolvedValue(undefined); state.invoke.mockResolvedValue({ ok: true });
  fireEvent.click(screen.getByRole('button', { name: 'cancelSharing' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

it.each(['account', 'unmount'])('does not cancel on the remote host when %s changes while connecting', async invalidation => {
  let connected!: () => void;
  state.openLink.mockReturnValue(new Promise<void>(resolve => { connected = resolve; }));
  state.invoke.mockResolvedValue({ available: true, detail: { sharedTaskId: 'remote-share', status: 'active' } });
  render(<Harness target={{ ...session, deviceLinkDeviceId: 'own-computer' }} />); openMenu();
  await openSharingSubmenu(); fireEvent.click(screen.getByRole('menuitem', { name: 'cancelSharing' }));
  fireEvent.click(screen.getByRole('button', { name: 'cancelSharing' }));
  await act(async () => { if (invalidation === 'account') setDataOwnerGeneration('other'); else cleanup(); connected(); });
  expect(state.invoke.mock.calls.every(([, , [command]]) => command.action === 'state')).toBe(true);
  expect(state.account).not.toHaveBeenCalled();
});

it('opens the existing member management panel from the sharing submenu', async () => {
  state.host.mockResolvedValue({ available: true, detail: { sharedTaskId: 'share', sessionId: 'task', status: 'active', title: 'Task', guests: [], memberLabels: [], hostDeviceId: 'device' } });
  render(<Harness />); openMenu(); await openSharingSubmenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'manageMembers' }));
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByRole('button', { name: 'invite' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(state.account).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'close' }));
  expect(state.rowClick).not.toHaveBeenCalled();
});

it.each([false, true])('copies an invitation for the correct host (remote: %s)', async remote => {
  const api = remote ? state.invoke : state.host;
  api.mockImplementation(async (...args) => (remote ? args[2][0] : args[0]).action === 'invite'
    ? { invitation: 'test-invitation' }
    : { available: true, detail: { sharedTaskId: 'share', status: 'active' } });
  render(<Harness target={{ ...session, deviceLinkDeviceId: remote ? 'own-computer' : undefined }} />);
  openMenu(); await openSharingSubmenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'invite' }));
  await waitFor(() => expect(state.writeClipboard).toHaveBeenCalledWith('test-invitation'));
  expect(toast.success).toHaveBeenCalledWith('invitationCopied');
  if (remote) expect(state.invoke).toHaveBeenCalledWith('own-computer', 'maker:shared-task', [{ action: 'invite', sharedTaskId: 'share' }]);
  else expect(state.host).toHaveBeenCalledWith({ action: 'invite', sharedTaskId: 'share' });
  expect(state.rowClick).not.toHaveBeenCalled();
});

it('does not copy a late invitation after the account changes', async () => {
  let finish!: (value: { invitation: string }) => void;
  state.host.mockImplementation(async command => command.action === 'invite'
    ? new Promise(resolve => { finish = resolve; })
    : { available: true, detail: { sharedTaskId: 'share', status: 'active' } });
  render(<Harness />); openMenu(); await openSharingSubmenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'invite' }));
  setDataOwnerGeneration('other-account');
  await act(async () => finish({ invitation: 'old-account-invitation' }));
  expect(state.writeClipboard).not.toHaveBeenCalled();
});
it('copies the public link and joining instructions from the quick sharing submenu', async () => {
  const invitationLink = 'https://relay.example.test/shared-task/join#' + 'A'.repeat(43);
  state.host.mockImplementation(async command => command.action === 'invite'
    ? { invitation: 'A'.repeat(43), invitationLink }
    : { available: true, detail: { sharedTaskId: 'share', status: 'active', title: 'Shared task' } });
  render(<Harness />); openMenu(); await openSharingSubmenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'invite' }));
  await waitFor(() => expect(state.writeClipboard).toHaveBeenCalledWith(`Join Shared task\n${invitationLink}\nOpen Cindy on mobile.`));
});

it('reports clipboard failure separately and allows retrying', async () => {
  state.host.mockImplementation(async command => command.action === 'invite'
    ? { invitation: 'test-invitation' }
    : { available: true, detail: { sharedTaskId: 'share', status: 'active' } });
  state.writeClipboard.mockRejectedValueOnce(new Error('clipboard unavailable'));
  render(<Harness />); openMenu(); await openSharingSubmenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'invite' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('invitationCopyFailed'));
  await waitFor(() => expect(screen.getByRole('menuitem', { name: 'invite' }).getAttribute('aria-disabled')).not.toBe('true'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'invite' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('invitationCopied'));
});

it('leaves the confirmed shared peer without calling host management', async () => {
  const peer = sharedTaskHostPeer('share', 'device');
  render(<Harness target={{ ...session, deviceLinkDeviceId: peer }} />); openMenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'leaveShort' }));
  fireEvent.click(screen.getByRole('button', { name: 'leaveShort' }));
  await waitFor(() => expect(state.removeDevice).toHaveBeenCalledWith(peer));
  expect(state.account).toHaveBeenCalledWith({ action: 'leave', sharedTaskId: 'share' });
  expect(state.closeLink).toHaveBeenCalledWith(peer);
  expect(state.host).not.toHaveBeenCalled();
});

it('does not submit a confirmation from an old account', async () => {
  render(<Harness target={{ ...session, deviceLinkDeviceId: sharedTaskHostPeer('share', 'device') }} />); openMenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'leaveShort' }));
  setDataOwnerGeneration('other-account');
  fireEvent.click(screen.getByRole('button', { name: 'leaveShort' }));
  expect(state.account).not.toHaveBeenCalled();
});

it('does not reopen custom snooze after remote write access recovers', async () => {
  const target = { ...session, deviceLinkDeviceId: 'device-b' } as Session;
  const view = render(<Harness target={target} snooze />);
  openMenu();
  fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'snooze' }), { key: 'ArrowRight' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'custom' }));
  await screen.findByRole('alertdialog');
  view.rerender(<Harness target={target} snooze blocked />);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  view.rerender(<Harness target={target} snooze />);
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('allows snooze when writeBlocked with offline inbox opt-in, while keeping other owner actions disabled', async () => {
  const target = { ...session, deviceLinkDeviceId: 'device-offline', deviceLinkConnectionStatus: 'disconnected' } as Session;
  render(<Harness target={target} blocked snooze allowSnoozeWhenWriteBlocked />);
  openMenu();
  const snoozeTrigger = await screen.findByRole('menuitem', { name: 'snooze' });
  expect(snoozeTrigger.getAttribute('aria-disabled')).not.toBe('true');
  for (const name of ['pin', 'rename', 'archived', 'delete', 'openInNewWindow']) {
    expect(screen.getByRole('menuitem', { name }).getAttribute('aria-disabled')).toBe('true');
  }
  fireEvent.keyDown(snoozeTrigger, { key: 'ArrowRight' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'custom' }));
  expect(await screen.findByRole('alertdialog')).toBeTruthy();
});

it('keeps snooze hidden for shared-task guests even when offline snooze opt-in is passed', () => {
  const target = { ...session, deviceLinkDeviceId: sharedTaskHostPeer('share', 'device-offline') } as Session;
  render(<Harness target={target} blocked snooze allowSnoozeWhenWriteBlocked />);
  openMenu();
  expect(screen.queryByRole('menuitem', { name: 'snooze' })).toBeNull();
});

it('enables unarchive when writeBlocked for an offline-completed task while keeping delete disabled', () => {
  const target = {
    ...session,
    status: 'archived',
    deviceLinkDeviceId: 'device-offline',
    deviceLinkConnectionStatus: 'disconnected',
  } as Session;
  render(<Harness target={target} blocked allowUnarchiveWhenWriteBlocked />);
  openMenu();
  const unarchiveItem = screen.getByRole('menuitem', { name: 'unarchive' });
  expect(unarchiveItem.getAttribute('aria-disabled')).not.toBe('true');
  expect(screen.getByRole('menuitem', { name: 'delete' }).getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(unarchiveItem);
  expect(state.unarchive).toHaveBeenCalledTimes(1);
});

it('收件箱菜单完成与归档是单独操作，任务运行中不可完成或稍后处理', () => {
  const view = render(<Harness inbox snooze working />);
  openMenu();
  expect(screen.queryByRole('menuitem', { name: 'snooze' })).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'complete' }).getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('menuitem', { name: 'archived' }).getAttribute('aria-disabled')).toBe('true');
  view.rerender(<Harness inbox snooze />);
  fireEvent.click(screen.getByRole('menuitem', { name: 'complete' }));
  expect(state.complete).toHaveBeenCalledOnce();
});

it('本人共享中的任务在顶部收件箱菜单里禁用完成和归档', async () => {
  state.host.mockResolvedValue({ available: true, detail: { sharedTaskId: 'share', status: 'active', sessionId: 'task' } });
  render(<Harness inbox />);
  openMenu();
  await screen.findByRole('menuitem', { name: 'manageSharing' });
  expect(screen.getByRole('menuitem', { name: 'complete' }).getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('menuitem', { name: 'archived' }).getAttribute('aria-disabled')).toBe('true');
});

const projectSnapshot = (settingsVersion: number): HostProjectAliasesSnapshot => ({
  aliases: [], platform: 'darwin', settingsVersion,
});
const projectTask = { ...session, workspaceKind: 'project', workingDir: '/repo' } as Session;

it('opens project settings from its own group above archive and delete', async () => {
  projectInfo.local = projectSnapshot(6);
  render(<Harness target={projectTask} />);
  const more = screen.getByRole('button', { name: 'More' });
  openMenu();
  expect(labels().slice(-4)).toEqual(['openInNewWindow', 'projectSettings', 'archived', 'delete']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'projectSettings' }));
  const dialog = await screen.findByRole('dialog', { name: 'project settings task' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close project settings' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(more));
  expect(state.rowClick).not.toHaveBeenCalled();
});

it('limits project settings to supported local owners and rejects device links even with a newer snapshot', () => {
  const visible = (target: Session) => {
    render(<Harness target={target} />);
    openMenu();
    const shown = labels().includes('projectSettings');
    cleanup();
    return shown;
  };
  projectInfo.local = projectSnapshot(5);
  expect(visible(projectTask)).toBe(false);
  projectInfo.local = projectSnapshot(6);
  expect(visible({ ...projectTask, workspaceKind: 'dialogue' } as Session)).toBe(false);
  const remoteTask = { ...projectTask, deviceLinkDeviceId: 'own-computer' };
  expect(visible(remoteTask)).toBe(false);
  projectInfo.remote.set('own-computer', projectSnapshot(10));
  expect(visible(remoteTask)).toBe(false);
  expect(visible({ ...projectTask, workingDir: null })).toBe(false);
  expect(visible({ ...projectTask, workingDir: '/owners/me/bots/bot-id/workspace' })).toBe(false);
  expect(visible({ ...projectTask, remoteHostId: 'known-ssh' })).toBe(true);
  const guestPeer = sharedTaskGuestPeer('share', 'member', 'device');
  projectInfo.remote.set(guestPeer, projectSnapshot(10));
  expect(visible({ ...projectTask, deviceLinkDeviceId: guestPeer })).toBe(false);
});

it('does not open project settings in a read-only task menu', async () => {
  projectInfo.local = projectSnapshot(6);
  render(<Harness target={projectTask} blocked />);
  await act(async () => openMenu());
  expect(labels()).not.toContain('projectSettings');
});
