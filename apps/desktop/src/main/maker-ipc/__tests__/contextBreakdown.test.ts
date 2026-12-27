import path from 'node:path';
import { createBetterSqliteDatabase } from '../../localDb/betterSqliteFactory';
import { listMigrations, runMigrationReplay } from '../../localDb/migrationRunner';
import { loadSqliteVec, supportsBundledSqliteVec } from '../../localDb/__tests__/sqliteVecTestUtils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  mockDb: {
    query: vi.fn(),
  },
  dbReady: true,
  dbSnapshot: null as unknown,
  isDeviceLink: false,
  trusted: vi.fn(),
  owner: 'owner-a',
  boundaryPending: false,
  dataOwnerId: 'user-a' as string | null,
}));

vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => h.owner,
  isAppSessionBoundaryPending: () => h.boundaryPending,
  getActiveAppSession: () => ({ dataOwnerId: h.dataOwnerId }),
}));

vi.mock('../../localDb/client/current.js', () => ({
  tryGetDbClient: () => (h.dbReady ? h.mockDb : null),
  getCurrentDbClientSnapshot: () => (h.dbReady ? h.dbSnapshot : null),
  isDbClientNotReadyError: (err: unknown) => err instanceof Error && err.message.includes('not ready'),
}));

vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: (event: unknown) => h.trusted(event),
}));

vi.mock('../../device-link/invoke-context.js', () => ({
  isDeviceLinkInvoke: () => h.isDeviceLink,
}));

import { MAKER_INVOKE } from '../channels.js';
import {
  readSessionContextBreakdown,
  registerContextBreakdownIpc,
} from '../contextBreakdown.js';

