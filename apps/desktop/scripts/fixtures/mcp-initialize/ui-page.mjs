import assert from 'node:assert/strict';

export default {
  name: 'mcp-initialize',
  entry: './mcp-initialize-fixture.tsx',
  viewport: { width: 720, height: 690 },
  real: 'McpServersSection、列表读取、确认框、账号世代、主题和翻译',
  notCovered: '合成列表、切号和恢复通知，不请求真实端点、凭据或 Electron IPC。',
  cases: {
    default: { about: '四种初始化错误，收到恢复通知后清除提示' },
    'mcp-retry': { about: '窄窗口首次加载失败，键盘重试', viewport: { width: 360, height: 940 } },
    'mcp-switch': { about: '切号关闭删除确认，旧账号列表及提示同步消失' },
  },
  async check(page, ui) {
    if (ui.case === 'mcp-retry') {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.getByRole('alert').waitFor();
      assert.ok((await page.getByRole('alert').innerText()).includes(await ui.t('bots.capabilities.mcpLoadFailed')));
      assert.ok(!(await page.locator('body').innerText()).includes('SECRET'));
      await ui.capture('read-error');
      const retry = page.getByRole('button', { name: await ui.t('bots.retry'), exact: true });
      await page.keyboard.press('Tab');
      assert.ok(await retry.evaluate((button) => button.matches(':focus')));
      await page.keyboard.press('Enter');
      await page.getByRole('alert').waitFor({ state: 'hidden' });
    }

    const status = page.getByRole('status');
    await status.nth(3).waitFor();
    const expected = [];
    for (const [category, prefix] of [
      ['oauth', 'HTTP 401 · '],
      ['unauthorized', 'HTTP 401 · '],
      ['server', 'HTTP 503 · '],
      ['network', ''],
    ]) {
      expected.push(prefix + await ui.t('settings.mcp.initialize.' + category));
    }
    assert.deepEqual(await status.allTextContents(), expected);
    const body = await page.locator('body').innerText();
    assert.ok(!body.includes('SECRET'));
    assert.ok(body.includes('https://example.invalid/design'));
    assert.ok(body.includes('https://example.invalid/research'));

    if (ui.case === 'mcp-retry') return;
    if (ui.case === 'mcp-switch') {
      await page.getByRole('button', { name: await ui.t('settings.mcp.deleteAria'), exact: true }).first().click();
      await page.getByRole('alertdialog').waitFor();
      await ui.capture('pending-delete');
      await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('fixture-switch')));
      await page.getByText('Archive', { exact: true }).waitFor();
      await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
      assert.ok(!(await page.locator('body').innerText()).includes('Design'));
    } else {
      await ui.capture('issues');
      await page.evaluate(() => globalThis.dispatchEvent(new globalThis.Event('fixture-recover')));
      await status.first().waitFor({ state: 'hidden' });
      assert.ok(await page.getByText('Design', { exact: true }).isVisible());
    }
    assert.equal(await status.count(), 0);
  },
};
