// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryRouter, useLocation } from 'react-router-dom';
import { __resetInstalledGhostsStoreForTest } from '@/cindy-brain/useInstalledGhosts';
import type { InstalledGhost } from '../../../../shared/ghost';
import { ImBotSection } from '../ImBotSection';
import { SettingsSearchNavigationContext } from '../SettingsSearchNavigation';
import imBotSearch from '../ImBotSection.settings-search';

const authState = vi.hoisted(() => ({
  mode: 'cloud' as 'signed-out' | 'local' | 'cloud',
  membershipKind: 'org' as 'personal' | 'org' | null,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    mode: authState.mode,
    dataOwnerId: 'owner-1',
    user: { membershipKind: authState.membershipKind },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../HookConnectionsSection', () => ({
  HookConnectionsSection: () => <div data-testid="official-connections" />,
}));
vi.mock('../WechatBotSection', () => ({
  WechatBotSection: () => <div data-testid="wechat-bot" />,
}));
vi.mock('../WecomBotSection', () => ({
  WecomBotSection: () => <div data-testid="wecom-bot" />,
}));
vi.mock('@/hooks/useFeishuBot', async () => {
  const { useState } = await import('react');
  return {
    useFeishuBot: () => {
      const [service, setService] = useState<'feishu' | 'lark'>('feishu');
      return {
        service,
        setService,
        appId: '',
        setAppId: vi.fn(),
        appSecret: '',
        setAppSecret: vi.fn(),
        status: 'idle',
        errorMessage: null,
        hasSavedCreds: false,
        hasLoadedState: true,
        ownerOpenId: null,
        validationError: null,
        isSaving: false,
        isClearing: false,
        isReconnecting: false,
        save: vi.fn(),
        reconnect: vi.fn(),
        clear: vi.fn(),
      };
    },
  };
});
vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm: vi.fn() }),
}));
vi.mock('../ImChannelSettingsCard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ImChannelSettingsCard')>()),
  useImChannelSettingsSummary: () => [null, vi.fn()],
}));
vi.mock('../ImDefaultSettingsSection', () => ({
  ImDefaultSettingsSection: () => null,
}));
vi.mock('../DingTalkBotSection', () => ({
  DingTalkBotSection: () => <div data-testid="dingtalk-bot" />,
}));
vi.mock('../DiscordBotSection', () => ({
  DiscordBotSection: () => <div data-testid="discord-bot" />,
}));
vi.mock('../TelegramBotSection', () => ({
  TelegramBotSection: () => <div data-testid="telegram-bot" />,
}));

