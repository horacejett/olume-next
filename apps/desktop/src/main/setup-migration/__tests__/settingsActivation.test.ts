import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';

const h = vi.hoisted(() => ({ root: '', owner: 'a' }));
vi.mock('electron', () => ({ app: { getPath: () => h.root }, BrowserWindow: { getAllWindows: () => [] } }));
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
    'a/plugin-engine-prefs.json': { engines: { 'demo:demo': { name: '工作助手', hidden: true, secret: 'omit' } } },
    'a/provider-order-prefs.json': { providerOrder: ['xd', 'custom'] },
    'b/provider-order-prefs.json': { providerOrder: ['another'] },
    'lsp-mode-settings.json': { enabled: true },
    'display-language.json': { language: 'system' },
    'app-shortcuts.v1.json': { version: 1, overrides: { 'toggle-sidebar': null } },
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
  expect(a.pluginEnginePrefs).toEqual({ engines: { 'demo:demo': { name: '工作助手', hidden: true } } });
  expect(a.displayLanguage).toEqual({ language: 'system' });
  expect(a.lspMode).toEqual({ enabled: true });
  expect(a.appShortcuts).toEqual({ 'toggle-sidebar': null });
  expect(a.appearance).toEqual({ uiFamily: 'Font' });
  expect(a.browserBackend).toEqual({ kind: 'rsb-webview' });
  expect(a.windowBehavior).toEqual({ swallowActivationClick: true });
  expect(a.updateChannel).toEqual({ enableBeta: false });
  expect(a.providerOrder).toEqual({ providerOrder: ['xd', 'custom'] });
  h.owner = 'b';
  expect(readAll().displayLanguage).toEqual({ language: 'system' });
  expect(readAll().providerOrder).toEqual({ providerOrder: ['another'] });
  expect(readAll().pluginEnginePrefs).toEqual({});
  expect(contents()).toEqual(before);
});

// Unit · #14433. A mock settings map cannot detect missing live registrations,
// stale desktop caches or account/Host takeover in the locked publication.
it('新机预览只在同平台列出应用快捷键，跨平台仍可预览 LSP', async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-keys-'));
  const parent = h.root;
  onTestFinished(() => fs.rmSync(parent, { recursive: true, force: true }));
  const from = path.join(parent, 'from');
  h.root = path.join(parent, 'to');
  for (const dir of [from, h.root]) fs.mkdirSync(dir);
  const sourceKeys = '{"version":1,"overrides":{"toggle-sidebar":null}}';
  fs.writeFileSync(path.join(from, 'app-shortcuts.v1.json'), sourceKeys);
  fs.writeFileSync(path.join(from, 'lsp-mode-settings.json'), '{"enabled":true}');
  const { harness } = await import('./serviceHarness.js');
  const { SETUP_SETTINGS_GROUPS } = await import('../settingsGroups.js');
  const groups = SETUP_SETTINGS_GROUPS.filter(group => ['appShortcuts', 'lspMode'].includes(group.id));
  const source = harness();
  source.deps.source.settingsGroups = groups;
  const preview = async (platform: NodeJS.Platform) => harness({
    platform, settingsGroups: groups,
    invokeRemote: async (_, request) => {
      const target = h.root;
      h.root = from;
      try { return await source.service.handleRemote(request); } finally { h.root = target; }
    },
  }).service.preview('dev-old', 7);
  const same = await preview('darwin');
  expect(same.settings.map(({ id, state }) => [id, state])).toEqual([['appShortcuts', 'ready'], ['lspMode', 'ready']]);
  expect((await preview('win32')).settings.map(group => group.id)).toEqual(['lspMode']);
  expect(fs.readdirSync(h.root)).toEqual([]);
  fs.writeFileSync(path.join(h.root, 'lsp-mode-settings.json'), '{"enabled":false}');
  expect((await preview('darwin')).settings).toMatchObject([{ state: 'ready' }, { id: 'lspMode', state: 'kept' }]);
  expect(fs.readFileSync(path.join(from, 'app-shortcuts.v1.json'), 'utf8')).toBe(sourceKeys);
});

