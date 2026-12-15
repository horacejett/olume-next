import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDrizzleProxy } from '../../client/drizzleProxy';
import type { DbTransport } from '../../client/DbTransport';
import { currentDbRpcAdmissionClass, runAsBackgroundDbRpc } from '../../client/rpcAdmission';
import {
  DL_HISTORY_QUERY_CHANNEL, REMOTE_RESOURCE_CHANGED_CHANNEL, REMOTE_RESOURCE_GET_CHANNEL,
  REMOTE_RESOURCE_INVOKE_CHANNEL,
} from '@cindy/device-link';
import { companionHomes, companionSnapshot } from '../../../companion-cloud/homes';
import {
  assertRemoteBotInvocationAllowed, projectRemoteBotPush, projectRemoteSessionResult, setRemoteBotSessionLookup,
} from '../../../device-link/remoteBotSessionBoundary';

const state = vi.hoisted(() => ({ db: null as unknown, owner: 1 }));
vi.mock('../../client/current.js', () => ({ getDbClient: () => ({ drizzle: state.db }) }));
vi.mock('../../../device-link/broadcast-tap.js', () => ({
  captureDataOwnerBroadcastScope: () => state.owner,
  isDataOwnerBroadcastScopeCurrent: (owner: number) => owner === state.owner,
}));
import { readRemoteBotSessionAccess, readRemoteBotSessionAccessBatch } from '../botRemoteSessionAccess';

let sqlite: Database.Database;
let calls: Array<{ params: unknown[]; admission: string }>;
let active: number;
let peak: number;
let beforeReply: (() => void) | undefined;

