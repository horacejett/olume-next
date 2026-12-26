import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ userDataDir: '' }));

vi.mock('electron', () => ({
  app: { getPath: () => h.userDataDir },
}));

const dirs: string[] = [];

function freshUserData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-portable-stores-'));
  dirs.push(dir);
  h.userDataDir = dir;
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe('portable store device-bound filters', () => {
  it('strips remote:* source ids from menubarPortableSettings while keeping local ids', async () => {
    freshUserData();
    const { writeMenubarSettings, menubarPortableSettings } = await import('../../menubar/settingsStore.js');
    writeMenubarSettings({
      enabled: false,
      order: ['anthropic', 'remote:dev-other:anthropic', 'codex'],
      hidden: ['remote:dev-other:codex'],
    });
    expect(menubarPortableSettings.readCustomized()).toEqual({
      enabled: false,
      order: ['anthropic', 'codex'],
    });
  });

  it('omits useRealProfile consent from browserBackendPortableSettings while copying kind', async () => {
    freshUserData();
    const {
      writeBrowserBackendKind,
      writeBrowserUseRealProfile,
      browserBackendPortableSettings,
    } = await import('../../browser-backend-settings-store.js');
    writeBrowserBackendKind('rsb-webview');
    writeBrowserUseRealProfile(true);
    expect(browserBackendPortableSettings.readCustomized()).toEqual({
      kind: 'rsb-webview',
    });
  });
});
