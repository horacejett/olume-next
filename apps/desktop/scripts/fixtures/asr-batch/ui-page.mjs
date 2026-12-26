import assert from 'node:assert/strict';

export default {
  name: 'asr-batch', entry: './fixture.tsx', viewport: { width: 780, height: 950 },
  real: '语音输入设置、服务来源与模型选择、HTTP 转写表单、保存与测试连接',
  notCovered: '使用内存 IPC、模拟连接结果和空设备列表，未使用真实麦克风、凭据或供应商',
  stubs: {
    'src/renderer/contexts/AuthContext': 'export const useAuth = () => ({ mode: "remote" });',
    'src/renderer/components/settings/VoiceSpeakerFilterCard': 'export const VoiceSpeakerFilterCard = () => null;',
  },
  cases: {
    default: { about: '切换到 HTTP 转写，纠正地址并保存独立密钥' },
    reused: { about: '沿用已有连接，只改转写模型' },
    missing: { about: '窄窗口下恢复已移除的供应商设置', viewport: { width: 360, height: 820 } },
  },
  async check(page, ui) {
    const text = (key) => ui.t('settings.voiceInput.serviceSource.' + key);
    const button = async (key) => page.getByRole('button', { name: await text(key), exact: true });
    const protocol = await button('customAsr.protocol.ariaLabel');
    const save = await button('customAsr.save');
    const test = await button('connectionTest.action');
    const source = await button('customAsr.providerSource.ariaLabel');
    const keyField = page.locator('input[type=password]');
    await protocol.waitFor();
    if (ui.case === 'default') {
      await protocol.press('Enter');
      await page.getByRole('option', { name: await text('customAsr.protocol.openaiHttpBatch') }).press('Enter');
      const endpoint = page.getByLabel(await text('customAsr.httpUrl.label'), { exact: true });
      await endpoint.fill('http://voice.example.test/v1');
      const error = page.getByRole('alert');
      assert.equal(await error.innerText(), await text('customAsr.httpUrl.invalid'));
      assert.equal(await endpoint.getAttribute('aria-describedby'), await error.getAttribute('id'));
      assert.ok(await save.isDisabled());
      await ui.capture('invalid');
      await endpoint.fill('https://voice.example.test/v1');
      await error.waitFor({ state: 'hidden' });
      await keyField.fill('sample');
      await source.press('Enter');
      await page.getByRole('option', { name: /Studio/ }).press('Enter');
      await keyField.waitFor({ state: 'hidden' });
      await source.press('Enter');
      await page.getByRole('option', { name: await text('customAsr.providerSource.standalone') }).press('Enter');
      assert.equal(await keyField.inputValue(), '');
      await keyField.fill('sample');
    } else {
      await source.waitFor();
      assert.equal(await keyField.count(), 0);
      assert.equal(await page.locator('input[type=url]').count(), 0);
      if (ui.case === 'missing') {
        await page.getByText(await text('customAsr.providerSource.unavailable'), { exact: true }).last().waitFor();
        assert.ok(await save.isDisabled());
        await page.getByRole('alert').scrollIntoViewIfNeeded();
        await ui.capture('missing');
        await source.press('Enter');
        await page.getByRole('option', { name: /Studio/ }).press('Enter');
      }
      await page.getByText(/studio\.example\.test/).last().waitFor();
    }
    await page.getByLabel(await text('customAsr.model.label'), { exact: true }).fill('whisper-1');
    assert.ok(await test.isDisabled());
    await save.press('Enter');
    await page.locator('body[data-asr-saved=yes]').waitFor();
    assert.ok(await test.isEnabled());
    if (ui.case === 'default') assert.equal(await keyField.inputValue(), '');
    await test.press('Enter');
    await page.getByText(await text('connectionTest.success'), { exact: true }).waitFor();
    const section = page.locator('section').filter({ has: protocol });
    assert.ok(await section.evaluate(node =>
      node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= node.ownerDocument.documentElement.clientWidth,
    ));
    await ui.capture('tested');
  },
};
