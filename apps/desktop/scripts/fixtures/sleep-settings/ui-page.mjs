import assert from 'node:assert/strict';

const ac = '#settings-search-settings-devices-keepAwake [role=switch]';
const battery = '#settings-search-settings-devices-keepAwakeOnBattery [role=switch]';

export default {
  name: 'sleep-settings',
  entry: './fixture.tsx',
  viewport: { width: 440, height: 740 },
  real: 'WindowBehaviorSection and useKeepAwakeSetting',
  notCovered: 'Synthetic power source, settings persistence and system sleep.',
  cases: {
    laptop: { about: 'Independent power source controls', data: { battery: true } },
    default: { about: 'Single switch on devices without a battery', data: { battery: false } },
  },
  async ready(page) {
    await page.locator(ac).waitFor();
  },
  async check(page, ui) {
    const connected = page.locator(ac);
    const mobile = page.locator(battery);
    if (ui.case === 'laptop') {
      await mobile.waitFor();
      await mobile.click();
      await page.locator(battery + '[aria-checked="true"]').waitFor();
      assert.equal(await page.locator('body').getAttribute('data-last-supply'), 'battery');
      assert.equal(await connected.getAttribute('aria-checked'), 'false');
    } else {
      assert.equal(await mobile.count(), 0);
    }
    await connected.focus();
    await page.keyboard.press('Space');
    await page.locator(ac + '[aria-checked="true"]').waitFor();
    assert.equal(await page.locator('body').getAttribute('data-last-supply'), ui.case === 'laptop' ? 'ac' : 'default');
    if (ui.case === 'laptop') assert.equal(await mobile.getAttribute('aria-checked'), 'true');
  },
};
