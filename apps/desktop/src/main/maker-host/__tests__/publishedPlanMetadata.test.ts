import { applyCustomModelEdit } from '../../../shared/customModelEdit.js';
import { afterEach, expect, it } from 'vitest';
import {
  BUNDLED_CATALOG,
  mergeWithBundled,
  parseCatalog,
  loadCatalogWithSource,
  type AgentKind,
  providerPresetOAuth,
  providerPresetOAuthRuntimes,
  type CustomProviderConfig,
} from '@cindy/model-providers';
import {
  commitActiveCatalogSnapshot,
  getActiveCatalog,
  getActiveCatalogRevision,
  setActiveCatalog,
  setCustomProviderConfigs,
  setCustomProviders,
} from '../active-catalog.js';

afterEach(() => {
  setCustomProviders([]);
  setActiveCatalog(BUNDLED_CATALOG);
});

it('applies published plan metadata only to the matching subscription and discards it on source change', () => {
  const preset = BUNDLED_CATALOG.presets!.find(candidate => candidate.id === 'minimax-cn')!;
  const config: CustomProviderConfig = {
    id: 'custom:china-plan',
    name: preset.name,
    auth: { method: 'oauth', oauth: providerPresetOAuth(preset.id)! },
    runtimes: providerPresetOAuthRuntimes(preset),
  };
  const read = (agent: 'codex' | 'pi') => getActiveCatalog().providers.find(p => p.id === config.id)
    ?.models[agent]?.find(m => m.id === 'MiniMax-M2.7');
  const published = structuredClone(preset);
  const codex = published.runtimes.codex!;
  published.runtimes = { codex };
  Object.assign(codex.models.find(m => m.id === 'MiniMax-M2.7')!, {
    contextWindow: 131_072, contextWindowMax: 131_072, supportsImageInput: false,
  });
  setActiveCatalog(BUNDLED_CATALOG);
  setCustomProviderConfigs([config]);
  expect(read('codex')).toMatchObject({ contextWindow: 1_000_000, supportsImageInput: true });
  const options = { publishedPresets: [published] };
  expect(commitActiveCatalogSnapshot(BUNDLED_CATALOG, options)).toBe(true);
  const revision = getActiveCatalogRevision();
  expect(read('codex')).toMatchObject({ contextWindow: 131_072, supportsImageInput: false });
  expect(read('pi')).toMatchObject({ contextWindow: 1_000_000, supportsImageInput: true });
  expect(commitActiveCatalogSnapshot(BUNDLED_CATALOG, structuredClone(options))).toBe(false);
  expect(getActiveCatalogRevision()).toBe(revision);
  setCustomProviderConfigs([structuredClone(config)]);
  expect(read('codex')?.contextWindow).toBe(131_072);
  expect(commitActiveCatalogSnapshot(BUNDLED_CATALOG)).toBe(true);
  expect(read('codex')).toMatchObject({ contextWindow: 1_000_000, supportsImageInput: true });
});

