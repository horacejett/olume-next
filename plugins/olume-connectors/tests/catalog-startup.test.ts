import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { afterEach, expect, it } from 'vitest';
import { CONNECTION_LOCK, readConnectionState } from '../connection-state.js';
import * as locale from '../platform-locale.js';
import { wakeConnector } from '../wake.js';
import { isValidGhostKvValue } from '../../../apps/desktop/src/main/cindy-brain/ghostKvStore';
import { readConnectorSourceProjection } from '../../../apps/desktop/src/shared/connectorTaskSources';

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
  saved = true, state = {}, accounts = [], failure, failedMethod = 'connections',
}: {
  saved?: boolean;
  accounts?: Record<string, unknown>[];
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
        : { ok: true, result: method === 'connections' ? accounts : { total: 0, entries: [] } };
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
    BroadcastChannel: StartupChannel, document, crypto, TextEncoder, ...locale, clearTimeout, setTimeout,
    CONNECTION_LOCK, readConnectionState, fetch: fetcher, wakeConnector: () => wakeConnector(fetcher),
    navigator: { locks: { request: async (_name: string, _options: object, callback: () => Promise<unknown>) => callback() } },
  });
  return { document, status, refresh, fallback, historyToggle, actions, writes, recover: () => { failure = undefined; } };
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

// 目录启动原来只测空列表。以下单测从实际页面写入的 KV 检查第 101 个账号，以及超出宿主容量后的恢复。
function account(index: number) {
  return { id: 'account-' + index, connectionName: '账号' + index, service: 'github', configured: true };
}

it('超过 100 个账号仍可选用末项，过滤虚拟和未授权连接，不暴露额外字段', async () => {
  const accounts = Array.from({ length: 101 }, (_, i) => account(i));
  const ui = startWorkbench({ accounts: [
    ...accounts, { ...account(101), virtual: true }, { ...account(102), configured: false },
    { ...account(103), status: 'reauth_required', privateField: 'synthetic' },
  ] });
  await expect.poll(() => ui.refresh.disabled).toBe(false);
  const state = ui.writes[0].body as { connectorSourcesV1: unknown[] };
  const sources = readConnectorSourceProjection(state.connectorSourcesV1);
  expect(sources).toHaveLength(102);
  expect(sources.at(-2)).toMatchObject({ id: 'account-100', state: 'connected' });
  expect(sources.at(-1)).toMatchObject({ id: 'account-103', state: 'expired' });
  expect(state.connectorSourcesV1).toEqual(sources);
});

it('已过期的账号不会占满任务列表挤掉新增的可用账号', async () => {
  const expired = Array.from({ length: 500 }, (_, i) => ({
    ...account(i), status: 'reauth_required', connectionName: '过期'.repeat(55),
  }));
  const ui = startWorkbench({
    accounts: [...expired, { ...account(500), connectionName: '新增账号'.repeat(30) }],
    state: { connectorSourcesV1: expired.map(({ id }) => ({ id })) },
  });
  await expect.poll(() => ui.refresh.disabled).toBe(false);
  expect(ui.writes[0].body).toMatchObject({
    connectorSourcesV1: expect.arrayContaining([expect.objectContaining({ id: 'account-500', state: 'connected' })]),
  });
});

it('中文账号超出 KV 容量时保留原账号、设置和完整平台入口，刷新后能恢复', async () => {
  const accounts = Array.from({ length: 500 }, (_, i) => ({ ...account(i), connectionName: '中文账号'.repeat(25) + i }));
  const connections = { abstract: { generation: crypto.randomUUID(), state: 'ready' } };
  const ui = startWorkbench({ accounts, state: { connections, connectorSourcesV1: [{ id: 'account-499' }] } });
  await expect.poll(() => ui.refresh.disabled).toBe(false);
  const state = ui.writes[0].body as { connectorSourcesV1: { id: string }[] };
  expect(isValidGhostKvValue(state)).toBe(true);
  expect(isValidGhostKvValue({ ...state, connections: {
    abstract: { generation: crypto.randomUUID(), state: 'disconnected' },
  } })).toBe(true);
  expect(state).toMatchObject({ connections });
  expect(state.connectorSourcesV1.some(row => row.id === 'account-499')).toBe(true);
  expect(ui.fallback.hidden).toBe(true);
  const notice = ui.document.getElementById('source-notice')!;
  expect(notice.textContent).toContain('未同步');
  expect(notice.hidden).toBe(false);
  accounts.splice(0, accounts.length - 1);
  ui.refresh.click();
  await expect.poll(() => ui.refresh.disabled).toBe(false);
  expect(notice.hidden).toBe(true);
  expect(ui.writes[1].body).toMatchObject({ connectorSourcesV1: [{ id: 'account-499' }] });
});
