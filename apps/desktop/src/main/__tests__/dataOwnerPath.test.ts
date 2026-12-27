import { createHash } from 'node:crypto';
import path from 'node:path';
import { expect, it } from 'vitest';
import { dataOwnerStorageKey, ownerScopedPath } from '../dataOwnerPath';

it('keeps the existing owner paths across account switches, evictions and long identifiers', () => {
  const owners = ['first', '用户', 'x'.repeat(512), 'x'.repeat(513),
    ...Array.from({ length: 70 }, (_, i) => 'owner-' + i)];
  for (const owner of [...owners, ...owners.slice().reverse(), ...owners]) {
    const original = createHash('sha256').update(owner).digest('hex').slice(0, 20);
    expect(dataOwnerStorageKey(owner)).toBe(original);
    expect(ownerScopedPath('test-root', owner, 'db')).toBe(path.join('test-root', 'owners', original, 'db'));
  }
});
