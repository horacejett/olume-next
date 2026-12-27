import { describe, expect, it } from 'vitest';
import { parseModelsListResponse } from '../modelDiscovery.js';
import { sanitizePresets } from '../catalog.js';
import { buildUserProvider } from '../user-provider.js';
import { BUNDLED_CATALOG } from '../builtin.js';
import presets from './fixtures/tokenhub/tencent-tokenhub.generated.json';
import upstream from './fixtures/tokenhub/v1-models.full.json';
import excerpt from './fixtures/tokenhub/v1-models.excerpt.json';

describe('provider media presets', () => {
  it('adds the twelve verified models at runtime, with no mutation of stored models', () => {
    const preset = sanitizePresets(presets)[0]!;
    const runtime = preset.runtimes.pi!;
    expect(runtime.models.map(model => model.maxOutputTokens)).toEqual([64000, 348000]);
    const config = { id: 'personal', name: preset.name, runtimes: { pi: {
      baseUrl: runtime.baseUrl, catalogPresetId: preset.id, wireProtocol: runtime.wireProtocol, models: runtime.models,
    } } };
    const provider = buildUserProvider(config, { presets: [preset] });
    expect(provider.routing.pi?.mediaProtocol).toEqual('tencent-tokenhub');
    expect(provider.imageModels?.map(model => model.id)).toEqual([
      'seedream-image-v5.5', 'minimax-image-h3-highspeed', 'custom-model-gn-v4', 'custom-model-gn-v3.0', 'custom-model-og-v2.6-s',
    ]);
    expect(provider.videoModels?.map(model => model.id)).toEqual([
      'minimax-video-h3-max', 'wand-vega-video-1.0-lite', 'wand-vega-video-1.5-lite', 'wand-vega-video-1.0-pro',
      'wand-vega-video-1.5-pro', 'wand-vega-video-1.0-rtc',
    ]);
    expect(provider.audioModels).toHaveLength(1);
    expect(provider.models.pi?.filter(m => m.presetMedia).map(m => m.id)).toEqual(runtime.media?.models.map(m => m.id));
    expect(config.runtimes.pi.models).toHaveLength(2);
    const bundled = BUNDLED_CATALOG.presets?.find(item => item.id === preset.id)!;
    expect(Object.keys(bundled.runtimes).sort()).toEqual(['codex', 'pi']);
    expect(bundled.runtimes.pi?.media).toEqual(runtime.media);
    expect(provider.models.pi?.filter(m => m.presetMedia).every(model => model.defaultEnabled === true)).toBe(true);
    config.runtimes.pi.baseUrl = 'https://tokenhub.tencentmaas.cn/v1';
    const changed = buildUserProvider(config, { presets: [preset] });
    expect(changed.routing.pi?.mediaProtocol).toBeUndefined();
    expect(changed.imageModels).toBeUndefined();
    expect(changed.models.pi).toHaveLength(2);
  });

  it('never adds preset media to a credential-free route or overrides an existing chat ID', () => {
    const preset = sanitizePresets(presets)[0]!;
    const runtime = preset.runtimes.pi!;
    const id = runtime.media!.models.find(model => model.mode === 'audio_speech')!.id;
    const config = { id: 'personal', name: preset.name, runtimes: { pi: {
      baseUrl: runtime.baseUrl, catalogPresetId: preset.id, wireProtocol: runtime.wireProtocol,
      models: [{ id, name: id, mode: 'chat' }],
    } } };
    const noAuth = buildUserProvider({ ...config, auth: { method: 'none' } }, { presets: [preset] });
    expect(noAuth.routing.pi?.mediaProtocol).toBeUndefined();
    expect(noAuth.models.pi).toHaveLength(1);
    const provider = buildUserProvider(config, { presets: [preset] });
    expect(provider.models.pi?.filter(model => model.id === id)).toEqual([expect.objectContaining({ mode: 'chat' })]);
    expect(provider.audioModels).toBeUndefined();
    expect(provider.imageModels).toHaveLength(5);
  });

  it('isolates invalid and unknown media while preserving valid models and text', () => {
    const input = structuredClone(presets);
    const runtime = input[0]!.runtimes.pi;
    const items = runtime.media.models;
    const original = items[0]!;
    items.push(original, { ...original, id: 'a', mode: 'future_mode' }, { ...original, id: runtime.models[0]!.id });
    expect(sanitizePresets(input)[0]?.runtimes.pi?.media?.models).toHaveLength(12);
    runtime.media.protocol = '../invalid';
    const parsed = sanitizePresets(input)[0]!;
    expect(parsed.runtimes.pi?.media).toBeUndefined();
    expect(parsed.runtimes.pi?.models).toHaveLength(2);
  });

  it('filters offline models and missing limits only on TokenHub discovery', () => {
    const url = 'https://tokenhub.tencentmaas.com/v1/models';
    expect(parseModelsListResponse(upstream, url)).toHaveLength(30);
    expect(parseModelsListResponse(excerpt, url)?.map(item => item.id)).toContain('hy4-flash');
    expect(parseModelsListResponse(excerpt, url)?.map(item => item.id)).not.toContain('seedream-image-v5.5');
    expect(parseModelsListResponse(excerpt, 'https://other.example/v1/models')).toHaveLength(excerpt.data.length);
  });
});
