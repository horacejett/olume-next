export default {
  name: 'companion-cloud-sync', entry: './fixture.tsx', viewport: { width: 448, height: 360 },
  real: 'BotCloudSyncRow、Switch 和 ConfirmDialog，覆盖本机同步状态及双向确认',
  notCovered: '主进程同步与归属变更由 control 和 chatServerCompanion 测试覆盖',
  cases: {
    default: { about: '主力电脑下方显示本机同步开关' },
    'confirm-off': { about: '关闭前说明云端保留已有资料' },
    'confirm-on': { about: '重新开启时只同步新对话' },
    off: { about: '已关闭时保留重新开启入口' },
  },
  async check(page, ui) {
    if (ui.case === 'confirm-off' || ui.case === 'confirm-on') {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const toggle = page.getByRole('switch');
      await toggle.focus();
      await page.keyboard.press('Space');
      await page.getByRole('alertdialog').waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
      const expected = ui.case === 'confirm-off' ? 'true' : 'false';
      if (await toggle.getAttribute('aria-checked') !== expected) throw new Error('取消后开关状态被改写');
      await toggle.click();
      await page.getByRole('alertdialog').waitFor();
      await ui.capture('dialog');
    }
  },
};
