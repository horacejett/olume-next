import { describe, expect, it } from 'vitest';
import { BUNDLED_CATALOG, parseCatalog } from '../catalog.js';
import { catalogModelIdentity } from '../catalogModelIdentity.js';
import { parseModelRegistry } from '../modelAccessValidator.js';
import { matchAllowedModelId } from '../modelIdentityRules.js';
import { projectRegistryV5 } from '../modelInterfaceContract.js';

const modelIdentity = {
  channels: ['sample-relay'],
  families: [
    { id: 'sample', label: 'Sample', vendors: ['sample-vendor'] },
    { id: 'other', label: 'Other' },
    { id: 'unknown', label: 'Unknown' },
  ],
};
const registry = {
  schemaVersion: 6,
  updatedAt: '2026-10-23T00:00:00.000Z',
  models: [],
  modelIdentity,
};

describe('catalog identity and gateway aliases', () => {
  it('uses standalone rules without rewriting the OLUME registry or its legacy projection', () => {
    const snapshot = JSON.stringify(BUNDLED_CATALOG.modelRegistry);
    const identity = catalogModelIdentity();
    expect(identity.resolver.familyLabel('cindy')).toBe('OLUME');
    expect(identity.resolver.resolve('cindy/auto-review').name).toBe('OLUME Auto Review');
    expect(identity.resolver.resolve('cindy/web-search').name).toBe('OLUME Web Search');
    expect(identity.recognizedFamily('google/gemini-2.5-pro')).toBe('google');
    expect(catalogModelIdentity()).toBe(identity);
    expect(JSON.stringify(BUNDLED_CATALOG.modelRegistry)).toBe(snapshot);
  });

  it('prefers validated V6 rules per catalog and excludes them from V5', () => {
    const catalog = parseCatalog(JSON.stringify({ ...BUNDLED_CATALOG, modelRegistry: registry }));
    const current = catalogModelIdentity(catalog);
    const allowed = new Set(['sample-vendor/alpha-2']);
    expect(current.recognizedFamily('sample-vendor/alpha-2')).toBe('sample');
    expect(current.matchAllowed('sample-relay/sample-vendor/alpha-2-high', allowed)).toBe('sample-vendor/alpha-2');
    expect(current.candidates('sample-relay/sample-vendor/alpha-2', false).primary).not.toContain('alpha-2');
    expect(catalogModelIdentity().recognizedFamily('sample-vendor/alpha-2')).toBeUndefined();
    expect(catalogModelIdentity().matchAllowed('sample-relay/sample-vendor/alpha-2-high', allowed)).toBeUndefined();

    const legacy = projectRegistryV5(catalog.modelRegistry!);
    expect(legacy).toEqual({ schemaVersion: 5, updatedAt: registry.updatedAt, models: [] });
    expect(parseModelRegistry(legacy).ok).toBe(true);
    expect(parseModelRegistry({ ...legacy, modelIdentity }).ok).toBe(false);
    expect(catalog.modelRegistry?.modelIdentity).toEqual(modelIdentity);
  });

  it.each([
    null,
    { ...modelIdentity, unsupported: true },
    { ...modelIdentity, channels: ['sample-vendor'] },
    { ...modelIdentity, families: modelIdentity.families.slice(1, 2) },
    { ...modelIdentity, families: [...modelIdentity.families, { id: 'bad', label: 'Bad', patterns: ['('] }] },
  ])('rejects invalid identity rules at catalog ingestion', (invalid) => {
    expect(() => parseCatalog({ ...BUNDLED_CATALOG, modelRegistry: { ...registry, modelIdentity: invalid } }))
      .toThrow(/modelRegistry\.modelIdentity/);
  });

  it('matches supported host and version spellings without claiming private models or other versions', () => {
    const allowed = new Set(['deepseek/deepseek-v4.1-flash', 'openai/gpt-5', 'claude-sonnet-4.6']);
    for (const match of [catalogModelIdentity().matchAllowed, matchAllowedModelId]) {
      expect(match('accounts/fireworks/models/deepseek-v4p1-flash', allowed)).toBe('deepseek/deepseek-v4.1-flash');
      expect(match('openrouter/openai/gpt-5-high[1m]', allowed)).toBe('openai/gpt-5');
      expect(match('private/gpt-5', allowed)).toBeUndefined();
      expect(match('byok-team/claude-sonnet-4-6', allowed)).toBeUndefined();
      expect(match('claude-sonnet-4-5', allowed)).toBeUndefined();
    }
  });
});
