import type { TFunction } from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import { buildSearchTaskMenuHandlers } from '../searchTaskMenuBridge';

const mocks = vi.hoisted(() => ({
  patch: vi.fn(), remotePatch: vi.fn(), sharedCheck: vi.fn(), preflight: vi.fn(), epoch: vi.fn(),
}));

vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  remoteProjectsStore: {
    getSessionDeviceId: () => 'other',
    getDeviceIds: () => ['host', 'other'],
    getDeviceLifecycleEpoch: mocks.epoch,
    captureSessionRead: () => () => true,
    applyPatch: mocks.remotePatch,
  },
}));
vi.mock('@/lib/toast', () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn() }) }));
vi.mock('@/lib/sessionService', () => ({ patchMeta: mocks.patch }));
vi.mock('../../lib/taskArchiveSharing', () => ({ canArchiveUnsharedTask: mocks.sharedCheck }));
vi.mock('@/lib/worktreeRemovalWarning', () => ({ fetchDirtyWorktreeForRemoval: mocks.preflight }));

const local = { id: 'same', title: 'Task', status: 'active', source: 'desktop' } as Session;
const remote: Session = { ...local, deviceLinkDeviceId: 'host', deviceLinkConnectionStatus: 'connected' };
const host = { kind: 'device-link', deviceId: 'host' };

function harness() {
  const commands = {
    authMode: 'cloud' as const,
    t: ((key: string) => key) as unknown as TFunction,
    patchLocal: vi.fn(), promotePin: vi.fn().mockResolvedValue(undefined),
    moveSession: vi.fn(), viewedSessionId: local.id, attachedSessionIds: new Set(['same']),
    sharedRowKeys: new Set<string>(), archiveSearchTask: vi.fn().mockResolvedValue('handled'),
    runSessionAction: vi.fn().mockResolvedValue(true), confirmDialog: vi.fn().mockResolvedValue(true),
    resolveSessionRemovalRedirect: vi.fn(),
  };
  return { commands, ...buildSearchTaskMenuHandlers(commands) };
}

beforeEach(() => {
  vi.clearAllMocks();
  setDataOwnerGeneration('test-a');
  mocks.sharedCheck.mockResolvedValue(true);
  mocks.preflight.mockResolvedValue(true);
  mocks.epoch.mockReturnValue(1);
});

describe('搜索菜单使用已加载的设备与任务', () => {
  it('同 ID 重命名和置顶显式指定来源，远端不写本机排序', async () => {
    const { commands, onRename, onTogglePin } = harness();
    await onRename('same', 'new', local);
    await onTogglePin('same', false, remote);
    expect(mocks.patch).toHaveBeenNthCalledWith(1, 'same', { title: 'new' }, { kind: 'local' });
    expect(mocks.patch).toHaveBeenNthCalledWith(2, 'same', { pinnedAt: expect.any(String) }, host);
    expect(commands.patchLocal).toHaveBeenCalledOnce();
    expect(commands.promotePin).not.toHaveBeenCalled();
    expect(mocks.remotePatch).toHaveBeenCalledWith('host', 'same', { pinnedAt: expect.any(String) });
  });

  it('远端写入失败返回 false，重试命中同一台设备', async () => {
    const { commands, onTogglePin } = harness();
    mocks.patch.mockRejectedValueOnce(new Error('offline'));
    expect(await onTogglePin('same', true, remote)).toBe(false);
    expect(mocks.remotePatch).not.toHaveBeenCalled();
    expect(await onTogglePin('same', true, remote)).toBe(true);
    expect(mocks.patch).toHaveBeenLastCalledWith('same', { pinnedAt: null }, host);
    expect(commands.patchLocal).not.toHaveBeenCalled();
  });

  it('缺失、错行、离线和 Worker 任务均不执行写入，只有本机普通任务允许移动', async () => {
    const { commands, onRename, onTogglePin, onMoveSession, onAction } = harness();
    const rows: (Session | undefined)[] = [undefined, { ...local, id: 'other' },
      { ...remote, deviceLinkConnectionStatus: 'disconnected' }, { ...local, orcaRole: 'worker' }];
    for (const row of rows) {
      await onRename('same', 'new', row);
      await onTogglePin('same', false, row);
      await onMoveSession?.('same', { kind: 'newProject' }, row);
      await onAction('same', 'delete', row);
    }
    for (const row of [remote, { ...local, remoteHostId: 'ssh' }, local]) {
      await onMoveSession?.('same', { kind: 'dialogue' }, row);
    }
    expect(commands.moveSession).toHaveBeenCalledOnce();
    expect(commands.moveSession).toHaveBeenCalledWith(local, { kind: 'dialogue' });
    expect(mocks.patch).not.toHaveBeenCalled();
    expect(mocks.sharedCheck).not.toHaveBeenCalled();
  });

  it.each(['archive', 'unarchive'] as const)('远端 %s 复用任务预检，不归入本机的接管状态或活动页', async action => {
    const { commands, onAction } = harness();
    await onAction('same', action, remote);
    expect(commands.archiveSearchTask).toHaveBeenCalledWith(expect.objectContaining({
      session: remote, statusWriteTarget: host, action, activeSessionId: null, attached: false,
    }));
  });

  it('删除取消、写入失败和成功分别处理，只有成功才通知菜单', async () => {
    const { commands, onAction } = harness();
    const success = vi.fn();
    commands.confirmDialog.mockResolvedValueOnce(false);
    await onAction('same', 'delete', remote, success);
    expect(mocks.preflight).toHaveBeenCalledWith('same', 'host');
    expect(commands.confirmDialog).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('dirtyWorktreeWarning'),
    }));
    expect(commands.runSessionAction).not.toHaveBeenCalled();
    commands.runSessionAction.mockResolvedValueOnce(undefined);
    await onAction('same', 'delete', remote, success);
    expect(success).not.toHaveBeenCalled();
    await onAction('same', 'delete', remote, success);
    expect(commands.runSessionAction).toHaveBeenLastCalledWith('same', 'delete', expect.objectContaining({
      statusWriteTarget: host, activeSessionId: null, fromSearchResult: true,
    }));
    expect(success).toHaveBeenCalledOnce();
  });

  it.each(['owner', 'device'])('确认期间切换 %s 丢弃旧命令', async change => {
    const { commands, onAction } = harness();
    commands.confirmDialog.mockImplementationOnce(async () => {
      if (change === 'owner') setDataOwnerGeneration('test-b');
      else mocks.epoch.mockReturnValue(2);
      return true;
    });
    await onAction('same', 'delete', remote);
    expect(commands.runSessionAction).not.toHaveBeenCalled();
  });

  it('共享任务以及无法复核共享状态的任务不触发归档或删除', async () => {
    const { commands, onAction } = harness();
    commands.sharedRowKeys.add('host:same');
    await onAction('same', 'delete', remote);
    mocks.sharedCheck.mockResolvedValueOnce(false);
    await onAction('same', 'archive', local);
    expect(commands.confirmDialog).not.toHaveBeenCalled();
    expect(commands.archiveSearchTask).not.toHaveBeenCalled();
  });
});
