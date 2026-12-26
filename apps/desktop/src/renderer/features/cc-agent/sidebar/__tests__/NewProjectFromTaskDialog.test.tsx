// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import { useTaskProjectMove } from '../useTaskProjectMove';
import { NewProjectFromTaskDialog } from '../NewProjectFromTaskDialog';

vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
const actions = vi.hoisted(() => ({ refresh: vi.fn(async () => {}), warn: vi.fn(), fail: vi.fn() }));
vi.mock('@/hooks/useProjectPickerOptions', () => ({ useProjectPickerOptions: () => [] }));
vi.mock('@/lib/recentWorkdirsStore', () => ({ recentWorkdirsStore: { forceRefresh: actions.refresh } }));
vi.mock('@/lib/toast', () => ({ toast: { warning: actions.warn, error: actions.fail, success: vi.fn() } }));
vi.mock('@/lib/makerChatStore', () => ({
  makerChatStore: { getRunningSnapshot: () => new Map([['task', { isRunning: true }]]) },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('replaces the raised project form with the running-task question and restores the draft on cancel', async () => {
  const create = vi.fn();
  vi.stubGlobal('electronAPI', {
    createProjectFromTask: {
      prepare: vi.fn().mockResolvedValue({
        suggestedName: 'Suggested',
        root: { path: '/projects', source: 'setting', exists: true },
        movesFiles: false,
      }),
      create,
    },
  });
  const onOpenChange = vi.fn();
  render(
    <ConfirmDialogProvider>
      <NewProjectFromTaskDialog task={{ id: 'task' }} onOpenChange={onOpenChange} onCreated={vi.fn()} />
    </ConfirmDialogProvider>,
  );
  await screen.findByDisplayValue('Suggested');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My project' } });
  fireEvent.click(screen.getByRole('button', { name: 'ccAgent.sidebar.newProjectDialog.create' }));
  const question = await screen.findByRole('alertdialog');
  expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  expect(within(question).getByRole('button', { name: 'taskMove.running.wait' })).toBeTruthy();
  fireEvent.keyDown(question, { key: 'Escape' });
  expect(await screen.findByDisplayValue('My project')).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
});

function mountTask() {
  const patch = vi.fn();
  const expand = vi.fn();
  const resolveSession = vi.fn(async () => ({ attached: false }));
  const prepare = vi.fn(async () => ({
    suggestedName: '周报',
    root: { path: '/projects', source: 'setting', exists: true },
    movesFiles: true,
  }));
  const chooseParent = vi.fn<() => Promise<string | null>>(async () => null);
  const create = vi.fn(async () => ({
    workingDir: '/picked/新周报', session: { workingDir: '/picked/新周报', projectDir: null }, movedEntries: 2,
  }));
  const move = vi.fn(async () => ({ workingDir: '/project', workspaceKind: 'project' }));
  vi.stubGlobal('electronAPI', { binding: { resolveSession }, createProjectFromTask: { prepare, chooseParent, create, move } });
  const local = { id: 'local', workspaceKind: 'dialogue', workingDir: '/managed' } as Session;
  function Entry() {
    const { moveSession, projectDialog } = useTaskProjectMove(patch, new Set(), expand);
    return (
      <>
        <button onClick={() => void moveSession(local, { kind: 'newProject' })}>新建</button>
        <button onClick={() => void moveSession(local, { kind: 'browseProject' })}>选目录</button>
        <button onClick={() => void moveSession(local, { kind: 'project', workingDir: '/project' })}>移入</button>
        <button onClick={() => void moveSession(local, { kind: 'dialogue' })}>移回对话</button>
        <button onClick={() => void moveSession({ ...local, deviceLinkDeviceId: 'remote' }, { kind: 'newProject' })}>远端</button>
        {projectDialog}
      </>
    );
  }
  render(<ConfirmDialogProvider><Entry /></ConfirmDialogProvider>);
  return { patch, expand, resolveSession, prepare, chooseParent, create, move };
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const field = 'ccAgent.sidebar.newProjectDialog.';

it('从已有任务切换项目位置，同名冲突保留内容，改名后只按本机确认结果更新', async () => {
  const { prepare, chooseParent, create, patch, expand } = mountTask();
  click('新建');
  const input = await screen.findByDisplayValue('周报');
  expect(screen.getByText(field + 'descriptionMoveFiles')).toBeTruthy();
  chooseParent.mockResolvedValueOnce('/picked');
  click(field + 'changeLocation');
  fireEvent.click(await screen.findByRole('checkbox'));
  create.mockRejectedValueOnce(new Error('[ALREADY_EXISTS] exists'));
  click(field + 'create');
  await screen.findByText(field + 'nameTaken');
  expect(patch).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: ' 新周报 ' } });
  click(field + 'create');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenLastCalledWith({ sessionId: 'local', parentDir: '/picked', name: '新周报', remember: true });
  expect(patch).toHaveBeenCalledWith('local', { workingDir: '/picked/新周报', projectDir: null, workspaceKind: 'project' });
  expect(expand).toHaveBeenCalledWith('/picked/新周报');
  expect(actions.refresh).toHaveBeenCalledOnce();
});

it('取消选目录和写入失败均保留归属，成功移入后可移回对话并保留原目录', async () => {
  const { move, patch, expand, chooseParent } = mountTask();
  click('选目录');
  await waitFor(() => expect(chooseParent).toHaveBeenCalledOnce());
  expect(move).not.toHaveBeenCalled();
  move.mockRejectedValueOnce(new Error('busy'));
  click('移入');
  await waitFor(() => expect(actions.fail).toHaveBeenCalledOnce());
  expect(patch).not.toHaveBeenCalled();
  click('移入');
  await waitFor(() => expect(expand).toHaveBeenCalledWith('/project'));
  expect(move).toHaveBeenCalledWith('local', '/project');
  move.mockResolvedValueOnce({ workingDir: '/project', workspaceKind: 'dialogue' });
  click('移回对话');
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  expect(move).toHaveBeenLastCalledWith('local', null);
  expect(patch).toHaveBeenLastCalledWith('local', { workingDir: '/project', projectDir: null, workspaceKind: 'dialogue' });
  expect(actions.refresh).toHaveBeenCalledOnce();
});

it('远端任务、接管中和接管状态不可用均不触发本机写入', async () => {
  const { resolveSession, prepare, move } = mountTask();
  click('远端');
  expect(resolveSession).not.toHaveBeenCalled();
  resolveSession.mockResolvedValueOnce({ attached: true }).mockRejectedValueOnce(new Error('offline'));
  click('新建');
  click('移入');
  await waitFor(() => expect(actions.warn).toHaveBeenCalledTimes(3));
  expect(prepare).not.toHaveBeenCalled();
  expect(move).not.toHaveBeenCalled();
});

it('切换账户后关闭旧草稿，选目录的迟到结果不能触发移动', async () => {
  const { chooseParent, move, create } = mountTask();
  click('新建');
  await screen.findByDisplayValue('周报');
  act(() => setDataOwnerGeneration('second'));
  expect(screen.queryByRole('dialog')).toBeNull();
  chooseParent.mockImplementationOnce(async () => {
    setDataOwnerGeneration('third');
    return '/other';
  });
  click('选目录');
  await waitFor(() => expect(chooseParent).toHaveBeenCalledOnce());
  expect(move).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});
