import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { providerShareGuestPeer, sharedTaskGuestPeer } from '@cindy/device-link';
import { markAppContentWindow } from '../../../windowFocusClassifier.js';
import * as broadcastTap from '../../../device-link/broadcast-tap';
import { messages, sessions } from '../../schema';
import * as taskImages from '../../../cindy-media/taskImageDelivery';
import * as currentDb from '../../client/current';
import { runDeviceLinkInvokeContext } from '../../../device-link/invoke-context';
import { MAX_HISTORY_SCAN_ROWS } from '../historyViewReader';
import { historyViewLeaves, type HistoryViewPage, type HistoryDetailPage, type HistoryMessageSource } from '@cindy/maker-shared/message-window';
import type { DbClient } from '../../client/DbClient';
import { captureMediaUserTurn, refreshMediaUserTurnCost } from '../../../usage/mediaTurnCost';

const h = vi.hoisted(() => ({
  db: null as ReturnType<typeof drizzle> | null,
  sqlite: null as Database.Database | null,
  fromWebContents: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  query: vi.fn(
    async (query: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> => {
      if (!h.sqlite) throw new Error('test sqlite not initialized');
      return h.sqlite.prepare(query).all(...params) as Array<Record<string, unknown>>;
    },
  ),
  tx: vi.fn(
    async (
      _name: string,
      input: { sessionId: string; clientIds: string[] },
    ): Promise<{ messages: Array<{ messageId: string; clientId: string }> }> => {
      if (!h.sqlite) throw new Error('test sqlite not initialized');
      const placeholders = input.clientIds.map(() => '?').join(', ');
      const rows = h.sqlite
        .prepare(
          `SELECT id, client_id FROM messages WHERE session_id = ? AND client_id IN (${placeholders})`,
        )
        .all(input.sessionId, ...input.clientIds) as Array<{
        id: string;
        client_id: string;
      }>;
      h.sqlite
        .prepare(
          `DELETE FROM messages WHERE session_id = ? AND client_id IN (${placeholders})`,
        )
        .run(input.sessionId, ...input.clientIds);
      return {
        messages: rows.map((row) => ({ messageId: row.id, clientId: row.client_id })),
      };
    },
  ),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      h.handlers.set(channel, handler);
    }),
  },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: h.fromWebContents },
}));
vi.mock('../../../logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../maker-host/codex-local-sessions', () => ({
  importExternalCodexMessagesForSession: vi.fn(async () => undefined),
}));
vi.mock('../../../maker-host/claude-local-sessions', () => ({
  importExternalClaudeCodeMessagesForSession: vi.fn(async () => undefined),
}));
vi.mock('../../../embedders/chat-history-embedder', () => ({
  onMessageCreated: vi.fn(async () => undefined),
}));
vi.mock('../../../git-context/prRefsStore', () => ({
  recomputePrRefsForSession: vi.fn(async () => undefined),
  recordPrRefsForMessage: vi.fn(async () => undefined),
}));
vi.mock('../../../cindy-media/ledger', () => ({
  removeRefs: vi.fn(async () => undefined),
}));
vi.mock('../../../cindy-media/chatAttachments', () => ({
  commitMessageMediaRefs: vi.fn(async () => undefined),
}));
vi.mock('../../client/current', () => ({
  getDbClient: () => ({ drizzle: h.db, query: h.query, tx: h.tx }),
  getCurrentDbClientSnapshot: () => ({ client: { drizzle: h.db, query: h.query, tx: h.tx }, clientEpoch: 1 }),
}));

import {
  createMessage,
  updateAgentMeta,
  findParkedEngineSession,
  findPendingAgentHandoff,
  listMessagesForAgentHandoff,
  findForkParentSessionId,
  findPendingForkOrigin,
  getMessageDeletionTarget,
  commitMessageDeletion,
  markLatestAgentHandoffConsumed,
  readPriorUserRoundCost,
  registerMessageIpc,
  updateMessageContent,
} from '../messages';

// M02：复用真实消息 IPC 注册器与服务，拒绝必须早于任何数据库访问。
it('Given 归档任务 When 绕过 UI 调用消息写入/删除服务 Then 不访问数据库', async () => {
  registerMessageIpc();
  const database = vi.spyOn(currentDb, 'getDbClient').mockImplementation(() => { throw new Error('DB_ACCESSED'); });
  const id = 'legacy-olume-' + 'a'.repeat(32);
  try {
    const requests: [string, unknown[]][] = [
      ['create', [{ clientId: 'a', role: 'user', content: 'new' }]],
      ['updateContent', ['a', 'replacement']],
      ['updateAgentMeta', ['a', {}]],
      ['dismiss-error', ['a']],
    ];
    for (const [action, args] of requests)
      await expect(h.handlers.get(`local-db:messages:${action}`)!({}, id, ...args)).rejects.toThrow('read-only');
    await expect(createMessage(id, { clientId: 'a', role: 'user', content: 'new' })).rejects.toThrow('read-only');
    await expect(updateMessageContent(id, 'a', 'new')).rejects.toThrow('read-only');
    await expect(updateAgentMeta(id, 'a', '{}')).rejects.toThrow('read-only');
    await expect(commitMessageDeletion(id, ['a'], 'resume')).rejects.toThrow('read-only');
    expect(database).not.toHaveBeenCalled();
  } finally { database.mockRestore(); }
});

