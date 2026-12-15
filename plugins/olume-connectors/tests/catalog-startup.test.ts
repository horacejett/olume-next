import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { afterEach, expect, it } from 'vitest';
import { CONNECTION_LOCK, readConnectionState } from '../connection-state.js';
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


const workbenchHtml = readFileSync(new URL('../main-view.html', import.meta.url), 'utf8');
const workbenchScript = ['platform-operations.js', 'platform-ui.js']
  .map((file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace('export function createOperationsView', 'function createOperationsView'))
  .join('\n');
let workbenchDom: JSDOM | undefined;
afterEach(() => workbenchDom?.window.close());

interface StartupFailure {
  errorCode: string;
  message: string;
}

function startWorkbench({
  saved = true, state = {}, failure, failedMethod = 'connections',
}: {
  saved?: boolean;
  state?: Record<string, unknown>;
  failure?: StartupFailure;
  failedMethod?: 'connections' | 'providers';
} = {}) {
  const dom = new JSDOM(workbenchHtml);
  workbenchDom = dom;
  const document = dom.window.document;
  const status = document.getElementById('status')!;
  const refresh = document.getElementById('refresh') as HTMLButtonElement;
  const fallback = document.getElementById('fallback')!;
  const historyToggle = document.getElementById('history-toggle') as HTMLButtonElement;
  const actions = document.getElementById('mode-actions') as HTMLButtonElement;
  const writes: { path: string; body: unknown }[] = [];
  let listener: ((event: { data: object }) => void) | undefined;
  class StartupChannel {
    addEventListener(_type: string, receive: typeof listener) { listener = receive; }
    removeEventListener() { listener = undefined; }
    postMessage({ id, method }: { id: string; method: string }) {
      const response = failure && method === failedMethod ? { ok: false, ...failure }
        : { ok: true, result: method === 'connections' ? [] : { total: 0, entries: [] } };
      listener?.({ data: { id, type: 'platform-result', ...response } });
    }
  }
  const fetcher: typeof fetch = async (input, options) => {
    const path = String(input);
    if (options?.method === 'PUT') {
      writes.push({ path, body: JSON.parse(String(options.body)) });
      return new Response(null, { status: 204 });
    }
    if (path === '/wake') return Response.json({ state: 'running' });
    if (path === '/secrets') return Response.json([{ key: 'connector_runtime_key', saved }]);
    if (path === '/kv') return Response.json(state);
    throw new Error('未预期的请求 ' + path);
  };
  runInNewContext(workbenchScript, {
    BroadcastChannel: StartupChannel, document, crypto, ...locale, clearTimeout, setTimeout,
    CONNECTION_LOCK, readConnectionState, fetch: fetcher, wakeConnector: () => wakeConnector(fetcher),
    navigator: { locks: { request: async (_name: string, _options: object, callback: () => Promise<unknown>) => callback() } },
  });
  return { status, refresh, fallback, historyToggle, actions, writes, recover: () => { failure = undefined; } };
}

it.each([
  ['PROTOCOL_ERROR', '请更新 OLUME'],
  ['PERMISSION_DENIED', '权限'],
  ['TIMEOUT', '请重试'],
])('工作台启动按 %s 展示恢复路径，保留现有凭据和连接配置', async (errorCode, notice) => {
  const ui = startWorkbench({ failure: { errorCode, message: 'RUNTIME_UPDATE_REQUIRED' } });
  await expect.poll(() => ui.status.textContent).toContain(notice);
  expect(ui.status.textContent?.includes('请更新 OLUME')).toBe(errorCode === 'PROTOCOL_ERROR');
  expect(ui.fallback.hidden).toBe(false);
  expect(ui.fallback.querySelector('a')?.getAttribute('href')).toBe('./quick-view.html');
  expect(ui.actions.disabled).toBe(true);
  expect(ui.refresh.disabled).toBe(false);
  expect(ui.writes).toEqual([]);
});

it('目录请求失败时仍能打开简版，刷新成功后恢复目录和执行记录', async () => {
  const ui = startWorkbench({ failedMethod: 'providers', failure: { errorCode: 'TIMEOUT', message: 'synthetic' } });
  await expect.poll(() => ui.refresh.disabled).toBe(false);
  expect(ui.fallback.hidden).toBe(false);
  expect(ui.historyToggle.disabled).toBe(true);
  ui.recover();
  ui.refresh.click();
  await expect.poll(() => ui.status.textContent).toBe('没有匹配的平台');
  expect(ui.fallback.hidden).toBe(true);
  expect(ui.actions.disabled).toBe(false);
  expect(ui.historyToggle.disabled).toBe(false);
});

it('已启用的工作台暂时读不到密钥时不生成替换密钥', async () => {
  const ui = startWorkbench({ saved: false, state: { connectorPlatformEnabled: true } });
  await expect.poll(() => ui.status.textContent).toContain('本机存储保护');
  expect(ui.fallback.hidden).toBe(false);
  expect(ui.writes).toEqual([]);
});

it('首次打开完整工作台自动生成独立密钥，并保留已有简版授权', async () => {
  const connections = { abstract: { state: 'ready', generation: 'synthetic' } };
  const ui = startWorkbench({ saved: false, state: { connections } });
  await expect.poll(() => ui.status.textContent).toBe('没有匹配的平台');
  expect(ui.fallback.hidden).toBe(true);
  expect(ui.writes).toEqual([
    { path: '/secrets/connector_runtime_key', body: { value: expect.stringMatching(/^[a-f0-9]{64}$/) } },
    { path: '/kv', body: { connections, connectorPlatformEnabled: true, connectorSourcesV1: [] } },
  ]);
});
