import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import { projectConnections } from '../connection-state.js';
import * as locale from '../platform-locale.js';
import { wakeConnector } from '../wake.js';
import { isValidGhostKvValue } from '../../../apps/desktop/src/main/cindy-brain/ghostKvStore';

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


// 工作台直接使用上游页面。这里只验收给支持任务选源的客户端保留的兼容投影。
function account(index: number) {
  return { id: 'account-' + index, connectionName: '账号' + index, service: 'github', configured: true };
}

it('超过 100 个账号仍可选用末项，过滤虚拟和未授权连接，不暴露额外字段', async () => {
  const accounts = Array.from({ length: 101 }, (_, i) => account(i));
  const { value: state } = projectConnections({}, [
    ...accounts, { ...account(101), virtual: true }, { ...account(102), configured: false },
    { ...account(103), status: 'reauth_required', privateField: 'synthetic' },
  ]);
  const sources = state.connectorSourcesV1;
  expect(sources).toHaveLength(102);
  expect(sources.at(-2)).toMatchObject({ id: 'account-100', state: 'connected' });
  expect(sources.at(-1)).toMatchObject({ id: 'account-103', state: 'expired' });
  for (const row of sources) {
    expect(Object.keys(row).sort()).toEqual(['id', 'label', 'providerId', 'state']);
  }
});

it('已过期的账号不会占满任务列表挤掉新增的可用账号', async () => {
  const expired = Array.from({ length: 500 }, (_, i) => ({
    ...account(i), status: 'reauth_required', connectionName: '过期'.repeat(55),
  }));
  const { value } = projectConnections(
    { connectorSourcesV1: expired.map(({ id }) => ({ id })) },
    [...expired, { ...account(500), connectionName: '新增账号'.repeat(30) }],
  );
  expect(value).toMatchObject({
    connectorSourcesV1: expect.arrayContaining([expect.objectContaining({ id: 'account-500', state: 'connected' })]),
  });
});

it('中文账号超出 KV 容量时保留原账号、设置和完整平台入口，刷新后能恢复', async () => {
  const accounts = Array.from({ length: 500 }, (_, i) => ({ ...account(i), connectionName: '中文账号'.repeat(25) + i }));
  const connections = { abstract: { generation: crypto.randomUUID(), state: 'ready' } };
  const { value: state, missing } = projectConnections({ connections, connectorSourcesV1: [{ id: 'account-499' }] }, accounts);
  expect(isValidGhostKvValue(state)).toBe(true);
  expect(isValidGhostKvValue({ ...state, connections: {
    abstract: { generation: crypto.randomUUID(), state: 'disconnected' },
  } })).toBe(true);
  expect(state).toMatchObject({ connections });
  expect(state.connectorSourcesV1.some(row => row.id === 'account-499')).toBe(true);
  expect(missing).toBeGreaterThan(0);
  const restored = projectConnections(state, accounts.slice(-1));
  expect(restored.missing).toEqual(0);
  expect(restored.value).toMatchObject({ connectorSourcesV1: [{ id: 'account-499' }] });
});
