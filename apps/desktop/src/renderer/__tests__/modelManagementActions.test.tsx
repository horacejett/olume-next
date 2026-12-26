// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProviderView } from '@cindy/model-providers';
import { buildUnionRows, UnifiedModelList } from '../components/settings/UnifiedModelList';
import {
  __resetForTest,
  isModelEnabled,
  setModelVisibility,
  setModelVisibilityOwner,
} from '../state/modelVisibilityPrefs';

const writeFailure = vi.hoisted(() => vi.fn());
vi.mock('@/lib/toast', () => ({ toast: { error: writeFailure } }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm: vi.fn() }),
}));
vi.mock('../hooks/useModelPricing', () => ({
  useGatewayModelPricing: () => null,
  useReferenceModelPricing: () => null,
}));
vi.mock('../components/settings/ModelAdvancedDrawer', () => ({ ModelAdvancedDrawer: () => null }));

const models = Array.from({ length: 9 }, (_, i) => ({
  id: `google/gemini-${i}`,
  name: `Gemini ${i}`,
  contextWindow: 100000,
  efforts: [],
  defaultEffort: null,
  defaultEnabled: false,
}));
const provider: ProviderView = {
  id: 'xd',
  name: 'Cindy AI',
  source: 'builtin',
  connected: true,
  auth: { method: 'apiKey' },
  agents: ['claude-code', 'codex', 'pi'],
  routing: {},
  models: {
    'claude-code': models,
    codex: models,
    pi: models.map((m) => ({ ...m, piApi: 'google-generative-ai' })),
  },
};
const enabled = (agent: 'claude-code' | 'codex' | 'pi', i = 0) =>
  isModelEnabled(agent, provider.id, provider.models[agent]![i]);
function menu() {
  fireEvent.keyDown(screen.getByRole('button', { name: 'settings.providers.models.manage.menu' }), {
    key: 'Enter',
  });
}
async function command(key: string) {
  menu();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('menuitem', { name: `settings.providers.models.manage.${key}` }),
    );
  });
}

beforeEach(async () => {
  writeFailure.mockClear();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      maker: {
        claimLegacyModelVisibilityOwner: () => ({
          dataOwnerId: 'management',
          ownerGeneration: 1,
          canWriteOwnerScoped: true,
          canInitialize: true,
        }),
        syncModelVisibility: vi.fn(async () => undefined),
        setModelDisable: vi.fn(async () => ({ ok: true })),
      },
    },
  });
  __resetForTest();
  await setModelVisibilityOwner('management', 1, 'cloud');
});
afterEach(() => {
  cleanup();
  __resetForTest();
  vi.restoreAllMocks();
});

it('all selection enables one recommended harness, clear always closes it, and repeat works', async () => {
  render(<UnifiedModelList provider={provider} />);
  await command('showAll');
  for (let i = 0; i < models.length; i++) {
    expect(enabled('pi', i)).toBe(true);
    expect(enabled('codex', i)).toBe(false);
    expect(enabled('claude-code', i)).toBe(false);
  }
  await command('hideAll');
  expect(enabled('pi')).toBe(false);
  await command('showAll');
  expect(enabled('pi')).toBe(true);
  await command('reset');
  expect(enabled('pi')).toBe(false);
});

