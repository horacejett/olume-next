import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InstalledGhost } from '../../../shared/ghost.js';
import { readConnectorSourceProjection } from '../../../shared/connectorTaskSources.js';
import { connectorSourceOrigin, getConnectorTaskSource, markConnectorTaskSourcePending, resolveConnectorTaskSource } from '../connectorTaskSources.js';
import { createGhostKvStore } from '../ghostKvStore.js';

const market = (revision = 'approved-1'): InstalledGhost => ({
  enabled: true, namespace: null, namespaceState: 'confirmed', dir: '/unused',
  approval: { state: 'approved', revision },
  publishingSource: { kind: 'public-market', pluginId: 'olume-mkt-connectors' },
  manifest: { id: 'olume-connectors', sessionContext: true } as InstalledGhost['manifest'],
});

const catalog = [
  { id: 'github/work', providerId: 'github', state: 'connected', label: 'Work' },
  { id: 'github/personal', providerId: 'github', state: 'connected', label: 'Personal' },
  { id: 'github/old', providerId: 'github', state: 'expired', label: 'Expired' },
];

describe('connector task source selection', () => {
  let dir: string;
  const store = (owner = 'a') => createGhostKvStore({ getRootDir: () => join(dir, owner), log: { warn: () => {} } });
  const origin = () => connectorSourceOrigin(market())!;

  beforeEach(() => { dir = mkdtempSync(join(os.tmpdir(), 'connector-task-source-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('keeps a choice per task and owner across reload and a same-source plugin update', () => {
    expect(getConnectorTaskSource(store(), 'one', origin(), catalog, 'github/work').selectedId).toBe('github/work');
    expect(resolveConnectorTaskSource(store(), 'one', connectorSourceOrigin(market('approved-2'))!, catalog))
      .toEqual({ ok: true, connectionId: 'github/work' });
    expect(resolveConnectorTaskSource(store(), 'two', origin(), catalog)).toEqual({ ok: true });
    expect(resolveConnectorTaskSource(store('b'), 'one', origin(), catalog)).toEqual({ ok: true });
  });

  it('requires choosing a connected account and refuses to fall back after expiry or replacement', () => {
    expect(() => getConnectorTaskSource(store(), 'one', origin(), catalog, 'github/old')).toThrow();
    getConnectorTaskSource(store(), 'one', origin(), catalog, 'github/work');
    const reduced = catalog.filter(({ id }) => id !== 'github/work');
    expect(getConnectorTaskSource(store(), 'one', origin(), reduced).selectionUnavailable).toBe(true);
    expect(resolveConnectorTaskSource(store(), 'one', origin(), reduced)).toEqual({ ok: false });
    expect(resolveConnectorTaskSource(store(), 'one', 'local:manual', catalog)).toEqual({ ok: false });
    getConnectorTaskSource(store(), 'one', origin(), reduced, null);
    expect(resolveConnectorTaskSource(store(), 'one', origin(), reduced)).toEqual({ ok: true });
  });

  it('keeps an unmapped imported task unavailable until the current user explicitly selects a source or Auto', () => {
    markConnectorTaskSourcePending(store(), 'imported');
    expect(getConnectorTaskSource(store(), 'imported', origin(), catalog)).toMatchObject({
      selectedId: null, selectionUnavailable: true,
    });
    expect(resolveConnectorTaskSource(store(), 'imported', origin(), catalog)).toEqual({ ok: false });
    expect(resolveConnectorTaskSource(store('b'), 'imported', origin(), catalog)).toEqual({ ok: true });
    getConnectorTaskSource(store(), 'imported', origin(), catalog, 'github/work');
    expect(resolveConnectorTaskSource(store(), 'imported', origin(), catalog))
      .toEqual({ ok: true, connectionId: 'github/work' });
    markConnectorTaskSourcePending(store(), 'imported');
    getConnectorTaskSource(store(), 'imported', origin(), catalog, null);
    expect(resolveConnectorTaskSource(store(), 'imported', origin(), catalog)).toEqual({ ok: true });
  });

  it('projects non-secret fields only and keeps the host route limited to approved root installs', () => {
    expect(readConnectorSourceProjection([{ ...catalog[0], token: 'example' }, ...catalog])).toEqual(catalog);
    expect(readConnectorSourceProjection([{ ...catalog[0], label: 'Fake\u202e' }])).toEqual([]);
    expect(connectorSourceOrigin({ ...market(), namespace: 'acme' })).toBeNull();
    expect(connectorSourceOrigin({ ...market(), approval: { state: 'invalid' } })).toBeNull();
    expect(connectorSourceOrigin({ ...market(), enabled: false })).toBeNull();
  });
});