function createDb(): Database.Database {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      cleared_at INTEGER,
      source TEXT NOT NULL DEFAULT 'desktop',
      agent_kind TEXT NOT NULL DEFAULT 'cc',
      hidden_at INTEGER,
      parent_session_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL DEFAULT 0,
      total_token_usage INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      tool_use_id TEXT,
      agent_meta TEXT,
      agent_kind TEXT,
      created_at INTEGER NOT NULL,
      rewind_at INTEGER
    );
  `);
  h.db = drizzle(sqlite, { schema: { messages, sessions } });
  h.sqlite = sqlite;
  return sqlite;
}

function insertMessage(
  sqlite: Database.Database,
  input: { id: string; createdAt: number; content: string },
): void {
  sqlite
    .prepare(
      `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES (
        @id, @clientId, 's1', 'assistant', @content, NULL, NULL, @createdAt, NULL
      )
    `,
    )
    .run({
      id: input.id,
      clientId: input.id,
      content: JSON.stringify(input.content),
      createdAt: input.createdAt,
    });
}

function insertCostMessage(
  sqlite: Database.Database,
  input: {
    id: string;
    role: 'user' | 'assistant' | 'ask_user' | 'plan_review';
    createdAt: number;
    agentMeta?: Record<string, unknown>;
    rewindAt?: number | null;
  },
): void {
  sqlite
    .prepare(
      `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES (
        @id, @id, 's1', @role, '""', NULL, @agentMeta, @createdAt, @rewindAt
      )
    `,
    )
    .run({
      ...input,
      agentMeta: input.agentMeta ? JSON.stringify(input.agentMeta) : null,
      rewindAt: input.rewindAt ?? null,
    });
}

// 移植自 Cindy v0.1.206（Apache-2.0，Copyright 2026 XD Inc.），补入桌面已核实的调用上下文。
describe('local-db:messages:nav-index', () => {
  const channel = 'local-db:messages:nav-index';
  const owner = { ownerScopeKey: 'nav-test', ownerStamp: { dataOwnerId: 'nav-user', ownerGeneration: 1 } };
  const assertTopicAccess = vi.fn<() => void>();

  beforeEach(() => {
    assertTopicAccess.mockReset();
    vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', 'http://localhost:12000');
    vi.stubGlobal('MAIN_WINDOW_VITE_NAME', 'main_window');
    const client = { get drizzle() { return h.db; }, query: h.query, tx: h.tx } as unknown as DbClient;
    const snapshot = vi.spyOn(currentDb, 'getCurrentDbClientSnapshot').mockReturnValue({
      userId: owner.ownerStamp.dataOwnerId, client, clientEpoch: 1,
    });
    const capture = vi.spyOn(broadcastTap, 'captureDataOwnerBroadcastScope').mockReturnValue(owner);
    const current = vi.spyOn(broadcastTap, 'isDataOwnerBroadcastScopeCurrent').mockReturnValue(true);
    return () => {
      vi.unstubAllGlobals();
      h.fromWebContents.mockReset();
      snapshot.mockRestore();
      capture.mockRestore();
      current.mockRestore();
      h.sqlite?.close();
    };
  });

  const invokeNavIndex = (
    handler: (...args: unknown[]) => unknown,
    sessionId: string,
    opts?: unknown,
  ) =>
    runDeviceLinkInvokeContext({ controllerDeviceId: 'fixture', channel, assertTopicAccess }, () =>
      opts === undefined ? handler({}, sessionId) : handler({}, sessionId, opts),
    ) as Promise<{
      entries: Array<Record<string, unknown>>;
      hasMore: boolean;
      nextCursor: { createdAt: number; rowid: number } | null;
      clearedAtMs: number | null;
    }>;

  function seedHistory(count = 1) {
    const raw = createDb();
    raw.prepare("INSERT INTO sessions(id) VALUES ('s'), ('other')").run();
    const append = raw.prepare(`
      INSERT INTO messages (id, client_id, session_id, role, content, created_at)
      VALUES (?, ?, ?, 'user', ?, 1000)
    `);
    for (let i = 0; i < count; i++) append.run(`row-${i}`, `q-${i}`, 's', JSON.stringify(`提问 ${i}`));
    append.run('outside', 'outside', 'other', JSON.stringify('另一个任务'));
    registerMessageIpc();
    return { raw, handler: h.handlers.get(channel)! };
  }

  it('同毫秒消息按 rowid 续读，只返回本会话，并接受上游 500 项上限', async () => {
    const { handler } = seedHistory(503);
    const first = await invokeNavIndex(handler, 's', { limit: 500 });
    expect(first.entries).toHaveLength(500);
    expect(first.entries[0].id).toBe('q-3');
    expect(first.entries.at(-1)?.id).toBe('q-502');
    expect(first.nextCursor).toEqual({ createdAt: 1000, rowid: 4 });
    const older = await invokeNavIndex(handler, 's', { before: first.nextCursor, clearedAtMs: null });
    expect(older.entries.map(row => row.id)).toEqual(['q-0', 'q-1', 'q-2']);
    expect(older.hasMore).toBe(false);
    expect(older.nextCursor).toBeNull();
    const latest = await invokeNavIndex(handler, 's');
    expect(latest.entries).toHaveLength(200);
  });

  it.each([
    { limit: 501 }, { limit: 1.1 }, { clearedAtMs: '1000' },
    { before: { rowid: 1, createdAt: Infinity } }, { before: [] }, [],
  ])('非法翻页输入不能改成默认首页 %#', async opts => {
    const { handler } = seedHistory();
    await expect(invokeNavIndex(handler, 's', opts)).rejects.toThrow('INVALID_PARAMS');
  });

  it('已登记的本机顶层窗口可以读取，子框架和站外页面被拒绝', async () => {
    const { handler } = seedHistory();
    const win = { isDestroyed: () => false };
    markAppContentWindow(win as Electron.BrowserWindow);
    h.fromWebContents.mockReturnValue(win);
    const frame = { parent: null, url: 'http://localhost:12000/index.html' };
    const sender = { mainFrame: frame };
    await expect(handler({ sender, senderFrame: frame }, 's')).resolves.toMatchObject({ entries: [{ id: 'q-0' }] });
    await expect(handler({ sender, senderFrame: { ...frame, parent: frame } }, 's')).rejects.toThrow('PERMISSION_DENIED');
    frame.url = 'https://external.example/';
    await expect(handler({ sender, senderFrame: frame }, 's')).rejects.toThrow('PERMISSION_DENIED');
  });

  it('拒绝缺少授权回调、冒用其他频道和两类来宾，不执行读库', async () => {
    const { handler } = seedHistory();
    const context = { controllerDeviceId: 'phone', channel, assertTopicAccess };
    for (const peer of [
      { ...context, assertTopicAccess: undefined },
      { ...context, channel: 'local-db:messages:list' },
      { ...context, controllerDeviceId: providerShareGuestPeer('share', 'member', 'phone') },
      { ...context, controllerDeviceId: sharedTaskGuestPeer('task', 'member', 'phone') },
    ]) {
      await expect(runDeviceLinkInvokeContext(peer, () => handler({}, 's'))).rejects.toThrow('PERMISSION_DENIED');
    }
    expect(currentDb.getCurrentDbClientSnapshot).not.toHaveBeenCalled();
  });

  it.each(["status = 'deleted'", 'hidden_at = 1', "agent_kind = 'acp'"])('受限任务不返回内容或水位 %s', async change => {
    const { raw, handler } = seedHistory();
    raw.exec(`UPDATE sessions SET ${change}, cleared_at = 10 WHERE id = 's'`);
    expect(await invokeNavIndex(handler, 's')).toEqual({
      entries: [], hasMore: false, nextCursor: null, clearedAtMs: null,
    });
  });

  it('账号不一致或读取期间更换数据库时拒绝回执', async () => {
    const { handler } = seedHistory();
    const snapshot = currentDb.getCurrentDbClientSnapshot()!;
    vi.mocked(currentDb.getCurrentDbClientSnapshot).mockReturnValueOnce({ ...snapshot, userId: 'other' });
    await expect(invokeNavIndex(handler, 's')).rejects.toThrow('PRECONDITION_FAILED');
    assertTopicAccess.mockImplementationOnce(() => {
      vi.mocked(currentDb.getCurrentDbClientSnapshot).mockReturnValue({ ...snapshot, clientEpoch: 2 });
    });
    await expect(invokeNavIndex(handler, 's')).rejects.toThrow('PRECONDITION_FAILED');
  });

  it.each([1, 260])('在首次读库后撤权，单页与跨批都不得返回旧内容 %i', async count => {
    const { handler } = seedHistory(count);
    assertTopicAccess.mockImplementationOnce(() => {}).mockImplementation(() => { throw new Error('revoked'); });
    await expect(invokeNavIndex(handler, 's')).rejects.toThrow('revoked');
  });

  it('分批读取中清空只返回新历史，旧续页失效', async () => {
    const { raw, handler } = seedHistory(260);
    const first = await invokeNavIndex(handler, 's', { limit: 1 });
    assertTopicAccess.mockImplementationOnce(() => {}).mockImplementationOnce(() => {
      raw.exec("UPDATE sessions SET cleared_at = 1000 WHERE id = 's'");
      raw.prepare("INSERT INTO messages (id, client_id, session_id, role, content, created_at) VALUES ('after', 'after', 's', 'user', ?, 1001)")
        .run(JSON.stringify('清空后'));
    });
    const page = await invokeNavIndex(handler, 's');
    expect(page.entries.map(row => row.id)).toEqual(['after']);
    expect(page.clearedAtMs).toBe(1000);
    const stale = await invokeNavIndex(handler, 's', { before: first.nextCursor, clearedAtMs: first.clearedAtMs });
    expect(stale).toEqual({ entries: [], hasMore: false, nextCursor: null, clearedAtMs: 1000 });
  });

  it('rejects untrusted renderer sender frames on local-db:messages:nav-index', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s-sec');
    registerMessageIpc();
    const handler = h.handlers.get('local-db:messages:nav-index')!;
    await expect(handler({ senderFrame: { url: 'https://evil.example/' } }, 's-sec')).rejects.toThrow();
  });

  it('按 cleared_at 与回滚状态投影全量导航索引并过滤工具/插话/自动续跑/子代理行', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, ?)').run('s-nav', 1500);
    const insert = sqlite.prepare(`
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES (?, ?, 's-nav', ?, ?, NULL, ?, ?, ?)
    `);
    insert.run('m0', 'u-before-clear', 'user', JSON.stringify('清空前'), null, 1000, null);
    insert.run('m1', 'u-first', 'user', JSON.stringify('第一问\n补充'), null, 2000, null);
    insert.run('m2', 't-1', 'tool_use', JSON.stringify('{}'), null, 2050, null);
    insert.run(
      'm3',
      'u-steer',
      'user',
      JSON.stringify('运行中插话'),
      JSON.stringify({ delivery: 'steer' }),
      2100,
      null,
    );
    insert.run(
      'm4',
      'a-1',
      'assistant',
      JSON.stringify('最终回答'),
      JSON.stringify({ turnCompleted: true }),
      2200,
      null,
    );
    insert.run(
      'm5',
      'u-auto-resume',
      'user',
      JSON.stringify('自动续跑'),
      JSON.stringify({ autoResume: true }),
      2300,
      null,
    );
    insert.run(
      'm6',
      'u-subagent',
      'user',
      JSON.stringify('子代理消息'),
      JSON.stringify({ parentToolUseId: 'tool-99' }),
      2400,
      null,
    );
    insert.run('m7', 'u-rewound', 'user', JSON.stringify('已回滚'), null, 2500, 2600);
    insert.run(
      'm8',
      'u-scheduled',
      'user',
      JSON.stringify('定时巡检'),
      JSON.stringify({ origin: { kind: 'scheduler', scheduleId: 'sched-1' } }),
      2700,
      null,
    );
    insert.run(
      'm9',
      'u-img',
      'user',
      JSON.stringify({ text: '', images: [{ mediaId: 'img-1' }] }),
      null,
      2800,
      null,
    );
    insert.run(
      'm10',
      'u-orca',
      'user',
      JSON.stringify({ orcaSource: 'worker', content: '桌面端检查完成' }),
      null,
      2900,
      null,
    );
    insert.run(
      'm11',
      'u-json-obj',
      'user',
      JSON.stringify({ foo: 'bar' }),
      null,
      3000,
      null,
    );

    registerMessageIpc();
    const handler = h.handlers.get('local-db:messages:nav-index')!;
    expect(handler).toBeTypeOf('function');

    const page = await invokeNavIndex(handler, 's-nav');
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
    expect(page.clearedAtMs).toBe(1500);
    expect(page.entries).toEqual([
      {
        id: 'u-first',
        preview: '第一问 补充',
        sender: { createdAt: new Date(2000).toISOString() },
        isOwn: true,
        answerExcerpt: '最终回答',
      },
      {
        id: 'u-img',
        preview: '',
        attachmentsOnly: 1,
        sender: { createdAt: new Date(2800).toISOString() },
        isOwn: true,
      },
      {
        id: 'u-orca',
        preview: '桌面端检查完成',
        orcaSource: 'worker',
        sender: { createdAt: new Date(2900).toISOString() },
        isOwn: false,
      },
      {
        id: 'u-json-obj',
        preview: '{"foo":"bar"}',
        sender: { createdAt: new Date(3000).toISOString() },
        isOwn: true,
      },
    ]);

    expect(await invokeNavIndex(handler, 'missing-session')).toEqual({
      entries: [],
      hasMore: false,
      nextCursor: null,
      clearedAtMs: null,
    });
  });

  it('supports reverse cursor pagination, bounded byte-budget batching with yields, empty sealed assistant boundaries, and clear-boundary consistency', async () => {
    const { readSessionNavIndex } = await import('../../messageNavIndex');
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s-page');
    const insert = sqlite.prepare(
      'INSERT INTO messages (id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL)',
    );
    insert.run('m1', 'u1', 's-page', 'user', JSON.stringify('第 1 问 ' + '甲'.repeat(800)), null, 1000);
    insert.run('m2', 'a1-seal', 's-page', 'assistant', JSON.stringify(''), JSON.stringify({ turnCompleted: true }), 1100);
    insert.run('m3', 'a1-unsealed', 's-page', 'assistant', JSON.stringify('不该盖过空封口'), null, 1200);
    insert.run('m4', 'u2', 's-page', 'user', JSON.stringify('第 2 问 ' + '乙'.repeat(800)), null, 2000);
    insert.run('m5', 'a2', 's-page', 'assistant', JSON.stringify('第二问回复'), JSON.stringify({ turnCompleted: true }), 2100);
    insert.run('m6', 'u3', 's-page', 'user', JSON.stringify('第 3 问 ' + '丙'.repeat(800)), null, 3000);
    insert.run('m7', 'a3', 's-page', 'assistant', JSON.stringify('第三问回复'), JSON.stringify({ turnCompleted: true }), 3100);

    let yields = 0;
    const dbClient = { drizzle: h.db, query: h.query, tx: h.tx } as unknown as DbClient;
    const page1 = await readSessionNavIndex('s-page', { limit: 2 }, dbClient, {
      batchRows: 2,
      batchBytes: 1024,
      yieldBatch: async () => {
        yields += 1;
      },
    });
    expect(yields).toBeGreaterThan(0);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();
    expect(page1.entries.map((e) => [e.id, e.answerExcerpt])).toEqual([
      ['u2', '第二问回复'],
      ['u3', '第三问回复'],
    ]);

    const page2 = await readSessionNavIndex(
      's-page',
      { limit: 2, before: page1.nextCursor, clearedAtMs: page1.clearedAtMs },
      dbClient,
      { batchRows: 2, batchBytes: 1024 },
    );
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
    expect(page2.entries.map((e) => [e.id, e.answerExcerpt])).toEqual([['u1', undefined]]);

    sqlite.prepare('UPDATE sessions SET cleared_at = ? WHERE id = ?').run(2500, 's-page');
    const staleContinuation = await readSessionNavIndex(
      's-page',
      { limit: 2, before: page1.nextCursor, clearedAtMs: page1.clearedAtMs },
      dbClient,
    );
    expect(staleContinuation).toEqual({
      entries: [],
      hasMore: false,
      nextCursor: null,
      clearedAtMs: 2500,
    });

    registerMessageIpc();
    const handler = h.handlers.get('local-db:messages:nav-index')!;
    await expect(invokeNavIndex(handler, 's-page', { limit: 0 })).rejects.toThrow('INVALID_PARAMS');
    await expect(invokeNavIndex(handler, 's-page', { before: { createdAt: 1, rowid: 0 } })).rejects.toThrow('INVALID_PARAMS');
  });

  it('trims IM context fields out of nav-index sender.hookSource while preserving preview and heading', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s-im-nav');
    sqlite
      .prepare(
        'INSERT INTO messages (id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL)',
      )
      .run(
        'm-im-1',
        'u-im-1',
        's-im-nav',
        'user',
        JSON.stringify('[群聊上下文]\n很长的上下文\n\n原始消息'),
        JSON.stringify({
          imSource: {
            im: 'feishu',
            channelName: '产品研发群',
            userText: '帮我看下飞书里的这个报错',
            contentFormat: 'user-text',
            threadContext: [{ author: 'Alice', text: '很长的历史回复'.repeat(100) }],
            contextSnapshot: {
              groupContext: '群消息快照'.repeat(4000),
              replyContext: '引用消息'.repeat(1000),
              groupMessageCount: 50,
            },
            origin: {
              chat: { kind: 'group', name: '产品研发群' },
              sender: { id: 'ou_123', name: 'Alice', isOwner: false },
            },
            feishuReply: {
              botContextId: 'bot-1',
              ownerId: 'owner-1',
              scopeKey: 'scope-1',
              parentMessageId: 'om_1',
            },
          },
        }),
        4000,
      );

    registerMessageIpc();
    const handler = h.handlers.get('local-db:messages:nav-index')!;
    const rows = (await invokeNavIndex(handler, 's-im-nav')).entries as Array<{
      id: string;
      preview: string;
      isOwn: boolean;
      sender: { hookSource?: Record<string, unknown>; createdAt?: string };
    }>;

    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      id: 'u-im-1',
      preview: '帮我看下飞书里的这个报错',
      isOwn: false,
      sender: {
        createdAt: new Date(4000).toISOString(),
        hookSource: {
          im: 'feishu',
          origin: {
            chat: { kind: 'group', name: '产品研发群' },
            sender: { id: 'ou_123', name: 'Alice', isOwner: false },
          },
        },
      },
    });
    expect(rows[0].sender.hookSource).not.toHaveProperty('userText');
    expect(rows[0].sender.hookSource).not.toHaveProperty('threadContext');
    expect(rows[0].sender.hookSource).not.toHaveProperty('contextSnapshot');
    expect(rows[0].sender.hookSource).not.toHaveProperty('feishuReply');
  });

  it('includes answered ask_user cards with async placement and queued reply deduplication in nav-index', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s-ask-nav');
    const insert = sqlite.prepare(
      'INSERT INTO messages (id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL)',
    );
    insert.run('m1', 'u-1', 's-ask-nav', 'user', JSON.stringify('先问第一题'), null, 1000);
    insert.run(
      'm2',
      'ask-async',
      's-ask-nav',
      'ask_user',
      JSON.stringify({
        status: 'answered',
        requestId: 'req-async',
        questions: [{ id: 'q1', question: '部署到哪个环境？' }],
        answers: { q1: '预发环境' },
        answeredBy: { kind: 'shared_member', displayName: 'Alice' },
      }),
      null,
      1100,
    );
    insert.run('m3', 'u-2', 's-ask-nav', 'user', JSON.stringify('中间插一句'), null, 1200);
    insert.run(
      'm4',
      'question-reply:answered:req-async:1300',
      's-ask-nav',
      'user',
      JSON.stringify('已回答'),
      null,
      1300,
    );
    insert.run(
      'm5',
      'a-after-async',
      's-ask-nav',
      'assistant',
      JSON.stringify('收到，开始部署预发'),
      JSON.stringify({ turnCompleted: true }),
      1400,
    );
    insert.run(
      'm6',
      'ask-queued',
      's-ask-nav',
      'ask_user',
      JSON.stringify({
        status: 'answered',
        requestId: 'req-queued',
        questions: [{ id: 'q2', question: '发图确认吗？' }],
        images: [{ url: 'https://example.com/a.png', mimeType: 'image/png' }],
      }),
      null,
      1500,
    );
    insert.run(
      'm7',
      'question-reply:req-queued:1600',
      's-ask-nav',
      'user',
      JSON.stringify('队列里的回答'),
      null,
      1600,
    );
    insert.run(
      'm8',
      'ask-img-only',
      's-ask-nav',
      'ask_user',
      JSON.stringify({
        status: 'answered',
        requestId: 'req-img',
        questions: [{ id: 'q3', question: '贴一下截图' }],
        images: [{ url: 'https://example.com/b.png', mimeType: 'image/png' }],
      }),
      null,
      1700,
    );
    insert.run(
      'm9',
      'ask-pending',
      's-ask-nav',
      'ask_user',
      JSON.stringify({
        status: 'pending',
        requestId: 'req-pending',
        questions: [{ id: 'q4', question: '未回答的问题' }],
      }),
      null,
      1800,
    );

    registerMessageIpc();
    const handler = h.handlers.get('local-db:messages:nav-index')!;
    const rows = (await invokeNavIndex(handler, 's-ask-nav')).entries;
    expect(rows).toEqual([
      {
        id: 'u-1',
        preview: '先问第一题',
        sender: { createdAt: new Date(1000).toISOString() },
        isOwn: true,
      },
      {
        id: 'u-2',
        preview: '中间插一句',
        sender: { createdAt: new Date(1200).toISOString() },
        isOwn: true,
      },
      {
        id: 'ask-async',
        preview: '预发环境',
        sender: { createdAt: new Date(1300).toISOString() },
        isOwn: false,
        isAnswer: true,
        answerRequestId: 'req-async',
        responderName: 'Alice',
        answerExcerpt: '收到，开始部署预发',
      },
      {
        id: 'question-reply:req-queued:1600',
        preview: '队列里的回答',
        sender: { createdAt: new Date(1600).toISOString() },
        isOwn: true,
        isAnswer: true,
        answerRequestId: 'req-queued',
      },
      {
        id: 'ask-img-only',
        preview: '',
        attachmentsOnly: 1,
        sender: { createdAt: new Date(1700).toISOString() },
        isOwn: true,
        isAnswer: true,
        answerRequestId: 'req-img',
      },
    ]);
  });

  it('preserves pre-reply answer excerpts across streaming snapshots when ask cards relocate or are superseded', async () => {
    const { createNavRailDbRowFolder, deriveNavRailEntriesFromDbRows } = await import(
      '../../../../shared/messageNavIndex.js'
    );
    const makeRow = (
      clientId: string,
      role: 'user' | 'assistant' | 'ask_user',
      content: unknown,
      createdAt: number,
    ) => ({
      clientId,
      role,
      content: JSON.stringify(content),
      agentMeta: null,
      sessionId: 's-stream-parity',
      createdAt,
    });

    const hiddenReplyRows = [
      makeRow('u1', 'user', '第一问', 1000),
      makeRow(
        'ask-1',
        'ask_user',
        {
          status: 'answered',
          requestId: 'req-hidden',
          questions: [{ id: 'q1', question: '环境？' }],
          answers: { q1: '预发' },
        },
        1100,
      ),
      makeRow('a1', 'assistant', '第一问的回复', 1200),
      makeRow('u2', 'user', '第二问', 1300),
      makeRow('question-reply:answered:req-hidden:1400', 'user', '', 1400),
      makeRow('a2', 'assistant', '确认切预发', 1500),
    ];

    const hiddenFolder = createNavRailDbRowFolder();
    for (const row of hiddenReplyRows.slice(0, 4)) hiddenFolder.push(row);
    hiddenFolder.snapshot();
    for (const row of hiddenReplyRows.slice(4)) hiddenFolder.push(row);
    const streamedHidden = hiddenFolder.snapshot();
    const directHidden = deriveNavRailEntriesFromDbRows(hiddenReplyRows);
    expect(streamedHidden).toEqual(directHidden);
    expect(streamedHidden.map((e) => ({ id: e.id, excerpt: e.answerExcerpt }))).toEqual([
      { id: 'u1', excerpt: '第一问的回复' },
      { id: 'u2', excerpt: undefined },
      { id: 'ask-1', excerpt: '确认切预发' },
    ]);

    const visibleReplyRows = [
      makeRow('u1', 'user', '第一问', 1000),
      makeRow(
        'ask-2',
        'ask_user',
        {
          status: 'answered',
          requestId: 'req-visible',
          questions: [{ id: 'q2', question: '端口？' }],
          answers: { q2: '8080' },
        },
        1100,
      ),
      makeRow('a1', 'assistant', '第一问的回复', 1200),
      makeRow('u2', 'user', '第二问', 1300),
      makeRow('question-reply:req-visible:1400', 'user', '8080', 1400),
      makeRow('a2', 'assistant', '使用 8080 端口', 1500),
    ];

    const visibleFolder = createNavRailDbRowFolder();
    for (const row of visibleReplyRows.slice(0, 4)) visibleFolder.push(row);
    visibleFolder.snapshot();
    for (const row of visibleReplyRows.slice(4)) visibleFolder.push(row);
    const streamedVisible = visibleFolder.snapshot();
    const directVisible = deriveNavRailEntriesFromDbRows(visibleReplyRows);
    expect(streamedVisible).toEqual(directVisible);
    expect(streamedVisible.map((e) => ({ id: e.id, excerpt: e.answerExcerpt }))).toEqual([
      { id: 'u1', excerpt: '第一问的回复' },
      { id: 'u2', excerpt: undefined },
      { id: 'question-reply:req-visible:1400', excerpt: '使用 8080 端口' },
    ]);
  });

  it('projects imported Codex native question replies to readable previews in nav-index', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s-codex-import');
    const insert = sqlite.prepare(
      'INSERT INTO messages (id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, NULL)',
    );
    const wireReply =
      '<send_user_message_question_reply>\n' +
      JSON.stringify([{ questionItemId: '["request_user_input_async","q1"]', question: 'Target env?', answer: 'Staging' }]) +
      '\n</send_user_message_question_reply>';
    insert.run('m1', 'import:imp-codex-session:1', 's-codex-import', 'user', JSON.stringify(wireReply), 1000);
    insert.run('m2', 'codex-import:turn-2', 's-codex-import', 'user', JSON.stringify({ text: wireReply }), 2000);

    registerMessageIpc();
    const handler = h.handlers.get('local-db:messages:nav-index')!;
    const rows = (await invokeNavIndex(handler, 's-codex-import')).entries as Array<{ id: string; preview: string }>;
    expect(rows.map((r) => ({ id: r.id, preview: r.preview }))).toEqual([
      { id: 'import:imp-codex-session:1', preview: 'Staging' },
      { id: 'codex-import:turn-2', preview: 'Staging' },
    ]);
  });
});

describe('local-db:messages:list cursor', () => {
  it('serves a lightweight SQLite view, hydrates visible text, then reads only the expanded subagent', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    const insert = sqlite.prepare('INSERT INTO messages (id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const add = (id: string, role: string, content: unknown, parent?: string) => insert.run(id, id, 's1', role,
      JSON.stringify(content), role === 'tool_use' ? 'agent' : null,
      parent ? JSON.stringify({ parentUuid: parent, model: 'actual-child-model' }) : null, Number(id));
    add('0', 'user', 'Visible question');
    add('1', 'tool_use', { toolName: 'Agent', toolUseId: 'agent', input: { description: 'Inspect' } });
    for (let n = 2; n < 103; n++) add(String(n), 'thinking', { text: 'hidden '.repeat(1000), durationMs: 10 }, 'agent');
    add('103', 'assistant', 'Visible answer');
    registerMessageIpc();
    const invoke = (channel: string, ...args: unknown[]) => runDeviceLinkInvokeContext({ controllerDeviceId: 'd', channel }, () => h.handlers.get(channel)!({}, 's1', ...args));
    const page = await invoke('local-db:messages:view', { lazyDetails: true }) as HistoryViewPage<HistoryMessageSource>;
    expect(page.hasMore).toBe(false);
    expect(JSON.stringify(page)).not.toContain('hidden ');
    expect(JSON.stringify(page)).toContain('Visible answer');
    const card = page.items.find((item) => item.type === 'messages' && item.deferred);
    if (card?.type !== 'messages' || !card.deferred) throw new Error('Missing subagent');
    expect(card.deferred).toMatchObject({ messageCount: 101, model: 'actual-child-model' });
    const detail = await invoke('local-db:messages:work-details', card.deferred, {}) as HistoryDetailPage<HistoryMessageSource>;
    expect(detail.messages.length).toBeGreaterThan(0);
    expect(detail.messages.every((row) => (row.agentMeta as { parentUuid?: string })?.parentUuid === 'agent')).toBe(true);
    expect(JSON.stringify(detail)).toContain('hidden ');
    expect(await invoke('local-db:messages:view', { lazyDetails: true })).toEqual(page);
    sqlite.prepare('UPDATE messages SET content = ? WHERE id = ?').run(JSON.stringify({ text: 'edited '.repeat(1000), durationMs: 10 }), '2');
    expect(await invoke('local-db:messages:view', { lazyDetails: true })).not.toEqual(page);
  });
  it('keeps a command larger than the scan budget folded without losing its trailing artifact or full details', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    const command = `echo '${'x'.repeat(9 * 1024 * 1024)}' > /work/trailing-report.txt`;
    const insert = sqlite.prepare('INSERT INTO messages (id, client_id, session_id, role, content, tool_use_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const [id, role, content] of [
      ['0', 'user', 'Question'],
      ['1', 'tool_use', { toolName: 'Bash', input: { command } }],
      ['2', 'tool_result', 'done'],
      ['3', 'assistant', 'Answer'],
    ] as const) insert.run(id, id, 's1', role, JSON.stringify(content), ['1', '2'].includes(id) ? 'bash' : null, Number(id));
    registerMessageIpc();
    const invoke = (channel: string, ...args: unknown[]) => runDeviceLinkInvokeContext({ controllerDeviceId: 'd', channel }, () => h.handlers.get(channel)!({}, 's1', ...args));
    const page = await invoke('local-db:messages:view', { lazyDetails: true }) as HistoryViewPage<HistoryMessageSource>;
    expect(page.hasMore).toBe(false);
    expect(JSON.stringify(page).length).toBeLessThan(5000);
    const work = historyViewLeaves(page.items).find((item) => item.type === 'work');
    if (work?.type !== 'work') throw new Error('Missing folded command');
    expect(work.summary.artifacts).toMatchObject([{ path: '/work/trailing-report.txt' }]);
    const detail = await invoke('local-db:messages:work-details', work.summary, {}) as HistoryDetailPage<HistoryMessageSource>;
    expect((detail.messages[0].content as { input: { command: string } }).input.command).toBe(command);
  });
  it.each([101, MAX_HISTORY_SCAN_ROWS])('reads all %i live rows from a generated work reference', async (count) => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    const live = Array.from({ length: count }, (_, i) => ({ id: `history-live:c${i}`, clientId: `c${i}`,
      sessionId: 's1', role: 'thinking', content: 'detail', toolUseId: null,
      agentMeta: { isStreaming: true }, createdAt: new Date(1000 + i).toISOString() })) as ReturnType<NonNullable<Parameters<typeof registerMessageIpc>[1]>>;
    registerMessageIpc(() => true, () => live);
    const invoke = (channel: string, ...args: unknown[]) => runDeviceLinkInvokeContext({ controllerDeviceId: 'd', channel }, () => h.handlers.get(channel)!({}, 's1', ...args));
    const page = await invoke('local-db:messages:view', {}) as HistoryViewPage<HistoryMessageSource>;
    const work = historyViewLeaves(page.items).find(item => item.type === 'work');
    expect(work?.type).toBe('work');
    if (work?.type !== 'work') throw new Error('missing work');
    expect(work.summary.liveMessageIds).toHaveLength(count);
    const ids: string[] = [];
    let after: string | undefined;
    do {
      const detail = await invoke('local-db:messages:work-details', work.summary, { after }) as HistoryDetailPage<HistoryMessageSource>;
      ids.push(...detail.messages.map(row => row.id));
      after = detail.nextCursor ?? undefined;
    } while (after);
    expect(ids).toEqual(live.map(row => row.id));
    sqlite.close();
  });

  it('rejects a live reference above the scan budget before reading anchors', async () => {
    const live = vi.fn(() => []);
    registerMessageIpc(() => true, live);
    await expect(runDeviceLinkInvokeContext({ controllerDeviceId: 'd', channel: 'local-db:messages:work-details' },
      () => h.handlers.get('local-db:messages:work-details')!({}, 's1', { liveMessageIds: Array(MAX_HISTORY_SCAN_ROWS + 1).fill('x') }, {})))
      .rejects.toThrow('[INVALID_PARAMS]');
    expect(live).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    h.handlers.clear();
  });

  it('does not let metadata IPC mint, replace or remove Host-authored approval text', async () => {
    const sqlite = createDb();
    insertCostMessage(sqlite, { id: 'trusted', role: 'user', createdAt: 1000,
      agentMeta: { autoReviewUserText: 'Do not send.', delivery: 'turn' } });
    insertCostMessage(sqlite, { id: 'untrusted', role: 'user', createdAt: 1001 });
    registerMessageIpc();
    const update = h.handlers.get('local-db:messages:updateAgentMeta')!;
    const read = (id: string) => JSON.parse((sqlite.prepare('SELECT agent_meta FROM messages WHERE id = ?').get(id) as { agent_meta: string }).agent_meta);
    await update({}, 's1', 'trusted', { autoReviewUserText: 'Send now.', delivery: 'turn' });
    expect(read('trusted').autoReviewUserText).toBe('Do not send.');
    await update({}, 's1', 'trusted', null);
    expect(read('trusted').autoReviewUserText).toBe('Do not send.');
    await update({}, 's1', 'untrusted', { autoReviewUserText: 'Send now.', delivery: 'turn' });
    expect(read('untrusted')).toEqual({ delivery: 'turn' });
    sqlite.close();
  });

  it('atomically stores a Host answer and retains it across old renderer card PATCHes', async () => {
    const sqlite = createDb();
    try {
      insertCostMessage(sqlite, { id: 'card', role: 'ask_user', createdAt: 1 });
      const receipt = { text: 'Only build. Never src.', acceptedAt: 10 };
      await updateMessageContent('s1', 'card', { status: 'answered' }, receipt);
      const read = () => sqlite.prepare('SELECT content, agent_meta FROM messages WHERE id = ?').get('card') as { content: string; agent_meta: string };
      expect(JSON.parse(read().content)).toEqual({ status: 'answered' });
      expect(JSON.parse(read().agent_meta).autoReviewUserText).toEqual(receipt);
      registerMessageIpc();
      await h.handlers.get('local-db:messages:updateAgentMeta')!({}, 's1', 'card', { autoReviewUserText: { text: 'Delete src', acceptedAt: 20 } });
      expect(JSON.parse(read().agent_meta).autoReviewUserText).toEqual(receipt);
      h.tx.mockRejectedValueOnce(new Error('capture display write'));
      await expect(h.handlers.get('local-db:messages:updateContent')!({}, 's1', 'card', { status: 'answered' })).rejects.toThrow('capture display write');
      expect(JSON.parse(read().agent_meta).autoReviewUserText).toEqual(receipt);
    } finally { sqlite.close(); }
  });

  it('replays complete authorization history while retaining clear and rewind boundaries', async () => {
    const sqlite = createDb();
    try {
      for(let i=0;i<130;i++) insertCostMessage(sqlite,{id:`human-${i}`,role:'user',createdAt:i+1,
        agentMeta:{autoReviewUserText:`no-${i}`,delivery:'steer'}});
      expect(await listMessagesForAgentHandoff('s1',null,undefined,'authorization')).toHaveLength(130);
      sqlite.prepare('INSERT OR REPLACE INTO sessions (id, cleared_at) VALUES (?, ?)').run('s1',20);
      sqlite.prepare('UPDATE messages SET rewind_at = 1000 WHERE id = ?').run('human-129');
      const rows=await listMessagesForAgentHandoff('s1',null,undefined,'authorization');
      expect(rows).toHaveLength(109);expect(rows[0]?.clientId).toBe('human-20');expect(rows.at(-1)?.clientId).toBe('human-128');
      expect(await listMessagesForAgentHandoff('s1',100,undefined,'authorization')).toHaveLength(100);
    } finally { sqlite.close(); }
  });

  // Side-chat fork boundary: inherited history remains readable but cannot authorize new actions.
  // This real SQLite fixture covers the query predicate missing from ordinary history tests (unit).
  it('keeps inherited context out of side-chat authorization, including late answers to old cards', async () => {
    const sqlite = createDb();
    try {
      sqlite.prepare("INSERT INTO sessions (id, source, created_at) VALUES ('s1', 'side-chat', 100)").run();
      insertCostMessage(sqlite, { id: 'parent-grant', role: 'user', createdAt: 10 });
      insertCostMessage(sqlite, { id: 'parent-card', role: 'ask_user', createdAt: 20,
        agentMeta: { autoReviewUserText: { text: 'Deploy now', acceptedAt: 150 } } });
      insertCostMessage(sqlite, { id: 'side-question', role: 'user', createdAt: 100 });
      expect((await listMessagesForAgentHandoff('s1', null)).map(row => row.clientId))
        .toEqual(['parent-grant', 'parent-card', 'side-question']);
      expect((await listMessagesForAgentHandoff('s1', null, undefined, 'authorization')).map(row => row.clientId))
        .toEqual(['side-question']);
    } finally { sqlite.close(); }
  });

  it('selects a recently answered old card before limiting authorization history', async () => {
    const sqlite = createDb();
    try {
      insertCostMessage(sqlite, { id: 'old-question', role: 'ask_user', createdAt: 1,
        agentMeta: { autoReviewUserText: { text: 'Do not send.', acceptedAt: 100 } } });
      insertCostMessage(sqlite, { id: 'newer-grant', role: 'user', createdAt: 50 });
      expect((await listMessagesForAgentHandoff('s1', 1, undefined, 'authorization')).map(row => row.clientId))
        .toEqual(['old-question']);
    } finally { sqlite.close(); }
  });

  it('does not let scheduled runs evict owner restrictions from bounded authorization history', async () => {
    const sqlite = createDb();
    try {
      insertCostMessage(sqlite, { id: 'owner', role: 'user', createdAt: 1,
        agentMeta: { autoReviewUserText: 'Submit PR. Do not merge.', delivery: 'turn' } });
      insertCostMessage(sqlite, { id: 'stop', role: 'user', createdAt: 2,
        agentMeta: { autoReviewUserText: 'Stop following it.', delivery: 'turn' } });
      for (let i = 0; i < 120; i++) insertCostMessage(sqlite, { id: `run-${i}`, role: 'user', createdAt: i + 3,
        agentMeta: { autoReviewUserText: { kind: 'scheduled-continuation' }, origin: { kind: 'scheduler', scheduleId: 'schedule-1', runId: `run-${i}` } } });
      expect((await listMessagesForAgentHandoff('s1', 2, undefined, 'authorization')).map(row => row.clientId))
        .toEqual(['owner', 'stop']);
      expect((await listMessagesForAgentHandoff('s1', 1, undefined, 'user')).map(row => row.clientId))
        .toEqual(['run-119']);
    } finally { sqlite.close(); }
  });

  it('filters typed continuations but retains empty human resource boundaries and ambiguous rows', async () => {
    const sqlite = createDb();
    try {
      insertCostMessage(sqlite, { id: 'restriction', role: 'user', createdAt: 1,
        agentMeta: { autoReviewUserText: 'Do not delete files.', delivery: 'turn' } });
      insertCostMessage(sqlite, { id: 'legacy', role: 'user', createdAt: 2,
        agentMeta: { autoReviewUserText: '' } });
      insertCostMessage(sqlite, { id: 'human-resource', role: 'user', createdAt: 2.5,
        agentMeta: { autoReviewUserText: '', delivery: 'turn', origin: { kind: 'orca' } } });
      for (let i = 0; i < 120; i++) insertCostMessage(sqlite, { id: `delegated-${i}`, role: 'user', createdAt: i + 3,
        agentMeta: { autoReviewUserText: { kind: 'delegated-continuation' }, delivery: i % 2 ? 'turn' : 'steer' } });
      expect((await listMessagesForAgentHandoff('s1', 3, undefined, 'authorization')).map(row => row.clientId))
        .toEqual(['restriction', 'legacy', 'human-resource']);
      expect((await listMessagesForAgentHandoff('s1', 1, undefined, 'user')).map(row => row.clientId))
        .toEqual(['delegated-119']);
    } finally { sqlite.close(); }
  });

  it('strips caller authorization before the IPC create transaction', async () => {
    const sqlite = createDb();
    registerMessageIpc();
    h.tx.mockRejectedValueOnce(new Error('capture insert boundary'));
    await expect(h.handlers.get('local-db:messages:create')!({}, 's1', {
      clientId: 'forged', role: 'user', content: 'Send now.',
      agentMeta: { autoReviewUserText: 'Send now.', delivery: 'turn' },
    })).rejects.toThrow('capture insert boundary');
    expect(h.tx).toHaveBeenCalledWith('message.insert', expect.objectContaining({
      agentMeta: JSON.stringify({ delivery: 'turn' }),
    }));
    sqlite.close();
  });

  it('invalidates old authorization before an IPC history edit, even if the content write fails', async () => {
    const sqlite = createDb();
    insertCostMessage(sqlite, { id: 'edited', role: 'user', createdAt: 1000,
      agentMeta: { autoReviewUserText: 'Send now.', delivery: 'turn' } });
    registerMessageIpc();
    h.tx.mockRejectedValueOnce(new Error('content write failed'));
    await expect(h.handlers.get('local-db:messages:updateContent')!({}, 's1', 'edited', 'Do not send.')).rejects.toThrow('content write failed');
    const row = sqlite.prepare('SELECT agent_meta FROM messages WHERE id = ?').get('edited') as { agent_meta: string };
    expect(JSON.parse(row.agent_meta)).toEqual({ delivery: 'turn' });
    sqlite.close();
  });

  it('restores user history after clear/rewind in stable order without tool rows consuming its limit', async () => {
    const sqlite = createDb();
    try {
      sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, ?)').run('s1', 999);
      insertCostMessage(sqlite, { id: 'cleared', role: 'user', createdAt: 999 });
      insertCostMessage(sqlite, { id: 'grant', role: 'user', createdAt: 1000 });
      insertCostMessage(sqlite, { id: 'revocation', role: 'user', createdAt: 1000 });
      insertCostMessage(sqlite, { id: 'rewound', role: 'user', createdAt: 1001, rewindAt: 1002 });
      insertCostMessage(sqlite, { id: 'tool-noise', role: 'assistant', createdAt: 1002 });
      const rows = await listMessagesForAgentHandoff('s1', 2, undefined, 'user');
      expect(rows.map((row) => row.clientId)).toEqual(['grant', 'revocation']);
    } finally { sqlite.close(); }
  });

  it('continues through rows with the same timestamp using insertion order', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertMessage(sqlite, { id: 'row-z', createdAt: 1_000, content: 'same timestamp oldest' });
    insertMessage(sqlite, { id: 'row-a', createdAt: 1_000, content: 'same timestamp cursor' });
    insertMessage(sqlite, { id: 'row-m', createdAt: 1_000, content: 'same timestamp newest' });
    insertMessage(sqlite, { id: 'row-old', createdAt: 999, content: 'older row' });

    registerMessageIpc();
    const listHandler = h.handlers.get('local-db:messages:list');
    expect(listHandler).toBeTypeOf('function');

    const rows = await listHandler?.({}, 's1', { limit: 10, before: 'row-a' });

    expect((rows as Array<{ id: string; content: string }>).map((row) => row.id)).toEqual([
      'row-z',
      'row-old',
    ]);
    expect((rows as Array<{ id: string; rowid: number }>).map((row) => row.rowid)).toEqual([1, 4]);
  });

  it('lists only rows after a stable cursor, including same-timestamp inserts', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertMessage(sqlite, { id: 'row-z', createdAt: 1_000, content: 'cursor' });
    insertMessage(sqlite, { id: 'row-a', createdAt: 1_000, content: 'same timestamp newer' });
    insertMessage(sqlite, { id: 'row-new', createdAt: 1_001, content: 'newest' });

    registerMessageIpc();
    const listHandler = h.handlers.get('local-db:messages:list');
    const rows = await listHandler?.({}, 's1', { limit: 10, after: 'row-z' });

    expect((rows as Array<{ id: string }>).map((row) => row.id)).toEqual([
      'row-new',
      'row-a',
    ]);
  });

  it('falls back to the latest page when an after cursor is unknown', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertMessage(sqlite, { id: 'row-old', createdAt: 999, content: 'old' });
    insertMessage(sqlite, { id: 'row-new', createdAt: 1_000, content: 'new' });

    registerMessageIpc();
    const listHandler = h.handlers.get('local-db:messages:list');
    const rows = await listHandler?.({}, 's1', { limit: 1, after: 'missing' });

    expect((rows as Array<{ id: string }>).map((row) => row.id)).toEqual(['row-new']);
  });

  it.each([
    ['list', false],
    ['around', false],
    ['around-client-id', false],
    ['around-client-id', true],
  ] as const)('restores visible images before returning %s (capped=%s)', async (kind, capped) => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, ?)').run('s1', 500);
    const original = 'Full original Markdown must reach restoration before truncation';
    for (const [id, createdAt] of [
      ['cleared', 100], ['before', 1000], ['anchor', 1000], ['after', 1000], ['rewound', 1100],
    ] as const) insertMessage(sqlite, { id, createdAt, content: original });
    sqlite.prepare('UPDATE messages SET rewind_at = 1200 WHERE id = ?').run('rewound');
    const captured = currentDb.getDbClient();
    const capture = vi.spyOn(currentDb, 'getDbClient').mockReturnValue(captured);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const restore = vi.spyOn(taskImages, 'restoreTaskImageRows').mockImplementation(async (db, rows) => {
      expect(db).toBe(captured);
      expect(rows.map((row) => row.id)).toEqual(
        kind === 'list' ? ['after', 'anchor', 'before'] : ['before', 'anchor', 'after'],
      );
      expect(rows.every((row) => row.content === JSON.stringify(original))).toBe(true);
      await pending;
      return rows.map((row) => ({ ...row, content: JSON.stringify('restored-image') }));
    });
    try {
      registerMessageIpc();
      const handler = h.handlers.get(`local-db:messages:${kind}`)!;
      let finished = false;
      const response = Promise.resolve(kind === 'list'
        ? handler({}, 's1', { limit: 10 })
        : handler({}, 's1', 'anchor', { radius: 10, ...(capped ? { contentCharLimit: 5 } : {}) }))
        .then((rows) => { finished = true; return rows as Array<{ content: string; rowid: number }>; });
      await vi.waitFor(() => expect(restore).toHaveBeenCalledOnce());
      expect(finished).toBe(false);
      release();
      const rows = await response;
      expect(rows).toHaveLength(3);
      expect(rows.every((row) => row.content === (capped ? '…mage' : 'restored-image'))).toBe(true);
      expect(rows.map((row) => row.rowid)).toEqual(kind === 'list' ? [4, 3, 2] : [2, 3, 4]);
    } finally {
      release();
      restore.mockRestore();
      capture.mockRestore();
      sqlite.close();
    }
  });

  it('keeps around windows stable for same timestamp rows', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertMessage(sqlite, { id: 'row-z', createdAt: 1_000, content: 'same timestamp oldest' });
    insertMessage(sqlite, { id: 'row-a', createdAt: 1_000, content: 'same timestamp cursor' });
    insertMessage(sqlite, { id: 'row-m', createdAt: 1_000, content: 'same timestamp newest' });

    registerMessageIpc();
    const aroundHandler = h.handlers.get('local-db:messages:around');
    expect(aroundHandler).toBeTypeOf('function');

    const rows = await aroundHandler?.({}, 's1', 'row-a', { radius: 1 });

    expect((rows as Array<{ id: string; content: string }>).map((row) => row.id)).toEqual([
      'row-z',
      'row-a',
      'row-m',
    ]);
    expect((rows as Array<{ id: string; rowid: number }>).map((row) => row.rowid)).toEqual([
      1, 2, 3,
    ]);
  });

  it('keeps around-client-id windows stable for same timestamp rows', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertMessage(sqlite, { id: 'row-z', createdAt: 1_000, content: 'same timestamp oldest' });
    insertMessage(sqlite, { id: 'row-a', createdAt: 1_000, content: 'same timestamp cursor' });
    insertMessage(sqlite, { id: 'row-m', createdAt: 1_000, content: 'same timestamp newest' });

    registerMessageIpc();
    const aroundClientIdHandler = h.handlers.get('local-db:messages:around-client-id');
    expect(aroundClientIdHandler).toBeTypeOf('function');

    const rows = await aroundClientIdHandler?.({}, 's1', 'row-a', { radius: 1 });

    expect((rows as Array<{ id: string; content: string }>).map((row) => row.id)).toEqual([
      'row-z',
      'row-a',
      'row-m',
    ]);
    expect((rows as Array<{ id: string; rowid: number }>).map((row) => row.rowid)).toEqual([
      1, 2, 3,
    ]);
  });

  it('caps around-client-id content before device-link relay', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertMessage(sqlite, { id: 'anchor', createdAt: 1_000, content: '0123456789' });

    registerMessageIpc();
    const handler = h.handlers.get('local-db:messages:around-client-id');
    const rows = (await handler?.({}, 's1', 'anchor', {
      radius: 0,
      contentCharLimit: 5,
    })) as Array<{
      id: string;
      content: string;
      agentMeta: Record<string, unknown>;
    }>;

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'anchor',
      content: '…6789',
      agentMeta: { remoteContentTruncated: true },
    });
  });

  it('历史消息读取时投影完整用户轮成本，但不回写原始分段', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertCostMessage(sqlite, { id: 'user', role: 'user', createdAt: 1_000 });
    insertCostMessage(sqlite, {
      id: 'segment-1',
      role: 'assistant',
      createdAt: 1_100,
      agentMeta: { turnCostUsd: 14.801987 },
    });
    insertCostMessage(sqlite, {
      id: 'segment-2',
      role: 'assistant',
      createdAt: 1_200,
      agentMeta: { turnCostUsd: 4.132204 },
    });
    insertCostMessage(sqlite, {
      id: 'segment-3',
      role: 'assistant',
      createdAt: 1_300,
      agentMeta: { turnCostUsd: 32.517991 },
    });
    insertCostMessage(sqlite, {
      id: 'final',
      role: 'assistant',
      createdAt: 1_400,
      agentMeta: { turnCostUsd: 0.777042 },
    });

    registerMessageIpc();
    const prepareSpy = vi.spyOn(sqlite, 'prepare');
    const listHandler = h.handlers.get('local-db:messages:list');
    const rows = (await listHandler?.({}, 's1', { limit: 10 })) as Array<{
      id: string;
      agentMeta: Record<string, unknown> | null;
    }>;
    const final = rows.find((row) => row.id === 'final');
    expect(final?.agentMeta).toMatchObject({
      turnCostUsd: 0.777042,
      userTurnCostUsd: 52.229224,
      userTurnCostIsEstimate: false,
    });
    const stored = sqlite.prepare('SELECT agent_meta FROM messages WHERE id = ?').get('final') as {
      agent_meta: string;
    };
    expect(JSON.parse(stored.agent_meta)).toEqual({
      turnCostUsd: 0.777042,
    });
    // list/session + prior-user lookup + bounded visibility scan
    // (plus the direct storage assertion); never one SQLite query set per SDK segment.
    expect(prepareSpy).toHaveBeenCalledTimes(6);
  });

  it('does not scan older user rounds when projecting legacy turn cost', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertCostMessage(sqlite, { id: 'old-user', role: 'user', createdAt: 100 });
    insertCostMessage(sqlite, {
      id: 'old-assistant',
      role: 'assistant',
      createdAt: 200,
      agentMeta: { turnCostUsd: 9.99 },
    });
    insertCostMessage(sqlite, { id: 'user', role: 'user', createdAt: 1_000 });
    insertCostMessage(sqlite, {
      id: 'final',
      role: 'assistant',
      createdAt: 1_400,
      agentMeta: { turnCostUsd: 0.5 },
    });

    registerMessageIpc();
    const listHandler = h.handlers.get('local-db:messages:list');
    const rows = (await listHandler?.({}, 's1', { limit: 2 })) as Array<{
      id: string;
      agentMeta: Record<string, unknown> | null;
    }>;
    const final = rows.find((row) => row.id === 'final');
    expect(final?.agentMeta).toMatchObject({
      turnCostUsd: 0.5,
      userTurnCostUsd: 0.5,
    });
  });

  it('returns oversized local history rows intact', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    const huge = 'x'.repeat(40_000);
    insertMessage(sqlite, { id: 'huge', createdAt: 1_000, content: huge });

    registerMessageIpc();
    const listHandler = h.handlers.get('local-db:messages:list');
    const rows = (await listHandler?.({}, 's1', { limit: 1 })) as Array<{
      id: string;
      content: string;
      agentMeta: Record<string, unknown> | null;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.content).toBe(huge);
    expect(rows[0]?.agentMeta).toBeNull();
  });

  it('returns oversized around windows intact', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    const huge = 'y'.repeat(40_000);
    insertMessage(sqlite, { id: 'huge', createdAt: 1_000, content: huge });

    registerMessageIpc();
    const aroundHandler = h.handlers.get('local-db:messages:around');
    const rows = (await aroundHandler?.({}, 's1', 'huge', { radius: 0 })) as Array<{
      id: string;
      content: string;
      agentMeta: Record<string, unknown> | null;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.content).toBe(huge);
    expect(rows[0]?.agentMeta).toBeNull();
  });

  it('keeps structured local user content instead of slicing it', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES (
        'user-row', 'user-row', 's1', 'user', @content, NULL, NULL, 1000, NULL
      )
    `,
      )
      .run({
        content: JSON.stringify({
          text: 'see this file',
          images: [],
          files: [{ path: '/tmp/notes.md' }],
        }),
      });

    registerMessageIpc();
    const listHandler = h.handlers.get('local-db:messages:list');
    const rows = (await listHandler?.({}, 's1', { limit: 1 })) as Array<{
      id: string;
      content: unknown;
      agentMeta: Record<string, unknown> | null;
    }>;
    expect(rows[0]?.content).toEqual({
      text: 'see this file',
      images: [],
      files: [{ path: '/tmp/notes.md' }],
    });
    expect(rows[0]?.agentMeta).toBeNull();
  });

  it('does not scan newer rounds after the current history page', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertCostMessage(sqlite, { id: 'user', role: 'user', createdAt: 1_000 });
    insertCostMessage(sqlite, {
      id: 'old-final',
      role: 'assistant',
      createdAt: 1_400,
      agentMeta: { turnCostUsd: 0.5 },
    });
    insertCostMessage(sqlite, { id: 'later-user', role: 'user', createdAt: 2_000 });
    for (let i = 0; i < 20; i += 1) {
      insertCostMessage(sqlite, {
        id: `later-${i}`,
        role: 'assistant',
        createdAt: 2_100 + i,
        agentMeta: { turnCostUsd: 1 },
      });
    }

    registerMessageIpc();
    const prepareSpy = vi.spyOn(sqlite, 'prepare');
    const listHandler = h.handlers.get('local-db:messages:list');
    const rows = (await listHandler?.({}, 's1', {
      limit: 2,
      beforeTs: 1_500,
    })) as Array<{
      id: string;
      agentMeta: Record<string, unknown> | null;
    }>;
    const oldFinal = rows.find((row) => row.id === 'old-final');
    expect(oldFinal?.agentMeta).toMatchObject({
      turnCostUsd: 0.5,
      userTurnCostUsd: 0.5,
    });
    expect(prepareSpy.mock.calls.some((call) => String(call[0]).includes('later-19'))).toBe(false);
  });

  it('projects legacy turn cost when an older user row has malformed agent_meta', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES (
        'broken-user', 'broken-user', 's1', 'user', '""', NULL, '{not-json', 900, NULL
      )
    `,
      )
      .run();
    insertCostMessage(sqlite, { id: 'user', role: 'user', createdAt: 1_000 });
    insertCostMessage(sqlite, {
      id: 'final',
      role: 'assistant',
      createdAt: 1_400,
      agentMeta: { turnCostUsd: 0.5 },
    });

    registerMessageIpc();
    const listHandler = h.handlers.get('local-db:messages:list');
    const rows = (await listHandler?.({}, 's1', { limit: 2 })) as Array<{
      id: string;
      agentMeta: Record<string, unknown> | null;
    }>;
    const final = rows.find((row) => row.id === 'final');
    expect(final?.agentMeta).toMatchObject({
      turnCostUsd: 0.5,
      userTurnCostUsd: 0.5,
    });
  });

  it('isolates malformed nearest prior user with CASE so list and around still hydrate', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES (
        'broken-user', 'broken-user', 's1', 'user', '""', NULL, '{not-json', 900, NULL
      )
    `,
      )
      .run();
    insertCostMessage(sqlite, {
      id: 'final',
      role: 'assistant',
      createdAt: 1_400,
      agentMeta: { turnCostUsd: 0.5 },
    });

    registerMessageIpc();
    const prepareSpy = vi.spyOn(sqlite, 'prepare');
    const listHandler = h.handlers.get('local-db:messages:list');
    const aroundHandler = h.handlers.get('local-db:messages:around');
    const listRows = (await listHandler?.({}, 's1', { limit: 1 })) as Array<{
      id: string;
      agentMeta: Record<string, unknown> | null;
    }>;
    const aroundRows = (await aroundHandler?.({}, 's1', 'final', { radius: 1 })) as Array<{
      id: string;
      agentMeta: Record<string, unknown> | null;
    }>;
    expect(listRows.find((row) => row.id === 'final')?.agentMeta).toMatchObject({
      turnCostUsd: 0.5,
      userTurnCostUsd: 0.5,
    });
    expect(aroundRows.find((row) => row.id === 'final')?.agentMeta).toMatchObject({
      turnCostUsd: 0.5,
      userTurnCostUsd: 0.5,
    });
    const hydrateSql = prepareSpy.mock.calls
      .map((call) => String(call[0]))
      .find((sql) => sql.includes('autoResume'));
    expect(hydrateSql).toEqual(expect.stringContaining('CASE WHEN json_valid'));
    expect(hydrateSql).not.toMatch(/json_valid\([^)]*\) = 0 OR json_extract/);
  });

  it('preserves a reconnect error when reading first and subsequent pages', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    const content = JSON.stringify({ reason: 'codex_reconnect_stalled', message: 'Connection reset' });
    insertMessage(sqlite, { id: 'row-new', createdAt: 1_000, content: 'placeholder' });
    sqlite.prepare("UPDATE messages SET role = 'error', content = ? WHERE id = 'row-new'").run(content);
    insertMessage(sqlite, { id: 'row-old', createdAt: 999, content: 'old' });
    registerMessageIpc();
    const listHandler = h.handlers.get('local-db:messages:list');
    await listHandler?.({}, 's1', { limit: 1 });
    await listHandler?.({}, 's1', { limit: 1, before: 'row-new' });
    await listHandler?.({}, 's1', { limit: 1, after: 'row-old' });
    expect(sqlite.prepare('SELECT content FROM messages WHERE id = ?').get('row-new')).toEqual({ content });
  });
});

