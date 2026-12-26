import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ owner: null as object | null }));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: () => h.owner }));

import { awaitBotPermissionDispatch, prepareBotPermissionDispatch, withBotPermissionChange, withBotPermissionChangeForBot } from '../botPermissionDispatch.js';
import { withSendToSessionLock } from '../sendToSessionLock.js';
import { createDingTalkTurnPermissionPolicy } from '../../im/dingtalk/permissionPolicy.js';
import { beginTemporaryImPermission, withImPermissionAttempt } from '../../im/shared/temporaryTurnPermission.js';
import { Session, type AgentSessionHandle } from '@cindy/maker-core';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function welcomeRuntime(id = 'chat', agentKind: 'claude-code' | 'codex' = 'claude-code') {
  const closed = deferred();
  const send = vi.fn(async () => {});
  const logger = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return logger; } };
  const session = new Session({
    id, agentKind, workDir: process.cwd(), permissionMode: 'ask',
    capabilities: { permissionModes: [{ id: 'ask' }, { id: 'auto' }, { id: 'bypassPermissions' }], setPermissionModeMidSession: { supported: true }, ...(agentKind === 'codex' ? { turnPermissionPolicy: { supported: { supported: true }, unsupportedPermissionModes: ['bypassPermissions'] } } : {}) } as never,
    logger, turnStallMs: 0,
    handle: {
      id: 'welcome', agentKind, send,
      async *events() { await closed.promise; yield* []; },
      async abort() {}, async close() { closed.resolve(); },
      async setPermissionMode() {}, isTurnRunning: () => false,
      setInteractionResolver() {},
      getUsageSnapshot: () => ({ tokenUsage: 0, contextTokens: 0, contextWindow: 0, costUsd: 0 }),
    } as unknown as AgentSessionHandle,
  });
  return { session, send };
}