describe('contextBreakdown service & IPC', () => {
  beforeEach(() => {
    h.handlers.clear();
    h.dbReady = true;
    h.isDeviceLink = false;
    h.owner = 'owner-a';
    h.boundaryPending = false;
    h.dataOwnerId = 'user-a';
    h.dbSnapshot = { client: h.mockDb, userId: 'user-a' };
    h.mockDb.query.mockReset();
    h.trusted.mockReset();
  });

  it('registers maker:get-context-breakdown handler on ipcMain', () => {
    const mockIpcMain = {
      handle: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
        h.handlers.set(channel, listener);
      }),
    };

    registerContextBreakdownIpc(mockIpcMain);

    expect(mockIpcMain.handle).toHaveBeenCalledWith(
      MAKER_INVOKE.GET_CONTEXT_BREAKDOWN,
      expect.any(Function),
    );
    expect(h.handlers.has(MAKER_INVOKE.GET_CONTEXT_BREAKDOWN)).toBe(true);
  });

  it('rejects remote device-link invokes cleanly with null', async () => {
    const mockIpcMain = {
      handle: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
        h.handlers.set(channel, listener);
      }),
    };
    registerContextBreakdownIpc(mockIpcMain);

    const handler = h.handlers.get(MAKER_INVOKE.GET_CONTEXT_BREAKDOWN)!;
    h.isDeviceLink = true;

    const result = await handler({}, 'session-123');
    expect(result).toBeNull();
    expect(h.trusted).not.toHaveBeenCalled();
  });

  it('enforces assertTrustedAppRendererEvent and validates sessionId', async () => {
    const mockIpcMain = {
      handle: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
        h.handlers.set(channel, listener);
      }),
    };
    registerContextBreakdownIpc(mockIpcMain);

    const handler = h.handlers.get(MAKER_INVOKE.GET_CONTEXT_BREAKDOWN)!;
    const fakeEvent = { senderFrame: {} };

    await expect(handler(fakeEvent, '')).rejects.toThrow();
    expect(h.trusted).toHaveBeenCalledWith(fakeEvent);
  });

  it('returns null when database client is not ready or session is not found', async () => {
    h.dbReady = false;
    const resNotReady = await readSessionContextBreakdown('session-missing');
    expect(resNotReady).toBeNull();

    h.dbReady = true;
    h.mockDb.query.mockResolvedValueOnce([]);
    const resNotFound = await readSessionContextBreakdown('session-missing');
    expect(resNotFound).toBeNull();
  });

  it('withholds history previews when the account changes during the read', async () => {
    const ipcMain = { handle: (channel: string, listener: (...args: unknown[]) => unknown) => { h.handlers.set(channel, listener); } };
    registerContextBreakdownIpc(ipcMain);
    const invoke = () => h.handlers.get(MAKER_INVOKE.GET_CONTEXT_BREAKDOWN)!({}, 'sess-1');
    h.mockDb.query.mockImplementation(async () => {
      h.owner = 'owner-b';
      return [{ id: 'msg-1', clientId: 'c-1', role: 'user', content: JSON.stringify({ text: 'private', images: [], files: [] }), toolUseId: null, createdAt: 1 }];
    });
    await expect(invoke()).resolves.toBeNull();
    h.mockDb.query.mockClear();
    h.boundaryPending = true;
    await expect(invoke()).resolves.toBeNull();
    h.boundaryPending = false;
    h.dataOwnerId = 'user-b';
    await expect(invoke()).resolves.toBeNull();
    expect(h.mockDb.query).not.toHaveBeenCalled();
  });

  it.runIf(supportsBundledSqliteVec)('在实际迁移后的本地库中只返回当前任务未回退、未清空的消息', async () => {
    const db = createBetterSqliteDatabase(':memory:');
    try {
      loadSqliteVec(db);
      const drizzleDir = path.resolve(__dirname, '../../../../drizzle');
      runMigrationReplay(db, { drizzleDir, pending: listMigrations(drizzleDir) });
      db.exec(`INSERT INTO sessions (id, title, status, source, agent_kind, context_tokens, context_window, cleared_at, created_at, updated_at)
        VALUES ('a', 'A', 'active', 'desktop', 'cc', 1500, 200000, 100, 1, 1),
               ('b', 'B', 'active', 'desktop', 'cc', 2000, 200000, NULL, 1, 1);
        INSERT INTO messages (id, client_id, session_id, role, content, created_at, rewind_at)
        VALUES ('1', 'cleared', 'a', 'assistant', '"cleared"', 100, NULL),
               ('2', 'visible', 'a', 'assistant', '"visible"', 110, NULL),
               ('3', 'other', 'b', 'assistant', '"other"', 120, NULL),
               ('4', 'rewound', 'a', 'assistant', '"rewound"', 130, 140);`);
      h.mockDb.query.mockImplementation(async (sql: string, params: unknown[]) => db.prepare(sql).all(...params));
      registerContextBreakdownIpc({ handle: (channel, handler) => h.handlers.set(channel, handler) });
      const read = h.handlers.get(MAKER_INVOKE.GET_CONTEXT_BREAKDOWN)!;
      await expect(read({}, 'a')).resolves.toMatchObject({
        reportedContextTokens: 1500, reportedContextWindow: 200000, messageCount: 1,
        topItems: [{ clientId: 'visible', preview: 'visible' }],
      });
      await expect(read({}, 'missing')).resolves.toBeNull();
    } finally {
      db.close();
    }
  });

  it('queries session and visible messages and computes breakdown', async () => {

    h.mockDb.query.mockResolvedValueOnce([
      {
        contextTokens: 12_000, contextWindow: 200_000, id: 'msg-1',
        clientId: 'client-1',
        role: 'user',
        content: JSON.stringify({ text: 'Hello', images: [], files: [] }),
        toolUseId: null,
        createdAt: 1000,
      },
      {
        id: 'msg-2',
        clientId: 'client-2',
        role: 'assistant',
        content: JSON.stringify('Hi there! How can I help you today?'),
        toolUseId: null,
        createdAt: 2000,
      },
    ]);

    const result = await readSessionContextBreakdown('sess-1');
    expect(result).not.toBeNull();
    expect(result!.sessionId).toBe('sess-1');
    expect(result!.reportedContextTokens).toBe(12_000);
    expect(result!.reportedContextWindow).toBe(200_000);
    expect(result!.messageCount).toBe(2);
    expect(result!.topItems).toHaveLength(2);

    const [sql] = h.mockDb.query.mock.calls[0];
    expect(sql).toContain("m.rewind_at IS NULL OR m.role = 'context_rebuild'");
    expect(sql).not.toContain('created_at > ?');
  });

  it('respects clearedAt when querying visible messages', async () => {

    h.mockDb.query.mockResolvedValueOnce([]);

    await readSessionContextBreakdown('sess-2');

    const [sql, params] = h.mockDb.query.mock.calls[0];
    expect(sql).toContain('s.cleared_at IS NULL OR m.created_at > s.cleared_at');
    expect(params).toEqual(['sess-2']);
  });

  it('overrides reported tokens and window when opts are provided and > 0', async () => {

    h.mockDb.query.mockResolvedValueOnce([{ id: null, contextTokens: 5000, contextWindow: 200000 }]);

    const result = await readSessionContextBreakdown('sess-3', {
      reportedContextTokens: 15_000,
      reportedContextWindow: 128_000,
    });

    expect(result).not.toBeNull();
    expect(result!.reportedContextTokens).toBe(15_000);
    expect(result!.reportedContextWindow).toBe(128_000);
  });
});
