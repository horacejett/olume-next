// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { ImChatSettingsList, ImChatSettingsView } from '../../../../shared/imChatSettings';

const state = vi.hoisted(() => ({
  error: vi.fn(),
  list: vi.fn(),
  set: vi.fn(),
  resume: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock('react-i18next', () => {
  const t = (key: string, opts?: { name?: string; count?: number; total?: number }) =>
    opts?.name ? `${key}:${opts.name}` : opts?.count !== undefined ? `${key}:${opts.count}`
      : opts?.total !== undefined ? `${key}:${opts.total}` : key;
  return { useTranslation: () => ({ t, i18n: { exists: () => true } }) };
});
vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm: state.confirm }),
}));
vi.mock('@/lib/toast', () => ({ toast: { error: state.error } }));

import { ImChatSettingsCard } from '../ImChatSettingsSection';

const FOLLOWING: ImChatSettingsView = {
  chatId: 'oc_group1',
  kind: 'group',
  name: '项目群',
  avatarUrl: null,
  receiveTopicVideos: false,
  project: null,
  route: null,
  permissionMode: null,
  members: false,
  membersPaused: false,
  memberLimit: 10,
};

function listOf(chats: ImChatSettingsView[]): ImChatSettingsList {
  return { channel: 'feishu', connected: true, source: 'remote', listError: null, chats, projects: [], channelProject: null };
}

beforeEach(() => {
  vi.resetAllMocks();
  setDataOwnerGeneration('owner-a');
  Element.prototype.scrollIntoView = vi.fn();
  state.list.mockResolvedValue(listOf([FOLLOWING]));
  state.set.mockImplementation(async (_channel: string, chatId: string, patch: Record<string, unknown>) => ({
    ...FOLLOWING,
    chatId,
    avatarUrl: null,
    route: (patch.route as ImChatSettingsView['route']) ?? null,
    permissionMode: (patch.permissionMode as ImChatSettingsView['permissionMode']) ?? null,
    receiveTopicVideos: patch.receiveTopicVideos === true,
    members: patch.members === true,
  }));
  vi.stubGlobal('electronAPI', { maker: { imChatSettingsList: state.list, imChatSettingsSet: state.set } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function expandCard() {
  render(<ImChatSettingsCard channel="feishu" />);
  await screen.findByRole('group', { name: 'settings.imBot.chats.title' });
}

async function openGroup() {
  await expandCard();
  fireEvent.click(await screen.findByRole('button', { name: 'settings.imBot.chats.expandAria:项目群' }));
  await screen.findByRole('checkbox', { name: /topicVideos.label/ });
}

it('单独设置过的群排在前面; 不搜索时先显示 20 个, 搜索时全部可找', async () => {
  const following = Array.from({ length: 21 }, (_, index) => ({
    ...FOLLOWING,
    chatId: `oc_follow${index}`,
    name: `跟随群${index}`,
    avatarUrl: null,
  }));
  state.list.mockResolvedValue(
    listOf([...following, { ...FOLLOWING, chatId: 'oc_custom', name: '单独群', receiveTopicVideos: true }]),
  );
  await expandCard();

  const group = await screen.findByRole('group', { name: 'settings.imBot.chats.title' });
  const rows = within(group).getAllByRole('button', { name: /expandAria/ });
  expect(rows[0]!.getAttribute('aria-label')).toBe('settings.imBot.chats.expandAria:单独群');
  expect(rows).toHaveLength(20);
  expect(screen.getByText('settings.imBot.chats.shownHint:22')).toBeTruthy();

  fireEvent.change(screen.getByLabelText('settings.imBot.chats.searchLabel'), { target: { value: '跟随群20' } });
  expect(await screen.findByRole('button', { name: 'settings.imBot.chats.expandAria:跟随群20' })).toBeTruthy();
});

it('话题引用视频默认关闭，只保存当前飞书群的选择', async () => {
  state.list.mockResolvedValue(listOf([{ ...FOLLOWING, receiveTopicVideos: false }]));
  await openGroup();
  const toggle = () => screen.getByRole('checkbox', { name: /topicVideos.label/ }) as HTMLInputElement;
  expect(toggle().checked).toBe(false);
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle().checked).toBe(true));
  expect(state.set).toHaveBeenCalledExactlyOnceWith('feishu', 'oc_group1', { receiveTopicVideos: true }, '项目群');
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle().checked).toBe(false));
});

