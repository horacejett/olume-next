// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { PersonalReplyTargetChannel, PersonalReplyTargetState } from '../../../../shared/botImConnection';
import { FeishuBotSection } from '../FeishuBotSection';
import { WecomBotSection } from '../WecomBotSection';
import { imBotSettings } from '../ImBotSection.settings-search';

const mock = vi.hoisted(() => ({
  error: vi.fn(),
  bots: [
    { id: 'bot-a', name: '巡检', description: '设备', status: 'active' },
    { id: 'bot-b', name: '维修', description: '工单', status: 'active' },
    { id: 'inactive', name: '已停用', description: '', status: 'disabled' },
  ],
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, data?: { name?: string }) => key + (data?.name || '') }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/lib/toast', () => ({ toast: { error: mock.error } }));
vi.mock('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => true }));
vi.mock('@/components/ui/confirm-dialog-provider', () => ({ useConfirmDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('@/features/bots/botStore', () => ({ useBotProfiles: () => mock.bots, ensureBotProfilesLoaded: async () => mock.bots }));
vi.mock('@/features/bots/BotAvatar', () => ({ BotAvatar: () => null }));
vi.mock('@/features/bots/BotRosterView', () => ({
  BotRosterView: ({ onCreated }: { onCreated: (bot: { id: string }) => void }) =>
    <button onClick={() => onCreated({ id: 'new' })}>create</button>,
}));
vi.mock('../FeishuBotNotificationSection', () => ({ FeishuBotNotificationSection: () => null }));
vi.mock('../ImDefaultSettingsSection', () => ({ ImDefaultSettingsSection: () => <div>defaults</div> }));
vi.mock('../ImChannelSettingsCard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ImChannelSettingsCard')>()),
  useImChannelSettingsSummary: () => [null, vi.fn()],
}));

const listeners = new Set<(state: PersonalReplyTargetState) => void>();
const get = vi.fn(async ({ channel }: { channel: PersonalReplyTargetChannel }): Promise<PersonalReplyTargetState> =>
  ({ channel, companionBotId: null }));
const set = vi.fn(async (state: PersonalReplyTargetState) => state);
const api = {
  getPersonalReplyTarget: get,
  setPersonalReplyTarget: set,
  onPersonalReplyTargetChanged(listener: (state: PersonalReplyTargetState) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
const updates = new Set<(state: { status: { kind: string }; botId: string }) => void>();
const wecomBot = {
  getStatus: vi.fn(async (): Promise<unknown> => ({ status: { kind: 'connected' }, botId: 'wc', ownerUserId: 'owner' })),
  onStatusChange: (listener: (state: { status: { kind: string }; botId: string }) => void) => {
    updates.add(listener);
    return () => updates.delete(listener);
  },
};
const feishuBot = {
  getState: async () => ({ status: 'connected', service: 'feishu', appId: 'fs', ownerOpenId: 'owner', hasSecret: true }),
  onStatusChange: () => () => {},
  onRegistrationStatus: () => () => {},
};
const idleConfig = { status: { kind: 'idle' }, botId: null, ownerUserId: null };
const host = {
  botImConnection: api, feishuBot, wecomBot,
  wecomGroupNotification: { getState: vi.fn(async () => ({ configured: false, enabled: false })) },
};
const emit = (state: PersonalReplyTargetState) => act(() => { for (const listener of listeners) listener(state); });
const tr = 'settings.imBot.replyTarget.';
const trigger = () => screen.getByRole('combobox', { name: tr + 'label' });
const open = () => fireEvent.keyDown(trigger(), { key: 'Enter' });
function Url() { const url = useLocation(); return <output>{url.pathname + url.search}</output>; }
function mount(channel: PersonalReplyTargetChannel) {
  const Card = channel === 'feishu' ? FeishuBotSection : WecomBotSection;
  return render(<MemoryRouter><Card expanded onToggle={vi.fn()} /><Url /></MemoryRouter>);
}

beforeAll(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  Object.defineProperty(Element.prototype, 'hasPointerCapture', { configurable: true, value: () => false });
});
beforeEach(() => {
  vi.clearAllMocks();
  setDataOwnerGeneration('owner-a');
  vi.stubGlobal('electronAPI', host);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  expect(listeners.size).toBe(0);
});

it.each(['feishu', 'wecom'] as const)('changes the connected personal %s target, follows another window, and unsubscribes', async channel => {
  const view = mount(channel);
  await screen.findByText(tr + 'task');
  expect(screen.getByText('defaults')).toBeTruthy();
  expect(trigger().dataset.settingId).toBe(imBotSettings[channel].id);
  expect(imBotSettings[channel].keywordKeys).toContain(tr + 'label');
  open();
  expect(screen.queryByText('已停用')).toBeNull();
  fireEvent.click(await screen.findByText('巡检'));
  await screen.findByText(tr + 'openCompanion巡检');
  expect(set).toHaveBeenCalledWith({ channel, companionBotId: 'bot-a' });
  expect(screen.queryByText('defaults')).toBeNull();
  emit({ channel: channel === 'feishu' ? 'wecom' : 'feishu', companionBotId: 'bot-b' });
  expect(trigger().textContent).toContain('巡检');
  emit({ channel, companionBotId: 'bot-b' });
  fireEvent.click(screen.getByText(tr + 'openCompanion维修'));
  expect(screen.getByText('/bots/bot-b?settings=1')).toBeTruthy();
  open();
  fireEvent.click(await screen.findByText(tr + 'task'));
  await screen.findByText('defaults');
  expect(set).toHaveBeenLastCalledWith({ channel, companionBotId: null });
  view.unmount();
  expect(listeners.size).toBe(0);
});

it('keeps the previous target and explains an active personal turn', async () => {
  get.mockResolvedValueOnce({ channel: 'feishu', companionBotId: 'bot-a' });
  set.mockRejectedValueOnce(new Error("Error invoking remote method 'imPersonalChannel:set-companion': Error: [PRECONDITION_FAILED] PERSONAL_BOT_BUSY"));
  mount('feishu');
  await screen.findByText(tr + 'openCompanion巡检');
  open();
  fireEvent.click(await screen.findByText('维修'));
  await waitFor(() => expect(mock.error).toHaveBeenCalledWith(tr + 'busy'));
  expect(trigger().textContent).toContain('巡检');
  expect(trigger().hasAttribute('disabled')).toBe(false);
});

it('does not let a late read or save overwrite a newer push', async () => {
  const read = Promise.withResolvers<PersonalReplyTargetState>();
  const write = Promise.withResolvers<PersonalReplyTargetState>();
  get.mockReturnValueOnce(read.promise);
  set.mockReturnValueOnce(write.promise);
  mount('feishu');
  await waitFor(() => expect(get).toHaveBeenCalled());
  emit({ channel: 'feishu', companionBotId: 'bot-a' });
  await act(async () => read.resolve({ channel: 'feishu', companionBotId: null }));
  expect(trigger().textContent).toContain('巡检');
  open();
  fireEvent.click(await screen.findByText('维修'));
  expect(trigger().hasAttribute('disabled')).toBe(true);
  emit({ channel: 'feishu', companionBotId: null });
  await act(async () => write.resolve({ channel: 'feishu', companionBotId: 'bot-b' }));
  expect(trigger().textContent).toContain(tr + 'task');
});

it('ignores a previous owner write after an account switch', async () => {
  const write = Promise.withResolvers<PersonalReplyTargetState>();
  set.mockReturnValueOnce(write.promise);
  mount('wecom');
  await screen.findByText(tr + 'task');
  open();
  fireEvent.click(await screen.findByText('维修'));
  act(() => setDataOwnerGeneration('owner-b'));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await act(async () => write.resolve({ channel: 'wecom', companionBotId: 'bot-b' }));
  expect(trigger().textContent).toContain(tr + 'task');
  expect(listeners.size).toBe(1);
});

it('offers a retry on load failure and a replacement for a removed BOT', async () => {
  get.mockRejectedValueOnce(new Error('closed')).mockResolvedValueOnce({ channel: 'feishu', companionBotId: 'inactive' });
  mount('feishu');
  fireEvent.click(await screen.findByText(tr + 'retry'));
  await screen.findByText(tr + 'unavailableHint');
  expect(trigger().textContent).toContain(tr + 'missingCompanion');
  expect(screen.queryByText(/openCompanion/)).toBeNull();
  open();
  fireEvent.click(await screen.findByText('巡检'));
  await screen.findByText(tr + 'openCompanion巡检');
});

it('keeps unsupported, Host and disconnected renderers on existing settings', async () => {
  vi.stubGlobal('electronAPI', { ...host, botImConnection: undefined });
  const old = await act(async () => mount('feishu'));
  expect(screen.getByText('defaults')).toBeTruthy();
  old.unmount();
  vi.stubGlobal('electronAPI', { ...host, hostClientMode: true });
  const remote = await act(async () => mount('feishu'));
  expect(screen.getByText('defaults')).toBeTruthy();
  remote.unmount();
  vi.stubGlobal('electronAPI', host);
  wecomBot.getStatus.mockResolvedValueOnce(idleConfig);
  await act(async () => mount('wecom'));
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(listeners.size).toBe(0);
});

it('keeps the unsaved group webhook URL and the read state across collapse and expand', async () => {
  const getState = vi.fn(async () => ({ configured: false, enabled: false }));
  vi.stubGlobal('electronAPI', { wecomBot, wecomGroupNotification: { getState } });
  const card = (expanded: boolean) => <WecomBotSection expanded={expanded} onToggle={vi.fn()} />;
  const view = await act(async () => render(card(true)));
  const field = () => screen.queryByLabelText('settings.notifications.wecomGroupLabel') as HTMLInputElement | null;
  fireEvent.change(field()!, { target: { value: 'https://example.invalid/hook' } });

  view.rerender(card(false));
  expect(field()).toBeNull();
  view.rerender(card(true));

  expect(field()!.value).toBe('https://example.invalid/hook');
  expect(getState).toHaveBeenCalledTimes(1);
});

it('searches long BOT lists, respects IME composition and selects on Enter', async () => {
  const initial = mock.bots.length;
  try {
    for (let n = 0; n < 11; n++) mock.bots.push({ id: 'id-' + n, name: 'BOT ' + n, status: 'active', description: '' });
    mount('feishu');
    await screen.findByText(tr + 'task');
    open();
    const search = await screen.findByLabelText(tr + 'searchPlaceholder');
    fireEvent.change(search, { target: { value: '工单' } });
    expect(screen.queryByText('巡检')).toBeNull();
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
    expect(set).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: 'Enter' });
    await screen.findByText(tr + 'openCompanion维修');
    expect(set).toHaveBeenCalledWith({ channel: 'feishu', companionBotId: 'bot-b' });
  } finally {
    mock.bots.length = initial;
  }
});