it('uses MiniMax plan specs offline and honors only declarations from the published preset', async () => {
  const id = 'MiniMax-M2.7';
  const highspeed = 'MiniMax-M2.7-highspeed';
  const preset = BUNDLED_CATALOG.presets!.find(item => item.id === 'minimax-cn')!;
  const runtimes = providerPresetOAuthRuntimes(preset);
  const agents = ['claude-code', 'codex', 'pi'] as const;
  const config = {
    id: 'minimax-plan-specs', name: 'MiniMax',
    auth: { method: 'oauth' as const, oauth: providerPresetOAuth(preset.id)! },
    runtimes,
  };
  const projected = () => getActiveCatalog().providers
    .find(provider => provider.id === config.id)!.models;
  const planModel = (agent: AgentKind, modelId = id) => projected()[agent]!.find(model => model.id === modelId);
  const assertOffline = () => {
    for (const agent of agents) {
      for (const modelId of [id, highspeed]) {
        expect(planModel(agent, modelId)).toMatchObject({
          contextWindow: 1_000_000, maxOutput: 524_288, supportsImageInput: true,
        });
      }
    }
  };
  const published = {
    ...BUNDLED_CATALOG,
    presets: [{ ...preset, runtimes: { codex: {
      ...preset.runtimes.codex!,
      models: [{ id, name: id, discoveredMetadata: { maxOutputTokens: 131_072, supportsImageInput: false } }],
    } } }],
  };
  try {
    setActiveCatalog(BUNDLED_CATALOG);
    setCustomProviderConfigs([config]);
    assertOffline();
    setActiveCatalog(mergeWithBundled(published), { authorityCatalog: published });
    expect(planModel('codex')).toMatchObject({
      contextWindow: 1_000_000, maxOutput: 131_072, supportsImageInput: false,
    });
    expect(planModel('pi')).toMatchObject({ contextWindow: 1_000_000, supportsImageInput: true });
    expect(planModel('claude-code')).toMatchObject({ maxOutput: 524_288, supportsImageInput: true });
    const fallback = { ...published, presets: [{ ...preset, runtimes: { 'claude-code': {
      ...runtimes['claude-code']!,
      models: [{ id, name: id, maxOutputTokens: 131_072, supportsImageInput: false }],
    } } }] };
    for (const [requestPath, expected] of [
      ['/v1/messages', { maxOutput: 131_072, supportsImageInput: false }],
      ['/v1/custom-messages', { maxOutput: 524_288, supportsImageInput: true }],
    ] as const) {
      const explicit = parseCatalog({
        ...fallback, presets: [{ ...preset, runtimes: { 'claude-code': {
          ...fallback.presets[0].runtimes['claude-code'], requestPath,
        } } }],
      });
      setActiveCatalog(mergeWithBundled(explicit), { authorityCatalog: explicit });
      expect(planModel('claude-code')).toMatchObject(expected);
    }
    for (const cache of [false, true]) {
      const result = await loadCatalogWithSource({
        baseUrl: 'https://primary.example.com', fallbackBaseUrl: 'https://cdn.example.com',
      }, {
        fetchText: async url => {
          if (cache || !url.startsWith('https://cdn.example.com/')) throw new Error('offline');
          return JSON.stringify(fallback);
        },
        readCache: async url => cache && url.startsWith('https://cdn.example.com/')
          ? JSON.stringify(fallback) : null,
      });
      expect(result.source).toBe(cache ? 'cache' : 'remote');
      expect(result.authorityCatalog).toBeNull();
      setActiveCatalog(result.catalog, result);
      expect(planModel('claude-code')).toMatchObject({ maxOutput: 131_072, supportsImageInput: false });
    }
    for (const agent of ['codex', 'pi'] as const) {
      const messagesOnly = { ...published, presets: [{ ...preset, runtimes: { [agent]: {
        ...runtimes[agent]!,
        models: [{ id, name: id, maxOutputTokens: 131_072, supportsImageInput: false }],
      } } }] };
      setActiveCatalog(mergeWithBundled(messagesOnly), { authorityCatalog: messagesOnly });
      expect(planModel('claude-code')).toMatchObject({
        contextWindow: 1_000_000, maxOutput: 131_072, supportsImageInput: false,
      });
    }
    const ceilingOnly = parseCatalog({
      ...published,
      presets: [{ ...preset, runtimes: { 'claude-code': {
        ...runtimes['claude-code']!,
        models: [{ id, name: id, discoveredMetadata: { contextWindowMax: 262_144 } }],
      } } }],
    });
    setActiveCatalog(mergeWithBundled(ceilingOnly), { authorityCatalog: ceilingOnly });
    expect(planModel('claude-code')).toMatchObject({
      contextWindow: 262_144, contextWindowMax: 262_144,
    });
    const runtime = runtimes['claude-code']!;
    const registry = BUNDLED_CATALOG.modelRegistry!;
    const explicitPathCatalog = parseCatalog({
      ...BUNDLED_CATALOG,
      presets: [],
      modelRegistry: {
        ...registry,
        updatedAt: new Date(Date.parse(registry.updatedAt) + 1).toISOString(),
        interfaceProfiles: registry.interfaceProfiles!.map(profile => profile.id === 'minimax-cn-anthropic-messages'
          ? { ...profile, defaults: { ...profile.defaults, maxOutputTokens: 131_072, supportsImageInput: false } }
          : profile),
      },
    });
    setActiveCatalog(mergeWithBundled(explicitPathCatalog), { authorityCatalog: explicitPathCatalog });
    setCustomProviderConfigs([{ ...config, runtimes: {
      ...runtimes,
      'claude-code': { ...runtime, requestPath: '/v1/messages' },
    } }]);
    expect(planModel('claude-code')).toMatchObject({
      maxOutput: 131_072, supportsImageInput: false,
    });
    expect(getActiveCatalog().providers.find(provider => provider.id === config.id)?.routing['claude-code'])
      .toMatchObject({ requestPath: '/v1/messages' });
    setCustomProviderConfigs([{ ...config, runtimes: {
      ...runtimes,
      'claude-code': { ...runtime, requestPath: '/v1/custom-messages' },
    } }]);
    expect(planModel('claude-code')?.maxOutput).not.toBe(131_072);
    expect(getActiveCatalog().providers.find(provider => provider.id === config.id)?.routing['claude-code'])
      .toMatchObject({ requestPath: '/v1/custom-messages' });
    const explicitModelRoute = {
      baseUrl: 'https://api.minimaxi.com/anthropic',
      wireProtocol: 'anthropic-messages',
      requestPath: '/v1/messages',
    } as const;
    setCustomProviderConfigs([{ ...config, runtimes: {
      ...runtimes,
      'claude-code': { ...runtime, requestPath: undefined, models: runtime.models.map(model =>
        model.id === 'MiniMax-M2.7' ? { ...model, route: explicitModelRoute } : model) },
    } }]);
    expect(planModel('claude-code')).toMatchObject({
      maxOutput: 131_072, supportsImageInput: false, userModelConfig: { route: explicitModelRoute },
    });
    setCustomProviderConfigs([config]);
    setActiveCatalog(BUNDLED_CATALOG);
    assertOffline();
    expect(planModel('codex')?.userModelConfig?.contextWindow).toBeUndefined();
    expect(planModel('codex')?.userModelConfig?.supportsImageInput).toBeUndefined();

    const legacyRuntimes = Object.fromEntries(agents.map(agent => [agent, {
      ...runtimes[agent]!,
      models: runtimes[agent]!.models.map(model =>
        model.id === id || model.id === highspeed
          ? { ...model, contextWindow: 204_800, supportsImageInput: false }
          : model,
      ),
    }]));
    const legacyConfig = { ...config, runtimes: legacyRuntimes };
    setCustomProviderConfigs([legacyConfig]);
    assertOffline();
    expect(planModel('codex')?.userModelConfig).toMatchObject({ contextWindow: 204_800, supportsImageInput: false });

    setCustomProviderConfigs([{ ...legacyConfig, runtimes: {
      ...legacyRuntimes,
      'claude-code': { ...legacyRuntimes['claude-code']!, models: legacyRuntimes['claude-code']!.models.map(model =>
        model.id === id ? { ...model, contextWindow: 163_840 }
          : model.id === highspeed ? { ...model, discoveredMetadata: { supportsImageInput: false } } : model,
      ) },
    } }]);
    expect(planModel('claude-code')).toMatchObject({ contextWindow: 163_840, supportsImageInput: false });
    expect(planModel('claude-code', highspeed)).toMatchObject({ contextWindow: 1_000_000, supportsImageInput: false });

    const editedLegacy = structuredClone(legacyConfig);
    expect(applyCustomModelEdit(editedLegacy, 'claude-code', id, {
      kind: 'interface', api: 'auto', profile: false,
    })).toBe(true);
    setCustomProviderConfigs([editedLegacy]);
    expect(planModel('claude-code')).toMatchObject({
      contextWindow: 1_000_000, supportsImageInput: true, userModelConfig: { interfaceId: 'auto' },
    });
    expect(planModel('claude-code')?.userModelConfig?.contextWindow).toBeUndefined();
    expect(planModel('claude-code')?.userModelConfig?.supportsImageInput).toBeUndefined();

    for (const manualWindow of [204_800, 163_840] as const) {
      const handConfigured = { ...config, runtimes: { 'claude-code': {
        ...runtime,
        models: [{ id, name: id, contextWindow: manualWindow, supportsImageInput: false }],
      } } };
      setCustomProviderConfigs([handConfigured]);
      expect(planModel('claude-code')).toMatchObject({ contextWindow: manualWindow, supportsImageInput: false });

      for (const edit of [
        { kind: 'interface' as const, api: 'auto', profile: false },
        { kind: 'interface' as const, api: 'minimax-cn-anthropic-messages', profile: true },
        { kind: 'interface' as const, api: 'minimax-cn-openai-responses', profile: true },
      ]) {
        const withInterface = structuredClone(handConfigured);
        expect(applyCustomModelEdit(withInterface, 'claude-code', id, edit)).toBe(true);
        setCustomProviderConfigs([withInterface]);
        expect(planModel('claude-code')).toMatchObject({ contextWindow: manualWindow, supportsImageInput: false });
      }
    }

    setActiveCatalog({
      ...BUNDLED_CATALOG,
      modelRegistry: {
        ...BUNDLED_CATALOG.modelRegistry!,
        interfaceProfiles: (BUNDLED_CATALOG.modelRegistry?.interfaceProfiles ?? [])
          .filter(profile => profile.providerId !== 'minimax-cn'),
      },
    });
    const piManual = { ...config, runtimes: { pi: {
      ...runtimes.pi!,
      models: [{ id, name: id, interfaceId: 'auto', contextWindow: 204_800, supportsImageInput: false }],
    } } };
    expect(applyCustomModelEdit(piManual, 'pi', id, {
      kind: 'interface', api: 'openai-completions', profile: false,
    })).toBe(true);
    expect(applyCustomModelEdit(piManual, 'pi', id, {
      kind: 'interface', api: 'anthropic-messages', profile: false,
    })).toBe(true);
    setCustomProviderConfigs([piManual]);
    expect(planModel('pi')).toMatchObject({
      contextWindow: 204_800,
      contextWindowExplicit: true,
      supportsImageInput: false,
      maxOutput: 524_288,
      efforts: ['minimal', 'low', 'medium', 'high'],
      defaultEffort: 'high',
    });
    expect(applyCustomModelEdit(piManual, 'pi', id, {
      kind: 'interface', api: 'auto', profile: true,
    })).toBe(true);
    setCustomProviderConfigs([piManual]);
    expect(planModel('pi')).toMatchObject({
      contextWindow: 204_800,
      contextWindowExplicit: true,
      supportsImageInput: false,
    });

    const piLegacyEdited = structuredClone(legacyConfig);
    expect(applyCustomModelEdit(piLegacyEdited, 'pi', id, {
      kind: 'interface', api: 'anthropic-messages', profile: false,
    })).toBe(true);
    setCustomProviderConfigs([piLegacyEdited]);
    expect(planModel('pi')).toMatchObject({
      contextWindow: 1_000_000,
      supportsImageInput: true,
    });
  } finally {
    setCustomProviders([]);
    setActiveCatalog(BUNDLED_CATALOG);
  }
});
