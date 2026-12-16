// 在仓库根运行 node --test plugins/olume-voice-pilot/tests/ui.mjs。
// 用内存中的助手响应测试真实页面，不访问网络、麦克风或用户应用。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const fixture = (file) =>
  JSON.parse(
    readFileSync(
      new URL(
        '../../../apps/desktop/src/renderer/themes/__tests__/fixtures/' + file,
        import.meta.url,
      ),
      'utf8',
    ),
  );
const { colors } = fixture('desktop-color-defaults.json');
const { themes } = fixture('builtin-theme-overrides.json');
const idle = { phase: 'idle', supported: true, message: '' };
const waiting = {
  ...idle,
  id: 'session-1',
  phase: 'waiting',
  message: '请在 Mac 助手中选择应用并确认。',
};
const cancelled = { ...waiting, phase: 'cancelled', message: '已停止本次操作。' };

async function pageFor(browser, t, reply) {
  const context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' });
  const errors = [];
  context.setDefaultTimeout(5000);
  context.on('weberror', (error) => errors.push(error.error().message));
  context.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });

  // 使用两个独立页面运行真实 main.js 与 client.js，让 Chromium 实际传递广播消息。
  const main = await context.newPage();
  await main.exposeFunction('reply', (method, params) => {
    assert.match(method, /^pilot\/(status|start|stop|example)$/);
    return reply(method.slice('pilot/'.length), params);
  });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://pilot.invalid') {
      if (url.pathname === '/wake' && route.request().method() === 'POST') {
        return route.fulfill({ json: { state: 'running' } });
      }
      if (url.pathname === '/background') {
        return route.fulfill({
          contentType: 'text/html',
          body: `<script>
            window.cindy = { node: {
              async request({ method, params }) {
                return { ok: true, result: await window.reply(method, params) };
              }
            }};
          </script><script src="/main.js"></script>`,
        });
      }
      if (
        ['/main.js', '/client.js', '/main-view.html', '/view.css', '/view.js'].includes(
          url.pathname,
        )
      ) {
        return route.fulfill({
          path: fileURLToPath(new URL('..' + url.pathname, import.meta.url)),
        });
      }
    }
    errors.push('页面请求了额外资源');
    return route.abort();
  });
  await main.goto('https://pilot.invalid/background');
  const page = await context.newPage();
  await page.goto('https://pilot.invalid/main-view.html');
  return page;
}

async function layout(page, theme, width, height, shot) {
  const { type, colors: overrides } = themes[theme];
  const vars = colors.map((color) => '--' + color.id + ':' + (overrides[color.id] ?? color[type]));
  await page.addStyleTag({ content: ':root{color-scheme:' + type + ';' + vars.join(';') + '}' });
  await page.setViewportSize({ width, height });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  if (process.env.PILOT_UI_SHOTS) {
    await page.screenshot({ path: '.codex-audit/voice-pilot/ui/' + shot + '.png', fullPage: true });
  }
}

