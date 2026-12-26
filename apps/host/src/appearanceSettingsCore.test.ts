import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeAppearanceSettings } from '../../desktop/src/shared/appearanceSettings.js';
import { appearanceSnapshot, applyAppearancePatch, resetAppearanceFields } from './appearanceSettingsCore.js';

test('独立窗口与桌面共用可见度归一化，移除覆盖时保留办公背景和模糊设置', () => {
  const base = { wallpaperId: 'olume-business', wallpaperBlur: 8 };
  for (const desktopVisibility of [0, 0.65, 1, -1, 2, null]) {
    const patch = { desktopVisibility };
    const stored = applyAppearancePatch({ ...base, desktopVisibility: 0.5 }, patch);
    const expected = normalizeAppearanceSettings({ ...base, ...patch });
    assert.equal(appearanceSnapshot(stored).desktopVisibility, expected.desktopVisibility);
    assert.equal(stored.desktopVisibility, expected.desktopVisibility);
    if (desktopVisibility === null) assert.deepEqual({ ...stored }, base);
    assert.deepEqual({ ...resetAppearanceFields(stored, ['desktopVisibility']) }, base);
  }
});