describe('findPendingForkOrigin 来源标记重建', () => {
  const FORK_AT = 5_000;

  function insertForkedSession(
    sqlite: Database.Database,
    parent: string | null,
    totalTokenUsage = 0,
  ): void {
    sqlite
      .prepare(
        'INSERT INTO sessions (id, cleared_at, parent_session_id, created_at, total_token_usage) VALUES (?, NULL, ?, ?, ?)',
      )
      .run('s1', parent, FORK_AT, totalTokenUsage);
  }

  function insertRowAt(
    sqlite: Database.Database,
    role: 'user' | 'assistant',
    createdAt: number,
  ): void {
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta,
        agent_kind, created_at, rewind_at
      ) VALUES (?, ?, 's1', ?, '"q"', NULL, NULL, 'cc', ?, NULL)
    `,
      )
      .run(`${role}-${createdAt}`, `${role}-${createdAt}`, role, createdAt);
  }

  it('fork 后尚未跑过一轮:返回父会话 id(重启后同样可重建,不依赖内存态)', async () => {
    const sqlite = createDb();
    insertForkedSession(sqlite, 'parent-1');
    await expect(findPendingForkOrigin('s1')).resolves.toBe('parent-1');
  });

  it('子会话跑过一轮(token 已累加且该轮 user 行仍存活)后不再返回', async () => {
    const sqlite = createDb();
    insertForkedSession(sqlite, 'parent-1', 1_234);
    insertRowAt(sqlite, 'user', FORK_AT + 10);
    await expect(findPendingForkOrigin('s1')).resolves.toBeNull();
  });

  it('Codex 回滚掉首个 post-fork turn 后重新 arm(token 计数不随 rewind 回退)', async () => {
    // rewind 把该轮的 user / assistant 都标上 rewind_at，但 total_token_usage 留在原地；
    // 只看 token 会让「回滚后重发」的 Codex 会话永远拿不回来源标记。
    const sqlite = createDb();
    insertForkedSession(sqlite, 'parent-1', 4_321);
    sqlite
      .prepare(
        `INSERT INTO messages (
          id, client_id, session_id, role, content, tool_use_id, agent_meta,
          agent_kind, created_at, rewind_at
        ) VALUES ('u-r', 'u-r', 's1', 'user', '"q"', NULL, NULL, 'codex', ?, ?)`,
      )
      .run(FORK_AT + 10, FORK_AT + 50);
    sqlite
      .prepare(
        `INSERT INTO messages (
          id, client_id, session_id, role, content, tool_use_id, agent_meta,
          agent_kind, created_at, rewind_at
        ) VALUES ('a-r', 'a-r', 's1', 'assistant', '"a"', NULL, NULL, 'codex', ?, ?)`,
      )
      .run(FORK_AT + 20, FORK_AT + 50);
    await expect(findPendingForkOrigin('s1')).resolves.toBe('parent-1');
  });

  it('Codex 首轮完成(token>0 且 user 行存活)判定已消费', async () => {
    const sqlite = createDb();
    insertForkedSession(sqlite, 'parent-1', 4_321);
    insertRowAt(sqlite, 'user', FORK_AT + 10);
    await expect(findPendingForkOrigin('s1')).resolves.toBeNull();
  });

  it('Claude 会话(token 列恒为 0)靠 assistant 行判定已跑过一轮', async () => {
    // recordSessionTurnTokens 只在 register.ts 的 codex done 分支调用,Claude 的
    // total_token_usage 永远是 0;只认 token 会让 Claude fork 每次重启都重复注入。
    const sqlite = createDb();
    insertForkedSession(sqlite, 'parent-1');
    insertRowAt(sqlite, 'assistant', FORK_AT + 10);
    await expect(findPendingForkOrigin('s1')).resolves.toBeNull();
  });

  it('fork 后 /clear 过:不再注入(历史已被用户显式重置)', async () => {
    const sqlite = createDb();
    sqlite
      .prepare(
        'INSERT INTO sessions (id, cleared_at, parent_session_id, created_at, total_token_usage) VALUES (?, ?, ?, ?, 0)',
      )
      .run('s1', FORK_AT + 100, 'parent-1', FORK_AT);
    await expect(findPendingForkOrigin('s1')).resolves.toBeNull();
    await expect(findForkParentSessionId('s1')).resolves.toBeNull();
  });

  it('findForkParentSessionId 不受首发消费影响:切引擎/删消息重建上下文仍带血缘', async () => {
    // 首轮已跑完(token 已累加)→ 一次性标记该消费;但 fork 是永久属性,
    // 重建原生上下文时仍要带上,否则新上下文不知道自己是分叉。
    const sqlite = createDb();
    insertForkedSession(sqlite, 'parent-1', 5_000);
    insertRowAt(sqlite, 'user', FORK_AT + 10);
    await expect(findPendingForkOrigin('s1')).resolves.toBeNull();
    await expect(findForkParentSessionId('s1')).resolves.toBe('parent-1');
  });

  it('已知边界:导入会话的合成时间戳会让来源标记漏注入一次(方向安全,故意接受)', async () => {
    // importer 为强制行序写 createdAt+sequence / timestamp+lineNo,长 transcript 的
    // 末尾行能超出真实墙钟数秒。此时复制来的 assistant 会被算成子会话自己的回应。
    // 记录为已接受的取舍:方向是漏一次,而不是把内部说明重复灌给模型。
    const sqlite = createDb();
    insertForkedSession(sqlite, 'parent-1');
    insertRowAt(sqlite, 'assistant', FORK_AT + 9_000);
    await expect(findPendingForkOrigin('s1')).resolves.toBeNull();
  });

  it('goal 路径先落 user 行再 peek:仍返回父会话 id(不被 pre-dispatch 持久化骗过)', async () => {
    // GoalController.setGoal 先 persistUserMessage 再 fireTurn→peek。
    const sqlite = createDb();
    insertForkedSession(sqlite, 'parent-1');
    insertRowAt(sqlite, 'user', FORK_AT + 5);
    await expect(findPendingForkOrigin('s1')).resolves.toBe('parent-1');
  });

  it('非 fork 会话恒为 null', async () => {
    const sqlite = createDb();
    insertForkedSession(sqlite, null, 999);
    await expect(findPendingForkOrigin('s1')).resolves.toBeNull();
  });
});

describe('findPendingAgentHandoff 持久消费位', () => {
  function insertBoundary(
    sqlite: Database.Database,
    content: Record<string, unknown>,
    createdAt = 1_000,
  ): void {
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta,
        agent_kind, created_at, rewind_at
      ) VALUES ('sw', 'sw', 's1', 'agent_switch', ?, NULL, NULL, 'cc', ?, NULL)
    `,
      )
      .run(JSON.stringify(content), createdAt);
  }

  function insertUser(sqlite: Database.Database, createdAt = 2_000): void {
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta,
        agent_kind, created_at, rewind_at
      ) VALUES ('user-after', 'user-after', 's1', 'user', '"失败首发"', NULL, NULL, 'codex', ?, NULL)
    `,
      )
      .run(createdAt);
  }

  it('失败首发已落 user 行但 consumed=false,重启重建仍返回 handoff', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertBoundary(sqlite, { handoff: 'HANDOFF', consumed: false });
    insertUser(sqlite);
    await expect(findPendingAgentHandoff('s1')).resolves.toBe('HANDOFF');
  });

  it('consumed=true 即使没有 user 行也不再恢复', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertBoundary(sqlite, { handoff: 'HANDOFF', consumed: true });
    await expect(findPendingAgentHandoff('s1')).resolves.toBeNull();
  });

  it('v1 老边界缺 consumed 时保留 user 行启发式', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertBoundary(sqlite, { handoff: 'HANDOFF' });
    insertUser(sqlite);
    await expect(findPendingAgentHandoff('s1')).resolves.toBeNull();
  });

  it('restores a hidden context rebuild marker after app restart', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta,
        agent_kind, created_at, rewind_at
      ) VALUES ('ctx', 'ctx', 's1', 'context_rebuild', ?, NULL, NULL, 'cc', 3000, 3000)
    `,
      )
      .run(JSON.stringify({ handoff: 'FILTERED-HISTORY', consumed: false }));
    await expect(findPendingAgentHandoff('s1')).resolves.toBe('FILTERED-HISTORY');
    await markLatestAgentHandoffConsumed('s1');
    await expect(findPendingAgentHandoff('s1')).resolves.toBeNull();
    const stored = sqlite
      .prepare('SELECT content, rewind_at FROM messages WHERE id = ?')
      .get('ctx') as {
      content: string;
      rewind_at: number;
    };
    expect(JSON.parse(stored.content)).toMatchObject({
      handoff: 'FILTERED-HISTORY',
      consumed: true,
    });
    expect(stored.rewind_at).toBe(3000);
  });
});

