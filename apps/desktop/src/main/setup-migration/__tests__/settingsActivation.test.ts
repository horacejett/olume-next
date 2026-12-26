import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';

const h = vi.hoisted(() => ({ root: '', owner: 'a' }));
vi.mock('electron', () => ({ app: { getPath: () => h.root } }));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ dataOwnerId: h.owner }),
  activeOwnerScopeKey: () => h.owner,
  ownerScopedUserDataPath: (...parts: string[]) => path.join(h.root, h.owner, ...parts),
}));

it('加载和预览现有设置组均不写文件，保留通道、设备凭据选项和本地资源', async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-stores-'));
  onTestFinished(() => fs.rmSync(h.root, { recursive: true, force: true }));
  for (const owner of ['a', 'b']) fs.mkdirSync(path.join(h.root, owner));
  const fixtures = {
    'a/provider-order-prefs.json': { providerOrder: ['xd', 'custom'] },
    'b/provider-order-prefs.json': { providerOrder: ['another'] },
    'appearance-settings.json': { wallpaperId: 'custom', customWallpaperUrl: 'local-only', uiFamily: 'Font' },
    'browser-backend-settings.json': { kind: 'rsb-webview', useRealProfile: true },
    'update-channel-settings.json': { enableBeta: false },
    'window-behavior-settings.json': { swallowActivationClick: true, awayGuard: true },
  };
  for (const [name, value] of Object.entries(fixtures)) fs.writeFileSync(path.join(h.root, name), JSON.stringify(value));
  const contents = () => fs.readdirSync(h.root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name)).sort().map(file => [file, fs.readFileSync(file, 'utf8')]);
  const before = contents();
  const { SETUP_SETTINGS_GROUPS } = await import('../settingsGroups.js');
  expect(contents()).toEqual(before);
  const readAll = () => Object.fromEntries(SETUP_SETTINGS_GROUPS.map(group => [group.id, group.settings.readCustomized()]));
  const a = readAll();
  expect(a.appearance).toEqual({ uiFamily: 'Font' });
  expect(a.browserBackend).toEqual({ kind: 'rsb-webview' });
  expect(a.windowBehavior).toEqual({ swallowActivationClick: true });
  expect(a.updateChannel).toEqual({ enableBeta: false });
  expect(a.providerOrder).toEqual({ providerOrder: ['xd', 'custom'] });
  h.owner = 'b';
  expect(readAll().providerOrder).toEqual({ providerOrder: ['another'] });
  expect(contents()).toEqual(before);
});