it('插件供应商偏好按当前用户预览，保留已有本机选择，锁内切号不写入', async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-plugin-engine-'));
  onTestFinished(() => fs.rmSync(h.root, { recursive: true, force: true }));
  const { harness } = await import('./serviceHarness.js');
  const { SETUP_SETTINGS_GROUPS } = await import('../settingsGroups.js');
  const group = SETUP_SETTINGS_GROUPS.find(item => item.id === 'pluginEnginePrefs')!;
  const source = harness();
  source.deps.source.settingsGroups = [group];
  const values = { engines: { 'demo:demo': { name: '测试', disabledModels: ['m1'], modelEfforts: { m2: 'low' } } } };
  h.owner = 'old';
  expect(await group.settings.applyPatch(() => values)).toBe(true);
  h.owner = 'new';
  const preview = () => harness({
    platform: 'win32',
    settingsGroups: [group],
    invokeRemote: async (_, request) => {
      h.owner = 'old';
      try { return await source.service.handleRemote(request); } finally { h.owner = 'new'; }
    },
  }).service.preview('dev-old', 7);
  expect((await preview()).settings).toMatchObject([{ id: 'pluginEnginePrefs', state: 'ready' }]);
  await expect(group.settings.applyPatch(() => values, undefined, async publish => {
    h.owner = 'old';
    publish();
  })).rejects.toThrow(/scope changed/);
  expect(group.settings.readCustomized()).toEqual(values);
  h.owner = 'new';
  expect(group.settings.readCustomized()).toEqual({});
  const local = { engines: { 'demo:demo': { hidden: true } } };
  expect(await group.settings.applyPatch(() => local)).toBe(true);
  expect((await preview()).settings).toMatchObject([{ id: 'pluginEnginePrefs', state: 'kept' }]);
  expect(group.settings.readCustomized()).toEqual(local);
});

it('快捷键迁移只检查当前账号的语音组合，不播种词典或上传其它设置', async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-voice-'));
  onTestFinished(() => fs.rmSync(h.root, { recursive: true, force: true }));
  for (const owner of ['a', 'b']) fs.mkdirSync(path.join(h.root, owner));
  h.owner = 'a';
  const voiceFile = path.join(h.root, 'a', 'voice-input-data.v1.json');
  const combo = { code: 'KeyJ', key: 'j', meta: true, ctrl: true, alt: false, shift: true };
  const voice = JSON.stringify({
    settings: { shortcut: { code: 'KeyJ', key: 'j', modifiers: combo }, dictionary: ['only-here'] },
    history: [{ text: 'private' }],
  });
  fs.writeFileSync(voiceFile, voice);
  const { SETUP_SETTINGS_GROUPS } = await import('../settingsGroups.js');
  const portable = SETUP_SETTINGS_GROUPS.find(group => group.id === 'appShortcuts')!.settings;
  const select = () => ({ 'toggle-sidebar': combo });
  expect(await portable.applyPatch(select)).toBe(false);
  expect(fs.readFileSync(voiceFile, 'utf8')).toBe(voice);
  expect(fs.readdirSync(path.dirname(voiceFile))).toEqual(['voice-input-data.v1.json']);
  expect(portable.readCustomized()).toEqual({});
  h.owner = 'b';
  expect(await portable.applyPatch(select)).toBe(true);
  expect(fs.readdirSync(path.join(h.root, 'b'))).toEqual([]);
  expect(portable.readCustomized()).toEqual(select());
});