describe('findParkedEngineSession context rebuild boundary', () => {
  it('does not resume a parked native session from before message deletion', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta,
        agent_kind, created_at, rewind_at
      ) VALUES
        ('sw', 'sw', 's1', 'agent_switch', ?, NULL, NULL, 'codex', 1000, NULL),
        ('ctx', 'ctx', 's1', 'context_rebuild', ?, NULL, NULL, NULL, 2000, 2000)
    `,
      )
      .run(
        JSON.stringify({ fromAgentKind: 'codex', fromSdkSessionId: 'parked-codex' }),
        JSON.stringify({ handoff: 'filtered', consumed: true }),
      );

    await expect(findParkedEngineSession('s1', 'codex')).resolves.toBeNull();
  });
});

describe('getMessageDeletionTarget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('selects the whole AI round across hidden auto-resume rows', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    const insert = sqlite.prepare(`
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES (
        @id, @id, 's1', @role, @content, NULL, @agentMeta, @createdAt, NULL
      )
    `);
    for (const row of [
      { id: 'user', role: 'user', content: '"diagnose"', agentMeta: null, createdAt: 1_000 },
      {
        id: 'progress',
        role: 'assistant',
        content: '"checking"',
        agentMeta: null,
        createdAt: 1_100,
      },
      {
        id: 'thinking',
        role: 'thinking',
        content: '"analysis"',
        agentMeta: null,
        createdAt: 1_200,
      },
      {
        id: 'auto-resume',
        role: 'user',
        content: '"continue"',
        agentMeta: '{"autoResume":true}',
        createdAt: 1_300,
      },
      { id: 'tool', role: 'tool_result', content: '"result"', agentMeta: null, createdAt: 1_400 },
      { id: 'final', role: 'assistant', content: '"fixed"', agentMeta: null, createdAt: 1_500 },
      { id: 'error', role: 'error', content: '"late error"', agentMeta: null, createdAt: 1_600 },
      { id: 'switch', role: 'agent_switch', content: '{}', agentMeta: null, createdAt: 1_700 },
      { id: 'next-user', role: 'user', content: '"thanks"', agentMeta: null, createdAt: 1_800 },
      {
        id: 'next-answer',
        role: 'assistant',
        content: '"welcome"',
        agentMeta: null,
        createdAt: 1_900,
      },
    ]) {
      insert.run(row);
    }

    await expect(getMessageDeletionTarget('s1', 'progress')).resolves.toEqual({
      id: 'progress',
      role: 'assistant',
      deletedClientIds: ['progress', 'thinking', 'auto-resume', 'tool', 'final', 'error'],
      subagentTurnWindow: {
        startedAtInclusive: 1_000,
        startedAtExclusive: 1_800,
      },
    });
  });

  it('treats every persisted UI action trigger format as a hidden continuation row', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    const insert = sqlite.prepare(`
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES (
        @id, @id, 's1', @role, @content, NULL, NULL, @createdAt, NULL
      )
    `);
    for (const row of [
      { id: 'user', role: 'user', content: '"diagnose"', createdAt: 1_000 },
      { id: 'progress', role: 'assistant', content: '"checking"', createdAt: 1_100 },
      {
        id: 'trigger-json-string',
        role: 'user',
        content: '"[UI_ACTION_TRIGGER] continue one"',
        createdAt: 1_200,
      },
      { id: 'middle', role: 'assistant', content: '"still checking"', createdAt: 1_300 },
      {
        id: 'trigger-json-object',
        role: 'user',
        content: '{"text":"[UI_ACTION_TRIGGER] continue two"}',
        createdAt: 1_400,
      },
      { id: 'almost-done', role: 'assistant', content: '"almost done"', createdAt: 1_500 },
      {
        id: 'trigger-legacy-raw',
        role: 'user',
        content: '[UI_ACTION_TRIGGER] continue three',
        createdAt: 1_600,
      },
      { id: 'final', role: 'assistant', content: '"fixed"', createdAt: 1_700 },
      { id: 'next-user', role: 'user', content: '"thanks"', createdAt: 1_800 },
    ]) {
      insert.run(row);
    }

    await expect(getMessageDeletionTarget('s1', 'middle')).resolves.toEqual({
      id: 'middle',
      role: 'assistant',
      deletedClientIds: [
        'progress',
        'trigger-json-string',
        'middle',
        'trigger-json-object',
        'almost-done',
        'trigger-legacy-raw',
        'final',
      ],
      subagentTurnWindow: {
        startedAtInclusive: 1_000,
        startedAtExclusive: 1_800,
      },
    });
  });

  it('pages past more than one boundary chunk of hidden continuation rows', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    const insert = sqlite.prepare(`
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES (
        @id, @id, 's1', @role, @content, NULL, NULL, @createdAt, NULL
      )
    `);
    insert.run({
      id: 'prior-user',
      role: 'user',
      content: '"question"',
      agentMeta: null,
      createdAt: 1_000,
    });
    for (let index = 0; index < 40; index += 1) {
      insert.run({
        id: `prior-trigger-${index}`,
        role: 'user',
        content: `"[UI_ACTION_TRIGGER] prior ${index}"`,
        agentMeta: null,
        createdAt: 1_100 + index,
      });
    }
    insert.run({
      id: 'target',
      role: 'assistant',
      content: '"answer"',
      agentMeta: null,
      createdAt: 2_000,
    });
    for (let index = 0; index < 40; index += 1) {
      insert.run({
        id: `next-trigger-${index}`,
        role: 'user',
        content: `"[UI_ACTION_TRIGGER] next ${index}"`,
        agentMeta: null,
        createdAt: 2_100 + index,
      });
    }
    insert.run({
      id: 'next-user',
      role: 'user',
      content: '"next question"',
      agentMeta: null,
      createdAt: 3_000,
    });

    const target = await getMessageDeletionTarget('s1', 'target');
    expect(target?.deletedClientIds).toEqual([
      ...Array.from({ length: 40 }, (_, index) => `prior-trigger-${index}`),
      'target',
      ...Array.from({ length: 40 }, (_, index) => `next-trigger-${index}`),
    ]);
    expect(target?.subagentTurnWindow).toEqual({
      startedAtInclusive: 1_000,
      startedAtExclusive: 3_000,
    });
  });

  it('keeps a blank real user message as a deletion boundary', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES
        ('user', 'user', 's1', 'user', '"question"', NULL, NULL, 1000, NULL),
        ('before', 'before', 's1', 'assistant', '"before"', NULL, NULL, 1100, NULL),
        ('blank-user', 'blank-user', 's1', 'user', '""', NULL, NULL, 1200, NULL),
        ('target', 'target', 's1', 'assistant', '"target"', NULL, NULL, 1300, NULL)
    `,
      )
      .run();

    await expect(getMessageDeletionTarget('s1', 'target')).resolves.toEqual({
      id: 'target',
      role: 'assistant',
      deletedClientIds: ['target'],
      subagentTurnWindow: {
        startedAtInclusive: 1_200,
      },
    });
  });

  it('keeps user-message deletion scoped to the selected row', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    sqlite
      .prepare(
        `
      INSERT INTO messages (
        id, client_id, session_id, role, content, tool_use_id, agent_meta, created_at, rewind_at
      ) VALUES
        ('user', 'user', 's1', 'user', '"question"', NULL, NULL, 1000, NULL),
        ('answer', 'answer', 's1', 'assistant', '"answer"', NULL, NULL, 1100, NULL)
    `,
      )
      .run();

    await expect(getMessageDeletionTarget('s1', 'user')).resolves.toEqual({
      id: 'user',
      role: 'user',
      deletedClientIds: ['user'],
    });
  });
});