describe('ImBotSection', () => {
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    authState.mode = 'cloud';
    authState.membershipKind = 'org';
    scrollIntoView.mockReset();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  });

  afterEach(() => {
    __resetInstalledGhostsStoreForTest();
    vi.unstubAllGlobals();
  });

  it('shows official and personal bot types together in vertical sections', () => {
    render(<ImBotSection targetGroup={null} />);

    const official = screen.getByRole('heading', { name: 'settings.imBot.groups.cindy' });
    const personal = screen.getByRole('heading', { name: 'settings.imBot.groups.personal' });

    expect(official.compareDocumentPosition(personal) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.getByTestId('official-connections')).toBeTruthy();
    expect(screen.getByTestId('wechat-bot')).toBeTruthy();
    expect(screen.getByTestId('wecom-bot')).toBeTruthy();
    expect(screen.getByRole('button', { name: /settings.feishuBot.title/ })).toBeTruthy();
    expect(screen.getByTestId('dingtalk-bot')).toBeTruthy();
    expect(screen.getByTestId('discord-bot')).toBeTruthy();
    expect(screen.getByTestId('telegram-bot')).toBeTruthy();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('provides an empty search target without offering an unavailable plugin action', () => {
    const entry = imBotSearch.entries.find((item) => item.id === 'imBot.plugins')!;
    render(
      <SettingsSearchNavigationContext.Provider value={{ entry, activation: 1 }}>
        <ImBotSection targetGroup={null} />
      </SettingsSearchNavigationContext.Provider>,
    );
    expect(screen.getByText('settings.imBot.plugins.empty').closest('section')?.id).toBe(entry.targetId);
    expect(screen.queryByText('settings.imBot.plugins.open')).toBeNull();
  });

  it('lists only enabled messaging plugins and opens the selected installation', () => {
    const plugin: InstalledGhost = {
      instanceKey: '_ns__local__acme-chat',
      enabled: true,
      dir: '/brain/_ns/local/acme-chat',
      approval: { state: 'approved', revision: '00000000-0000-4000-8000-000000000001' },
      manifest: {
        schemaVersion: 3, id: 'acme-chat', name: 'Acme Adapter', version: '1.0.0', kind: 'chip', entry: 'main.js',
        imEntrance: true, imEntranceMetadata: { name: 'Acme Chat' }, agent: { tasks: true, targets: true },
      },
    };
    const disabled = { ...plugin, enabled: false };
    const listSync = vi.fn(() => ({ ghosts: [
      disabled,
      { ...plugin, manifest: { ...plugin.manifest, imEntrance: false } },
      { ...plugin, manifest: { ...plugin.manifest, agent: { tasks: true } } },
      { ...plugin, manifest: { ...plugin.manifest, agent: { targets: true } } },
    ] }));
    const onChanged = vi.fn<(_fn: (event: { ghosts: InstalledGhost[] }) => void) => () => void>(() => vi.fn());
    vi.stubGlobal('electronAPI', { ghosts: { listSync, onChanged } });
    function RouteProbe() {
      const { pathname, search } = useLocation();
      return <output>{pathname + search}</output>;
    }

    render(
      <MemoryRouter initialEntries={['/settings?tab=im-bot']}>
        <ImBotSection targetGroup={null} />
        <RouteProbe />
      </MemoryRouter>,
    );
    const search = imBotSearch.entries.find((item) => item.id === 'imBot.plugins')!;
    expect(document.getElementById(search.targetId)).toBeNull();
    const changed = onChanged.mock.calls[0]![0];
    const other = {
      ...plugin, instanceKey: '_ns__ops__acme-chat', dir: '/brain/_ns/ops/acme-chat',
      manifest: { ...plugin.manifest, imEntranceMetadata: undefined },
    };
    act(() => changed({ ghosts: [other, plugin] }));
    expect(document.getElementById(search.targetId)).toBeTruthy();
    expect(screen.getByText('Acme Chat')).toBeTruthy();
    expect(screen.getByText('Acme Adapter')).toBeTruthy();
    fireEvent.click(screen.getAllByText('settings.imBot.plugins.open')[1]!);
    expect(screen.getByText('/plugins?ghost=_ns__local__acme-chat')).toBeTruthy();
    act(() => changed({ ghosts: [disabled] }));
    expect(document.getElementById(search.targetId)).toBeNull();
    expect(listSync).toHaveBeenCalledOnce();
    expect(screen.getByTestId('discord-bot')).toBeTruthy();
  });

  it('shows official, Discord, and Telegram bots to personal cloud accounts', () => {
    authState.membershipKind = 'personal';

    render(<ImBotSection targetGroup="cindy" />);

    expect(screen.getByTestId('official-connections')).toBeTruthy();
    expect(screen.getByTestId('discord-bot')).toBeTruthy();
    expect(screen.getByTestId('telegram-bot')).toBeTruthy();
    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByRole('heading', { name: 'settings.imBot.groups.cindy' }).closest('section'),
    );
  });

  it('shows and selects Lark for a personal cloud account opened from Lark search', () => {
    authState.membershipKind = 'personal';
    const entry = imBotSearch.entries.find((item) => item.id === 'imBot.lark')!;

    render(
      <SettingsSearchNavigationContext.Provider value={{ entry, activation: 1 }}>
        <ImBotSection targetGroup="personal" />
      </SettingsSearchNavigationContext.Provider>,
    );

    expect(
      screen
        .getByRole('radio', { name: 'settings.feishuBot.services.lark' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'settings.feishuBot.services.feishu' }));
    expect(
      screen
        .getByRole('radio', { name: 'settings.feishuBot.services.feishu' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('keeps imGroup deep links by scrolling to the requested section', () => {
    render(<ImBotSection targetGroup="personal" />);

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', inline: 'nearest' });
    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByRole('heading', { name: 'settings.imBot.groups.personal' }).closest('section'),
    );
  });

  it('shows only the personal section when the official group is unavailable', () => {
    authState.mode = 'local';
    authState.membershipKind = null;

    render(<ImBotSection targetGroup="cindy" />);

    expect(screen.queryByRole('heading', { name: 'settings.imBot.groups.cindy' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'settings.imBot.groups.personal' })).toBeTruthy();
    expect(screen.getByText('settings.imBot.tips.personal')).toBeTruthy();
    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByRole('heading', { name: 'settings.imBot.groups.personal' }).closest('section'),
    );
  });
});
