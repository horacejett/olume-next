// v0.1.206 activeCatalogDiscovery 的 MiniMax 用例，在 buildUserProvider 边界验证发布和离线投影。
import { describe, expect, it } from 'vitest';
import { BUNDLED_CATALOG } from '../catalog.js';
import { providerPresetOAuth, providerPresetOAuthRuntimes } from '../providerPresetOAuth.js';
import type { AgentKind, CustomProviderConfig, ProviderPreset } from '../types.js';
import { buildUserProvider } from '../user-provider.js';

describe('MiniMax Plan published preset projection', () => {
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
  const project = (publishedPresets?: ProviderPreset[], input: CustomProviderConfig = config) =>
    buildUserProvider(input, { ...BUNDLED_CATALOG, publishedPresets });
  const planModel = (provider: ReturnType<typeof project>, agent: AgentKind, modelId = id) =>
    provider.models[agent]!.find(model => model.id === modelId);
  const offline = { contextWindow: 1_000_000, maxOutput: 524_288, supportsImageInput: true };
  const declared = { maxOutputTokens: 131_072, supportsImageInput: false };

  it('uses only the matching plan route and never stores projected defaults as edits', () => {
    const before = structuredClone(config);
    const provider = project();
    for (const agent of agents) {
      for (const modelId of [id, highspeed]) {
        expect(planModel(provider, agent, modelId)).toMatchObject(offline);
      }
    }
    const published = project([{ ...preset, runtimes: { codex: {
      ...preset.runtimes.codex!,
      models: [{ id, name: id, discoveredMetadata: declared }],
    } } }]);
    expect(planModel(published, 'codex')).toMatchObject({
      contextWindow: 1_000_000, maxOutput: 131_072, supportsImageInput: false,
    });
    expect(planModel(published, 'pi')).toMatchObject(offline);
    expect(planModel(published, 'claude-code')).toMatchObject(offline);
    expect(config).toEqual(before);
    expect(planModel(project(), 'codex')).toMatchObject(offline);
  });

  it.each(['codex', 'pi'] as const)('uses a matching %s Messages declaration for an omitted Claude runtime', agent => {
    const provider = project([{ ...preset, runtimes: { [agent]: {
      ...runtimes[agent]!,
      models: [{ id, name: id, ...declared }],
    } } }]);
    expect(planModel(provider, 'claude-code')).toMatchObject({
      contextWindow: 1_000_000, maxOutput: 131_072, supportsImageInput: false,
    });
  });

  it('caps the offline window and ignores declarations for custom paths', () => {
    const runtime = runtimes['claude-code']!;
    const ceilingOnly = project([{ ...preset, runtimes: { 'claude-code': {
      ...runtime, models: [{ id, name: id, discoveredMetadata: { contextWindowMax: 262_144 } }],
    } } }]);
    expect(planModel(ceilingOnly, 'claude-code')).toMatchObject({
      contextWindow: 262_144, contextWindowMax: 262_144,
    });
    const custom = project([{ ...preset, runtimes: { 'claude-code': {
      ...runtime, requestPath: '/v1/custom-messages', models: [{ id, name: id, ...declared }],
    } } }]);
    expect(planModel(custom, 'claude-code')).toMatchObject(offline);
  });

  it('preserves a manual limit and an explicitly disabled model, while ignoring old metered seeds', () => {
    const seed = runtimes.pi!.models.find(model => model.id === id)!;
    const existing = { ...seed, contextWindow: 204_800, supportsImageInput: false, defaultEnabled: false };
    const provider = project(undefined, { ...config, runtimes: { pi: { ...runtimes.pi!, models: [existing] } } });
    expect(planModel(provider, 'pi')).toMatchObject({ ...offline, defaultEnabled: false, userModelConfig: existing });
    const manual = { id, name: id, interfaceId: 'auto', contextWindow: 204_800, supportsImageInput: false };
    const edited = project(undefined, { ...config, runtimes: { pi: { ...runtimes.pi!, models: [manual] } } });
    expect(planModel(edited, 'pi')).toMatchObject({
      contextWindow: 204_800, supportsImageInput: false, userModelConfig: manual,
    });
  });
});
