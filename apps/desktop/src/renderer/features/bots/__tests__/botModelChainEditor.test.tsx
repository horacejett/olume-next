// @vitest-environment jsdom
vi.mock('@/hooks/useModelRouteDevices', () => ({ useModelRouteDevices: () => ({ devices: [{ deviceId: 'share:one', name: 'Shared account' }] }) }));
vi.mock('@/hooks/useDeviceProviders', () => ({ useDeviceProviders: () => ({ providers: [] }) }));


import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { modelSelectorProps, roster, defaultModel } = vi.hoisted(() => ({
  modelSelectorProps: vi.fn(),
  defaultModel: { model: 'default-model' },
  roster: { availableVendors: new Set(['cc', 'codex', 'pi']), loaded: true },
}));

const confirmGroupRemoval = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useOptionalConfirmDialog: () => ({ confirm: confirmGroupRemoval }),
}));
vi.mock('react-i18next', async importActual => ({ ...await importActual<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock('@/hooks/useAvailableAgents', () => ({ useAvailableAgents: () => roster }));

vi.mock('@/components/new-chat/ModelSelector', () => ({
  ModelSelector: (props: {
    modelId: string;
    onEffortChange: (effort: string) => void;
    onFastModeChange: (enabled: boolean) => void;
    onUnifiedSelect: (selection: {
      providerId: string;
      modelId: string;
      effort?: string;
      engine: 'cc' | 'codex' | 'pi';
      fast: boolean;
      favoriteUid: string | null;
    }) => void;
  }) => {
    modelSelectorProps(props);
    return (
      <div data-testid={`model-selector-${props.modelId}`}>
        <button onClick={() => props.onEffortChange("high")}>set-high-effort</button>
        <button onClick={() => props.onFastModeChange(true)}>enable-fast-mode</button>
        <button
          type="button"
          onClick={() =>
            props.onUnifiedSelect({
              providerId: 'openai',
              modelId: 'gpt-5.6-sol',
              effort: 'medium',
              engine: 'codex',
              fast: true,
              favoriteUid: null,
            })
          }
        >
          choose-official-codex-model
        </button>
        <button
          type="button"
          onClick={() =>
            props.onUnifiedSelect({
              providerId: 'anthropic',
              modelId: 'claude-opus-5',
              engine: 'cc',
              fast: false,
              favoriteUid: null,
            })
          }
        >
          choose-official-claude-model
        </button>
      </div>
    );
  },
}));

vi.mock('../botStore', () => ({
  getEffectiveBotModelSettings: () => ({
    model: defaultModel.model,
    providerId: null,
    effort: '',
    fastMode: false,
  }),
}));

vi.mock('../botPronounContext', () => ({
  useBotTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${JSON.stringify(options)}` : key,
  }),
}));

import { BotModelChainEditor } from '../BotModelChainEditor';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { ModelGroupsConfig } from '../../../../shared/modelGroups';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  roster.availableVendors = new Set(['cc', 'codex', 'pi']);
  roster.loaded = true;
  defaultModel.model = 'default-model';
});

describe('BotModelChainEditor', () => {
  const primary = { harness: 'codex' as const, model: 'primary-model', providerId: 'openai', effort: 'medium', fastMode: false };
  const firstFallback = { ...primary, model: 'first-fallback' };
  const secondFallback = { ...primary, model: 'second-fallback' };

  it('detaches a saved group when a concrete source is selected', () => {
    const onChange = vi.fn();
    render(<BotModelChainEditor value={[{ ...primary, modelGroup: 'work' }]} onChange={onChange} />);
    fireEvent.click(screen.getByText('choose-official-claude-model'));
    const next = onChange.mock.calls[0]![0][0];
    expect(next.modelGroup).toBeUndefined();
    expect(next.providerId).toBe('anthropic');
  });

  describe('local BOT groups', () => {
    afterEach(() => {
      cleanup();
      setDataOwnerGeneration(null);
      vi.unstubAllGlobals();
    });

    function setup() {
      let config: ModelGroupsConfig = { routes: [] };
      setDataOwnerGeneration('test-owner');
      const modelGroups = {
        get: vi.fn(async () => config),
        set: vi.fn(async (value: ModelGroupsConfig) => { config = value; return config; }),
        resolve: vi.fn(async () => ({
          outcome: 'routed', route: { agentKind: 'codex', model: primary.model, providerId: primary.providerId, effort: 'medium' },
        })),
      };
      vi.stubGlobal('electronAPI', { modelGroups });
      vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
      return modelGroups;
    }

    it('saves explicit sources in order and lets a second BOT select the same group after a dry run', async () => {
      const api = setup();
      const first = render(<BotModelChainEditor value={[primary, firstFallback]} onChange={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: 'modelGroups.title' }));
      const input = await screen.findByLabelText('modelGroups.settings.name');
      await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false));
      fireEvent.change(input, { target: { value: 'Office' } });
      fireEvent.click(screen.getByText('bots.modelChain.saveGroup'));
      await screen.findByText('Office');
      expect(api.set).toHaveBeenCalledTimes(1);
      const saved = api.set.mock.calls[0]![0].routes[0]!;
      expect(saved.candidates.map(item => [item.providerId, item.model])).toEqual([
        ['openai', primary.model], ['openai', firstFallback.model],
      ]);
      first.unmount();
      const change = vi.fn();
      render(<BotModelChainEditor value={[secondFallback]} onChange={change} />);
      fireEvent.click(screen.getByRole('button', { name: 'modelGroups.title' }));
      fireEvent.click(await screen.findByText('Office'));
      await waitFor(() => expect(change).toHaveBeenCalledWith([expect.objectContaining({
        modelGroup: saved.id, model: primary.model, providerId: 'openai',
      })]));
      expect(api.resolve).toHaveBeenCalledWith({ selection: { type: 'route', id: saved.id }, dryRun: true });
    });

    it('keeps the group identity when renamed, and detaches only on confirmed removal', async () => {
      const api = setup();
      const group = { id: 'day', name: 'Day', strategy: 'order' as const, candidates: [] };
      await api.set({ routes: [group] });
      api.set.mockClear();
      const change = vi.fn();
      render(<BotModelChainEditor value={[{ ...primary, modelGroup: group.id }]} onChange={change} />);
      fireEvent.click(screen.getByRole('button', { name: 'modelGroups.title' }));
      fireEvent.click(await screen.findByLabelText('modelGroups.settings.rename:{"name":"Day"}'));
      fireEvent.change(screen.getByLabelText('modelGroups.settings.name'), { target: { value: 'Work' } });
      fireEvent.click(screen.getByText('modelGroups.settings.save'));
      const remove = await screen.findByLabelText('modelGroups.settings.deleteRouteConfirmTitle:{"name":"Work"}');
      expect(api.set).toHaveBeenCalledWith({ routes: [{ ...group, name: 'Work' }] });
      confirmGroupRemoval.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      await act(async () => { fireEvent.click(remove); });
      expect(api.set).toHaveBeenCalledTimes(1);
      expect(change).not.toHaveBeenCalled();
      fireEvent.click(remove);
      await waitFor(() => expect(api.set).toHaveBeenLastCalledWith({ routes: [] }));
      expect(change).toHaveBeenCalledWith([primary]);
    });

    it('ignores a preview arriving after the owner has changed', async () => {
      const api = setup();
      const config: ModelGroupsConfig = { routes: [{ id: 'work', name: 'Office', strategy: 'order', candidates: [] }] };
      api.get.mockResolvedValue(config);
      let finish!: () => void;
      const block = new Promise<void>(resolve => { finish = resolve; });
      api.resolve.mockImplementation(async () => {
        await block;
        return { outcome: 'routed', route: { agentKind: 'codex', model: primary.model, providerId: primary.providerId, effort: 'medium' } };
      });
      const change = vi.fn();
      render(<BotModelChainEditor value={[primary]} onChange={change} />);
      fireEvent.click(screen.getByRole('button', { name: 'modelGroups.title' }));
      fireEvent.click(await screen.findByText('Office'));
      expect(api.resolve).toHaveBeenCalledTimes(1);
      await act(async () => { setDataOwnerGeneration('replacement'); finish(); await block; });
      expect(change).not.toHaveBeenCalled();
    });

    it('keeps local settings out of remote and one-off task pickers', () => {
      const api = setup();
      render(<><BotModelChainEditor remote value={[primary]} onChange={vi.fn()} />
        <BotModelChainEditor allowFallbacks={false} value={[primary]} onChange={vi.fn()} /></>);
      expect(screen.queryByRole('button', { name: 'modelGroups.title' })).toBeNull();
      expect(api.get).not.toHaveBeenCalled();
    });
  });

  function expand(container: HTMLElement) {
    const details = container.querySelector('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    return within(details);
  }

  it('lists and numbers only fallbacks, and edits the second route without replacing the primary', () => {
    const onChange = vi.fn();
    const view = render(<BotModelChainEditor value={[primary, firstFallback]} onChange={onChange} />);
    const fallbacks = expand(view.container);

    expect(screen.getAllByTestId('model-selector-primary-model')).toHaveLength(1);
    expect(fallbacks.queryByTestId('model-selector-primary-model')).toBeNull();
    expect(fallbacks.getByText('bots.modelChain.options:{"count":1}')).toBeTruthy();
    expect(fallbacks.getByText('1')).toBeTruthy();
    expect(fallbacks.queryByText('2')).toBeNull();
    const picker = within(fallbacks.getByTestId('model-selector-first-fallback'));
    fireEvent.click(picker.getByText('choose-official-codex-model'));
    expect(onChange).toHaveBeenLastCalledWith([primary, {
      harness: 'codex', providerId: 'openai', model: 'gpt-5.6-sol', effort: 'medium', fastMode: true,
    }]);
    fireEvent.click(picker.getByText('set-high-effort'));
    expect(onChange).toHaveBeenLastCalledWith([primary, { ...firstFallback, effort: 'high' }]);
    fireEvent.click(picker.getByText('enable-fast-mode'));
    expect(onChange).toHaveBeenLastCalledWith([primary, { ...firstFallback, fastMode: true }]);
  });

  it('reorders and removes fallbacks while keeping the primary in place', () => {
    const onChange = vi.fn();
    const view = render(<BotModelChainEditor value={[primary, firstFallback, secondFallback]} onChange={onChange} />);
    const fallbacks = expand(view.container);
    const up = fallbacks.getAllByLabelText('bots.modelChain.moveUp');
    expect((up[0] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(up[0]!);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(up[1]!);
    expect(onChange).toHaveBeenLastCalledWith([primary, secondFallback, firstFallback]);
    fireEvent.click(fallbacks.getAllByLabelText('bots.modelChain.moveDown')[0]!);
    expect(onChange).toHaveBeenLastCalledWith([primary, secondFallback, firstFallback]);
    fireEvent.click(fallbacks.getAllByLabelText('bots.modelChain.remove')[0]!);
    expect(onChange).toHaveBeenLastCalledWith([primary, secondFallback]);

    view.rerender(<BotModelChainEditor value={[primary, secondFallback]} onChange={onChange} />);
    expect(fallbacks.getByText('1')).toBeTruthy();
    expect(fallbacks.queryByText('2')).toBeNull();
    fireEvent.click(fallbacks.getByLabelText('bots.modelChain.remove'));
    expect(onChange).toHaveBeenLastCalledWith([primary]);
  });

  it('shows no fallback rows for a primary-only chain and appends the first fallback', () => {
    const onChange = vi.fn();
    const view = render(<BotModelChainEditor value={[primary]} onChange={onChange} />);
    const fallbacks = expand(view.container);
    expect(fallbacks.getByText('bots.modelChain.options:{"count":0}')).toBeTruthy();
    expect(fallbacks.queryByTestId('model-selector-primary-model')).toBeNull();
    expect(fallbacks.queryByLabelText('bots.modelChain.remove')).toBeNull();
    fireEvent.click(fallbacks.getByText('bots.modelChain.add'));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(fallbacks.getByTestId('model-selector-')).getByText('choose-official-codex-model'));
    expect(onChange).toHaveBeenLastCalledWith([primary, expect.objectContaining({ model: 'gpt-5.6-sol' })]);
  });

  it('uses the standard configurable picker for the current harness', () => {
    render(
      <BotModelChainEditor
        value={[
          {
            harness: 'pi',
            model: 'z-ai/glm-5.3-flash',
            providerId: 'xd',
            effort: 'high',
            fastMode: false,
          },
        ]}
        onChange={vi.fn()}
        hiddenVendors={['codex']}
      />,
    );

    expect(modelSelectorProps).toHaveBeenCalledTimes(1);
    expect(modelSelectorProps.mock.calls[0]?.[0].unifiedLayout).toBeUndefined();
    expect(modelSelectorProps.mock.calls[0]?.[0].unifiedLayoutControls).toBeUndefined();
    expect(modelSelectorProps.mock.calls[0]?.[0]).toMatchObject({
      configurationEnabled: true,
      vendorKey: 'pi',
      unifiedPanel: true,
      unifiedAgents: ['pi', 'claude-code'],
      triggerVariant: 'toolbar',
    });
  });

  it('blocks picker callbacks and chain controls when disabled', () => {
    const route = { harness: 'codex' as const, model: 'saved-model', providerId: 'openai', effort: '', fastMode: false };
    const onChange = vi.fn();
    const restore = vi.fn();
    const view = render(<BotModelChainEditor value={[route, { ...route, model: 'backup' }]} onChange={onChange} onRestoreDefault={restore} disabled />);
    expect(modelSelectorProps.mock.lastCall?.[0].disabled).toBe(true);
    // Simulate callbacks from content portaled outside the disabled trigger.
    fireEvent.click(screen.getByText('choose-official-codex-model'));
    fireEvent.click(screen.getByText('set-high-effort'));
    fireEvent.click(screen.getByText('enable-fast-mode'));
    const details = view.container.querySelector('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    for (const label of ['bots.modelChain.moveUp', 'bots.modelChain.moveDown', 'bots.modelChain.remove']) {
      for (const button of screen.getAllByLabelText(label)) {
        expect((button as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(button);
      }
    }
    fireEvent.click(screen.getByText('bots.modelChain.add'));
    fireEvent.click(screen.getByText('bots.model.restoreDefault'));
    expect(onChange).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
  });

  it('allows selecting the first route when the default chain is empty', () => {
    const onChange = vi.fn();
    render(<BotModelChainEditor value={[]} onChange={onChange} />);
    fireEvent.click(screen.getByText('choose-official-codex-model'));
    expect(onChange).toHaveBeenCalledWith([{ harness: 'codex', providerId: 'openai', model: 'gpt-5.6-sol', effort: 'medium', fastMode: true }]);
  });

  it('allows shared models without a locally installed harness and waits for an explicit backup choice', () => {
    roster.availableVendors = new Set();
    roster.loaded = false;
    const onChange = vi.fn();
    const view = render(<BotModelChainEditor value={[]} onChange={onChange} />);
    const props = modelSelectorProps.mock.lastCall?.[0];
    expect(props).toMatchObject({ disabled: false, unifiedAgents: ['pi', 'codex', 'claude-code'],
      remoteAgent: { devices: [{ deviceId: 'share:one', name: 'Shared account' }] } });
    props.onUnifiedSelect({ engine: 'codex', modelId: 'remote-model', providerId: 'openai', effort: 'medium', fast: false,
      agentDevice: { deviceId: 'share:one', name: 'Shared account' } });
    expect(onChange).toHaveBeenLastCalledWith([{ harness: 'codex', model: 'remote-model', providerId: 'openai',
      effort: 'medium', fastMode: false, agentDeviceId: 'share:one' }]);
    onChange.mockClear();
    const details = view.container.querySelector('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    fireEvent.click(screen.getByText('bots.modelChain.add'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('writes depth and fast mode to the selected route without changing its model', () => {
    const route = { harness: 'codex' as const, model: 'gpt-5.6-sol',
      providerId: 'openai', effort: 'medium', fastMode: false };
    const fallback = { ...route, model: 'fallback-model' };
    const onChange = vi.fn();
    render(<BotModelChainEditor value={[route, fallback]} onChange={onChange} />);
    fireEvent.click(screen.getByText('set-high-effort'));
    expect(onChange).toHaveBeenLastCalledWith([{ ...route, effort: 'high' }, fallback]);
    fireEvent.click(screen.getByText('enable-fast-mode'));
    expect(onChange).toHaveBeenLastCalledWith([{ ...route, fastMode: true }, fallback]);
    expect(modelSelectorProps.mock.calls[0]?.[0].unifiedSelectionPolicy).toBeUndefined();
  });

  it('keeps remote routes editable when the roster is unknown, then applies the recovered roster', () => {
    // useAvailableAgents retains this state after a rejected tunnel request.
    roster.availableVendors = new Set();
    roster.loaded = false;
    const onChange = vi.fn();
    const props = { deviceId: 'remote-host', value: [primary], onChange };
    const view = render(<BotModelChainEditor {...props} hiddenVendors={['pi']} />);
    expect(modelSelectorProps.mock.lastCall?.[0]).toMatchObject({
      deviceId: 'remote-host', disabled: false, unifiedAgents: ['codex', 'claude-code'],
    });
    fireEvent.click(screen.getByText('set-high-effort'));
    expect(onChange).toHaveBeenLastCalledWith([{ ...primary, effort: 'high' }]);
    fireEvent.click(screen.getByText('enable-fast-mode'));
    expect(onChange).toHaveBeenLastCalledWith([{ ...primary, fastMode: true }]);
    fireEvent.click(screen.getByText('choose-official-claude-model'));
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ harness: 'claude', providerId: 'anthropic' })]);

    const fallbacks = expand(view.container);
    fireEvent.click(fallbacks.getByText('bots.modelChain.add'));
    onChange.mockClear();
    fireEvent.click(fallbacks.getByText('choose-official-codex-model'));
    expect(onChange).toHaveBeenCalledWith([primary, expect.objectContaining({ harness: 'codex', providerId: 'openai' })]);

    roster.loaded = true;
    roster.availableVendors = new Set(['codex']);
    onChange.mockClear();
    view.rerender(<BotModelChainEditor {...props} hiddenVendors={['pi']} />);
    expect(modelSelectorProps.mock.lastCall?.[0].unifiedAgents).toEqual(['codex', 'claude-code']);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('choose-official-claude-model'));
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ harness: 'claude' })]);
  });

  it('keeps remote catalog selection available when the home roster is empty', () => {
    roster.availableVendors = new Set();
    const onChange = vi.fn();
    const view = render(<BotModelChainEditor deviceId="remote-host" value={[]} onChange={onChange} />);
    expect(modelSelectorProps.mock.lastCall?.[0].unifiedAgents).toEqual(['pi', 'codex', 'claude-code']);
    expect((expand(view.container).getByText('bots.modelChain.add') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText('choose-official-codex-model'));
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ harness: 'codex' })]);
  });

  it('honors disabled remote settings even with an unknown roster', () => {
    roster.availableVendors = new Set();
    roster.loaded = false;
    const onChange = vi.fn();
    const view = render(<BotModelChainEditor deviceId="remote-host" value={[primary]} onChange={onChange} disabled />);
    expect(modelSelectorProps.mock.lastCall?.[0].disabled).toBe(true);
    fireEvent.click(screen.getByText('choose-official-codex-model'));
    fireEvent.click(screen.getByText('set-high-effort'));
    fireEvent.click(screen.getByText('enable-fast-mode'));
    fireEvent.click(expand(view.container).getByText('bots.modelChain.add'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('atomically stores the official harness, provider, model, effort, and fast mode', () => {
    const onChange = vi.fn();
    render(
      <BotModelChainEditor
        value={[
          {
            harness: 'pi',
            model: 'model-with-effort',
            providerId: 'xd',
            effort: 'high',
            fastMode: false,
          },
        ]}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByText('choose-official-codex-model'));

    expect(onChange).toHaveBeenCalledWith([
      {
        harness: 'codex',
        model: 'gpt-5.6-sol',
        providerId: 'openai',
        effort: 'medium',
        fastMode: true,
      },
    ]);
  });

  it('maps the Claude Code recommendation and clears an unavailable effort', () => {
    const onChange = vi.fn();
    render(
      <BotModelChainEditor
        value={[
          {
            harness: 'pi',
            model: 'model-with-effort',
            providerId: 'xd',
            effort: 'high',
            fastMode: true,
          },
        ]}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByText('choose-official-claude-model'));

    expect(onChange).toHaveBeenCalledWith([
      {
        harness: 'claude',
        model: 'claude-opus-5',
        providerId: 'anthropic',
        effort: '',
        fastMode: false,
      },
    ]);
  });
});

it('allows explicitly choosing a backup when no valid default is available', () => {
  defaultModel.model = '';
  const primary = { harness: 'codex' as const, model: 'primary-model', providerId: 'openai', effort: 'medium', fastMode: false };
  const change = vi.fn();
  const view = render(<BotModelChainEditor value={[primary]} onChange={change} />);
  const details = view.container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  fireEvent.click(screen.getByText('bots.modelChain.add'));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(within(details).getByRole('button', { name: 'choose-official-codex-model' }));
  expect(change).toHaveBeenLastCalledWith([primary, { harness: 'codex', model: 'gpt-5.6-sol', providerId: 'openai', effort: 'medium', fastMode: true }]);
});

it('uses the selected device catalog without SSH subscription exclusions or local default fallbacks', () => {
  const change = vi.fn();
  const view = render(<BotModelChainEditor deviceId="remote-host" value={[]} onChange={change} />);
  expect(modelSelectorProps.mock.lastCall?.[0]).toMatchObject({ deviceId: 'remote-host', excludeSubscriptionDirect: false, excludeChatBridgedCodex: false });
  const details = view.container.querySelector('details')!;
  details.open = true; fireEvent(details, new Event('toggle'));
  fireEvent.click(screen.getByText('bots.modelChain.add'));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(within(details).getByRole('button', { name: 'choose-official-codex-model' }));
  expect(change).toHaveBeenCalledWith([expect.objectContaining({ providerId: 'openai', harness: 'codex' })]);
});
