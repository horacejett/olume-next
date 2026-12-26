// Integration regression (upstream v0.1.206). Group replies must deliver only the files owned by this turn.
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import * as schema from '../../localDb/schema.js';
import { readTurnDeliveries } from '../turnImages.js';

describe('readTurnDeliveries', () => {
  let orm: ReturnType<typeof drizzle<typeof schema>>;
  let raw: Database.Database | null = null;
  afterEach(() => {
    raw?.close();
    raw = null;
  });

  function setup() {
    raw = new Database(':memory:');
    raw.exec(`CREATE TABLE messages (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, session_id TEXT NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, tool_use_id TEXT, agent_meta TEXT, created_at INTEGER NOT NULL, rewind_at INTEGER);`);
    const db = raw;
    orm = drizzle(db, { schema });
    const insert = db.prepare('INSERT INTO messages (id, client_id, session_id, role, content, agent_meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    return (id: string, role: string, content: string, at: number, meta: unknown = null) =>
      insert.run(id, `c-${id}`, 's1', role, content, meta ? JSON.stringify(meta) : null, at);
  }

  it('accepts only matching delivery results from this turn, including JSON-encoded strings', async () => {
    const add = setup();
    add('user', 'user', JSON.stringify({ text: 'files' }), 100);
    const url = (key: string) => 'xdt-file://local/?path=%2Fwork%2F' + key + '.pdf';
    for (const [index, key] of ['previous', 'plugin', 'private', 'sub', 'claude-sub-call', 'claude-sub-result', 'plain-parent', 'failed', 'orphan', 'ok', 'string'].entries()) {
      const at = 93 + index * 10;
      const name = key === 'plugin' ? 'mcp:other:deliver_files' : 'mcp:cindy:deliver_files';
      const meta = key === 'private' ? { botPrivateReply: true } : key === 'sub' ? { parentToolUseId: 'x' }
        : key === 'claude-sub-call' ? { parentUuid: 'toolu_parent' } : key === 'plain-parent' ? { parentUuid: '8f2d6c1e-0000-4000-8000-000000000000' } : null;
      if (key !== 'orphan') add('use-' + key, 'tool_use', JSON.stringify({ toolName: name }), at, meta);
      const result = JSON.stringify({ ok: key !== 'failed', xdt_delivered_files: [{ url: url(key) }] });
      add('result-' + key, 'tool_result', key === 'string' ? JSON.stringify(result) : result, at + 1,
        key === 'claude-sub-result' ? { parentUuid: 'toolu_parent' } : null);
      raw!.prepare('UPDATE messages SET tool_use_id = ? WHERE id IN (?, ?)').run(key, 'use-' + key, 'result-' + key);
    }
    const turn = await readTurnDeliveries(orm, 's1', 100, 260);
    expect(turn).toEqual([url('plain-parent'), url('ok'), url('string')]);
  });

  it('keeps scanning past the first page of matching receipts', async () => {
    const add = setup();
    add('user', 'user', JSON.stringify({ text: 'files' }), 100);
    for (let i = 0; i < 120; i += 1) {
      const key = 'n' + i;
      add('use-' + key, 'tool_use', JSON.stringify({ toolName: i < 119 ? 'mcp:cindy:ghost_call' : 'mcp:cindy:deliver_files' }), 101 + i * 2);
      add('result-' + key, 'tool_result', JSON.stringify({ ok: true, note: 'xdt_delivered_files', ...(i === 119 ? { xdt_delivered_files: [{ url: 'xdt-file://local/?path=%2Fwork%2Flast.pdf' }] } : {}) }), 102 + i * 2);
      raw!.prepare('UPDATE messages SET tool_use_id = ? WHERE id IN (?, ?)').run(key, 'use-' + key, 'result-' + key);
    }
    const turn = await readTurnDeliveries(orm, 's1', 100, 500);
    expect(turn).toEqual(['xdt-file://local/?path=%2Fwork%2Flast.pdf']);
  });
});
