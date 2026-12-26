// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

import type { PluginEngineView } from '../../../../shared/pluginEngines';
import { LocalPluginEngineProvider } from '../LocalPluginEngineProvider';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(() => {
  cleanup();
  __testing.reset();
  vi.unstubAllGlobals();
});

const engine = {
  key: '_root__cindy-antigravity-acp:agy',
  providerId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
  ghostId: '_root__cindy-antigravity-acp',
  harnessId: 'agy',
  name: 'Antigravity',
  availability: { state: 'available', version: '1.5.26' },
  models: [{ id: 'gemini-fixture', displayName: 'Gemini Fixture' }],
  accounts: { methods: [{ id: 'oauth-personal', label: 'Google', kind: 'browser' }] },
  permissionModes: [],
  defaultPermissionMode: 'ask',
} satisfies PluginEngineView;

it('renders the reported models and only begins Google sign-in after a click', async () => {
  const getLocalPluginEngineAccount = vi.fn()
    .mockResolvedValueOnce({ state: 'signed-out' })
    .mockResolvedValueOnce({ state: 'signed-in', email: 'tester@example.test' });
  const loginLocalPluginEngineAccount = vi.fn(async () => ({ ok: true }));
  const refreshPluginEngines = vi.fn(async () => {});
  vi.stubGlobal('electronAPI', { maker: {
    getLocalPluginEngineAccount, loginLocalPluginEngineAccount, refreshPluginEngines,
  } });

  render(<LocalPluginEngineProvider engine={engine} />);
  const signIn = await screen.findByRole('button', { name: 'settings.pluginEngine.googleSignIn' });
  expect(screen.getByText('Gemini Fixture')).toBeTruthy();
  expect(loginLocalPluginEngineAccount).not.toHaveBeenCalled();

  fireEvent.click(signIn);
  expect(await screen.findByText('tester@example.test')).toBeTruthy();
  expect(loginLocalPluginEngineAccount).toHaveBeenCalledExactlyOnceWith(engine.key);
  expect(refreshPluginEngines).toHaveBeenCalledWith(engine.ghostId);
});

it.each([
  ['timeout', 'subscriptionAccounts.pluginLoginTimeout'],
  ['timeout: fixture detail', 'settings.pluginEngine.loginFailed'],
  ['failed', 'settings.pluginEngine.loginFailed'],
])('maps only exact local login errors for %s and clears the notice on retry', async (error, key) => {
  const getLocalPluginEngineAccount = vi.fn(async () => ({ state: 'signed-out' }));
  const loginLocalPluginEngineAccount = vi.fn()
    .mockResolvedValueOnce({ ok: false, error, message: 'private plugin detail' })
    .mockResolvedValueOnce({ ok: false, error: 'cancelled' });
  vi.stubGlobal('electronAPI', { maker: { getLocalPluginEngineAccount, loginLocalPluginEngineAccount } });
  render(<LocalPluginEngineProvider engine={engine} />);

  const login = () => screen.findByRole('button', { name: 'settings.pluginEngine.googleSignIn' });
  fireEvent.click(await login());
  expect((await screen.findByRole('alert')).textContent).toBe(key);
  expect(loginLocalPluginEngineAccount).toHaveBeenCalledExactlyOnceWith(engine.key);
  expect(getLocalPluginEngineAccount).toHaveBeenCalledTimes(1);
  fireEvent.click(await login());
  await login();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows the CLI installation hint before exposing Google sign-in', () => {
  const getLocalPluginEngineAccount = vi.fn();
  vi.stubGlobal('electronAPI', { maker: { getLocalPluginEngineAccount } });
  render(<LocalPluginEngineProvider engine={{
    ...engine, availability: { state: 'unavailable', message: 'Install the Antigravity CLI.' },
  }} />);
  expect(screen.getByText('Install the Antigravity CLI.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'settings.pluginEngine.googleSignIn' })).toBeNull();
  expect(getLocalPluginEngineAccount).not.toHaveBeenCalled();
});

it('opens verification only on an explicit action and can recheck the verified account', async () => {
  const getLocalPluginEngineAccount = vi.fn()
    .mockResolvedValueOnce({ state: 'signed-in', verificationRequired: true })
    .mockResolvedValueOnce({ state: 'signed-in', email: 'tester@example.test' });
  const verifyLocalPluginEngineAccount = vi.fn(async () => true);
  vi.stubGlobal('electronAPI', { maker: { getLocalPluginEngineAccount, verifyLocalPluginEngineAccount } });

  render(<LocalPluginEngineProvider engine={engine} />);
  const verify = await screen.findByRole('button', { name: 'settings.pluginEngine.verifyButton' });
  expect(verifyLocalPluginEngineAccount).not.toHaveBeenCalled();
  fireEvent.click(verify);
  expect(verifyLocalPluginEngineAccount).toHaveBeenCalledExactlyOnceWith(engine.key);
  fireEvent.click(screen.getByRole('button', { name: 'settings.pluginEngine.checkAgain' }));
  expect(await screen.findByText('tester@example.test')).toBeTruthy();
});


it('sends provider edits with the active account and keeps disabled models reachable', async () => {
  setDataOwnerGeneration('fixture', 3);
  const setPluginEnginePrefs = vi.fn(async () => {});
  const getLocalPluginEngineAccount = vi.fn(async () => null);
  vi.stubGlobal('electronAPI', { maker: { setPluginEnginePrefs, getLocalPluginEngineAccount } });
  render(<LocalPluginEngineProvider engine={{
    ...engine, models: [], disabledModels: engine.models, hidden: true, suspended: true,
    availability: { state: 'unavailable', reason: 'suspended' },
  }} />);
  expect(getLocalPluginEngineAccount).not.toHaveBeenCalled();
  expect(screen.getByText('settings.providers.detail.suspendedBanner')).toBeTruthy();
  expect(screen.queryByText('settings.pluginEngine.detectCli')).toBeNull();
  const base = { key: engine.key, ownerStamp: { dataOwnerId: 'fixture', ownerGeneration: 3 } };
  for (const [label, patch] of [
    ['settings.providers.menu.enableProvider', { suspended: false }],
    ['settings.providers.menu.showProvider', { hidden: false }],
    ['settings.pluginEngine.modelSwitchAria', { models: { ids: ['gemini-fixture'], disabled: false } }],
  ] as const) {
    const control = screen.getByRole('switch', { name: label });
    fireEvent.click(control);
    expect(setPluginEnginePrefs).lastCalledWith({ ...base, ...patch });
    await waitFor(() => expect(control.hasAttribute('disabled')).toBe(false));
  }
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '  本地账户  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'settings.pluginEngine.saveName' }));
  await waitFor(() => expect(setPluginEnginePrefs).lastCalledWith({ ...base, name: '本地账户' }));
});

it('reports a failed write without pretending to change the picker', async () => {
  vi.stubGlobal('electronAPI', { maker: { setPluginEnginePrefs: vi.fn(async () => { throw new Error('locked'); }) } });
  render(<LocalPluginEngineProvider engine={{ ...engine, accounts: undefined }} />);
  const field = screen.getByRole('switch', { name: 'settings.providers.menu.showProvider' });
  fireEvent.click(field);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'settings.pluginEngine.saveFailed');
  expect(field.getAttribute('aria-checked')).toBe('true');
});