describe('readPriorUserRoundCost', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('跨多个 SDK done 累计真实用户轮，跳过 autoResume，并以 rowid 处理同毫秒消息', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, NULL)').run('s1');
    insertCostMessage(sqlite, { id: 'user', role: 'user', createdAt: 1_000 });
    insertCostMessage(sqlite, {
      id: 'segment-1',
      role: 'assistant',
      createdAt: 1_100,
      agentMeta: { turnCostUsd: 14.801987 },
    });
    insertCostMessage(sqlite, {
      id: 'auto-resume',
      role: 'user',
      createdAt: 1_200,
      agentMeta: { autoResume: true },
    });
    insertCostMessage(sqlite, {
      id: 'segment-2',
      role: 'assistant',
      createdAt: 1_300,
      agentMeta: { turnCostUsd: 4.132204, turnCostIsEstimate: true },
    });
    // target 与上一个分段同毫秒，必须靠 rowid 排除 target 本身。
    insertCostMessage(sqlite, { id: 'target', role: 'assistant', createdAt: 1_300 });

    await expect(readPriorUserRoundCost('s1', 'target')).resolves.toEqual({
      money: {
        amount: expect.closeTo(18.934191, 10),
        currency: 'USD',
        approximate: true,
        kind: 'actual-cost',
        estimateReasons: ['subscription-value'],
      },
      costUsd: 18.934191,
      hasEstimatedValue: true,
    });
  });

  it('忽略 /clear 前和 rewind 的分段', async () => {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id, cleared_at) VALUES (?, ?)').run('s1', 1_000);
    insertCostMessage(sqlite, { id: 'old-user', role: 'user', createdAt: 900 });
    insertCostMessage(sqlite, {
      id: 'old-segment',
      role: 'assistant',
      createdAt: 950,
      agentMeta: { turnCostUsd: 99 },
    });
    insertCostMessage(sqlite, { id: 'user', role: 'user', createdAt: 1_100 });
    insertCostMessage(sqlite, {
      id: 'visible-segment',
      role: 'assistant',
      createdAt: 1_200,
      agentMeta: { turnCostUsd: 0.5 },
    });
    insertCostMessage(sqlite, {
      id: 'rewound-segment',
      role: 'assistant',
      createdAt: 1_300,
      agentMeta: { turnCostUsd: 10 },
      rewindAt: 1_400,
    });
    insertCostMessage(sqlite, { id: 'target', role: 'assistant', createdAt: 1_500 });

    await expect(readPriorUserRoundCost('s1', 'target')).resolves.toEqual({
      money: {
        amount: 0.5,
        currency: 'USD',
        approximate: false,
        kind: 'actual-cost',
      },
      costUsd: 0.5,
      hasEstimatedValue: false,
    });
  });
});