it('connects a newly created BOT only after creation completes', async () => {
  mount('wecom');
  await screen.findByText(tr + 'task');
  open();
  fireEvent.click(screen.getByText(tr + 'newBot'));
  expect(set).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('create'));
  await waitFor(() => expect(set).toHaveBeenCalledWith({ channel: 'wecom', companionBotId: 'new' }));
});

it('rereads the authoritative choice after a restart error without claiming success', async () => {
  get.mockResolvedValueOnce({ channel: 'wecom', companionBotId: null })
    .mockResolvedValueOnce({ channel: 'wecom', companionBotId: 'bot-a' });
  set.mockRejectedValueOnce(new Error('[PRECONDITION_FAILED] PERSONAL_BOT_RESTART_FAILED'));
  mount('wecom');
  await screen.findByText(tr + 'task');
  open();
  fireEvent.click(await screen.findByText('巡检'));
  await screen.findByText(tr + 'openCompanion巡检');
  expect(get).toHaveBeenCalledTimes(2);
  expect(mock.error).toHaveBeenCalledWith(tr + 'updateFailed');
});

it('keeps the pending switch through WeCom SDK idle and reports restart failure', async () => {
  const write = Promise.withResolvers<PersonalReplyTargetState>();
  set.mockReturnValueOnce(write.promise);
  mount('wecom');
  await screen.findByText(tr + 'task');
  open();
  fireEvent.click(await screen.findByText('巡检'));
  act(() => { for (const update of updates) update({ status: { kind: 'idle' }, botId: 'wc' }); });
  await act(async () => write.reject(new Error('[PRECONDITION_FAILED] PERSONAL_BOT_RESTART_FAILED')));
  expect(mock.error).toHaveBeenCalledWith(tr + 'updateFailed');
  expect(screen.queryByRole('combobox')).toBeNull();
});