function createDatabase(): Database.Database {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      permission_mode TEXT NOT NULL,
      updated_at INTEGER NOT NULL, source TEXT DEFAULT 'bot', status TEXT DEFAULT 'active'
    );
    CREATE TABLE bot_profiles (
      id TEXT PRIMARY KEY,
      current_version INTEGER NOT NULL, status TEXT DEFAULT 'active'
    );
    CREATE TABLE bot_session_links (
      bot_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      route_key TEXT,
      archived_at INTEGER
    );
    CREATE TABLE bot_profile_versions (
      bot_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      capabilities_json TEXT NOT NULL
    );
    INSERT INTO sessions (id, permission_mode, updated_at) VALUES ('chat', 'ask', 1);
    INSERT INTO bot_profiles (id, current_version) VALUES ('bot-1', 2);
    INSERT INTO bot_session_links (bot_id, session_id, role, archived_at) VALUES ('bot-1', 'chat', 'canonical', NULL);
    INSERT INTO bot_profile_versions VALUES ('bot-1', 2, '{"permissions":"ask","memory":true}');
  `);
  return sqlite;
}

describe('IM permission dispatch against the active account', () => {
  let sqlite: Database.Database;

  beforeEach(() => {
    sqlite = createDatabase();
    h.owner = { client: {
      query: async (sql: string, params: unknown[]) => sqlite.prepare(sql).all(...params),
    } };

  });

  afterEach(() => { sqlite.close(); h.owner = null; });

  it.each(['current', 'wrong-bot', 'wrong-chat', 'archived', 'missing', 'sign-out', 'switch', 'edit'] as const)(
    'requires the same active personal BOT channel throughout dispatch (%s)', async boundary => {
      const key = 'im:feishu:connection:g:oc_test';
      sqlite.exec(`INSERT INTO sessions (id,permission_mode,updated_at) VALUES ('lane','ask',1);
        INSERT INTO bot_session_links (bot_id,session_id,role,route_key) VALUES ('bot-1','lane','channel','${key}');`);
      if (boundary === 'archived') sqlite.exec("UPDATE bot_session_links SET archived_at = 1 WHERE session_id = 'lane'");
      if (boundary === 'missing') sqlite.exec("DELETE FROM bot_session_links WHERE session_id = 'lane'");
      if (boundary === 'sign-out') h.owner = null;
      const { session } = welcomeRuntime('lane', 'codex');
      try {
        const dispatch = async () => {
          const guard = await prepareBotPermissionDispatch(session, {
            botId: boundary === 'wrong-bot' ? 'bot-2' : 'bot-1', routeKey: boundary === 'wrong-chat' ? key + '2' : key,
          });
          if (boundary === 'switch') h.owner = { ...h.owner };
          if (boundary === 'edit') await withBotPermissionChange('chat', async () => {});
          guard();
        };
        if (boundary === 'current') await expect(dispatch()).resolves.toBeUndefined();
        else await expect(dispatch()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
      } finally { await session.close(); }
    },
  );

  it.each(['temporary Auto', 'untracked Auto', 'permission revision changed'] as const)(
    'dispatches a DingTalk guest only with current permission authority (%s)', async mode => {
      sqlite.exec(`UPDATE sessions SET permission_mode = 'bypassPermissions' WHERE id = 'chat';
        INSERT INTO sessions (id,permission_mode,updated_at) VALUES ('lane','bypassPermissions',1);
        INSERT INTO bot_session_links (bot_id,session_id,role,route_key) VALUES ('bot-1','lane','channel','im:dingtalk:connection:group:test');`);
      const { session, send } = welcomeRuntime('lane', 'codex');
      await session.setPermissionMode(mode === 'untracked Auto' ? 'auto' : 'bypassPermissions');
      const policy = createDingTalkTurnPermissionPolicy('guest-input', false);
      let guard!: () => void;
      let cleanup: (() => void) | undefined;
      session.setTurnLifecycleObserver({
        beforeProviderStart: async () => { guard = await prepareBotPermissionDispatch(session); },
        onDispatching: () => guard(), onUndispatched() {}, onTerminal() {},
      });
      send.mockImplementation(async () => { expect(session.stablePermissionModeState?.mode).toBe('auto'); });
      try {
        const result = withImPermissionAttempt(session, () => session.send('guest input', {
          messageUuid: 'guest-input',
          turnPermissionPolicy: policy,
          afterTurnReserved: () => beginTemporaryImPermission(session, release => { cleanup = release; }, error => { throw error; }),
          ...(mode === 'permission revision changed' ? { onAccepted: () => withBotPermissionChangeForBot('bot-1', async () => {}) } : {}),
        }));
        if (mode === 'temporary Auto') {
          await expect(result).resolves.toMatchObject({ accepted: true });
          expect(send).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ turnPermissionPolicy: policy }));
        } else {
          await expect(result).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
          expect(send).not.toHaveBeenCalled();
        }
        expect(sqlite.prepare("SELECT permission_mode FROM sessions WHERE id = 'lane'").pluck().get()).toBe('bypassPermissions');
      } finally {
        if (cleanup) {
          cleanup();
          await vi.waitFor(() => expect(session.stablePermissionModeState?.mode).toBe('bypassPermissions'));
        }
        await session.close();
      }
  });

  it.each([true, false])('keeps a Feishu approval limit local to the turn and verifies that it still applies (%s)', async (allowed) => {
    sqlite.exec(`UPDATE sessions SET permission_mode = 'bypassPermissions' WHERE id = 'chat';
      INSERT INTO sessions (id,permission_mode,updated_at) VALUES ('lane','bypassPermissions',1);
      INSERT INTO bot_session_links (bot_id,session_id,role,route_key) VALUES ('bot-1','lane','channel','im:feishu:cli_test:g:oc_test');`);
    const { session, send } = welcomeRuntime('lane', 'codex');
    await session.setPermissionMode('bypassPermissions');
    let current = true;
    let guard!: () => void;
    let cleanup: (() => void) | undefined;
    session.setTurnLifecycleObserver({
      beforeProviderStart: async () => { guard = await prepareBotPermissionDispatch(session); },
      onDispatching: () => guard(), onUndispatched() {}, onTerminal() {},
    });
    send.mockImplementation(async () => { expect(session.stablePermissionModeState?.mode).toBe('ask'); });
    try {
      const result = withImPermissionAttempt(session, () => session.send('group input', {
        afterTurnReserved: () => beginTemporaryImPermission(session, release => { cleanup = release; }, () => {}, {
          mode: 'ask', enforceTurnPolicy: false, isCurrent: () => current,
        }),
        onAccepted: () => { current = allowed; },
      }));
      if (allowed) {
        await expect(result).resolves.toMatchObject({ accepted: true });
        expect(send).toHaveBeenCalledOnce();
      } else {
        await expect(result).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
        expect(send).not.toHaveBeenCalled();
      }
      expect(sqlite.prepare("SELECT permission_mode FROM sessions WHERE id = 'lane'").pluck().get()).toBe('bypassPermissions');
    } finally {
      cleanup?.();
      await vi.waitFor(() => expect(session.stablePermissionModeState?.mode).toBe('bypassPermissions'));
      await session.close();
    }
  });

  it.each(['failed-write', 'timeout', 'stop', 'account', 'archive', 'relink', 'missing-profile'] as const)(
    'rejects ordinary permission admission after %s without preparing or sending', async boundary => {
      vi.useFakeTimers();
      const gate = deferred();
      const write = withBotPermissionChangeForBot('bot-1', async () => {
        await gate.promise;
        if (boundary === 'failed-write') throw new Error('write failed');
      }).catch(() => undefined);
      const abort = new AbortController();
      const prepare = vi.fn();
      const result = awaitBotPermissionDispatch('chat', abort.signal).then(prepare);
      const rejected = expect(result).rejects.toThrow();
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(prepare).not.toHaveBeenCalled();
        if (boundary === 'stop') abort.abort();
        if (boundary === 'timeout') await vi.advanceTimersByTimeAsync(5_000);
        if (boundary === 'account') h.owner = {};
        if (boundary === 'archive') sqlite.exec("UPDATE bot_session_links SET archived_at = 1");
        if (boundary === 'relink') sqlite.exec("UPDATE bot_session_links SET bot_id = 'other'");
        if (boundary === 'missing-profile') sqlite.exec('DELETE FROM bot_profiles');
        if (boundary === 'stop' || boundary === 'timeout') await rejected;
        gate.resolve();
        await write;
        await rejected;
        expect(prepare).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      } finally { gate.resolve(); await write; vi.useRealTimers(); }
    },
  );

  it('waits for a sibling writer added during admission within the same bounded window', async () => {
    vi.useFakeTimers();
    const first = deferred();
    const second = deferred();
    const write1 = withBotPermissionChangeForBot('bot-1', () => first.promise);
    const admitted = vi.fn();
    const result = awaitBotPermissionDispatch('chat').then(admitted);
    try {
      await vi.advanceTimersByTimeAsync(0);
      const write2 = withBotPermissionChangeForBot('bot-1', () => second.promise);
      first.resolve(); await write1;
      await vi.advanceTimersByTimeAsync(0);
      expect(admitted).not.toHaveBeenCalled();
      second.resolve(); await write2; await result;
      expect(admitted).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { first.resolve(); second.resolve(); await result; vi.useRealTimers(); }
  });

  it('refuses permission admission under an existing send fence', async () => {
    const gate = deferred();
    const write = withBotPermissionChangeForBot('bot-1', () => gate.promise);
    try {
      await expect(withSendToSessionLock('chat', () => awaitBotPermissionDispatch('chat')))
        .rejects.toThrow('Bot permissions are changing before dispatch');
    } finally { gate.resolve(); await write; }
  });

  it('rejects dispatch preparation while a permission writer is waiting on its send fence', async () => {
    let release!: () => void;
    const waitingOnSend = new Promise<void>(resolve => { release = resolve; });
    const change = withBotPermissionChangeForBot('bot-1', () => waitingOnSend);
    const session = { id: 'chat', stablePermissionModeState: { mode: 'ask' } } as unknown as Session;
    try {
      await expect(prepareBotPermissionDispatch(session)).rejects.toThrow('Bot permissions are changing before dispatch');
    } finally { release(); await change; }
  });

});
