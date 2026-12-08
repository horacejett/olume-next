import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createConsoleLogger, normalizeInitializeResult } from '@cindy/maker-core';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GhostNodeRuntimeBroker } from '../../cindy-brain/nodeRuntimeBroker.js';
import { openLocalPluginEngineSession } from '../../maker-host/localPluginEngineSession.js';
import { DesktopSessionStorage } from '../../maker-host/session-storage.js';
import type { DbClient } from '../client/DbClient.js';
import { clearCurrentDbClient, setCurrentDbClient } from '../client/current.js';
import { runMigrationReplay } from '../migrationRunner.js';
import { openStoredPluginEngineTaskSession } from '../pluginEngineTaskSession.js';
import * as schema from '../schema.js';

const owner = 'owner-a';
const providerId = 'acp-plugin:_root__english:agy';
const approvalKey = 'a'.repeat(64);
const paths: string[] = [];
const connections: Database.Database[] = [];

afterEach(() => {
  clearCurrentDbClient();
  for (const db of connections.splice(0)) if (db.open) db.close();
  for (const dir of paths.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function dbAt(filename: string) {
  const db = new Database(filename);
  connections.push(db);
  const client: DbClient = {
    query: async <T>(sql: string, params: unknown[] = []) => db.prepare(sql).all(...params) as T[],
    queryOne: async <T>(sql: string, params: unknown[] = []) => db.prepare(sql).get(...params) as T | undefined,
    exec: async (sql, params = []) => db.prepare(sql).run(...params),
    tx: async () => { throw new Error('Unsupported operation in SQLite fixture'); },
    drizzle: drizzle(db, { schema }),
    vecAvailable: false,
    dispose: async () => undefined,
  };
  setCurrentDbClient(client, owner);
  return db;
}

function seed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-acp-native-db-'));
  paths.push(dir);
  const cwd = fs.realpathSync(dir);
  const dbFile = path.join(cwd, 'tasks.sqlite');
  const db = dbAt(dbFile);
  const suffix = process.platform === 'win32' ? 'dll' : 'dylib';
  db.loadExtension(path.resolve('native/sqlite-vec', `${process.platform}-${process.arch}`, `vec0.${suffix}`));
  runMigrationReplay(db, {
    drizzleDir: path.resolve('drizzle'),
    onMigrationStart(migration) {
      if (migration.seq === 130) {
        db.prepare(`INSERT INTO sessions (id, agent_kind, sdk_session_id, source, created_at, updated_at)
          VALUES ('existing', 'codex', 'existing-codex', 'desktop', 1, 1)`).run();
      }
    },
  });
  db.prepare(`INSERT INTO sessions (id, agent_kind, provider_id, working_dir, source, hidden_at, created_at, updated_at)
    VALUES ('acp-task', 'acp', ?, ?, 'plugin', 1, 1, 1)`).run(providerId, cwd);
  return { cwd, db, dbFile };
}

function wire() {
  const createSession = vi.fn(async (method: string) => method === 'session/new' ? { sessionId: 'native-session' } : {});
  const close = vi.fn(async () => {});
  const transport = {
    approvedPackage: approvalKey,
    assertAuthorized: vi.fn(),
    connection: { request: createSession, close },
    initialize: normalizeInitializeResult({
      protocolVersion: 1, agentCapabilities: { loadSession: true },
    }),
    whenStopped: Promise.resolve(),
  };
  const openHarness = vi.fn(async () => transport) as unknown as GhostNodeRuntimeBroker['openHarness'];
  const currentOwner = vi.fn(() => owner);
  const open = vi.fn((selection: Parameters<typeof openLocalPluginEngineSession>[0]) =>
    openLocalPluginEngineSession(selection, {
      broker: { openHarness },
      logger: createConsoleLogger('test'),
      currentOwner,
    }));
  return { openHarness, createSession, close, open, currentOwner };
}

describe.runIf(process.platform === 'darwin' || process.platform === 'win32')('ACP task storage over native SQLite', () => {
  it('upgrades an existing task DB, stores and reopens the exact SDK identity in the same task row', async () => {
    const { db, dbFile, cwd } = seed();
    const first = wire();
    const created = await openStoredPluginEngineTaskSession('acp-task', first);
    expect(created.outcome).toBe('new');
    expect(first.createSession).toHaveBeenCalledExactlyOnceWith('session/new', { cwd, mcpServers: [] }, expect.anything());
    await created.close();
    expect(db.prepare('SELECT sdk_session_id, plugin_engine_approval_key FROM sessions WHERE id = ?').get('acp-task'))
      .toEqual({ sdk_session_id: 'native-session', plugin_engine_approval_key: approvalKey });

    clearCurrentDbClient();
    db.close();
    const reopened = dbAt(dbFile);
    const next = wire();
    const resumed = await openStoredPluginEngineTaskSession('acp-task', next);
    expect(resumed.outcome).toBe('loaded');
    expect(next.createSession).toHaveBeenCalledExactlyOnceWith('session/load', {
      cwd, mcpServers: [], sessionId: 'native-session',
    }, expect.anything());
    expect(resumed.binding).toEqual(created.binding);
    await resumed.close();
    expect(reopened.prepare('SELECT sdk_session_id, plugin_engine_approval_key FROM sessions WHERE id = ?').get('existing'))
      .toEqual({ sdk_session_id: 'existing-codex', plugin_engine_approval_key: null });
    const oldPath = new DesktopSessionStorage();
    expect(await oldPath.get('acp-task')).toBeNull();
    expect((await oldPath.list()).map(task => task.id)).toEqual(['existing']);
    expect(await oldPath.compareAndClearSdkSessionId('acp-task', 'native-session')).toBe(false);
    expect((await oldPath.get('existing'))?.sdkSessionId).toBe('existing-codex');
  });

  it('refuses another owner, regular task rows and incomplete legacy ACP identity before opening', async () => {
    const { db } = seed();
    const deps = wire();
    await expect(openStoredPluginEngineTaskSession('acp-task', { ...deps, currentOwner: () => 'owner-b' }))
      .rejects.toThrow('owner database unavailable');
    await expect(openStoredPluginEngineTaskSession('existing', deps)).rejects.toThrow('task unavailable');
    db.prepare('UPDATE sessions SET sdk_session_id = ? WHERE id = ?').run('old-unverified', 'acp-task');
    await expect(openStoredPluginEngineTaskSession('acp-task', deps)).rejects.toThrow('approval is incomplete');
    expect(deps.openHarness).not.toHaveBeenCalled();
  });

  it('closes a session whose SQL task row has moved while the plugin was starting', async () => {
    const { db } = seed();
    const deps = wire();
    deps.createSession.mockImplementationOnce(async () => {
      db.prepare('UPDATE sessions SET status = ? WHERE id = ?').run('deleted', 'acp-task');
      return { sessionId: 'raced-session' };
    });
    await expect(openStoredPluginEngineTaskSession('acp-task', deps)).rejects.toThrow('task changed while opening');
    expect(deps.close).toHaveBeenCalledOnce();
    expect(db.prepare('SELECT sdk_session_id, plugin_engine_approval_key FROM sessions WHERE id = ?').get('acp-task'))
      .toEqual({ sdk_session_id: null, plugin_engine_approval_key: null });
  });
});
