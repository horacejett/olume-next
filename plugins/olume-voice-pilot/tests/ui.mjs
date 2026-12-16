// 在仓库根运行 node --test plugins/olume-voice-pilot/tests/ui.mjs。
// 用内存中的助手响应测试真实页面，不访问网络、麦克风或用户应用。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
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
  message: '请查看 Mac 助手中的提示。',
};
const cancelled = { ...waiting, phase: 'cancelled', message: '已停止本次操作。' };

async function pageFor(browser, t, reply, onTask = undefined) {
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
  await main.exposeFunction(
    'mockTask',
    onTask ??
      (() => {
        throw Error('没有预期任务');
      }),
  );
  await main.exposeFunction('reply', (method, params) => {
    assert.match(method, /^pilot\/(status|start|stop|example|demo|modelResult)$/);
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
          body: `<meta charset="utf-8"><script>
            window.cindy = {
              onHostMessage(listener){window.emitModel=listener;},
              async send({type,kind,...input}) {
                if(type!=='tasks-request') throw new Error('未预期的任务协议');
                const data=await window.mockTask(kind,input);
                return data?.failure ? {ok:false,error:{message:'仅测试的内部路径',code:data.failure}} : {ok:true,data};
              },
              node: {
              async request({ method, params }) {
                return { ok: true, result: await window.reply(method, params) };
              }
            }};
          </script><script src="/main.js"></script>`,
        });
      }
      if (
        [
          '/main.js',
          '/model.js',
          '/client.js',
          '/main-view.html',
          '/view.css',
          '/view.js',
        ].includes(url.pathname)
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
    await layout(page, 'default-light', 1016, 800, 'live');
    assert.ok(await assist.isChecked());
    await assist.focus();
    await page.keyboard.press('ArrowRight');
    assert.ok(await guide.isChecked());
    await layout(page, 'default-light', 1016, 800, 'guide');
    await page.keyboard.press('ArrowLeft');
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
      params: { engine: 'vision', mode: 'assist', text: '向下滚动', source: 'text' },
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
      for (const button of ['#voice', '#demo', '#send', '#example']) {
        await page.locator(button).evaluate((element) => element.click());
      }
      await page.locator('textarea').dispatchEvent('keydown', { key: 'Enter' });
      await page.evaluate(() => {
        for (const name of ['olume-voice-pilot-v1', 'olume-voice-pilot-v2']) {
          const relay = new BroadcastChannel(name);
          relay.postMessage({
            type: 'request',
            method: 'start',
            id: 'remote',
            params: { mode: 'assist', source: 'voice', text: '' },
          });
          relay.close();
        }
      });
      await page.waitForTimeout(100);
      assert.deepEqual(starts, []);
      await page.getByRole('button', { name: '开始实时语音' }).press('Enter');
      await page.locator('#stop').waitFor();
      assert.deepEqual(starts, [{ engine: 'vision', mode: 'assist', source: 'voice', text: '' }]);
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
      {
        ...waiting,
        mode: 'assist',
        source: 'voice',
        phase: 'listening',
        message: '正在听取指令。',
      },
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
    await page.getByText('正在听取指令。').waitFor();
    assert.ok(await page.getByRole('radio', { name: '帮我操作' }).isChecked());
    await page.getByText('正在处理…').waitFor();
    await page.getByText('已完成。').waitFor();
    assert.ok(await page.locator('#voice').isEnabled());
  });

  await t.test(
    '旧客户端只提供设备信息时也能发起语音代操作，查看隐私说明不会启动语音',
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
      assert.match(privacy, /只有你主动开始语音后.*才会使用麦克风/);
      assert.match(privacy, /低风险操作会直接执行.*高风险操作会暂停.*确认执行.*取消操作/);
      assert.match(privacy, /默认在本机识别/);
      assert.match(privacy, /Gemini Live.*API Key.*同意.*语音.*指定窗口.*Google.*费用/);
      assert.match(privacy, /请勿同时用其他工具操控/);
      assert.match(privacy, /替换选中的文字/);
      assert.match(privacy, /点击「安装普通话模型」后.*系统下载/);
      assert.deepEqual(requests, []);
      await layout(page, 'default-light', 1016, 800, 'privacy');
      await page.locator('#voice').click();
      await page.locator('#stop').waitFor();
      assert.deepEqual(requests, [{ engine: 'vision', mode: 'assist', source: 'voice', text: '' }]);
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
      assert.doesNotMatch(await page.locator('#description').innerText(), /说出/);
      assert.match(await page.locator('#voice-limit').textContent(), /macOS 26.*本机普通话模型/);
      await page.locator('input[value=' + mode + ']').check();
      assert.ok(await page.locator('#demo').isDisabled());
      const text = isAssist ? '向下滚动' : '指出搜索按钮';
      await page.getByRole('button', { name: text, exact: true }).click();
      await layout(page, 'default-dark', 360, 740, 'text-' + mode);
      await page.locator('#send').click();
      await page.locator('#stop').waitFor();
      assert.deepEqual(requests, [{ engine: 'vision', mode, source: 'text', text }]);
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
        const example = page.getByRole('button', { name: '打开示例文稿' });
        await page.waitForSelector('#example:enabled');
        await page.locator('input[value=' + mode + ']').check();
        await example.click();
        assert.ok(await example.isDisabled());
        assert.ok(await page.locator('#send').isDisabled());
        launched.resolve({
          ...idle,
          message: '已打开「城市手册」。发送指令后，助手会自动选中它。',
        });
        await page.waitForSelector('#send:enabled');
        assert.deepEqual(calls, [
          { method: 'status', params: {} },
          { method: 'example', params: {} },
        ]);
        assert.equal(await page.locator('textarea').inputValue(), text);
        const refreshed = await page.evaluate(async () => {
          const { held } = await navigator.locks.query();
          const local = held.find(({ name }) => name.startsWith('olume-voice-pilot-v3:'));
          return new Promise((resolve) => {
            const bus = new BroadcastChannel(local.name);
            bus.onmessage = ({ data }) => {
              if (data.type !== 'reply') return;
              bus.close();
              resolve(data.result.phase);
            };
            document.dispatchEvent(new Event('visibilitychange'));
          });
        });
        assert.equal(refreshed, previous.phase);
        assert.ok(await page.locator('#feedback.error').isHidden());
        await layout(page, 'default-light', mode === 'assist' ? 1016 : 360, 800, 'example-' + mode);
        assert.match(await page.locator('#status').textContent(), /城市手册.*发送指令.*自动选中/);
        assert.equal(calls.filter((call) => call.method === 'start').length, 0);
        await page.locator('#send').click();
        await page.locator('#stop').waitFor();
        assert.ok(await page.locator('#example').isDisabled());
        assert.deepEqual(calls.at(-1), {
          method: 'start',
          params: { engine: 'vision', mode, source: 'text', text },
        });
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
    const example = page.getByRole('button', { name: '打开示例文稿' });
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

  await t.test('示例一次启动，等待前台、操作、高风险确认、暂停后仍可继续或停止', async (t) => {
    const actions = [];
    const states = [
      ['ready', '等待目标。'],
      ['listening', '正在听。'],
      ['working', '正在操作。'],
      ['confirming', '高风险请确认。'],
      ['paused', '已暂停。'],
      ['listening', '正在继续听。'],
    ];
    let index = 0;
    const page = await pageFor(browser, t, (method, params) => {
      if (method === 'status' && actions.length === 0) return idle;
      if (method !== 'status') actions.push({ method, params });
      if (method === 'stop') return cancelled;
      const [phase, message] = states[index];
      return { ...waiting, mode: 'guide', source: 'voice', phase, message };
    });
    await page.locator('input[value=guide]').check();
    await page.locator('textarea').fill('请勿发送');
    await page.getByRole('button', { name: '用示例开始语音' }).click();
    for (const [i, [, message]] of states.entries()) {
      index = i;
      if (i > 0) await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.getByText(message).waitFor();
      assert.ok(await page.locator('#stop').isEnabled());
      assert.ok(await page.locator('#voice').isHidden());
      assert.ok(await page.locator('#demo').isHidden());
      assert.equal(
        await page.locator('#voice-tip').isVisible(),
        !['ready', 'paused'].includes(states[i][0]),
      );
      if (i === 3) await layout(page, 'default-dark', 320, 600, 'confirming');
    }
    await page.locator('#stop').click();
    await page.getByText(cancelled.message).waitFor();
    assert.deepEqual(actions, [
      { method: 'demo', params: { engine: 'vision', mode: 'guide' } },
      { method: 'stop', params: { id: waiting.id } },
    ]);
    assert.equal(await page.locator('textarea').inputValue(), '请勿发送');
  });

  await t.test('主视图刷新沿用逻辑页，逻辑页重载换频道，旧页未释放前不开麦', async (t) => {
    const calls = [];
    const page = await pageFor(browser, t, (method) => {
      calls.push(method);
      return method === 'start' ? waiting : idle;
    });
    const main = page.context().pages()[0];
    const channels = () =>
      page.evaluate(async () =>
        (await navigator.locks.query()).held
          .map(({ name }) => name)
          .filter((name) => name.startsWith('olume-voice-pilot-v3:')),
      );
    await page.waitForSelector('#voice:enabled');
    const first = await channels();
    assert.equal(first.length, 1);
    await page.reload();
    await page.waitForSelector('#voice:enabled');
    assert.deepEqual(await channels(), first);
    await main.reload();
    await page.waitForFunction(async (name) => {
      const { held } = await navigator.locks.query();
      return held.length === 1 && held[0].name !== name;
    }, first[0]);
    const current = await channels();
    assert.equal(current.length, 1);
    assert.notDeepEqual(current, first);
    const stale = await page.context().newPage();
    await stale.goto('https://pilot.invalid/background');
    await stale.waitForFunction(async () => (await navigator.locks.query()).held.length === 2);
    await page.locator('#voice').click();
    await page.waitForTimeout(220);
    assert.deepEqual(calls, ['status', 'status']);
    await stale.close();
    await page.locator('#stop').waitFor();
    assert.deepEqual(calls, ['status', 'status', 'start']);
    await page.locator('#stop').click();
    await page.waitForSelector('#voice:enabled');
    await main.close();
    await page.waitForFunction(async () => (await navigator.locks.query()).held.length === 0);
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

// 只保留逻辑页，让虚拟时钟跨过宿主的 180 秒空闲回收时间，避免真实收音或等待。
test('主视图卸载后活动会话持续发状态心跳，瞬时故障可恢复，终止后不复活', async () => {
  const calls = [];
  const timers = new Map();
  const late = Promise.withResolvers();
  let channel;
  let now = 0;
  const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  runInNewContext(main, {
    crypto,
    navigator: { locks: { request: (name) => assert.equal(channel.name, name) } },
    BroadcastChannel: class {
      constructor(name) {
        assert.match(name, /^olume-voice-pilot-v3:[a-f0-9-]{36}$/);
        this.name = name;
        channel = this;
      }
      postMessage() {}
    },
    cindy: {
      node: {
        async request({ method }) {
          calls.push(method);
          if (calls.length === 1) return late.promise;
          if (method === 'pilot/start') return { ok: true, result: waiting };
          assert.equal(method, 'pilot/status');
          if (calls.length === 4) throw Error('暂时无法连接');
          if (now >= 300_000) return { ok: true, result: cancelled };
          return {
            ok: true,
            result: { ...waiting, phase: now >= 150_000 ? 'confirming' : 'listening' },
          };
        },
      },
    },
    setTimeout(fn, delay) {
      assert.equal(delay, 30_000);
      const key = {};
      timers.set(key, fn);
      return key;
    },
    clearTimeout(key) {
      timers.delete(key);
    },
  });
  const request = (method) =>
    channel.onmessage({ data: { type: 'request', method, id: method, params: {} } });
  const old = request('status');
  await request('start');
  late.resolve({ ok: true, result: idle });
  await old;
  while (now < 300_000) {
    assert.equal(timers.size, 1);
    const [[key, run]] = timers;
    timers.delete(key);
    now += 30_000;
    await run();
  }
  assert.equal(timers.size, 0);
  assert.deepEqual(calls, ['pilot/status', 'pilot/start', ...Array(10).fill('pilot/status')]);
});

const route = {
  agentKind: 'codex',
  providerId: 'my-provider',
  model: 'vision-pro',
  effort: 'medium',
  fastMode: false,
};
const testCaps = {
  hiddenTasks: true,
  operations: ['create', 'get', 'send', 'getRun', 'readMessages', 'cancel'],
  messageAttachments: { kinds: ['image'] },
};
const testTask = {
  taskId: 'mock-task',
  status: 'active',
  permissionMode: 'ask',
  revision: 7,
  hidden: true,
  resolvedConfig: route,
};
const testRun = {
  taskId: testTask.taskId,
  status: 'completed',
  acceptedConfig: route,
  runId: 'run-1',
  inputMessageId: 'input',
  outputMessageId: 'output',
};

async function plannerPage(browser, t, scenario = 'ok') {
  const calls = [];
  const tasks = [];
  const answers = [];
  const sent = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  let nonce;
  let body = 'click 1';
  const page = await pageFor(
    browser,
    t,
    (method, params) => {
      calls.push({ method, params });
      if (method === 'modelResult') answers.push(params);
      if (method === 'stop') return cancelled;
      return calls.some((call) => call.method === 'start')
        ? { ...waiting, source: 'voice', mode: 'assist' }
        : idle;
    },
    (kind, input) => {
      tasks.push({ kind, input });
      if (kind === 'models') return { models: [{ route }] };
      if (kind === 'capabilities')
        return scenario === 'denied' ? { failure: 'PERMISSION_DENIED' } : testCaps;
      if (kind === 'create')
        return scenario === 'auto' ? { ...testTask, permissionMode: 'auto' } : testTask;
      if (kind === 'get')
        return scenario === 'changed'
          ? { ...testTask, resolvedConfig: { ...route, providerId: 'other' } }
          : testTask;
      if (kind === 'send') {
        nonce = /BEGIN_OLUME_([a-f0-9]{32})/.exec(input.text)?.[1];
        sent.resolve();
        if (scenario === 'network') return { failure: 'HOST_NOT_READY' };
        if (scenario === 'pending') return receipt.promise;
        if (scenario === 'cold') return { ...testRun, status: 'queued' };
        return ['abort', 'toolPending'].includes(scenario) ? { ...testRun, status: 'running' } : testRun;
      }
      if (kind === 'getRun') {
        if (scenario === 'cold') {
          const polls = tasks.filter((task) => task.kind === 'getRun').length;
          return { ...testRun, status: ['reconciling', 'running', 'completed'][polls - 1] };
        }
        return { ...testRun, status: 'running' };
      }
      if (kind === 'cancel') return { ...testRun, status: 'cancelled' };
      if (kind === 'readMessages') {
        if (!input.after)
          return {
            items: [{ id: 'input', role: 'user', content: '本次输入' }],
            nextCursor: 'page-2',
          };
        return {
          items: [
            {
              id: 'another',
              role: ['tool', 'toolPending'].includes(scenario) ? 'tool_use' : 'assistant',
              content: '不要取这里',
            },
            {
              id: 'output',
              role: 'assistant',
              content: [
                {
                  type: 'text',
                  text:
                    'BEGIN_OLUME_' +
                    nonce +
                    '\n' +
                    body +
                    '\nEND_OLUME_' +
                    (scenario === 'tampered' ? 'mismatch' : nonce),
                },
              ],
            },
          ],
        };
      }
      throw Error('未预期的模型方法');
    },
  );
  const main = page.context().pages()[0];
  const event = (id, kind = 'plan', method = 'pilot/model') =>
    main.evaluate((envelope) => globalThis.emitModel(envelope), {
      name: 'node-notification',
      type: 'event',
      method,
      params: { id, sessionId: waiting.id, kind, prompt: '仅处理本次指令', jpeg: '/9j/AP/Z' },
    });
  const start = async () => {
    await page.locator('#voice').click();
    await page.locator('#stop').waitFor();
  };
  await page.waitForSelector('#voice:enabled');
  return {
    page,
    event,
    start,
    tasks,
    calls,
    answers,
    sent,
    receipt,
    setBody: (text) => {
      body = text;
    },
  };
}

test('视觉规划使用隔离的 OLUME 任务', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  await t.test(
    '默认前台操作，选路后保持来源、独立目录及权限，规划和检查仅接收各自答案',
    async (t) => {
      const f = await plannerPage(browser, t);
      const { page } = f;
      assert.equal(await page.locator('#engine').inputValue(), 'vision');
      assert.match(
        await page.locator('#disclosure').innerText(),
        /屏幕录制.*窗口.*截图.*指令.*回复.*后台任务.*费用/,
      );
      assert.deepEqual(f.tasks, []);
      await page.locator('#choose-model').click();
      await page.waitForSelector('#model:enabled');
      await page.locator('#model').selectOption({ index: 1 });
      assert.match(await page.locator('#model-hint').innerText(), /Codex.*my-provider.*vision-pro/);
      await page.locator('#engine').selectOption('background');
      assert.match(await page.locator('#description').innerText(), /切到其他应用/);
      await layout(page, 'default-dark', 360, 800, 'vision-model');
      await f.start();
      assert.deepEqual(f.calls[1].params, {
        mode: 'assist',
        engine: 'background',
        source: 'voice',
        text: '',
      });
      assert.match(
        await page.locator('#active-model').innerText(),
        /Codex.*my-provider.*vision-pro/,
      );
      await f.event('plan');
      assert.deepEqual(
        f.tasks.map((t) => t.kind),
        ['models', 'capabilities', 'create', 'get', 'send', 'readMessages', 'readMessages'],
      );
      const created = f.tasks[2].input;
      assert.ok(created.hidden && created.isolatedWorkspace);
      assert.equal('permissionMode' in created, false);
      assert.deepEqual(created.route, route);
      const sent = f.tasks[4].input;
      assert.deepEqual(sent.attachments, [{ name: 'window.jpg', base64: '/9j/AP/Z' }]);
      assert.equal(sent.expectedRevision, testTask.revision);
      assert.match(sent.text, /最新指令.*窗口截图/);
      assert.match(sent.text, /不调用任何工具/);
      assert.deepEqual(f.answers, [{ id: 'plan', sessionId: waiting.id, text: 'click 1' }]);
      f.setBody('{"ok":true}');
      await f.event('check', 'check');
      assert.deepEqual(f.answers[1], { id: 'check', sessionId: waiting.id, text: '{"ok":true}' });
      assert.equal(f.tasks.filter((task) => task.kind === 'create').length, 1);
      assert.doesNotMatch(
        await page.locator('body').innerText(),
        /仅处理本次指令|click 1|BEGIN_OLUME/,
      );
    },
  );

  await t.test('仅预演跟随插件任务模型，切换到本机快捷指令后不走模型', async (t) => {
    const f = await plannerPage(browser, t);
    await f.page.locator('#engine').selectOption('preview');
    assert.match(await f.page.locator('#description').innerText(), /仅预演不会点击或输入/);
    await f.start();
    await f.event('plan');
    assert.equal('route' in f.tasks.find((task) => task.kind === 'create').input, false);
    assert.equal(f.calls[1].params.engine, 'preview');
    await f.page.waitForSelector('#active-model:visible');
    assert.match(
      await f.page.locator('#active-model').innerText(),
      /Codex.*my-provider.*vision-pro/,
    );
    await f.page.locator('#stop').click();
    await f.page.waitForSelector('#voice:enabled');
    await f.page.locator('#engine').selectOption('local');
    assert.ok(await f.page.locator('#selection').isHidden());
    assert.ok(await f.page.locator('#active-model').isHidden());
    assert.ok(await f.page.locator('#disclosure').isHidden());
    const count = f.tasks.length;
    await f.start();
    await f.event('invalid');
    assert.equal(f.tasks.length, count);
    assert.match(f.answers.at(-1).error, /视觉会话/);
  });

  for (const [scenario, message] of /** @type {[string,RegExp][]} */ ([
    ['network', /网络/],
    ['denied', /授权/],
    ['auto', /询问/],
    ['changed', /模型或来源/],
    ['tampered', /本次结果/],
    ['tool', /额外工具/],
    ['toolPending', /额外工具/],
  ])) {
    await t.test('错误处理不重发也不泄露内部错误 ' + scenario, async (t) => {
      const f = await plannerPage(browser, t, scenario);
      await f.start();
      await f.event('plan');
      assert.match(f.answers[0].error, message);
      if (scenario === 'toolPending') {
        assert.deepEqual(f.tasks.filter((task) => task.kind === 'cancel').map((task) => task.input.runId), [testRun.runId]);
      }
      assert.doesNotMatch(f.answers[0].error, /内部路径/);
      assert.equal(
        f.tasks.filter((task) => task.kind === 'send').length,
        ['network', 'tampered', 'tool', 'toolPending'].includes(scenario) ? 1 : 0,
      );
    });
  }

  await t.test('模型启动时暂未登记执行，沿用原请求等待，不取消或重发', async (t) => {
    const f = await plannerPage(browser, t, 'cold');
    await f.start();
    await f.event('plan');
    assert.equal(f.tasks.filter(({ kind }) => kind === 'send').length, 1);
    assert.deepEqual(
      f.tasks.filter(({ kind }) => kind === 'getRun').map(({ input }) => input.runId),
      Array(3).fill(testRun.runId),
    );
    assert.ok(!f.tasks.some(({ kind }) => kind === 'cancel'));
    assert.equal(f.answers[0].text, 'click 1');
  });

  for (const scenario of ['abort', 'pending']) {
    await t.test(
      '处理中或未收单时取消，只停止关联任务且不再转发迟到回复 ' + scenario,
      async (t) => {
        const f = await plannerPage(browser, t, scenario);
        await f.start();
        const delivering = f.event('plan');
        await f.sent.promise;
        if (scenario === 'abort') await f.event('plan', 'plan', 'pilot/cancelModel');
        else {
          await f.page.locator('#stop').click();
          await f.page.waitForSelector('#voice:enabled');
          f.receipt.resolve({ ...testRun, status: 'running' });
        }
        await delivering;
        assert.deepEqual(
          f.tasks.filter((task) => task.kind === 'cancel').map((task) => task.input.runId),
          [testRun.runId],
        );
        assert.deepEqual(f.answers, []);
      },
    );
  }
});
