import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Maker, createConsoleLogger, normalizeInitializeResult, type AcpLineTransport } from '@cindy/maker-core';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GhostNodeRuntimeBroker } from '../../cindy-brain/nodeRuntimeBroker.js';
import { buildLocalPluginEngineRuntime, openLocalDesktopPluginEngineTask } from '../../maker-host/localPluginEngineRuntime.js';
import { registerMakerSessionCreateHandler } from '../../maker-ipc/sessionCreateHandler.js';
import { MAKER_INVOKE } from '../../maker-ipc/channels.js';
import { IpcHarness } from '../../maker-ipc/__tests__/helpers/ipcHarness.js';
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

describe.runIf(process.platform === 'darwin' || process.platform === 'win32')('ordinary desktop task ACP runtime', () => {
  it('creates through IPC, dispatches a prompt and loads the same native identity after SQLite reopens', async () => {
    const { cwd, db, dbFile } = seed();
    const logger = createConsoleLogger('desktop-acp-test');
    const configChanges: unknown[] = [];
    const methods: string[] = [];
    const spawn = vi.fn(async () => ({}) as Awaited<ReturnType<GhostNodeRuntimeBroker['spawnHarness']>>);
    const connectHarnessEndpoint = vi.fn<GhostNodeRuntimeBroker['connectHarnessEndpoint']>(async (_ghost, _id, _log, _proof, start) => {
      await start?.();
      let receive: ((line: string) => void) | undefined;
      const transport: AcpLineTransport = {
        write(line) {
          const { id, method, params } = JSON.parse(line);
          if (method === 'session/set_config_option') configChanges.push(params);
          methods.push(method);
          queueMicrotask(() => {
            const send = (value: unknown) => receive?.(JSON.stringify({ jsonrpc: '2.0', ...value as object }));
            if (method === 'session/prompt') send({
              method: 'session/update', params: {
                sessionId: params.sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '验证回复' } },
              },
            });
            const model = { id: 'model', name: 'Model', category: 'model', type: 'select',
              currentValue: 'test-model', options: [{ value: 'test-model', name: 'Test Model' }] };
            const reasoning = { id: 'reasoning_effort', name: 'Reasoning', category: 'thought_level', type: 'select',
              currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] };
            const result = method === 'initialize'
              ? { protocolVersion: 1, agentCapabilities: { loadSession: true } }
              : method === 'session/new' || method === 'session/load'
                ? { sessionId: 'native-task', configOptions: [model, reasoning] }
                : method === 'session/prompt' ? { stopReason: 'end_turn' } : {};
            if (id !== undefined) send({ id, result });
          });
        },
        onLine(listener) {
          receive = listener;
          return () => { receive = undefined; };
        },
        onClose: () => () => {},
        close: async () => {},
      };
      return { transport, approvedPackage: approvalKey, whenStopped: Promise.resolve(), assertAuthorized: vi.fn() };
    });
    const broker = { connectHarnessEndpoint, readHarnessApprovalKey: vi.fn(() => approvalKey), isApprovedOfficialAntigravity: () => false };
    let prefs: import('../../maker-host/plugin-engine-prefs-store.js').PluginEnginePrefs = {};
    const build = (sqlite: Database.Database) => {
      const maker = new Maker({
        agents: { acp: buildLocalPluginEngineRuntime({
          broker: () => broker, registry: () => ({ spawn }), preparePiExtraSpawnConfig: async () => null, logger, version: '0.0.63',
        }) },
        storage: new DesktopSessionStorage(true), logger,
      });
      const ipc = new IpcHarness();
      const created = vi.fn();
      const legacyBootstrap = vi.fn();
      registerMakerSessionCreateHandler(ipc, {
        creationOwner: () => sqlite,
        authorizePluginEngineTask: vi.fn(),
        openPluginEngineTask: request => openLocalDesktopPluginEngineTask(request, {
          maker: () => maker,
          broker: () => broker,
          readPrefs: () => prefs,
          offeredEfforts: () => ['low', 'high'],
          readTaskRow: async id => sqlite.prepare(`SELECT status, source, agent_kind AS agentKind,
            hidden_at AS hiddenAt, agent_device_id AS agentDeviceId, remote_host_id AS remoteHostId
            FROM sessions WHERE id = ?`).get(id) as Awaited<ReturnType<
              Parameters<typeof openLocalDesktopPluginEngineTask>[1]['readTaskRow']>>,
          assertCurrent: () => { if (!sqlite.open) throw new Error('owner changed'); },
        }),
        bootstrapSession: legacyBootstrap,
        markOrcaRoleIfNeeded: vi.fn(),
        markKnownNonOrcaIfApplicable: vi.fn(),
        sendWorkerReadyMessage: vi.fn(),
        broadcastSessionCreated: created,
        logCreateSession: vi.fn(),
        warnStderr: vi.fn(),
      });
      return { maker, ipc, created, legacyBootstrap };
    };
    const input = { id: 'real-acp', agentKind: 'acp', providerId, model: 'test-model', workingDir: cwd };
    const first = build(db);
    await expect(first.ipc.invoke(MAKER_INVOKE.CREATE_SESSION, { ...input, id: 'acp-task' }))
      .rejects.toThrow('该任务只能从其原有入口打开');
    expect(connectHarnessEndpoint).not.toHaveBeenCalled();
    prefs = { suspended: true };
    await expect(first.ipc.invoke(MAKER_INVOKE.CREATE_SESSION, input)).rejects.toThrow('插件引擎已停用');
    prefs = { disabledModels: [input.model] };
    await expect(first.ipc.invoke(MAKER_INVOKE.CREATE_SESSION, input)).rejects.toThrow('模型已停用');
    await expect(first.ipc.invoke(MAKER_INVOKE.CREATE_SESSION, { ...input, model: 'default' })).rejects.toThrow('模型已停用');
    expect(connectHarnessEndpoint).not.toHaveBeenCalled();
    prefs = { hidden: true, modelEfforts: { [input.model]: 'high' } };
    await expect(first.ipc.invoke(MAKER_INVOKE.CREATE_SESSION, input))
      .resolves.toMatchObject({ sessionId: input.id, agentKind: 'acp' });
    expect(first.created).toHaveBeenCalledWith(input.id);
    expect(first.legacyBootstrap).not.toHaveBeenCalled();
    const session = first.maker.getEngineSession(input.id)!;
    expect(first.maker.getSession(input.id)).toBeUndefined();
    const events: unknown[] = [];
    session.onEvent(event => { events.push(event); });
    await expect(session.send('测试问题')).resolves.toMatchObject({ accepted: true });
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      type: 'text', data: expect.objectContaining({ text: '验证回复' }),
    })));
    expect(methods).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/prompt']);
    expect(configChanges).toEqual([{ sessionId: 'native-task', configId: 'reasoning_effort', value: 'high' }]);
    expect(spawn).toHaveBeenCalledExactlyOnceWith('_root__english:agy');
    await first.maker.closeSession(input.id);
    expect(db.prepare(`SELECT agent_kind, source, sdk_session_id, plugin_engine_approval_key
      FROM sessions WHERE id = ?`).get(input.id)).toEqual({
      agent_kind: 'acp', source: 'desktop', sdk_session_id: 'native-task', plugin_engine_approval_key: approvalKey,
    });

    methods.length = 0;
    clearCurrentDbClient();
    db.close();
    const reopened = dbAt(dbFile);
    const second = build(reopened);
    prefs = { disabledModels: [input.model] };
    await expect(second.ipc.invoke(MAKER_INVOKE.CREATE_SESSION, { ...input, model: 'other' })).rejects.toThrow('模型已停用');
    expect(methods).toEqual([]);
    prefs = { modelEfforts: { [input.model]: 'max' } };
    await expect(second.ipc.invoke(MAKER_INVOKE.CREATE_SESSION, input))
      .resolves.toMatchObject({ sessionId: input.id, agentKind: 'acp' });
    // A stored, still-supported effort takes priority over a later incompatible default.
    expect(methods).toEqual(['initialize', 'session/load', 'session/set_config_option']);
    expect(configChanges).toHaveLength(2);
    expect(configChanges[1]).toEqual({ sessionId: 'native-task', configId: 'reasoning_effort', value: 'high' });
    await second.maker.closeSession(input.id);
    broker.readHarnessApprovalKey.mockReturnValue('b'.repeat(64));
    await expect(second.ipc.invoke(MAKER_INVOKE.CREATE_SESSION, input))
      .rejects.toThrow('该任务的插件引擎、授权或工作目录已变化');
    expect(connectHarnessEndpoint).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});
