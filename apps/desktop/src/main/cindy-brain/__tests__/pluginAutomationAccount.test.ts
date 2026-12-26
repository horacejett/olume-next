import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { afterEach, expect, it, vi } from 'vitest';
import type { Schedule, FireContext } from '@cindy/maker-scheduler';
import { pluginAutomationHostKey } from '../../../shared/pluginIdentity.js';
import type { InstalledGhost } from '../../../shared/ghost.js';
import { createPluginAutomationHostAccess } from '../pluginAutomationHostAccessCore.js';
import { createPluginAutomationAccounts } from '../../device-link/pluginAutomationHostCore.js';
import { createOfficialDeviceLinkApiFetch } from '../../device-link/deviceLinkApi.js';
import { serverApiFetch } from '../../serverApiClient.js';
import { withPluginAutomationHost } from '../../scheduler-host/pluginAutomationHostGuard.js';

const session = vi.hoisted(() => ({
  owner: 'test-owner', generation: 1, invalidated: new Set<() => void>(),
  db: undefined as unknown, baseUrl: '',
}));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => String(session.generation),
  getActiveAppSession: () => ({ mode: 'cloud', dataOwnerId: session.owner }),
  isAppSessionBoundaryPending: () => false,
  onAppSessionInvalidated: (cb: () => void) => {
    session.invalidated.add(cb);
    return () => session.invalidated.delete(cb);
  },
}));
vi.mock('../../localDb/client/current.js', () => ({
  getCurrentDbClientUserId: () => 'test-owner',
  getDbClient: () => ({ drizzle: session.db }),
}));
vi.mock('../../clientEndpointsService.js', () => ({ getClientEndpoint: () => session.baseUrl }));
vi.mock('../../device-link/selfHostedRelayRouting.js', () => ({ activeSelfHostedRelay: () => { throw new Error('unexpected relay'); } }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }));
vi.mock('../../authManager.js', () => ({ getAccessToken: () => null }));
vi.mock('../../i18n.js', () => ({ getResolvedMainLocale: () => 'zh-CN' }));
vi.mock('electron', () => ({ net: { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) } }));

afterEach(() => {
  expect(session.invalidated.size).toBe(0);
  session.generation++;
  session.owner = 'test-owner';
});

it('selects one host by revision, reads back only its schedules, then claims and releases an actual HTTP lease', async () => {
  const key = 'public/notes';
  const requests: string[] = [];
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE schedules(id TEXT, name TEXT, status TEXT, primary_host_key TEXT);
    INSERT INTO schedules VALUES ('mine', 'Notes', 'active', 'public/notes'), ('other', 'Other', 'active', 'org.other/notes');`);
  session.db = drizzle(async (sql, params) => {
    const statement = db.prepare(sql);
    const rows = statement.all(...params).map(row => Object.values(row));
    return { rows };
  });
  let revision = 0;
  let lease: string | undefined;
  const endpoint = '/api/device-link/plugin-automation-host';
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    let content = '';
    for await (const data of req) content += data;
    const body = content ? JSON.parse(content) : {};
    requests.push(req.method + ' ' + url.pathname + (body.action ? ' ' + body.action : ''));
    if ((body.key ?? url.searchParams.get('key')) !== key) return res.writeHead(400).end('{}');
    if (url.pathname === endpoint + '/run') {
      if (body.action === 'acquire' && revision && !lease) lease = body.runId;
      const granted = lease === body.runId;
      if (body.action === 'release' && granted) lease = undefined;
      return res.end(JSON.stringify({ granted, validForMs: 30_000 }));
    }
    if (req.method === 'PUT') {
      if (revision !== body.revision || body.useThisDevice !== true) return res.writeHead(409).end('{}');
      revision++;
    }
    res.end(JSON.stringify({ selected: !!revision, isPrimary: !!revision, revision,
      deviceId: revision ? 'device-a' : null, deviceName: revision ? 'Desktop' : null }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (typeof address !== 'object' || !address) throw new Error('No server address');
    session.baseUrl = 'http://127.0.0.1:' + address.port;
    const account = createPluginAutomationAccounts({
      deviceId: () => 'device-a', fetch: createOfficialDeviceLinkApiFetch({ getClientEndpoint: () => session.baseUrl, serverApiFetch }),
    });
    const confirm = vi.fn(async () => false);
    const access = createPluginAutomationHostAccess({ account, confirm, t: s => s });
    const ghost = { manifest: { id: 'notes', name: 'Notes' } } as InstalledGhost;
    const selection = { revision: 0, useThisDevice: true };
    expect(await access(ghost, key, selection, () => true, true)).toMatchObject({ ok: false, errorCode: 'CANCELLED' });
    expect(requests).toEqual(['GET ' + endpoint]);
    const selected = await access(ghost, key, selection, () => true, false);
    expect(selected).toMatchObject({ ok: true, isPrimary: true, deviceId: 'device-a', revision: 1,
      schedules: [{ id: 'mine' }], localSchedule: 'active' });
    expect(await access(ghost, key, selection, () => true, false)).toMatchObject({ ok: false, errorCode: 'HOST_CHOICE_CHANGED' });
    expect(requests.filter(r => r.startsWith('PUT'))).toHaveLength(1);
    const fire = vi.fn(async () => {
      expect(lease).toEqual(expect.any(String));
      return { sessionId: 'local' };
    });
    const runner = withPluginAutomationHost({ fire }, account);
    expect(await runner.fire({ primaryHostKey: key } as Schedule, {
      signal: new AbortController().signal,
    } as FireContext)).toMatchObject({ sessionId: 'local' });
    expect(fire).toHaveBeenCalledOnce();
    expect(requests.slice(-2)).toEqual(['POST ' + endpoint + '/run acquire', 'POST ' + endpoint + '/run release']);
    expect(lease).toBeUndefined();
    const old = account(key);
    session.generation++;
    await expect(old.read()).rejects.toThrow();
    expect(requests.at(-1)).toBe('POST ' + endpoint + '/run release');
  } finally {
    db.close();
    server.close();
    server.closeAllConnections();
  }
});

it('uses separate host selections for public, local and organization plugins', () => {
  expect([null, 'local', 'team'].map(namespace => pluginAutomationHostKey(namespace, 'notes'))).toEqual([
    'public/notes', 'local/notes', 'org.team/notes',
  ]);
});

it('immediately aborts the running lease when the app session changes', async () => {
  const account = createPluginAutomationAccounts({
    deviceId: () => 'device-a',
    fetch: async <T>(_path: string, { beforeDispatch }: { beforeDispatch?: () => void }) => {
      beforeDispatch?.();
      return { granted: true, validForMs: 120_000 } as T;
    },
  });
  const fire = vi.fn(async (_schedule: Schedule, ctx: FireContext) => {
    expect(ctx.canDispatch?.()).toBe(true);
    expect(ctx.signal.aborted).toBe(false);
    session.generation++;
    session.invalidated.forEach(notify => notify());
    expect(ctx.signal.aborted).toBe(true);
    expect(ctx.canDispatch?.()).toBe(false);
    expect(ctx.assertFireContext).toThrow();
    return { sessionId: 'stopped' };
  });
  await withPluginAutomationHost({ fire }, account).fire(
    { primaryHostKey: 'public/notes' } as Schedule,
    { signal: new AbortController().signal } as FireContext,
  );
  expect(fire).toHaveBeenCalledOnce();
});