it.each([null, 'companion-a'])('名单读取失败但有已知群时, 群、失败说明和刷新都保留（BOT %s）', async (companionId) => {
  state.list.mockResolvedValue({ ...listOf([FOLLOWING]), source: 'local', listError: 'permission' });
  render(<ImChatSettingsCard channel="feishu" companionId={companionId} />);

  expect(await screen.findByText('项目群')).toBeTruthy();
  expect(screen.getByText('settings.imBot.chats.listPermission')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'settings.imBot.chats.refresh' })).toBeTruthy();
  expect(screen.queryByText('settings.imBot.chats.empty')).toBeNull();
});


it.each(['wecom', 'feishu'] as const)('旧版预加载只允许撤销 %s 已保存的授权', async channel => {
  state.list.mockResolvedValue({ ...listOf([{ ...FOLLOWING, members: true, membersPaused: true }]), channel });
  render(<ImChatSettingsCard channel={channel} companionId="bot-1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'settings.imBot.chats.expandAria:项目群' }));
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'settings.imBot.chats.members.revoke' }));
  await screen.findByText('settings.imBot.chats.members.ownerOnly');
  expect(state.set).toHaveBeenCalledExactlyOnceWith(channel, 'oc_group1', { members: false }, '项目群');
  expect(screen.queryByRole('button', { name: /expandAria/ })).toBeNull();
});

it.each(['wecom', 'feishu'] as const)('%s 可对当前群显式授权、恢复和撤销，不更改其他设置', async channel => {
  vi.stubGlobal('electronAPI', { maker: {
    imChatSettingsList: state.list, imChatSettingsSet: state.set, imChatSettingsResumeMembers: state.resume,
  } });
  state.list.mockResolvedValue({ ...listOf([FOLLOWING]), channel });
  render(<ImChatSettingsCard channel={channel} companionId="bot-1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'settings.imBot.chats.expandAria:项目群' }));
  await screen.findByRole('checkbox', { name: /members.label/ });
  const toggle = () => screen.getByRole('checkbox', { name: /members.label/ }) as HTMLInputElement;
  expect(toggle().checked).toBe(false);
  expect(state.set).not.toHaveBeenCalled();
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle().checked).toBe(true));
  expect(state.set).toHaveBeenCalledExactlyOnceWith(channel, 'oc_group1', { members: true }, '项目群');
  state.list.mockResolvedValue({ ...listOf([{ ...FOLLOWING, members: true, membersPaused: true }]), channel });
  fireEvent.click(screen.getByRole('button', { name: 'settings.imBot.chats.refresh' }));
  state.resume.mockResolvedValue({ ...FOLLOWING, members: true });
  fireEvent.click(await screen.findByRole('button', { name: 'settings.imBot.chats.members.resume' }));
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  expect(state.resume).toHaveBeenCalledExactlyOnceWith(channel, 'oc_group1', '项目群');
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle().checked).toBe(false));
  expect(state.set).toHaveBeenLastCalledWith(channel, 'oc_group1', { members: false }, '项目群');
});

async function pick(combobox: HTMLElement, label: string | RegExp) {
  fireEvent.keyDown(combobox, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('option', { name: label }));
}

it('没开放成员提问时不显示上限; 调高直接保存, 设为不限先确认', async () => {
  vi.stubGlobal('electronAPI', { maker: {
    imChatSettingsList: state.list, imChatSettingsSet: state.set, imChatSettingsResumeMembers: state.resume,
  } });
  const limitName = 'settings.imBot.chats.members.limit.label';
  await openGroup();
  expect(screen.queryByRole('combobox', { name: limitName })).toBeNull();

  cleanup();
  state.list.mockResolvedValue(listOf([{ ...FOLLOWING, members: true }]));
  state.set.mockImplementation(async (_channel: string, _chatId: string, patch: Partial<ImChatSettingsView>) => ({
    ...FOLLOWING, members: true, ...patch,
  }));
  await openGroup();
  const limit = screen.getByRole('combobox', { name: limitName });
  fireEvent.keyDown(limit, { key: 'Enter' });
  fireEvent.click((await screen.findAllByRole('option'))[2]!);
  await waitFor(() => expect(state.set).toHaveBeenCalledExactlyOnceWith('feishu', 'oc_group1', { memberLimit: 50 }, '项目群'));
  expect(state.confirm).not.toHaveBeenCalled();

  state.confirm.mockResolvedValueOnce(false);
  await pick(limit, 'settings.imBot.chats.members.limit.unlimited');
  await waitFor(() => expect(state.confirm).toHaveBeenCalledTimes(1));
  expect(state.set).toHaveBeenCalledTimes(1);

  state.confirm.mockResolvedValueOnce(true);
  await pick(limit, 'settings.imBot.chats.members.limit.unlimited');
  await waitFor(() => expect(state.set).toHaveBeenLastCalledWith('feishu', 'oc_group1', { memberLimit: 0 }, '项目群'));
  expect(await screen.findByText('settings.imBot.chats.members.guardUnlimited')).toBeTruthy();
});

