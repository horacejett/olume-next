import { describe, expect, it } from 'vitest';
import type { InstalledGhost } from '../../../shared/ghost';
import { composerSubscribers } from '../usePluginComposerSnapshotSubscribers';

function installed(id: string, capabilities = ['draft', 'context']): InstalledGhost {
  return {
    dir: '/plugins/' + id,
    enabled: true,
    approval: { state: 'approved', revision: 'r1' },
    approvedEventTopics: ['composer-state'],
    manifest: {
      id, schemaVersion: 3, name: id, version: '1', kind: 'chip', entry: 'main.js',
      ...{ mcpApps: { host: { capabilities } } },
      subscribe: { topics: ['composer-state'] },
    },
  };
}

describe('desktop composer subscription lifecycle', () => {
  it('leaves old, disabled, undeclared, partially approved and unverified installations dormant', () => {
    const ghost = installed('helper');
    expect(composerSubscribers([
      { ...ghost, enabled: false },
      { ...ghost, approvedEventTopics: undefined },
      { ...ghost, approvedEventTopics: ['message', 'task-state', 'native-recovery'] },
      { ...ghost, approval: { state: 'legacy-unapproved' } },
      { ...ghost, approval: { state: 'invalid' } },
      { ...ghost, manifest: { ...ghost.manifest, subscribe: { topics: ['message'] } } },
      installed('draft-only', ['draft']), installed('context-only', ['context']),
    ])).toBe('');
  });

  it('does not resubscribe on reorder but does after replacement or revocation', () => {
    const first = installed('alpha');
    const second = installed('beta');
    const current = composerSubscribers([first, second]);
    expect(current).not.toBe('');
    expect(composerSubscribers([second, first])).toBe(current);
    expect(composerSubscribers([first, { ...second, approval: { state: 'approved', revision: 'r2' } }])).not.toBe(current);
    expect(composerSubscribers([first, { ...second, approvedEventTopics: [] }])).toBe(composerSubscribers([first]));
    expect(composerSubscribers([first])).not.toBe(current);
  });
});
