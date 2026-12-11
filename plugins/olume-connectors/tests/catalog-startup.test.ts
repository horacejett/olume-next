import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import * as locale from '../platform-locale.js';
import { wakeConnector } from '../wake.js';

const html = readFileSync(new URL('../quick-view.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../view.js', import.meta.url), 'utf8')
  .replace("import { actionDisplay } from './platform-locale.js';", 'const { actionDisplay } = locale;')
  .replace("import { wakeConnector } from './wake.js';", '');

it('休眠或仍在启动的连接器先唤醒再查询，首次失败可刷新重试', async () => {
  const dom = new JSDOM(html);
  const states = ['off', 'starting', 'running'];
  const events: string[] = [];
  const channel = {
    onmessage: (_event: { data: object }) => {},
    postMessage({ type, id }: { type: string; id: string }) {
      events.push(type);
      this.onmessage({ data: {
        type: 'catalog-result', id, ok: true,
        result: [{ name: 'Hacker News', authentication: 'none', actions: [] }],
      } });
    },
  };
  const fetcher: typeof fetch = async (input, options) => {
    expect(input).toBe('/wake');
    expect(options?.method).toBe('POST');
    const state = states.shift();
    events.push(String(state));
    return Response.json({ state });
  };
  try {
    runInNewContext(script, {
      BroadcastChannel: class { constructor() { return channel; } },
      document: dom.window.document, crypto, locale, clearTimeout, setTimeout,
      wakeConnector: () => wakeConnector(fetcher),
    });
    const status = dom.window.document.getElementById('status');
    const refresh = dom.window.document.getElementById('refresh') as HTMLButtonElement;
    await expect.poll(() => status?.textContent).toBe('暂时无法加载平台，请重试。');
    expect(events).toEqual(['off']);
    expect(refresh.disabled).toBe(false);
    refresh.click();
    await expect.poll(() => dom.window.document.querySelector('#providers h2')?.textContent).toBe('Hacker News');
    expect(events).toEqual(['off', 'starting', 'running', 'catalog']);
    expect(refresh.disabled).toBe(false);
  } finally {
    dom.window.close();
  }
});
