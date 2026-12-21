import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messages, sessions } from '../schema';
import { tx } from '../worker/opHandlers/tx';
import { UI_ACTION_TRIGGER_PREFIX } from '../../../shared/interruptedTurn.js';

const h = vi.hoisted(() => ({
  client: null as { drizzle: unknown; tx: (name: string, args: unknown) => unknown } | null,
}));

vi.mock('electron', () => ({ ipcMain: {}, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../client/current', () => ({ getDbClient: () => h.client }));

import {
  commitContextRebuild,
  findLatestContextRebuildMeta,
  findLatestUserMessageForRebuild,
  listMessagesForAgentHandoff,
} from '../ipc/messages';

let sqlite: Database.Database;

beforeEach(() => {
  sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, cleared_at INTEGER, source TEXT, created_at INTEGER,
      sdk_session_id TEXT, status TEXT DEFAULT 'active', context_tokens INTEGER,
      updated_at INTEGER, list_message_count INTEGER
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, client_id TEXT NOT NULL, session_id TEXT NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, tool_use_id TEXT, agent_meta TEXT, created_at INTEGER NOT NULL, rewind_at INTEGER
    );
  `);
  sqlite.prepare("INSERT INTO sessions (id, cleared_at) VALUES ('s1', NULL), ('s2', NULL)").run();
  h.client = {
    drizzle: drizzle(sqlite, { schema: { messages, sessions } }),
    tx: (name, args) => tx(sqlite, { name, args }),
  };
});
afterEach(() => sqlite.close());

let nextId = 0;
function row(r: { session?: string; role: string; content: string; createdAt: number; clientId?: string; agentMeta?: string; toolUseId?: string; rewindAt?: number }): void {
  nextId += 1;
  sqlite.prepare(`INSERT INTO messages (id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(`m${nextId}`, r.clientId ?? `c${nextId}`, r.session ?? 's1', r.role, r.content,
    r.toolUseId ?? null, r.agentMeta ?? null, r.createdAt, r.rewindAt ?? null);
}
const marker = (fields: Record<string, unknown>) => JSON.stringify({ handoff: 'h', consumed: false, ...fields });

describe('findLatestContextRebuildMeta', () => {
  it('reads the latest marker of the task, later inserts winning a tie', async () => {
    expect(await findLatestContextRebuildMeta('s1')).toBeNull();
    row({ role: 'context_rebuild', content: marker({ reason: 'old' }), createdAt: 1 });
    row({ role: 'context_rebuild', content: marker({ reason: 'tie-first' }), createdAt: 5 });
    row({ role: 'context_rebuild', content: marker({ reason: 'tie-second' }), createdAt: 5, rewindAt: 5 });
    row({ role: 'context_rebuild', content: marker({ reason: 'other task' }), createdAt: 9, session: 's2' });
    row({ role: 'user', content: marker({ reason: 'not a marker' }), createdAt: 9 });
    expect(await findLatestContextRebuildMeta('s1')).toEqual({ reason: 'tie-second', sourceUserClientId: null, createdAt: 5, rowid: 3 });
  });

  it('keeps only fields of the expected types', async () => {
    row({ role: 'context_rebuild', content: marker({
      reason: 'context-overflow', sourceUserClientId: 'u1', sourceAgentKind: 'codex', sourceModel: 'gpt', sourceProviderId: 'p',
    }), createdAt: 1 });
    expect(await findLatestContextRebuildMeta('s1')).toEqual({
      reason: 'context-overflow', sourceUserClientId: 'u1', sourceAgentKind: 'codex', sourceModel: 'gpt', sourceProviderId: 'p',
      createdAt: 1, rowid: 1,
    });
    row({ role: 'context_rebuild', content: marker({
      reason: 3, sourceUserClientId: 7, sourceAgentKind: 'gemini', sourceModel: null, sourceProviderId: null,
    }), createdAt: 2 });
    expect(await findLatestContextRebuildMeta('s1')).toEqual({ reason: undefined, sourceUserClientId: null, createdAt: 2, rowid: 2 });
  });

  it('reads nothing from a marker that is not JSON', async () => {
    row({ role: 'context_rebuild', content: marker({ reason: 'earlier' }), createdAt: 1 });
    row({ role: 'context_rebuild', content: 'not json', createdAt: 2 });
    expect(await findLatestContextRebuildMeta('s1')).toBeNull();
  });
});

describe('findLatestUserMessageForRebuild', () => {
  it('picks the latest user message that is not rewound, not before the clear and not a synthetic trigger', async () => {
    row({ role: 'user', content: JSON.stringify({ text: 'before clear' }), createdAt: 10 });
    row({ role: 'user', content: JSON.stringify({ text: 'wanted' }), createdAt: 20, clientId: 'want',
      agentMeta: JSON.stringify({ source: 'x' }), toolUseId: 't1' });
    row({ role: 'user', content: JSON.stringify({ text: 'earlier' }), createdAt: 19 });
    row({ role: 'assistant', content: JSON.stringify({ text: 'reply' }), createdAt: 30 });
    row({ role: 'user', content: JSON.stringify({ text: 'rewound' }), createdAt: 40, rewindAt: 41 });
    row({ role: 'user', content: JSON.stringify({ text: `${UI_ACTION_TRIGGER_PREFIX} continue` }), createdAt: 50 });
    row({ role: 'user', content: `${UI_ACTION_TRIGGER_PREFIX} raw`, createdAt: 60 });
    row({ role: 'user', content: JSON.stringify({ text: 'other task' }), createdAt: 70, session: 's2' });
    sqlite.prepare("UPDATE sessions SET cleared_at = 10 WHERE id = 's1'").run();
    expect(await findLatestUserMessageForRebuild('s1')).toEqual({
      rowid: expect.any(Number),
      clientId: 'want', role: 'user', content: { text: 'wanted' }, createdAt: 20, agentMeta: { source: 'x' }, toolUseId: 't1',
    });
  });

  it('breaks a time tie by the later insert', async () => {
    row({ role: 'user', content: JSON.stringify({ text: 'first' }), createdAt: 5, clientId: 'first' });
    row({ role: 'user', content: JSON.stringify({ text: 'second' }), createdAt: 5, clientId: 'second' });
    expect(await findLatestUserMessageForRebuild('s1')).toMatchObject({ clientId: 'second' });
  });

  it('keeps content that is not JSON as text and drops metadata that is not an object', async () => {
    row({ role: 'user', content: 'plain words', createdAt: 1, agentMeta: '[1]' });
    expect(await findLatestUserMessageForRebuild('s1')).toEqual({
      rowid: expect.any(Number),
      clientId: expect.any(String), role: 'user', content: 'plain words', createdAt: 1, agentMeta: null, toolUseId: null,
    });
    row({ role: 'user', content: JSON.stringify(['array']), createdAt: 2, agentMeta: 'not json' });
    expect(await findLatestUserMessageForRebuild('s1')).toMatchObject({ content: ['array'], agentMeta: null });
  });

  it('looks only at the latest 30 user messages', async () => {
    row({ role: 'user', content: JSON.stringify({ text: 'too old' }), createdAt: 1 });
    for (let i = 0; i < 30; i += 1) row({ role: 'user', content: `${UI_ACTION_TRIGGER_PREFIX} ${i}`, createdAt: 10 + i });
    expect(await findLatestUserMessageForRebuild('s1')).toBeNull();
  });
});

it('keeps a deterministic boundary for messages written in the same millisecond', async () => {
  row({ role: 'user', clientId: 'early', content: 'one', createdAt: 5 });
  row({ role: 'context_rebuild', content: marker({ reason: 'native-session-recovery' }), createdAt: 5, rewindAt: 5 });
  row({ role: 'user', clientId: 'late', content: 'two', createdAt: 5 });
  const boundary = await findLatestContextRebuildMeta('s1');
  expect(boundary).toMatchObject({ createdAt: 5, rowid: 2 });
  expect(await listMessagesForAgentHandoff('s1')).toMatchObject([
    { rowid: 1, clientId: 'early' }, { rowid: 3, clientId: 'late' },
  ]);
  expect(await listMessagesForAgentHandoff('s1', 400, boundary!)).toMatchObject([{ rowid: 3, clientId: 'late' }]);
});

it('saves the rejected SDK id in the marker and guards the same transaction', async () => {
  sqlite.prepare("UPDATE sessions SET sdk_session_id = 'new-native', cleared_at = 15 WHERE id = 's1'").run();
  const rebuild = (expectedSdkSessionId: string) => commitContextRebuild('s1', 'history', {
    reason: 'native-session-recovery', sourceUserClientId: 'u1',
    expectedSdkSessionId, expectedClearedAt: 15,
  });
  await expect(rebuild('old-native')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  expect(await findLatestContextRebuildMeta('s1')).toBeNull();

  const { updatedAt } = await rebuild('new-native');
  const record = sqlite.prepare("SELECT content, rewind_at FROM messages WHERE session_id = 's1'").get() as {
    content: string; rewind_at: number;
  };
  expect(record.rewind_at).toBe(updatedAt);
  expect(JSON.parse(record.content)).toMatchObject({
    sourceSdkSessionId: 'new-native', sourceUserClientId: 'u1', handoff: 'history', consumed: false,
  });
  expect(await findLatestContextRebuildMeta('s1')).toMatchObject({ createdAt: updatedAt, rowid: 1 });
  await expect(rebuild('new-native')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
});