test('言出法随主视图', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  await t.test('切换模式和填入示例不发出指令，输入法确认候选词不会误发送', async (t) => {
    const calls = [];
    const page = await pageFor(browser, t, (method, params) => {
      calls.push({ method, params });
      if (method === 'stop') return cancelled;
      return method === 'start' ? waiting : idle;
    });
    const editor = page.getByRole('textbox', { name: '中文指令' });
    const guide = page.getByRole('radio', { name: '指给我看' });
    const assist = page.getByRole('radio', { name: '帮我操作' });
    const send = page.getByRole('button', { name: '发送指令' });
    await page.waitForSelector('#voice:enabled');
    await layout(page, 'default-light', 1016, 800, 'guide');
    assert.ok(await guide.isChecked());
    await guide.focus();
    await page.keyboard.press('ArrowRight');
    assert.ok(await assist.isChecked());
    await page.getByRole('button', { name: '点击搜索', exact: true }).click();
    assert.equal(await editor.inputValue(), '点击搜索');
    await editor.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await editor.press('Shift+Enter');
    assert.equal(await editor.inputValue(), '点击搜索\n');
    assert.ok(await send.isDisabled());
    await editor.fill('点击\u200b搜索');
    assert.ok(await send.isDisabled());
    await editor.fill('   ');
    assert.ok(await send.isDisabled());
    const long = '测'.repeat(321);
    await editor.fill(long);
    await editor.press('Enter');
    assert.equal(await editor.inputValue(), long);
    assert.ok(await page.locator('#limit').isVisible());
    assert.ok(await send.isDisabled());
    await editor.fill('向下滚动');
    await layout(page, 'default-dark', 1016, 800, 'assist');
    assert.deepEqual(calls, [{ method: 'status', params: {} }]);
    await editor.press('Enter');
    const stop = page.getByRole('button', { name: '停止本次' });
    await stop.waitFor();
    assert.deepEqual(calls[1], {
      method: 'start',
      params: { mode: 'assist', text: '向下滚动', source: 'text' },
    });
    await stop.click();
    await page.getByText(cancelled.message).waitFor();
    assert.deepEqual(calls[2], { method: 'stop', params: { id: waiting.id } });
    assert.ok(await editor.isEnabled());
  });

  await t.test(
    '语音不携带草稿，停止后忽略在途查询，拒绝重复开始',
    { timeout: 10_000 },
    async (t) => {
      const polling = Promise.withResolvers();
      const queried = Promise.withResolvers();
      const starts = [];
      let queries = 0;
      const page = await pageFor(browser, t, (method, params) => {
        if (method === 'status') {
          if (++queries === 1) return idle;
          queried.resolve();
          return polling.promise;
        }
        if (method === 'stop') return cancelled;
        starts.push(params);
        return waiting;
      });
      await page.waitForSelector('#voice:enabled');
      await page.locator('summary').press('Enter');
      await layout(page, 'cindy-light', 360, 760, 'narrow');
      await page.locator('textarea').fill('保留未发草稿');
      await page.locator('#voice').evaluate((button) => {
        button.click();
        button.click();
      });
      await page.locator('#stop').waitFor();
      assert.deepEqual(starts, [{ mode: 'guide', source: 'voice', text: '' }]);
      await layout(page, 'cindy-dark', 320, 600, 'waiting');
      await queried.promise;
      assert.equal(queries, 2);
      await page.locator('#stop').click();
      await page.getByText(cancelled.message).waitFor();
      polling.resolve(waiting);
      await page.waitForTimeout(100);
      assert.equal(await page.locator('#status').textContent(), cancelled.message);
      assert.equal(await page.locator('textarea').inputValue(), '保留未发草稿');
    },
  );

  await t.test('连接失败时只刷新状态，恢复已在进行的任务，结束后允许再次操作', async (t) => {
    const states = [
      { ...waiting, mode: 'assist', source: 'voice', phase: 'listening', message: '正在听写…' },
      { ...waiting, phase: 'working', message: '正在处理…' },
      { ...waiting, phase: 'completed', message: '已完成。' },
    ];
    let calls = 0;
    const page = await pageFor(browser, t, (method) => {
      assert.equal(method, 'status');
      if (++calls === 1) throw new Error('暂时无法连接 Mac 助手。');
      return states.shift();
    });
    await page.getByText('未收到 Mac 助手的回复，请刷新状态。').waitFor();
    assert.ok(await page.locator('#voice').isDisabled());
    await page.locator('#retry').click();
    await page.getByText('正在听写…').waitFor();
    assert.ok(await page.getByRole('radio', { name: '帮我操作' }).isChecked());
    await page.getByText('正在处理…').waitFor();
    await page.getByText('已完成。').waitFor();
    assert.ok(await page.locator('#voice').isEnabled());
  });

  await t.test(
    '旧客户端只提供设备信息时也能发起语音代操作，查看隐私说明不会启动听写',
    async (t) => {
      const requests = [];
      const page = await pageFor(browser, t, (method, params) => {
        if (method === 'start') requests.push(params);
        return { ...(method === 'start' ? waiting : idle), voiceSupported: true };
      });
      await page.waitForSelector('#voice:enabled');
      const assist = page.getByRole('radio', { name: '帮我操作' });
      await assist.check();
      assert.ok(await assist.isChecked());
      await page.locator('summary').press('Enter');
      const privacy = await page.locator('details').innerText();
      assert.match(privacy, /只操作选定的应用/);
      assert.match(privacy, /一次 Mac 系统身份验证.*每一步.*本机确认/);
      assert.match(privacy, /请勿同时用其他工具操控/);
      assert.match(privacy, /替换当前选中的文字/);
      assert.match(privacy, /点击「安装普通话模型」后.*系统才会联网下载/);
      assert.deepEqual(requests, []);
      await layout(page, 'default-light', 1016, 800, 'privacy');
      await page.locator('#voice').click();
      await page.locator('#stop').waitFor();
      assert.deepEqual(requests, [{ mode: 'assist', source: 'voice', text: '' }]);
    },
  );

  for (const mode of ['guide', 'assist']) {
    const isAssist = mode === 'assist';
    await t.test('离线听写不可用时保留文字' + (isAssist ? '操作' : '指引'), async (t) => {
      const requests = [];
      const page = await pageFor(browser, t, (method, params) => {
        if (method === 'start') requests.push(params);
        return { ...(method === 'start' ? waiting : idle), voiceSupported: false };
      });
      await page.waitForSelector('textarea:enabled');
      assert.ok(await page.locator('#voice').isDisabled());
      assert.ok(await page.locator('#voice-limit').isVisible());
      assert.match(await page.locator('#voice-limit').textContent(), /macOS 26.*本机普通话模型/);
      if (isAssist) await page.getByRole('radio', { name: '帮我操作' }).check();
      const text = isAssist ? '向下滚动' : '指出搜索按钮';
      await page.getByRole('button', { name: text, exact: true }).click();
      await layout(page, 'default-dark', 360, 740, 'text-' + mode);
      await page.locator('#send').click();
      await page.locator('#stop').waitFor();
      assert.deepEqual(requests, [{ mode, source: 'text', text }]);
    });
  }

  await t.test('启动与停止失败时不重放指令，保留草稿和停止入口', async (t) => {
    const calls = [];
    const page = await pageFor(browser, t, (method) => {
      calls.push(method);
      if (method !== 'status') throw new Error('仅供测试的宿主故障，不应展示');
      return calls.length === 1 ? idle : waiting;
    });
    await page.locator('textarea').fill('指出搜索按钮');
    await page.locator('#send').click();
    await page.locator('#retry').waitFor();
    assert.equal(await page.locator('textarea').inputValue(), '指出搜索按钮');
    assert.ok(await page.locator('#send').isDisabled());
    await page.locator('#retry').click();
    await page.locator('#stop').click();
    await page.locator('#retry').waitFor();
    assert.ok(await page.locator('#stop').isEnabled());
    assert.doesNotMatch(await page.locator('#status').textContent(), /仅供测试/);
    assert.deepEqual(calls, ['status', 'start', 'status', 'stop']);
    await layout(page, 'default-light', 320, 620, 'error');
  });

  for (const [mode, text] of [
    ['guide', '指出搜索按钮'],
    ['assist', '先点击搜索，然后输入「上海」'],
  ]) {
    await t.test(
      '打开城市手册只预填指令，切回后等待用户发送 ' + mode,
      { timeout: 10_000 },
      async (t) => {
        const launched = Promise.withResolvers();
        const previous =
          mode === 'guide' ? cancelled : { ...idle, phase: 'error', message: '上次操作失败。' };
        const calls = [];
        const page = await pageFor(browser, t, (method, params) => {
          calls.push({ method, params });
          if (method === 'example') return launched.promise;
          if (method === 'start') return { ...waiting, mode };
          return previous;
        });
        const example = page.getByRole('button', { name: '用示例文稿试试' });
        await page.waitForSelector('#example:enabled');
        if (mode === 'assist') await page.getByRole('radio', { name: '帮我操作' }).check();
        await example.evaluate((button) => {
          button.click();
          button.click();
        });
        assert.ok(await example.isDisabled());
        assert.ok(await page.locator('#send').isDisabled());
        launched.resolve({
          ...idle,
          message: '已打开「城市手册」。发送指令或用语音后，在 Mac 助手里选择它。',
        });
        await page.waitForSelector('#send:enabled');
        assert.deepEqual(calls, [
          { method: 'status', params: {} },
          { method: 'example', params: {} },
        ]);
        assert.equal(await page.locator('textarea').inputValue(), text);
        const refreshed = await page.evaluate(
          () =>
            new Promise((resolve) => {
              const bus = new BroadcastChannel('olume-voice-pilot-v1');
              bus.onmessage = ({ data }) => {
                if (data.type !== 'reply') return;
                bus.close();
                resolve(data.result.phase);
              };
              document.dispatchEvent(new Event('visibilitychange'));
            }),
        );
        assert.equal(refreshed, previous.phase);
        assert.ok(await page.locator('#feedback.error').isHidden());
        await layout(page, 'default-light', mode === 'assist' ? 1016 : 360, 800, 'example-' + mode);
        assert.match(await page.locator('#status').textContent(), /城市手册.*发送指令.*选择/);
        assert.equal(calls.filter((call) => call.method === 'start').length, 0);
        await page.locator('#send').click();
        await page.locator('#stop').waitFor();
        assert.ok(await page.locator('#example').isDisabled());
        assert.deepEqual(calls.at(-1), { method: 'start', params: { mode, source: 'text', text } });
      },
    );
  }

  await t.test('示例启动失败可重试，已有输入完整保留，也不推荐不可用的语音', async (t) => {
    const initial = { ...idle, voiceSupported: false };
    const calls = [];
    const page = await pageFor(browser, t, (method) => {
      calls.push(method);
      if (method === 'example' && calls.length === 2)
        return { ...initial, phase: 'error', message: '未能打开示例文稿。' };
      return initial;
    });
    const editor = page.locator('textarea');
    const example = page.getByRole('button', { name: '用示例文稿试试' });
    const draft = '  设置在哪儿？  ';
    await editor.fill(draft);
    await example.click();
    await page.getByText('未能打开示例文稿。').waitFor();
    assert.equal(await editor.inputValue(), draft);
    await example.click();
    await page.getByText(/已打开「城市手册」/).waitFor();
    assert.equal(await editor.inputValue(), draft);
    assert.doesNotMatch(await page.locator('#status').textContent(), /用语音/);
    assert.deepEqual(calls, ['status', 'example', 'example']);
  });

  await t.test('当前设备不可用时展示原因并禁用输入', async (t) => {
    const message = '言出法随需要 macOS 14 或更高版本。';
    const page = await pageFor(browser, t, () => ({ ...idle, supported: false, message }));
    await page.getByText(message).waitFor();
    assert.ok(await page.locator('#voice').isDisabled());
    assert.ok(await page.locator('textarea').isDisabled());
    assert.ok(await page.locator('#examples').isHidden());
    await layout(page, 'default-dark', 320, 620, 'unsupported');
  });
});