beforeEach(() => {
  companionHomes.reset();
  state.owner = 1;
  active = peak = 0;
  calls = [];
  beforeReply = undefined;
  sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, hidden_at INTEGER, status TEXT DEFAULT 'active');
    CREATE TABLE bot_profiles (id TEXT PRIMARY KEY, hidden_at INTEGER, status TEXT);
    CREATE TABLE bot_session_links (session_id TEXT UNIQUE, bot_id TEXT);
    INSERT INTO bot_profiles VALUES ('visible', NULL, 'active'), ('hidden', 1, 'active'), ('archived', NULL, 'archived');
    INSERT INTO sessions (id, source) VALUES ('ordinary', 'desktop'), ('visible', 'bot'), ('hidden', 'bot'), ('archived', 'bot'), ('orphan', 'bot');
    INSERT INTO sessions (id, source, hidden_at) VALUES ('background', 'plugin', 5);
    INSERT INTO bot_session_links VALUES ('visible', 'visible'), ('hidden', 'hidden'), ('archived', 'archived');
  `);
  const transport: DbTransport = {
    async send<R>(_op: string, args: unknown): Promise<R> {
      const { sql, params } = args as { sql: string; params: unknown[] };
      calls.push({ params, admission: currentDbRpcAdmissionClass() });
      active++;
      peak = Math.max(peak, active);
      try {
        // Real SQL through the production async Drizzle proxy, with a delayed RPC reply.
        const rows = sqlite.prepare(sql).raw().all(...params);
        await new Promise<void>((resolve) => setImmediate(resolve));
        beforeReply?.();
        return rows as R;
      } finally { active--; }
    },
    on() {}, onTerminated() {}, async close() {},
  };
  state.db = createDrizzleProxy(transport);
  setRemoteBotSessionLookup(readRemoteBotSessionAccess, readRemoteBotSessionAccessBatch);
});
afterEach(() => { setRemoteBotSessionLookup(null); companionHomes.reset(); sqlite.close(); });

describe('remote visibility batch SQL', () => {
  it('withdraws migrated source mirrors without hiding precise history or ordinary tasks, and restores on return', async () => {
    const rows = [{ id: 'visible', source: 'bot', status: 'active' }, { id: 'ordinary', source: 'desktop' }];
    const updateHome = (homeDeviceId: string) => companionHomes.update(companionSnapshot({
      enabled: true, selfDeviceId: 'source', humanActorId: 'fixture-human',
      actors: [{ id: 'actor', kind: 'bot', externalId: 'visible', name: 'Fixture', homeDeviceId }],
    }));
    updateHome('source');
    expect(await projectRemoteSessionResult('local-db:sessions:list', rows)).toEqual(rows);
    updateHome('target');
    expect(await projectRemoteSessionResult('local-db:sessions:list', rows)).toEqual([rows[1]]);
    expect(await projectRemoteSessionResult('maker:list-active', rows.map(row => ({ sessionId: row.id }))))
      .toEqual([{ sessionId: 'ordinary' }]);
    expect(await projectRemoteBotPush({ session: rows[0] }, 'local-db:sessions:created')).toBeNull();
    expect(await projectRemoteBotPush({ sessionId: 'visible', patch: { status: 'active' } }, 'local-db:sessions:patched')).toBeNull();
    expect(await projectRemoteBotPush({
      collectionId: 'plugin-results', sessionId: 'visible',
      resourceRefs: [{ collectionId: 'plugin-results', kind: 'card', id: JSON.stringify(['visible', 'call']) }],
    }, REMOTE_RESOURCE_CHANGED_CHANNEL)).toBeNull();
    expect(await Promise.all([
      projectRemoteBotPush({ sessionId: 'visible' }, 'local-db:sessions:activity'),
      projectRemoteBotPush({ sessionId: 'visible' }, 'local-db:messages:created'),
    ])).toEqual([null, { sessionId: 'visible' }]);
    expect(await projectRemoteBotPush({ sessionId: 'ordinary' }, 'local-db:sessions:created')).toEqual({ sessionId: 'ordinary' });
    expect(await projectRemoteBotPush({ sessionId: 'background' }, 'local-db:sessions:patched')).toEqual({ sessionId: 'background' });
    expect(await projectRemoteSessionResult('local-db:sessions:get', rows[0])).toEqual(rows[0]);
    expect(await projectRemoteSessionResult(DL_HISTORY_QUERY_CHANNEL, { ok: true, sessions: rows })).toMatchObject({ sessions: rows });
    expect(sqlite.prepare("SELECT status FROM sessions WHERE id='visible'").get()).toEqual({ status: 'active' });
    updateHome('source');
    expect(await projectRemoteSessionResult('local-db:sessions:list', rows)).toEqual(rows);
    expect(await projectRemoteBotPush({ session: rows[0] }, 'local-db:sessions:created')).toEqual({ session: rows[0] });
  });

  it('suppresses persisted demotions on a cold disabled home registry', async () => {
    companionHomes.setPersistedShadows(['visible']);
    expect(await projectRemoteSessionResult('local-db:sessions:list', [{ id: 'visible' }, { id: 'ordinary' }]))
      .toEqual([{ id: 'ordinary' }]);
    expect(await projectRemoteSessionResult('local-db:sessions:get', { id: 'visible' })).toEqual({ id: 'visible' });
  });

  it('keeps linked topic history readable while blocking writes, plugin mirrors and list previews until return', async () => {
    sqlite.exec(`
      INSERT INTO sessions (id, source) VALUES ('thread', 'bot');
      INSERT INTO bot_session_links VALUES ('thread', 'visible');
    `);
    companionHomes.setPersistedShadows(['visible']);
    const topic = { botId: 'visible', rootSessionId: 'visible', rootClientId: 'root' };
    await assertRemoteBotInvocationAllowed([topic], 'local-db:bots:dm-thread:list');
    await assertRemoteBotInvocationAllowed(['thread'], 'local-db:messages:view');
    await assertRemoteBotInvocationAllowed(['ordinary'], 'maker:send');
    const ref = { collectionId: 'plugin-results', kind: 'card', id: JSON.stringify(['thread', 'call']) };
    const botRef = { collectionId: 'teammates', kind: 'bot', id: 'visible' };
    const blocked: [string, unknown[]][] = [
      ['maker:send', ['thread']], ['maker:input:enqueue', [{ sessionId: 'thread' }]],
      ['local-db:sessions:patch-meta', ['thread', { title: 'renamed' }]],
      ['local-db:bots:dm-thread:ensure', [topic]],
      ['local-db:task-tags:execute', [{ action: 'attach', sessionIds: ['thread'] }]],
      [REMOTE_RESOURCE_GET_CHANNEL, [{ ref }]],
      [REMOTE_RESOURCE_GET_CHANNEL, [{ ref: { collectionId: 'plugin-identities', kind: 'plugin', id: ref.id } }]],
      [REMOTE_RESOURCE_GET_CHANNEL, [{ ref: { collectionId: 'mail-messages', kind: 'message', id: JSON.stringify(['thread', 'mail', true]) } }]],
      [REMOTE_RESOURCE_INVOKE_CHANNEL, [{ ref: { ...botRef, id: 'other' }, resourceRef: ref }]],
      [REMOTE_RESOURCE_INVOKE_CHANNEL, [{ resourceRef: { ...botRef, id: 'settings:visible/skills' } }]],
      ['', ['thread']],
    ];
    for (const [channel, args] of blocked) {
      await expect(assertRemoteBotInvocationAllowed(args, channel), channel).rejects.toThrow('[NOT_FOUND]');
    }
    expect(await projectRemoteBotPush({ resourceRefs: [botRef] }, REMOTE_RESOURCE_CHANGED_CHANNEL)).toBeNull();
    expect(await projectRemoteBotPush({ resourceRefs: [ref] }, REMOTE_RESOURCE_CHANGED_CHANNEL)).toBeNull();
    expect(await projectRemoteBotPush({ sessionId: 'thread', listMessage: true }, 'local-db:messages:created')).toBeNull();
    expect(await projectRemoteSessionResult('local-db:sessions:interrupted-pending', ['thread', 'ordinary'])).toEqual(['ordinary']);
    expect(await projectRemoteSessionResult('local-db:bots:list', [{ id: 'visible' }])).toEqual([]);
    companionHomes.setPersistedShadows([]);
    for (const [channel, args] of blocked) await assertRemoteBotInvocationAllowed(args, channel);
    expect(await projectRemoteBotPush({ resourceRefs: [ref] }, REMOTE_RESOURCE_CHANGED_CHANNEL)).toEqual({ resourceRefs: [ref] });
  });

  it('rechecks the first chunk if ownership changes while a later chunk is loading', async () => {
    const ids = ['visible', 'ordinary', ...Array.from({ length: 199 }, (_, i) => `missing-${i}`)];
    beforeReply = () => { if (calls.length === 2) companionHomes.setPersistedShadows(['visible']); };
    const access = await readRemoteBotSessionAccessBatch(ids, 'active-session');
    expect(access.get('visible')).toBe('hidden');
    expect(access.get('ordinary')).toBe('ordinary');
    expect(calls).toHaveLength(2);
  });

  it('preserves ordinary, visible, hidden, archived, orphan and missing access semantics', async () => {
    const ids = ['ordinary', 'visible', 'hidden', 'archived', 'orphan', 'missing'];
    expect(Object.fromEntries(await readRemoteBotSessionAccessBatch(ids))).toEqual({
      ordinary: 'ordinary', visible: 'visible', hidden: 'hidden', archived: 'hidden', orphan: 'hidden', missing: 'missing',
    });
    expect(Object.fromEntries(await readRemoteBotSessionAccessBatch(ids, 'bot'))).toEqual({
      ordinary: 'missing', visible: 'visible', hidden: 'hidden', archived: 'hidden', orphan: 'missing', missing: 'missing',
    });
    expect(await readRemoteBotSessionAccess('hidden')).toBe('hidden');
  });

  it('returns 1,000 authorized tasks in order without a per-row RPC burst or interactive admission', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ id: `task-${i}` }));
    const insert = sqlite.prepare("INSERT INTO sessions (id, source) VALUES (?, 'desktop')");
    sqlite.transaction(() => { for (const row of rows) insert.run(row.id); })();
    const input = [...rows, { id: 'hidden' }, rows[0]];
    expect(await runAsBackgroundDbRpc(() => projectRemoteSessionResult('local-db:sessions:list', input)))
      .toEqual([...rows, rows[0]]);
    expect(calls).toHaveLength(6);
    expect(peak).toBe(1);
    expect(calls.every((call) => call.params.length <= 200 && call.admission === 'background')).toBe(true);
  });

  it('omits plugin background tasks from list channels while single reads still resolve them', async () => {
    const rows = [{ id: 'ordinary' }, { id: 'background' }];
    expect(await projectRemoteSessionResult('local-db:sessions:list', rows)).toEqual([{ id: 'ordinary' }]);
    expect(await projectRemoteSessionResult('maker:list-active', [{ sessionId: 'ordinary' }, { sessionId: 'background' }]))
      .toEqual([{ sessionId: 'ordinary' }]);
    expect(await projectRemoteSessionResult('maker:list-active', { format: 'active-sessions-v2', sessions: [{ sessionId: 'background' }] }))
      .toEqual({ format: 'active-sessions-v2', sessions: [] });
    expect(await projectRemoteSessionResult('local-db:sessions:get', { id: 'background' })).toEqual({ id: 'background' });
    expect(await projectRemoteSessionResult('local-db:sessions:get-many', rows)).toEqual(rows);
  });

  it('discards already read chunks and stops issuing SQL if the data owner changes', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `task-${i}`);
    beforeReply = () => { if (calls.length === 2) state.owner++; };
    const result = await readRemoteBotSessionAccessBatch(ids);
    expect(result.size).toBe(450);
    expect([...result.values()].every((access) => access === 'hidden')).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('does not cache visibility across separate deliveries and propagates DB failures', async () => {
    expect(await projectRemoteSessionResult('local-db:bots:list', [{ id: 'visible' }])).toEqual([{ id: 'visible' }]);
    sqlite.exec("UPDATE bot_profiles SET hidden_at=10 WHERE id='visible'");
    expect(await projectRemoteSessionResult('local-db:bots:list', [{ id: 'visible' }])).toEqual([]);
    sqlite.exec('DROP TABLE sessions');
    await expect(projectRemoteSessionResult('local-db:sessions:list', [{ id: 'ordinary' }])).rejects.toThrow();
  });
});