it.each(['feishu', 'wecom'] as const)('reloads the %s list after busy rejection and after a real target change', async channel => {
  get.mockResolvedValueOnce({ channel, companionBotId: 'bot-a' });
  const list = vi.fn().mockResolvedValue({
    channel, connected: true, source: 'local', listError: null,
    chats: [{ chatId: 'group', kind: 'group', name: '项目组', members: true, membersPaused: false }],
  });
  const save = vi.fn().mockResolvedValue({ chatId: 'group', kind: 'group', name: '项目组', members: false });
  vi.stubGlobal('electronAPI', { ...host, maker: { imChatSettingsList: list, imChatSettingsSet: save } });
  let reject!: () => void;
  set.mockReturnValueOnce(new Promise((_, fail) => { reject = () => fail(new Error('[PRECONDITION_FAILED] PERSONAL_BOT_BUSY')); }));
  mount(channel);
  await screen.findByText('项目组');
  expect(list).toHaveBeenCalledExactlyOnceWith(channel, { refresh: false, summary: true });
  open();
  fireEvent.click(await screen.findByText('维修'));
  await waitFor(() => expect(screen.queryByText('项目组')).toBeNull());
  await act(async () => reject());
  await screen.findByText('项目组');
  expect(mock.error).toHaveBeenCalledWith(tr + 'busy');
  expect(list).toHaveBeenCalledTimes(2);
  emit({ channel, companionBotId: 'bot-b' });
  await screen.findByText('项目组');
  expect(list).toHaveBeenCalledTimes(3);
  fireEvent.click(await screen.findByRole('button', { name: 'settings.imBot.chats.expandAria项目组' }));
  fireEvent.click(await screen.findByRole('button', { name: 'settings.imBot.chats.members.revoke' }));
  expect(save).toHaveBeenCalledExactlyOnceWith(channel, 'group', { members: false }, '项目组');
  await screen.findByText('settings.imBot.chats.members.ownerOnly');
});