it('本机 LSP 缓存跟随迁移写入，Host 接管后旧句柄停止读写，保留损坏原文', async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-lsp-'));
  onTestFinished(() => fs.rmSync(h.root, { recursive: true, force: true }));
  const file = path.join(h.root, 'lsp-mode-settings.json');
  const { lspModePortableSettings: portable, readLspModeSettings, writeLspModeEnabled } = await import('../../maker-host/lsp-mode-store.js');
  const { setHostClientMode } = await import('../../host-client-mode.js');
  onTestFinished(() => setHostClientMode(false));
  expect(portable.readCustomized()).toEqual({});
  writeLspModeEnabled(false);
  expect(portable.readCustomized()).toEqual({ enabled: false });
  expect(await portable.applyPatch(() => ({ enabled: true }))).toBe(true);
  expect(readLspModeSettings()).toEqual({ enabled: true });
  const before = fs.readFileSync(file, 'utf8');
  await expect(portable.applyPatch(() => ({ enabled: false }), undefined, async publish => {
    setHostClientMode(true);
    publish();
  })).rejects.toThrow(/Host/);
  expect(() => portable.readCustomized()).toThrow(/Host/);
  await expect(portable.applyPatch(() => ({ enabled: false }))).rejects.toThrow(/Host/);
  expect(fs.readFileSync(file, 'utf8')).toBe(before);
  setHostClientMode(false);
  for (const bytes of ['{', '{"enabled":1}']) {
    fs.writeFileSync(file, bytes);
    expect(() => portable.readCustomized()).toThrow();
    await expect(portable.applyPatch(() => ({ enabled: false }))).rejects.toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe(bytes);
  }
});

it('迁移应用快捷键、LSP、截图翻译或显示语言时若在锁内换号则均不落盘', async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-account-'));
  onTestFinished(() => fs.rmSync(h.root, { recursive: true, force: true }));
  const { SETUP_SETTINGS_GROUPS } = await import('../settingsGroups.js');
  for (const [id, values] of [
    ['appShortcuts', { 'toggle-sidebar': null }],
    ['lspMode', { enabled: true }],
    ['displayLanguage', { language: 'ja' }],
    ['screenshotTranslation', { targetLanguage: 'fr' }],
  ] as const) {
    const group = SETUP_SETTINGS_GROUPS.find(item => item.id === id)!;
    h.owner = 'a';
    await expect(group.settings.applyPatch(() => values, undefined, async publish => {
      h.owner = 'b';
      publish();
    })).rejects.toThrow(/scope changed/);
    expect(fs.readdirSync(h.root)).toEqual([]);
  }
});

it('语言已由主进程保存时只预览一份，旧来源仍可通过渲染偏好迁入', async () => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-locale-'));
  onTestFinished(() => fs.rmSync(h.root, { recursive: true, force: true }));
  const { harness } = await import('./serviceHarness.js');
  const { SETUP_SETTINGS_GROUPS } = await import('../settingsGroups.js');
  const group = SETUP_SETTINGS_GROUPS.find(item => item.id === 'displayLanguage')!;
  const source = harness();
  source.deps.source.readRendererPrefs = async () => ({ language: 'ko', theme: 'light' });
  const preview = () => harness({
    settingsGroups: [group],
    invokeRemote: (_, request) => source.service.handleRemote(request),
  }).service.preview('dev-old', 7);
  expect((await preview()).rendererPrefs?.values).toEqual({ language: 'ko', theme: 'light' });
  source.deps.source.settingsGroups = [{ ...group, settings: { readCustomized: () => ({ language: 'system' }), applyPatch: vi.fn() } }];
  const incoming = await preview();
  expect(incoming.settings).toMatchObject([{ id: 'displayLanguage', state: 'ready' }]);
  expect(incoming.rendererPrefs?.values).toEqual({ theme: 'light' });
  source.deps.source.settingsGroups = [{ ...group, settings: { readCustomized: () => ({ language: 'fr' }), applyPatch: vi.fn() } }];
  const unsupported = await preview();
  expect(unsupported.settings).toMatchObject([{ id: 'displayLanguage', state: 'unavailable' }]);
  expect(unsupported.rendererPrefs?.values).toEqual({ theme: 'light' });
  fs.writeFileSync(path.join(h.root, 'display-language.json'), '{"language":"ja"}');
  source.deps.source.settingsGroups = [];
  expect((await preview()).rendererPrefs?.values).toEqual({ theme: 'light' });
  expect(fs.readFileSync(path.join(h.root, 'display-language.json'), 'utf8')).toBe('{"language":"ja"}');
});

