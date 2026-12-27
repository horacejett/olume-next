import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ directory: '' }));
vi.mock('../../appSessionState', () => ({
  activeOwnerScopeKey: () => fixture.directory,
  ownerScopedUserDataPath: (name: string) => join(fixture.directory, name),
}));
vi.mock('../../logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));
import { readViewerPreferences, writeViewerPreferences } from '../preferences';

beforeEach(() => {
  fixture.directory = mkdtempSync(join(tmpdir(), 'olume-route-preferences-'));
});
afterEach(() => {
  rmSync(fixture.directory, { recursive: true, force: true });
});

it('persists per-device connectionRoute, clears default auto, and ignores invalid values', async () => {
  const file = join(fixture.directory, 'remote-desktop-viewer.json');
  expect(readViewerPreferences('computer').connectionRoute).toBe('auto');
  await writeViewerPreferences('computer', { connectionRoute: 'relay' });
  expect(readViewerPreferences('computer').connectionRoute).toBe('relay');
  expect(readViewerPreferences('other').connectionRoute).toBe('auto');
  expect(Object.values(JSON.parse(readFileSync(file, 'utf8')))).toEqual([
    { connectionRoute: 'relay' },
  ]);
  await writeViewerPreferences('computer', { connectionRoute: 'direct' });
  expect(readViewerPreferences('computer').connectionRoute).toBe('direct');
  await writeViewerPreferences('computer', { connectionRoute: 'auto' });
  expect(readViewerPreferences('computer').connectionRoute).toBe('auto');
  expect(Object.values(JSON.parse(readFileSync(file, 'utf8')))).toEqual([{}]);
  const stored = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
  const key = Object.keys(stored)[0]!;
  stored[key] = { connectionRoute: 'bogus' };
  writeFileSync(file, JSON.stringify(stored));
  expect(readViewerPreferences('computer').connectionRoute).toBe('auto');
  await expect(
    writeViewerPreferences('computer', { connectionRoute: 'bogus' as 'auto' }),
  ).rejects.toThrow('INVALID_REQUEST');
});

it('keeps legacy clipboard and privacy choices isolated from route preferences', async () => {
  const file = join(fixture.directory, 'remote-desktop-viewer.json');
  const key = createHash('sha256').update('computer').digest('hex');
  writeFileSync(file, JSON.stringify({ [key]: { lockOnExit: true, audio: false } }));
  expect(readViewerPreferences('computer')).toMatchObject({
    connectionRoute: 'auto', privacyScreen: false, clipboardSync: false, lockOnExit: true, audio: false,
  });
  await writeViewerPreferences('computer', { connectionRoute: 'direct' });
  expect(readViewerPreferences('computer')).toMatchObject({
    connectionRoute: 'direct', privacyScreen: false, clipboardSync: false, lockOnExit: true, audio: false,
  });
  await expect(writeViewerPreferences('computer', { connectionRoute: true as unknown as 'auto' }))
    .rejects.toThrow('INVALID_REQUEST');
});