it('确认不限次数时切换 BOT，不把旧窗口的确认写入同名群', async () => {
  vi.stubGlobal('electronAPI', { maker: {
    imChatSettingsList: state.list, imChatSettingsSet: state.set, imChatSettingsResumeMembers: state.resume,
  } });
  state.list.mockResolvedValue(listOf([{ ...FOLLOWING, members: true }]));
  let finish!: (ok: boolean) => void;
  state.confirm.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = render(<ImChatSettingsCard channel="feishu" companionId="bot-1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'settings.imBot.chats.expandAria:项目群' }));
  await pick(await screen.findByRole('combobox'), 'settings.imBot.chats.members.limit.unlimited');
  await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
  view.rerender(<ImChatSettingsCard channel="feishu" companionId="bot-2" />);
  await screen.findByText('项目群');
  await act(async () => finish(true));
  expect(state.set).not.toHaveBeenCalled();
});

it('旧端未返回视频开关时不提供操作，忽略非群记录', async () => {
  state.list.mockResolvedValue(listOf([
    { ...FOLLOWING, receiveTopicVideos: undefined },
    { ...FOLLOWING, kind: 'dm', chatId: '@dm', name: '私聊' },
  ]));
  await expandCard();
  expect(screen.getByText('项目群')).toBeTruthy();
  expect(screen.queryByText('私聊')).toBeNull();
  expect(screen.queryByRole('button', { name: /expandAria/ })).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('刷新时禁止保存，保存时禁止刷新或重复提交，失败后重新读取', async () => {
  await openGroup();
  const cb = () => screen.getByRole('checkbox') as HTMLInputElement;
  const refresh = () => screen.getByRole('button', { name: 'settings.imBot.chats.refresh' }) as HTMLButtonElement;
  let read!: (data: ImChatSettingsList) => void;
  state.list.mockReturnValueOnce(new Promise(resolve => { read = resolve; }));
  fireEvent.click(refresh());
  expect(cb().disabled).toBe(true);
  expect(state.list).toHaveBeenLastCalledWith('feishu', { refresh: true, summary: true });
  await act(async () => read(listOf([FOLLOWING])));
  let fail!: () => void;
  state.set.mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error('PRECONDITION_FAILED')); }));
  fireEvent.click(cb());
  expect(cb().disabled).toBe(true);
  expect(refresh().disabled).toBe(true);
  fireEvent.click(refresh());
  expect(state.list).toHaveBeenCalledTimes(2);
  await act(async () => fail());
  expect(state.error).toHaveBeenCalledWith('settings.imBot.chats.saveFailed');
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(refresh());
  await screen.findByText('项目群');
  expect(state.list).toHaveBeenCalledTimes(3);
});

it('切换 BOT，忽略旧群列表；切换账号，忽略旧保存失败', async () => {
  let oldRead!: (data: ImChatSettingsList) => void;
  state.list.mockReturnValueOnce(new Promise(resolve => { oldRead = resolve; }));
  const ui = render(<ImChatSettingsCard channel="feishu" companionId="bot-a" />);
  expect(screen.queryByRole('checkbox')).toBeNull();
  ui.rerender(<ImChatSettingsCard channel="feishu" companionId={null} />);
  fireEvent.click(await screen.findByRole('button', { name: 'settings.imBot.chats.expandAria:项目群' }));
  await act(async () => oldRead(listOf([{ ...FOLLOWING, name: '旧群' }])));
  expect(screen.queryByText('旧群')).toBeNull();
  let fail!: () => void;
  state.set.mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error('stale')); }));
  fireEvent.click(await screen.findByRole('checkbox'));
  state.list.mockResolvedValue(listOf([{ ...FOLLOWING, name: '新群' }]));
  act(() => setDataOwnerGeneration('owner-b'));
  await screen.findByText('新群');
  await act(async () => fail());
  expect(screen.queryByText('项目群')).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(state.error).not.toHaveBeenCalled();
});

it('专窗和旧预加载均不显示群设置或调用读取', () => {
  vi.stubGlobal('electronAPI', { ...window.electronAPI, hostClientMode: true });
  const view = render(<ImChatSettingsCard channel="feishu" />);
  expect(view.container.childElementCount).toBe(0);
  vi.stubGlobal('electronAPI', { maker: {} });
  view.rerender(<ImChatSettingsCard channel="wecom" />);
  expect(view.container.childElementCount).toBe(0);
  expect(state.list).not.toHaveBeenCalled();
});