// Unit · #24964. The preference store alone does not verify cross-platform setup,
// selection of only the language, or the notification after the target commits.
it('截图翻译跨平台只带目标语言，保留接收端已有选择，未提交的设置不通知', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-screenshot-'));
  onTestFinished(() => fs.rmSync(parent, { recursive: true, force: true }));
  const from = path.join(parent, 'from');
  h.root = path.join(parent, 'to');
  for (const dir of [from, h.root]) fs.mkdirSync(dir);
  const filename = 'screenshot-translation-settings.json';
  fs.writeFileSync(path.join(from, filename), JSON.stringify({ targetLanguage: 'pt-BR', other: 'local-only' }));
  const { harness } = await import('./serviceHarness.js');
  const { SETUP_SETTINGS_GROUPS } = await import('../settingsGroups.js');
  const group = SETUP_SETTINGS_GROUPS.find(item => item.id === 'screenshotTranslation')!;
  expect(group).toBeDefined();
  const { readScreenshotTranslationPreference, onScreenshotTranslationPreferenceChanged } =
    await import('../../region-screenshot/translationPreferences.js');
  const { resolveScreenshotTranslationLanguage } = await import('../../../shared/screenshotTranslation.js');
  const source = harness();
  source.deps.source.settingsGroups = [group];
  let projected: Record<string, unknown> = {};
  const preview = () => harness({
    platform: 'win32', settingsGroups: [group],
    invokeRemote: async (_, request) => {
      const target = h.root;
      h.root = from;
      try {
        const response = await source.service.handleRemote(request);
        if ('settings' in response) projected = response.settings[0]?.values ?? {};
        return response;
      } finally { h.root = target; }
    },
  }).service.preview('dev-old', 7);
  const changed = vi.fn();
  onTestFinished(onScreenshotTranslationPreferenceChanged(changed));
  const incoming = await preview();
  expect(incoming.settings).toMatchObject([{ id: 'screenshotTranslation', state: 'ready', changeCount: 1 }]);
  expect(projected).toEqual({ targetLanguage: 'pt-BR' });
  expect(fs.readdirSync(h.root)).toEqual([]);
  const write = (values: Record<string, unknown>) => group.settings.applyPatch(() => values);
  expect(await write({ targetLanguage: 'not-a-language' })).toBe(false);
  expect(changed).not.toHaveBeenCalled();
  expect(await write({ ...projected, other: 'ignore' })).toBe(true);
  expect(JSON.parse(fs.readFileSync(path.join(h.root, filename), 'utf8'))).toEqual({ targetLanguage: 'pt-BR' });
  expect(resolveScreenshotTranslationLanguage(readScreenshotTranslationPreference(), 'ko')).toBe('pt-BR');
  expect(changed.mock.calls).toEqual([['pt-BR']]);
  fs.writeFileSync(path.join(h.root, filename), '{"targetLanguage":"ja"}');
  expect((await preview()).settings).toMatchObject([{ state: 'kept', keptCount: 1, changeCount: 0 }]);
  expect(readScreenshotTranslationPreference()).toBe('ja');
  for (const values of [{ targetLanguage: 'unsupported' }, { targetLanguage: 'de', other: 'unexpected' }]) {
    source.deps.source.settingsGroups = [{ ...group, settings: { readCustomized: () => values, applyPatch: vi.fn() } }];
    expect((await preview()).settings).toMatchObject([{ state: 'unavailable', reason: 'invalid' }]);
  }
  const { setHostClientMode } = await import('../../host-client-mode.js');
  onTestFinished(() => setHostClientMode(false));
  setHostClientMode(true);
  await expect(write({ targetLanguage: 'fr' })).rejects.toThrow(/Host owns/);
  expect(changed.mock.calls).toEqual([['pt-BR']]);
  expect(fs.readFileSync(path.join(h.root, filename), 'utf8')).toBe('{"targetLanguage":"ja"}');
});
