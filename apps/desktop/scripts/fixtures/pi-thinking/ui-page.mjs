import assert from 'node:assert/strict';
export default {
  name: 'pi-thinking',
  entry: './fixture.tsx',
  viewport: { width: 1000, height: 800 },
  real: 'ChatInput, ModelSelector, model selection intent and local catalog stores',
  notCovered:
    'Native Pi, real accounts, IPC persistence, remote devices, voice and attachments; host APIs use synthetic data.',
  stubs: {
    'src/renderer/voice-input/WebMicAudioEngine': {
      partial: 'export async function prewarmVoiceInputAudio() {}',
    },
    'src/renderer/voice-input/workletUrl':
      'export const getVoiceInputWorkletUrl = () => new URL("/fixture-unused-worklet.js", location.href).href;',
  },
  cases: {
    off: { about: '切到已记住关闭思考的 Pi 模型', data: { thinking: false } },
    on: { about: '切到已记住开启思考的 Pi 模型', data: { thinking: true } },
    default: { about: '目标模型无记忆时沿用界面默认开启' },
  },
  async check(page, ui) {
    await page.getByText('Model A', { exact: true }).first().click();
    await page.getByText('Model B', { exact: true }).first().waitFor();
    await ui.capture('models');
    await page.getByText('Model B', { exact: true }).first().click();
    await page.waitForFunction(() => window.piThinkingCalls.length > 0);
    const call = await page.evaluate(() => window.piThinkingCalls.at(-1));
    assert.equal(call[0], 'thinking-session');
    assert.equal(call[1], 'pi');
    assert.equal(call[2], 'fixture-b');
    assert.equal(call[3], 'thinking-fixture');
    assert.equal(call[7], ui.data.thinking ?? true);
    await page.getByText('Model B', { exact: true }).first().waitFor();
  },
  async ready(page) {
    await page.getByText('Model A', { exact: true }).first().waitFor();
  },
};
