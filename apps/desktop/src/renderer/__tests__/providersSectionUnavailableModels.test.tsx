// @vitest-environment jsdom

/**
 * ProvidersSection(双栏重构)关键不变量:
 *   1. 首个可见供应商默认选中;Cindy AI 实时模型清单为空时仍保留手动刷新入口。
 *   2. 未连接的内置渠道不再常驻占行(入口在向导目录 + 检测建议)。
 *   3. 本机 CLI 检测命中且渠道未连接时,左栏出现建议行,点击直达向导授权步。
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CustomProviderConfig, ProviderView } from '@cindy/model-providers';
import { createIpcError } from '../../shared/ipc-errors';
import { toast } from '@/lib/toast';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

const {
  refreshBuiltinModelsSpy,
  requestAutoRefreshSpy,
  setProviderOrderSpy,
  refetchProvidersSpy,
  authState,
  providerSnapshotState,
  wizardSpy,
} = vi.hoisted(() => ({
  refreshBuiltinModelsSpy: vi.fn(async () => ({ ok: true, providerId: 'xd' as const })),
  requestAutoRefreshSpy: vi.fn(async () => ({ ok: true as const })),
  setProviderOrderSpy: vi.fn(async () => ({ ok: true as const })),
  refetchProvidersSpy: vi.fn(),
  authState: { dataOwnerId: 'owner-1' as string | null },
  providerSnapshotState: {
    dataOwnerId: 'owner-1' as string | null,
    ownerGeneration: 1,
    order: ['anthropic', 'xd', 'custom'],
    customConnected: true,
    mediaReady: false,
    customOverride: null as ProviderView | null,
    loading: false,
    error: null as { reason: 'storage-quota' } | null,
  },
  wizardSpy: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      key === 'settings.providers.models.manage.selected' ? `${key}:${options?.count}` : key,
    i18n: { language: 'zh-CN' },
  }),
}));

vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => {
    const providers = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        source: 'builtin',
        agents: ['claude-code'],
        auth: { method: 'oauth' },
        routing: {},
        models: {
          'claude-code': [
            {
              id: 'claude-sonnet-5',
              name: 'Sonnet 5',
              contextWindow: 200_000,
              efforts: [],
              defaultEffort: null,
            },
          ],
        },
        connected: false,
      } satisfies ProviderView,
      {
        id: 'xd',
        name: 'XD Gateway',
        source: 'builtin',
        agents: ['claude-code', 'codex'],
        auth: { method: 'managed' },
        routing: {},
        models: { 'claude-code': [], codex: [] },
        connected: false,
      } satisfies ProviderView,
      {
        id: 'custom',
        name: 'Custom',
        source: 'user',
        agents: ['codex'],
        auth: { method: 'apiKey' },
        routing: {},
        models: {
          codex: [
            {
              id: 'custom-model',
              name: 'Custom model',
              contextWindow: 128_000,
              efforts: [],
              defaultEffort: null,
            },
          ],
        },
        connected: providerSnapshotState.customConnected,
        imageModels: [{ id: 'gpt-image-2', name: 'GPT Image 2' }],
        availableMediaModelIds: providerSnapshotState.mediaReady ? ['gpt-image-2'] : [],
      } satisfies ProviderView,
    ];
    const byId = new Map<string, ProviderView>(providers.map((provider) => [provider.id, provider]));
    if (providerSnapshotState.customOverride) {
      byId.delete('custom');
      byId.set(providerSnapshotState.customOverride.id, providerSnapshotState.customOverride);
    }
    return {
      providers:
        providerSnapshotState.dataOwnerId === authState.dataOwnerId && !providerSnapshotState.loading ? [...byId.values()] : [],
      providerOrder:
        providerSnapshotState.dataOwnerId === authState.dataOwnerId
          ? providerSnapshotState.order
          : [],
      ownerGeneration:
        providerSnapshotState.dataOwnerId === authState.dataOwnerId
          ? providerSnapshotState.ownerGeneration
          : null,
      loading: providerSnapshotState.dataOwnerId !== authState.dataOwnerId || providerSnapshotState.loading,
      error: providerSnapshotState.error,
      refetch: refetchProvidersSpy,
    };
  },
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    mode: 'cloud',
    dataOwnerId: authState.dataOwnerId,
    exitLocalMode: vi.fn(async () => undefined),
  }),
}));

vi.mock('@/hooks/useCodexAuth', () => ({
  isChatGptConnectionConnected: () => false,
  useCodexAuth: () => ({
    state: { kind: 'unauthenticated' },
    triggerLogin: vi.fn(),
    cancelLogin: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('@/hooks/useApiKey', () => ({
  useApiKey: () => ({ key: '', hasSavedKey: false, clearKey: vi.fn() }),
}));

vi.mock('@/hooks/useModelAccessStatus', () => ({
  useModelAccessStatus: () => ({ state: 'failed', source: null, endpoint: null }),
}));

vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm: vi.fn() }),
}));

vi.mock('@/lib/toast', () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

vi.mock('@/lib/customProviders', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/customProviders')>(),
  deleteCustomProvider: vi.fn(),
  readCustomProviderKey: vi.fn(async () => null),
  updateCustomProvider: vi.fn(),
}));

vi.mock('@/lib/providerModels', () => ({
  providerMonogram: () => 'X',
}));

vi.mock('@/lib/providerSubtitle', () => ({
  customProviderSubtitleForDisplay: () => '',
  providerSubtitleForDisplay: () => 'XD Gateway',
}));

vi.mock('@/state/modelVisibilityPrefs', () => ({
  isModelEnabled: () => true,
  resetModelVisibilities: vi.fn(async () => true),
  setModelVisibilities: vi.fn(),
  setModelVisibility: vi.fn(),
  useModelVisibilityVersion: () => 0,
}));

vi.mock('@/components/settings/ProviderConnectionDialog', () => ({
  ProviderConnectionDialog: () => null,
}));

vi.mock('@/components/settings/AddProviderWizard', () => ({
  AddProviderWizard: (props: { entry?: { kind: string; providerId: string } }) => {
    wizardSpy(props.entry);
    return React.createElement('div', { 'data-testid': 'wizard-stub' });
  },
}));

import { resetModelVisibilities, setModelVisibilities } from '@/state/modelVisibilityPrefs';
import { readCustomProviderKey, updateCustomProvider } from '@/lib/customProviders';
import { buildUserProvider, providerPresetOAuth } from '@cindy/model-providers';

import { ProvidersSection } from '@/components/settings/ProvidersSection';

type ScanResult = { detections: unknown[] };
let scanResult: ScanResult;

beforeEach(() => {
  authState.dataOwnerId = 'owner-1';
  setDataOwnerGeneration('owner-1');
  vi.mocked(updateCustomProvider).mockResolvedValue({ ok: true });
  providerSnapshotState.dataOwnerId = 'owner-1';
  providerSnapshotState.ownerGeneration = 1;
  providerSnapshotState.customConnected = true;
  providerSnapshotState.mediaReady = false;
  providerSnapshotState.customOverride = null;
  providerSnapshotState.loading = false;
  providerSnapshotState.error = null;
  providerSnapshotState.order = ['anthropic', 'xd', 'custom'];
  scanResult = { detections: [] };
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    maker: {
      scanLocalCli: vi.fn(async () => scanResult),
      refreshBuiltinProviderModels: refreshBuiltinModelsSpy,
      requestProviderModelsAutoRefresh: requestAutoRefreshSpy,
      setProviderOrder: setProviderOrderSpy,
      onProviderOAuthProgress: vi.fn(() => () => {}),
    },
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ProvidersSection — 双栏管理', () => {
  // #11298: refresh may offer to remove models upstream stopped listing, but only
  // after a complete catalog, never for manual models, and only what the user keeps checked.
  // Before this change refresh only appended, so stale models could not be cleared at all.
  const withdrawnConfig = (): CustomProviderConfig => ({
    id: 'gateway', name: 'Gateway', runtimes: {
      codex: { baseUrl: 'https://gateway.example/v1', models: [
        { id: 'old-a', name: 'Old A', discoveredMetadata: { name: 'Old A' }, listedUpstream: true },
        { id: 'keep-1', name: 'Keep 1', discoveredMetadata: { name: 'Keep 1' }, listedUpstream: true },
        { id: 'keep-2', name: 'Keep 2', discoveredMetadata: { name: 'Keep 2' }, listedUpstream: true },
        { id: 'keep-3', name: 'Keep 3', discoveredMetadata: { name: 'Keep 3' }, listedUpstream: true },
        { id: 'manual', name: 'Manual' },
        // Add-provider wizard rows (typed ID, preset, speech reference) save `{}` metadata
        // without the listing marker; review P1: they must never be offered.
        { id: 'wizard-typed', name: 'Wizard typed', discoveredMetadata: {} },
      ] },
    },
  });
  function selectWithdrawnProvider(auth?: CustomProviderConfig['auth']) {
    const config = withdrawnConfig();
    if (auth) config.auth = auth;
    const provider = buildUserProvider(config, {});
    providerSnapshotState.customOverride = { ...provider, connected: true };
    providerSnapshotState.order = [provider.id, 'xd'];
    return provider;
  }
  const current = ['keep-1', 'keep-2', 'keep-3'].map(id => ({ id, name: id }));
  // Main owns the removal against the latest saved config; the mock answers with what it removed.
  const answerRemoval = (removed: { agent: 'codex' | 'pi'; modelId: string }[], gone: string[]) =>
    vi.mocked(updateCustomProvider).mockImplementation(async (_config, _keys, options) =>
      options?.removeWithdrawnModels ? { ok: true, withdrawnRemoved: removed, withdrawnGoneIds: gone } : { ok: true });
  it.each([
    ['incomplete catalog', { ok: true, models: current, complete: false }],
    ['catalog without completeness', { ok: true, models: current }],
  ])('does not offer removal after an %s', async (_name, result) => {
    selectWithdrawnProvider();
    window.electronAPI.maker.fetchProviderModels = vi.fn(async () => result);
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' })); });
    await waitFor(() => expect(updateCustomProvider).toHaveBeenCalledOnce());
    expect(vi.mocked(updateCustomProvider).mock.lastCall![0].runtimes.codex!.models.map(m => m.id))
      .toEqual(['old-a', 'keep-1', 'keep-2', 'keep-3', 'manual', 'wizard-typed']);
    expect(toast.info).not.toHaveBeenCalled();
  });

  // PR #11550 review P1: a stale absence receipt must not survive a refresh whose
  // catalog was incomplete on any runtime, or an old review could delete a model that
  // merely sits on an unread page. Receipts are written only for a fully complete batch.
  it.each([
    ['single runtime incomplete', false],
    ['one of two runtimes incomplete', true],
  ] as const)('clears absence receipts when the refresh is partial: %s', async (_name, twoRuntimes) => {
    const config = withdrawnConfig();
    config.runtimes.codex!.models = config.runtimes.codex!.models.map(model =>
      model.id === 'old-a' ? { ...model, missingUpstream: true as const } : model);
    if (twoRuntimes) config.runtimes.pi = structuredClone(config.runtimes.codex!);
    const provider = buildUserProvider(config, {});
    providerSnapshotState.customOverride = { ...provider, connected: true };
    providerSnapshotState.order = [provider.id, 'xd'];
    window.electronAPI.maker.fetchProviderModels = vi.fn(async (input: { agent: string }) => ({
      ok: true, models: current, complete: twoRuntimes && input.agent === 'codex',
    }));
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' })); });
    await waitFor(() => expect(updateCustomProvider).toHaveBeenCalledOnce());
    const saved = vi.mocked(updateCustomProvider).mock.lastCall![0];
    expect(Object.values(saved.runtimes).flatMap(runtime => runtime!.models)
      .filter(model => model.missingUpstream)).toEqual([]);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('does not save a completed directory or show its review in a different account', async () => {
    selectWithdrawnProvider();
    window.electronAPI.maker.fetchProviderModels = vi.fn(async () => {
      setDataOwnerGeneration('owner-2');
      return { ok: true, models: current, complete: true, listingReceipt: 'prior-owner' };
    });
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' })); });
    expect(window.electronAPI.maker.fetchProviderModels).toHaveBeenCalledOnce();
    expect(updateCustomProvider).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  // PR #11550 review P1: preference cleanup belongs to the account that removed the
  // models; after a switch, the new account's same-ID choices must stay untouched.
  it('skips preference cleanup when the account changes before it starts', async () => {
    selectWithdrawnProvider();
    window.electronAPI.maker.fetchProviderModels = vi.fn(async () => ({ ok: true, models: current, complete: true }));
    const disable = vi.fn<typeof window.electronAPI.maker.setModelDisable>(async () => ({ ok: true as const }));
    window.electronAPI.maker.setModelDisable = disable;
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' })); });
    await waitFor(() => expect(toast.info).toHaveBeenCalledOnce());
    await act(async () => { vi.mocked(toast.info).mock.lastCall![1]!.action!.onClick(); });
    const dialog = await screen.findByRole('alertdialog');
    vi.mocked(updateCustomProvider).mockImplementation(async (_config, _keys, options) => {
      if (!options?.removeWithdrawnModels) return { ok: true };
      setDataOwnerGeneration('owner-2');
      return { ok: true, withdrawnRemoved: [{ agent: 'codex', modelId: 'old-a' }], withdrawnGoneIds: ['old-a'] };
    });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'settings.providers.models.withdrawn.confirm' })); });
    await waitFor(() => expect(updateCustomProvider).toHaveBeenCalledTimes(2));
    expect(resetModelVisibilities).not.toHaveBeenCalled();
    expect(disable).not.toHaveBeenCalled();
  });

  // OAuth discovery stays additions-only even with a complete catalog (review P2);
  // cleanup is scoped to API key connections, so local no-auth ones are excluded too.
  it.each(['oauth', 'none'] as const)('does not offer removal for a %s connection', async (method) => {
    selectWithdrawnProvider(method === 'oauth' ? { method, oauth: providerPresetOAuth('openrouter')! } : { method });
    window.electronAPI.maker.fetchProviderModels = vi.fn(async () => ({ ok: true, models: current, complete: true }));
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' })); });
    await waitFor(() => expect(updateCustomProvider).toHaveBeenCalledOnce());
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('removes only the confirmed withdrawn models and clears their saved choices', async () => {
    const provider = selectWithdrawnProvider();
    window.electronAPI.maker.fetchProviderModels = vi.fn(async () => ({ ok: true, models: current, complete: true }));
    const disable = vi.fn(async () => ({ ok: true as const }));
    window.electronAPI.maker.setModelDisable = disable;
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' })); });
    await waitFor(() => expect(toast.info).toHaveBeenCalledOnce());
    expect(vi.mocked(toast.info).mock.lastCall![0]).toBe('settings.providers.models.withdrawn.refreshFound');
    // The refresh save carries the absence receipt Main later requires for removal.
    expect(vi.mocked(updateCustomProvider).mock.calls[0]![0].runtimes.codex!.models
      .filter(model => model.missingUpstream).map(model => model.id)).toEqual(['old-a']);
    await act(async () => { vi.mocked(toast.info).mock.lastCall![1]!.action!.onClick(); });
    const dialog = await screen.findByRole('alertdialog');
    const boxes = within(dialog).getAllByRole('checkbox');
    // Select-all plus exactly one candidate: manual and still-listed models are never offered.
    expect(boxes).toHaveLength(2);
    expect(within(dialog).getByText('Old A')).toBeTruthy();
    expect(within(dialog).queryByText('Manual')).toBeNull();
    expect((boxes[1] as HTMLInputElement).checked).toBe(true);
    answerRemoval([{ agent: 'codex', modelId: 'old-a' }], ['old-a']);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'settings.providers.models.withdrawn.confirm' })); });
    await waitFor(() => expect(updateCustomProvider).toHaveBeenCalledTimes(2));
    expect(vi.mocked(updateCustomProvider).mock.lastCall![2]).toMatchObject({
      source: 'manual-settings', removeWithdrawnModels: [{ agent: 'codex', modelId: 'old-a' }],
    });
    expect(resetModelVisibilities).toHaveBeenCalledWith(provider.id, [{ agent: 'codex', modelId: 'old-a' }]);
    expect(disable).toHaveBeenCalledWith({ kind: 'model', providerId: provider.id, modelIds: ['old-a'], disabled: false });
    expect(toast.success).toHaveBeenLastCalledWith('settings.providers.models.withdrawn.removed');
  });

  // Runtimes may use different catalogs: a withdrawal seen by one runtime must not
  // remove the model from, or re-enable it on, a runtime that still lists it.
  it('removes a model only from the runtime whose catalog stopped listing it', async () => {
    const config = withdrawnConfig();
    config.runtimes.pi = structuredClone(config.runtimes.codex!);
    const provider = buildUserProvider(config, {});
    providerSnapshotState.customOverride = { ...provider, connected: true };
    providerSnapshotState.order = [provider.id, 'xd'];
    window.electronAPI.maker.fetchProviderModels = vi.fn(async (input: { agent: string }) => ({
      ok: true, complete: true,
      models: input.agent === 'pi' ? [...current, { id: 'old-a', name: 'Old A' }] : current,
    }));
    const disable = vi.fn(async () => ({ ok: true as const }));
    window.electronAPI.maker.setModelDisable = disable;
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' })); });
    await waitFor(() => expect(toast.info).toHaveBeenCalledOnce());
    await act(async () => { vi.mocked(toast.info).mock.lastCall![1]!.action!.onClick(); });
    const dialog = await screen.findByRole('alertdialog');
    answerRemoval([{ agent: 'codex', modelId: 'old-a' }], []);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'settings.providers.models.withdrawn.confirm' })); });
    await waitFor(() => expect(updateCustomProvider).toHaveBeenCalledTimes(2));
    expect(vi.mocked(updateCustomProvider).mock.lastCall![2]?.removeWithdrawnModels)
      .toEqual([{ agent: 'codex', modelId: 'old-a' }]);
    expect(resetModelVisibilities).toHaveBeenCalledWith(provider.id, [{ agent: 'codex', modelId: 'old-a' }]);
    expect(disable).not.toHaveBeenCalled();
  });

  // PR #11550 review: the disable IPC accepts at most 512 IDs, and a stale review
  // (Main removed nothing) must not report success.
  it.each([
    ['batches provider-wide cleanup', 600, 2],
    ['reports a stale review', 0, 0],
  ] as const)('%s after Main applies the removal', async (_name, gone, batches) => {
    selectWithdrawnProvider();
    window.electronAPI.maker.fetchProviderModels = vi.fn(async () => ({ ok: true, models: current, complete: true }));
    const disable = vi.fn<typeof window.electronAPI.maker.setModelDisable>(async () => ({ ok: true as const }));
    window.electronAPI.maker.setModelDisable = disable;
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' })); });
    await waitFor(() => expect(toast.info).toHaveBeenCalledOnce());
    await act(async () => { vi.mocked(toast.info).mock.lastCall![1]!.action!.onClick(); });
    const dialog = await screen.findByRole('alertdialog');
    const ids = Array.from({ length: gone }, (_, index) => `m-${index}`);
    answerRemoval(ids.map(modelId => ({ agent: 'codex' as const, modelId })), ids);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'settings.providers.models.withdrawn.confirm' })); });
    await waitFor(() => expect(updateCustomProvider).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(disable).toHaveBeenCalledTimes(batches));
    expect(disable.mock.calls.every(([input]) => input.kind === 'model' && input.modelIds.length <= 512)).toBe(true);
    if (gone === 0) expect(toast.info).toHaveBeenLastCalledWith('settings.providers.models.withdrawn.stale');
  });

  it('leaves a suspicious withdrawal unselected so nothing is removed by default', async () => {
    selectWithdrawnProvider();
    window.electronAPI.maker.fetchProviderModels = vi.fn(async () => ({ ok: true, models: [], complete: true }));
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' })); });
    await waitFor(() => expect(toast.info).toHaveBeenCalledOnce());
    await act(async () => { vi.mocked(toast.info).mock.lastCall![1]!.action!.onClick(); });
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('settings.providers.models.withdrawn.suspicious')).toBeTruthy();
    const boxes = within(dialog).getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(5);
    expect(boxes.every(box => !box.checked)).toBe(true);
    expect((within(dialog).getByRole('button', { name: 'settings.providers.models.withdrawn.confirm' }) as HTMLButtonElement).disabled).toBe(true);
    expect(updateCustomProvider).toHaveBeenCalledOnce();
  });

  it('keeps a recovery action accessible when the first complete catalog could not be published', async () => {
    providerSnapshotState.loading = true;
    providerSnapshotState.error = { reason: 'storage-quota' };
    refetchProvidersSpy.mockResolvedValue(true);
    render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    expect(screen.getByRole('status').textContent).toContain('catalogRecovery.quota');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'settings.providers.catalogRecovery.retry' }));
    });
    expect(refetchProvidersSpy).toHaveBeenCalledOnce();
    expect(screen.queryByRole('switch', { name: 'Custom model' })).toBeNull();
  });

  it.each([
    ['openrouter-existing', 'oauth', true],
    ['openrouter-new', 'oauth', false],
    ['openrouter-reconnected', 'oauth', true],
    ['openrouter-retry', 'oauth', true],
    ['openrouter-key', 'apiKey', true],
    ['nous-existing', 'oauth', true],
  ] as const)('%s can refresh models using its saved %s connection (existing models: %s)', async (id, method, hasModels) => {
    const isNous = id.startsWith('nous');
    const oauth = providerPresetOAuth(isNous ? 'nous' : 'openrouter')!;
    const baseUrl = isNous ? 'https://inference-api.nousresearch.com/v1' : 'https://openrouter.ai/api/v1';
    providerSnapshotState.customOverride = {
      id, name: id, source: 'user', agents: ['codex'], connected: true,
      auth: method === 'oauth' ? { method, oauth } : { method },
      routing: { codex: { upstream: baseUrl, modelsUrl: `${baseUrl}/models`, authStrategy: method === 'oauth' ? 'oauth-token' : 'api-key-header' } },
      models: { codex: hasModels ? [{ id: 'old-model', name: 'Old', contextWindow: 64000, efforts: [], defaultEffort: null, defaultEnabled: false }] : [] },
    };
    providerSnapshotState.order = [id, 'xd'];
    const fetchModels = vi.fn(async () => ({ ok: true, models: [
      { id: 'old-model', name: 'Old' },
      { id: 'new-model', name: 'New', discoveredMetadata: { nativeApi: 'openai-responses' } },
      { id: 'chat-model', name: 'Chat', discoveredMetadata: { nativeApi: 'openai-completions' } },
    ] }));
    if (id === 'openrouter-retry') fetchModels.mockResolvedValueOnce({ ok: false, models: [] });
    Object.assign(window.electronAPI.maker, { fetchProviderModels: fetchModels });
    if (id === 'openrouter-reconnected') providerSnapshotState.customOverride.connected = false;
    const view = render(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    if (id === 'openrouter-reconnected') {
      providerSnapshotState.customOverride.connected = true;
      view.rerender(<MemoryRouter><ProvidersSection /></MemoryRouter>);
    }
    const refresh = await screen.findByRole('button', { name: 'settings.providers.models.refreshAria' });
    await act(async () => { fireEvent.click(refresh); });
    if (id === 'openrouter-retry') {
      expect(updateCustomProvider).not.toHaveBeenCalled();
      expect((refresh as HTMLButtonElement).disabled).toBe(false);
      await act(async () => { fireEvent.click(refresh); });
      expect(fetchModels).toHaveBeenCalledTimes(2);
    }
    expect(fetchModels).toHaveBeenCalledWith(expect.objectContaining({
      savedProviderId: id, authMethod: method, baseUrl, modelsUrl: `${baseUrl}/models`,
    }));
    if (method === 'oauth') expect(readCustomProviderKey).not.toHaveBeenCalled();
    expect(updateCustomProvider).toHaveBeenCalledWith(expect.objectContaining({ id,
      ...(method === 'oauth' ? { auth: { method, oauth } } : {}),
      runtimes: expect.objectContaining({ codex: expect.objectContaining({ models: expect.arrayContaining([
        expect.objectContaining({ id: 'new-model', discoveredMetadata: { nativeApi: 'openai-responses' } }),
        ...(hasModels ? [expect.objectContaining({ id: 'old-model', contextWindow: 64000, defaultEnabled: false })] : []),
      ]) }) }),
    }), {}, { source: 'manual-settings' });
    const saved = vi.mocked(updateCustomProvider).mock.calls[0]![0];
    // Refresh adds membership without freezing a visibility choice. Native
    // projection decides defaults; compatibility still requires an override.
    for (const modelId of ['new-model', 'chat-model']) {
      const model = saved.runtimes.codex?.models.find(model => model.id === modelId);
      expect(model).toBeDefined();
      expect(model).not.toHaveProperty('defaultEnabled');
    }
    const projected = buildUserProvider(saved).models.codex!;
    expect(projected.find(model => model.id === 'new-model')?.defaultEnabled).toBe(true);
    expect(projected.find(model => model.id === 'chat-model')?.defaultEnabled).toBe(false);
    if (hasModels) expect(projected.find(model => model.id === 'old-model')?.defaultEnabled).toBe(false);
    expect(refetchProvidersSpy).toHaveBeenCalled();
  });
  it('dims GPT Image 2 without a ready image channel, independently of chat connection', async () => {
    providerSnapshotState.order = ['custom', 'xd'];
    providerSnapshotState.customConnected = true;
    const view = render(
      <MemoryRouter>
        <ProvidersSection />
      </MemoryRouter>,
    );
    await screen.findByRole('switch', { name: 'Custom model' });
    fireEvent.click(screen.getByRole('button', { name: 'newChat.modelSelector.category.image1' }));
    providerSnapshotState.customConnected = false;
    view.rerender(
      <MemoryRouter>
        <ProvidersSection />
      </MemoryRouter>,
    );
    const imageRow = () => screen.getByText('GPT Image 2').closest('div.group')!;
    expect(imageRow().classList.contains('opacity-55')).toBe(true);
    expect(screen.getByText('GPT Image 2').getAttribute('style')).toBe(
      screen.getByText('Custom model').getAttribute('style'),
    );
    providerSnapshotState.mediaReady = true;
    view.rerender(
      <MemoryRouter>
        <ProvidersSection />
      </MemoryRouter>,
    );
    expect(imageRow().classList.contains('opacity-55')).toBe(false);
    expect(screen.getByRole('switch', { name: 'Custom model' }).getAttribute('aria-checked')).toBe(
      'false',
    );
    providerSnapshotState.mediaReady = false;
    providerSnapshotState.customConnected = true;
    view.rerender(
      <MemoryRouter>
        <ProvidersSection />
      </MemoryRouter>,
    );
    expect(imageRow().classList.contains('opacity-55')).toBe(true);
    expect(screen.getByRole('switch', { name: 'Custom model' }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('keeps selections but blocks toggles when a connected source becomes unavailable', async () => {
    providerSnapshotState.order = ['custom', 'xd'];
    const view = render(
      <MemoryRouter>
        <ProvidersSection />
      </MemoryRouter>,
    );
    let toggle = (await screen.findByRole('switch', { name: 'Custom model' })) as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('settings.providers.models.manage.selected:1')).toBeTruthy();
    providerSnapshotState.customConnected = false;
    view.rerender(
      <MemoryRouter>
        <ProvidersSection />
      </MemoryRouter>,
    );
    toggle = screen.getByRole('switch', { name: 'Custom model' }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('settings.providers.models.manage.selected:0')).toBeTruthy();
    fireEvent.click(toggle);
    expect(setModelVisibilities).not.toHaveBeenCalled();
    expect(screen.getByText('settings.providers.models.manage.connectionRequired')).toBeTruthy();
    providerSnapshotState.customConnected = true;
    view.rerender(
      <MemoryRouter>
        <ProvidersSection />
      </MemoryRouter>,
    );
    expect(
      (screen.getByRole('switch', { name: 'Custom model' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.queryByText('settings.providers.models.manage.connectionRequired')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Custom model' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(screen.getByText('settings.providers.models.manage.selected:1')).toBeTruthy();
    expect(setModelVisibilities).not.toHaveBeenCalled();
  });

  it('首个可见供应商默认选中;未连接内置渠道不占行;零模型仍可手动刷新', async () => {
    // ProvidersSection 内部消费 useSearchParams(深链定位),测试需要 Router 上下文。
    render(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));
    expect(requestAutoRefreshSpy).toHaveBeenCalledWith('providers-open');

    // 左栏保留品牌翻译，详情头使用连接的实际显示名。
    expect(
      (await screen.findAllByText('settings.providers.xd.title')).length,
    ).toBeGreaterThanOrEqual(1);
    // 详情标题的模型数/订阅标签必须在可用宽度内折行，不能溢出覆盖右侧连接操作。
    const identity = screen.getByTestId('provider-detail-identity');
    const metadata = screen.getByTestId('provider-detail-metadata');
    expect(identity.contains(metadata)).toBe(true);
    expect(identity.classList.contains('flex-auto')).toBe(true);
    expect(metadata.classList.contains('flex-wrap')).toBe(true);
    // 未连接的 Anthropic 不出现在左栏(无检测建议时整页不出现)。
    expect(screen.queryByText('Anthropic')).toBeNull();
    // xd 实时模型为空 → 详情仍渲染模型工具行与刷新入口，避免用户无从恢复。
    expect(screen.getByText('settings.providers.detail.emptyModels')).not.toBeNull();
    expect(screen.getByText('settings.providers.models.manage.title')).not.toBeNull();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'settings.providers.models.refreshBuiltinAria' }),
      );
    });
    expect(refreshBuiltinModelsSpy).toHaveBeenCalledWith('xd');
  });

  it('同一事件循环内连续点击刷新只启动一个请求', async () => {
    let resolveRefresh!: (value: { ok: true; providerId: 'xd' }) => void;
    const pendingRefresh = new Promise<{ ok: true; providerId: 'xd' }>((resolve) => {
      resolveRefresh = resolve;
    });
    refreshBuiltinModelsSpy.mockReturnValueOnce(pendingRefresh);
    render(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));

    const button = await screen.findByRole('button', {
      name: 'settings.providers.models.refreshBuiltinAria',
    });
    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    expect(refreshBuiltinModelsSpy).toHaveBeenCalledTimes(1);
    const refreshingButton = screen.getByRole('button', {
      name: 'settings.providers.models.refreshingAria',
    });
    expect(refreshingButton.getAttribute('title')).toBe('settings.providers.models.refreshingAria');

    await act(async () => {
      resolveRefresh({ ok: true, providerId: 'xd' });
      await pendingRefresh;
    });
  });

  it('内置刷新失败按错误码区分文案:dev 禁网提示跳过,其余保持通用失败', async () => {
    refreshBuiltinModelsSpy.mockRejectedValueOnce(
      createIpcError('MODEL_CATALOG_FETCH_DISABLED', '模型目录远程拉取未启用'),
    );
    refreshBuiltinModelsSpy.mockRejectedValueOnce(new Error('network down'));
    render(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'settings.providers.models.refreshBuiltinAria' }),
      );
    });
    expect(toast.info).toHaveBeenLastCalledWith('settings.providers.models.refreshFetchDisabled');

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'settings.providers.models.refreshBuiltinAria' }),
      );
    });
    expect(toast.error).toHaveBeenLastCalledWith('settings.providers.models.refreshFailed');
  });

  it('检测到本机 CLI 且渠道未连接 → 建议行出现,点击直达向导授权步', async () => {
    scanResult = {
      detections: [
        { cli: 'claude-cli', providerId: 'anthropic', installed: true, loggedIn: true },
        { cli: 'codex-cli', providerId: 'openai', installed: false, loggedIn: false },
      ],
    };
    render(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));

    // 建议组标签 + Anthropic 建议行(codex 未安装不出现)。
    expect(await screen.findByText('settings.providers.detect.groupLabel')).not.toBeNull();
    const action = screen.getByText('settings.providers.detect.action');
    fireEvent.click(action.closest('button')!);

    // 向导以 entry 直达 anthropic。
    expect(screen.getByTestId('wizard-stub')).not.toBeNull();
    expect(wizardSpy).toHaveBeenCalledWith({ kind: 'builtin', providerId: 'anthropic' });
  });

  it('首次记录可见项，并用方向键提交新的可见顺序', async () => {
    providerSnapshotState.order = ['anthropic', 'xd'];
    const view = render(
      React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)),
    );

    const handles = await screen.findAllByRole('button', {
      name: 'settings.providers.order.handle',
    });
    expect(setProviderOrderSpy).toHaveBeenCalledWith('owner-1', 1, ['custom']);
    await act(async () => {
      fireEvent.keyDown(handles[0]!, { key: 'ArrowDown' });
      await Promise.resolve();
    });
    // Renderer 只提交左栏顺序；Main 负责保留曾出现但当前隐藏的供应商槽位。
    expect(setProviderOrderSpy).toHaveBeenLastCalledWith('owner-1', 1, ['custom', 'xd']);
    const selectedRows = screen
      .getAllByRole('button')
      .filter((button) => button.getAttribute('aria-current') === 'true');
    expect(selectedRows).toHaveLength(1);
    expect(selectedRows[0]?.textContent).toContain('settings.providers.xd.title');
    expect(screen.queryByRole('button', { name: 'settings.providers.order.reset' })).toBeNull();

    // Main 对未观察隐藏项的权威结果会把它放到末尾。pending 只比较左栏可见顺序，
    // 收到该快照后应清除；后续 Main 顺序变化不得再被旧乐观状态覆盖。
    await act(async () => {
      providerSnapshotState.order = ['custom', 'xd', 'anthropic'];
      view.rerender(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));
      await Promise.resolve();
    });
    await act(async () => {
      providerSnapshotState.order = ['xd', 'custom', 'anthropic'];
      view.rerender(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));
      await Promise.resolve();
    });
    const providerRows = screen
      .getAllByRole('button')
      .filter((button) => button.hasAttribute('aria-current'));
    expect(providerRows[0]?.textContent).toContain('settings.providers.xd.title');
    expect(providerRows[1]?.textContent).toContain('Custom');
  });

  it('已有顺序快照挂载时不自动回写，避免旧窗口覆盖显式排序', async () => {
    providerSnapshotState.order = ['anthropic', 'custom', 'xd'];
    render(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));

    await screen.findAllByRole('button', {
      name: 'settings.providers.order.handle',
    });
    expect(setProviderOrderSpy).not.toHaveBeenCalled();
  });

  it('写入结束后的同目录权威快照会结束乐观排序，以另一窗口的后写结果为准', async () => {
    let resolveOrderWrite!: (value: { ok: true }) => void;
    const orderWrite = new Promise<{ ok: true }>((resolve) => {
      resolveOrderWrite = resolve;
    });
    setProviderOrderSpy.mockReturnValueOnce(orderWrite);
    const view = render(
      React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)),
    );

    const handles = await screen.findAllByRole('button', {
      name: 'settings.providers.order.handle',
    });
    fireEvent.keyDown(handles[0]!, { key: 'ArrowDown' });
    let providerRows = screen
      .getAllByRole('button')
      .filter((button) => button.hasAttribute('aria-current'));
    expect(providerRows[0]?.textContent).toContain('Custom');
    expect(providerRows[1]?.textContent).toContain('settings.providers.xd.title');

    await act(async () => {
      resolveOrderWrite({ ok: true });
      await orderWrite;
      await Promise.resolve();
    });
    expect(refetchProvidersSpy).toHaveBeenCalledOnce();

    // B 窗口后写成为 Main 最终顺序；目录成员没变，但新快照必须结束 A 的 pending。
    await act(async () => {
      providerSnapshotState.order = ['anthropic', 'xd', 'custom'];
      view.rerender(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));
      await Promise.resolve();
    });
    providerRows = screen
      .getAllByRole('button')
      .filter((button) => button.hasAttribute('aria-current'));
    expect(providerRows[0]?.textContent).toContain('settings.providers.xd.title');
    expect(providerRows[1]?.textContent).toContain('Custom');
  });

  it('切换数据 owner 后会按新 owner 重新记录可见项', async () => {
    providerSnapshotState.order = ['anthropic', 'xd'];
    const view = render(
      React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)),
    );
    await waitFor(() => {
      expect(setProviderOrderSpy).toHaveBeenCalledWith('owner-1', 1, ['custom']);
    });
    setProviderOrderSpy.mockClear();

    await act(async () => {
      authState.dataOwnerId = 'owner-2';
      view.rerender(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));
      await Promise.resolve();
    });
    expect(setProviderOrderSpy).not.toHaveBeenCalled();

    await act(async () => {
      providerSnapshotState.dataOwnerId = 'owner-2';
      providerSnapshotState.ownerGeneration = 2;
      providerSnapshotState.order = ['xd'];
      view.rerender(React.createElement(MemoryRouter, null, React.createElement(ProvidersSection)));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(setProviderOrderSpy).toHaveBeenCalledWith('owner-2', 2, ['custom']);
    });
  });
});