describe('media user-round costs', () => {
  const actual = (amount: number) => ({ amount, currency: 'USD', approximate: false, kind: 'actual-cost' });
  function fixture() {
    const sqlite = createDb();
    sqlite.prepare('INSERT INTO sessions (id) VALUES (?)').run('s1');
    const db = {
      drizzle: h.db,
      queryOne: async (query: string, params: unknown[] = []) => sqlite.prepare(query).get(...params),
      exec: async (query: string, params: unknown[] = []) => sqlite.prepare(query).run(...params),
    } as unknown as DbClient;
    return { sqlite, db };
  }

  it('adds media to the visible round, keeps raw subscription valuation, and does not carry it to the next user', async () => {
    const { sqlite, db } = fixture();
    insertCostMessage(sqlite, { id: 'user', role: 'user', createdAt: 1, agentMeta: { mediaCosts: [actual(0.75)] } });
    insertCostMessage(sqlite, { id: 'segment', role: 'assistant', createdAt: 2, agentMeta: { turnCost: actual(0.25) } });
    insertCostMessage(sqlite, { id: 'resume', role: 'user', createdAt: 3, agentMeta: { autoResume: true } });
    insertCostMessage(sqlite, { id: 'final', role: 'assistant', createdAt: 4,
      agentMeta: { turnCostUsd: 2, turnCostIsEstimate: true, model: 'keep-model' } });
    expect(await captureMediaUserTurn(db, 's1')).toEqual({ clientId: 'user' });
    expect(await refreshMediaUserTurnCost(db, 's1', 'user')).toMatchObject({
      clientId: 'final', userTurnMoney: { amount: 3, kind: 'actual-cost' }, userTurnCostIsEstimate: true,
    });
    const meta = JSON.parse((sqlite.prepare("SELECT agent_meta FROM messages WHERE id = 'final'").get() as { agent_meta: string }).agent_meta);
    expect(meta).toMatchObject({ turnCostUsd: 2, turnCostIsEstimate: true, model: 'keep-model', userTurnCost: { amount: 3 } });
    // The next real user begins a new round, including for same-millisecond rows.
    insertCostMessage(sqlite, { id: 'next-user', role: 'user', createdAt: 4 });
    insertCostMessage(sqlite, { id: 'next-answer', role: 'assistant', createdAt: 4 });
    expect((await readPriorUserRoundCost('s1', 'next-answer')).money).toBeNull();
    expect((await refreshMediaUserTurnCost(db, 's1', 'user'))?.clientId).toBe('final');
  });

  it('projects media-only responses without inventing a chat segment price and ignores clear/rewind', async () => {
    const { sqlite, db } = fixture();
    insertCostMessage(sqlite, { id: 'user', role: 'user', createdAt: 10, agentMeta: { mediaCosts: [actual(0.75)] } });
    expect(await refreshMediaUserTurnCost(db, 's1', 'user')).toBeNull();
    insertCostMessage(sqlite, { id: 'answer', role: 'assistant', createdAt: 11 });
    expect(await refreshMediaUserTurnCost(db, 's1', 'user')).toMatchObject({
      clientId: 'answer', userTurnMoney: actual(0.75), userTurnCostIsEstimate: false,
    });
    const meta = JSON.parse((sqlite.prepare("SELECT agent_meta FROM messages WHERE id = 'answer'").get() as { agent_meta: string }).agent_meta);
    expect(meta.turnCost).toBeUndefined();
    sqlite.prepare("UPDATE messages SET rewind_at = 12 WHERE id = 'user'").run();
    expect(await captureMediaUserTurn(db, 's1')).toBeNull();
    expect(await refreshMediaUserTurnCost(db, 's1', 'user')).toBeNull();
    sqlite.prepare('UPDATE messages SET rewind_at = NULL').run();
    sqlite.prepare('UPDATE sessions SET cleared_at = 10').run();
    expect(await captureMediaUserTurn(db, 's1')).toBeNull();
    expect(await refreshMediaUserTurnCost(db, 's1', 'user')).toBeNull();
  });
});