it('search and arrangement never write preferences; bulk selection preserves advanced choices', async () => {
  await act(async () => {
    await setModelVisibility('codex', 'xd', models[0].id, true);
  });
  render(<UnifiedModelList provider={provider} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Gemini 0' } });
  menu();
  fireEvent.click(
    screen.getByRole('menuitemradio', { name: 'settings.providers.models.manage.byName' }),
  );
  expect(enabled('codex')).toBe(true);
  expect(enabled('pi')).toBe(false);
  await command('showAll');
  expect(enabled('codex')).toBe(true);
  expect(enabled('pi')).toBe(false);
  expect(enabled('pi', 1)).toBe(true);
  // Clearing acts on all models in this source, even while a search is active.
  await command('hideAll');
  expect(enabled('codex')).toBe(false);
  expect(enabled('pi', 1)).toBe(false);
});

it('waits for the shared lock and reports asynchronous write failures', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const request = vi.fn((_key: string, run: () => boolean) => held.then(run));
  vi.stubGlobal('navigator', { locks: { request } });
  try {
    render(<UnifiedModelList provider={provider} />);
    await command('showAll');
    expect(enabled('pi')).toBe(false);
    await act(async () => release());
    await waitFor(() => expect(enabled('pi')).toBe(true));
    request.mockRejectedValueOnce(new Error('lock unavailable'));
    await command('hideAll');
    await waitFor(() => expect(writeFailure).toHaveBeenCalledWith('settings.providers.models.visibilityWriteFailed'));
    expect(enabled('pi')).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});

// Unit: executable decision/rerank rows have only an execution-disable switch, not
// a chat-selector visibility preference; they must not be filed as hidden chat models.
it('keeps available non-chat evaluation models in their own groups', () => {
  render(<UnifiedModelList provider={{ ...provider, models: {},
    evaluationModels: [{ id: 'example-decision', name: 'Decision', mode: 'evaluation' }, { id: 'example-rerank', name: 'Rerank', mode: 'rerank' }],
    availableMediaModelIds: ['example-decision', 'example-rerank'],
  }} />);
  expect(screen.queryByText('settings.providers.models.hiddenGroup')).toBeNull();
  expect(screen.getAllByText('newChat.modelSelector.category.rerank').length).toBeGreaterThan(0);
});

it.each(['evaluation', 'rerank'] as const)('standalone %s models have one enable switch that writes access', async mode => {
  const entry = { id: `example-${mode}`, name: 'Standalone model', mode,
    availability: 'available' as const, modalities: { input: [], output: [] } };
  const view = { ...provider, models: {}, evaluationModels: [entry], availableMediaModelIds: [entry.id] };
  await setModelVisibility('claude-code', 'xd', entry.id, true);
  render(<UnifiedModelList provider={view} focusModelId={entry.id} />);
  const toggle = await screen.findByRole('switch', { name: entry.name });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect((toggle as HTMLButtonElement).disabled).toBe(false);
  await act(async () => { fireEvent.click(toggle); });
  const row = buildUnionRows(view)[0];
  expect(window.electronAPI.maker.setModelDisable).toHaveBeenLastCalledWith(
    { kind: 'model', providerId: 'xd', modelIds: [entry.id], disabled: true });
  expect(screen.getByRole('switch', { name: entry.name }).getAttribute('aria-checked')).toBe('false');
  expect(isModelEnabled('claude-code', 'xd', row.byAgent['claude-code']!)).toBe(true);
  await act(async () => { fireEvent.click(screen.getByRole('switch', { name: entry.name })); });
  expect(window.electronAPI.maker.setModelDisable).toHaveBeenLastCalledWith(
    { kind: 'model', providerId: 'xd', modelIds: [entry.id], disabled: false });
  expect(screen.getByRole('switch', { name: entry.name }).getAttribute('aria-checked')).toBe('true');
});

it('a function-type model turned off by the old visibility record stays off until switched on', async () => {
  const entry = { id: 'example-legacy', name: 'Standalone model', mode: 'rerank' as const,
    availability: 'available' as const, modalities: { input: [], output: [] } };
  const view = { ...provider, models: {}, evaluationModels: [entry], availableMediaModelIds: [entry.id] };
  await setModelVisibility('claude-code', 'xd', entry.id, false);
  render(<UnifiedModelList provider={view} focusModelId={entry.id} />);
  const toggle = await screen.findByRole('switch', { name: entry.name });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await act(async () => { fireEvent.click(toggle); });
  const row = buildUnionRows(view)[0];
  await waitFor(() => expect(isModelEnabled('claude-code', 'xd', row.byAgent['claude-code']!)).toBe(true));
  expect(window.electronAPI.maker.setModelDisable).not.toHaveBeenCalled();
  expect(screen.getByRole('switch', { name: entry.name }).getAttribute('aria-checked')).toBe('true');
});
