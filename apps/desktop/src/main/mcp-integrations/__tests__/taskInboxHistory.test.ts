import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createLiziMcpProviders, type HistoryRemoteDeps, type ToolCallAuthorizer } from '@cindy/mcps';
import { DL_HISTORY_QUERY_CHANNEL } from '@cindy/device-link';
import {
  assertRemoteBotInvocationAllowed, projectRemoteSessionResult, setRemoteBotSessionLookup,
} from '../../device-link/remoteBotSessionBoundary.js';
import { readRemoteBotSessionAccess, readRemoteBotSessionAccessBatch } from '../../localDb/ipc/botRemoteSessionAccess.js';
import { runDeviceLinkInvokeContext } from '../../device-link/invoke-context.js';
import { createTaskInboxFixture } from '../../localDb/__tests__/taskInboxFixture.js';
import { clearCurrentDbClient, getDbClient, setCurrentDbClient } from '../../localDb/client/current.js';
import { createDbClient } from '../../localDb/client/DbClient.js';
import { createDbClientForHandle } from '../../localDb/client/createDbClientForHandle.js';
import { registerHistoryQueryIpc } from '../../localDb/ipc/historyQuery.js';
import { createHistoryToolCallbacks } from '../historyToolCallbacks.js';
import type { LocalTaskInboxDeps } from '../taskInboxHistory.js';

const state = vi.hoisted(() => ({
  root: '', pending: false, blocked: false,
  handlers: new Map<string, (event: unknown, request: unknown) => Promise<unknown>>(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, fn: (event: unknown, request: unknown) => Promise<unknown>) => state.handlers.set(name, fn) },
}));
vi.mock('../../device-link/broadcast-tap.js', () => ({
  captureDataOwnerBroadcastScope: () => state.root,
  isDataOwnerBroadcastScopeCurrent: (owner: string) => owner === state.root,
}));
vi.mock('../../appSessionState.js', () => ({
  isAppSessionBoundaryPending: () => state.pending,
  ownerScopedUserDataPath: () => state.root,
}));
vi.mock('../../projectNotificationMuteStore.js', () => ({ isSessionProjectMutedSync: () => false }));
vi.mock('../../agent-island/service.js', () => ({ getAgentIslandService: () => null }));
vi.mock('../../scheduler-host/cindyGroupDeliveryStore.js', () => ({ readGroupRunDeliveries: () => () => undefined }));
// 只使用测试用内存连接和独立工作线程。禁止初始化应用的 SQLite 单例。
vi.mock('../../localDb/index.js', () => ({}));
vi.mock('../../localDb/chatHistoryReader.js', () => ({ getMessagesForHistory: vi.fn() }));
vi.mock('../../localDb/chatHistorySearch.js', () => ({}));

let raw: ReturnType<typeof createTaskInboxFixture>;
beforeEach(() => {
  state.root = mkdtempSync(path.join(tmpdir(), 'olume-task-read-'));
  state.pending = state.blocked = false;
  raw = createTaskInboxFixture();
  raw.exec(`
    INSERT INTO sessions (id, title, status, source, working_dir, created_at, updated_at, last_activity_at) VALUES
      ('caller', '入口', 'active', 'desktop', '/repo', 1, 2, 2),
      ('child', '核对工单', 'active', 'desktop', '/repo', 1, 3, 3),
      ('fork', '核对工单', 'active', 'desktop', '/repo', 1, 4, 4),
      ('remote-lead', '本机协作', 'active', 'desktop', '/repo', 1, 5, 5),
      ('bot', '同事', 'active', 'bot', NULL, 1, 6, 6),
      ('hidden', '不可见', 'active', 'bot', NULL, 1, 7, 7),
      ('review', '审查', 'active', 'review', '/repo', 1, 8, 8);
    UPDATE sessions SET parent_session_id = 'caller' WHERE id = 'fork';
    UPDATE sessions SET orca_remote_lead = 'other-device' WHERE id = 'remote-lead';
    INSERT INTO bot_profiles (id, status, hidden_at, display_name) VALUES
      ('active-bot', 'active', NULL, '同事'), ('hidden-bot', 'active', 1, '不可见');
    INSERT INTO bot_session_links (session_id, bot_id, role) VALUES
      ('bot', 'active-bot', 'canonical'), ('hidden', 'hidden-bot', 'canonical');
    INSERT INTO bot_delegations (parent_session_id, requesting_bot_id, child_session_id)
      VALUES ('caller', 'active-bot', 'child');
    PRAGMA query_only=ON;
  `);
  setCurrentDbClient(createDbClientForHandle({ db: raw }), 'owner');
});
afterEach(() => {
  clearCurrentDbClient();
  if (raw.open) raw.close();
  rmSync(state.root, { recursive: true, force: true });
  setRemoteBotSessionLookup(null);
  state.handlers.clear();
});

interface TestOptions extends LocalTaskInboxDeps {
  authorizeCall?: ToolCallAuthorizer;
  remote?: HistoryRemoteDeps;
}

function callbacks({ authorizeCall, ...taskInbox }: Omit<TestOptions, 'remote'> = {}) {
  return createHistoryToolCallbacks({
    authorizeCall: authorizeCall ?? (async () => ({ ok: true })),
    invokeRemote: vi.fn(),
    taskInbox,
    companionCloud: {
      getDb: getDbClient,
      getRuntime: () => null,
      isScopeCurrent: db => db === getDbClient(),
      isCallerBlocked: () => state.blocked,
    },
  });
}

// 复用上游 taskInboxTools.test.ts 的 SDK 内存传输，接入桌面实际鉴权和数据库回调。
async function call(sessionId: string, args: Record<string, unknown>, { remote, ...options }: TestOptions = {}) {
  const history = { ...callbacks(options), remote };
  const [provider] = createLiziMcpProviders({ enabled: ['cindy_helper'], xdtHelper: { history } });
  const config = provider?.toClaudeSdkConfig({ sessionId, agentKind: 'claude-code', workingDir: '/repo' });
  if (!config || typeof config !== 'object' || !('instance' in config) || !(config.instance instanceof McpServer)) {
    throw new Error('宿主未挂载 cindy_helper');
  }
  const server = config.instance;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'task-inbox-test', version: '1' });
  try {
    await Promise.all([server.connect(st), client.connect(ct)]);
    const result = await client.callTool({ name: 'call_tool', arguments: { name: 'list_tasks', args } });
    if (!Array.isArray(result.content) || typeof result.content[0]?.text !== 'string') throw new Error('未返回任务数据');
    return JSON.parse(result.content[0].text) as { tasks: { id: string }[]; nextCursor?: string };
  } finally {
    await client.close();
    await server.close();
  }
}

// integration。上游工具原测替换了读取回调，无法发现旧库列缺失或读完前授权变化。
// 最小输入为单条委派、同名分叉和一次账号或来访权限变化。
describe('MCP 只读任务收件箱', () => {
  it('旧表仅按委派关系匹配我的任务，不将同名任务和分叉当成派出', async () => {
    const counts = vi.fn(async () => ({ child: 2 }));
    const page = await call('caller', { scope: 'mine', query: '工单' }, { listQueuedCounts: counts });
    expect(page).toMatchObject({ ok: true, totalMatching: 1, tasks: [{ id: 'child', queuedCount: 2 }] });
    expect(counts).toHaveBeenCalledWith(['child']);
    expect(raw.pragma('query_only', { simple: true })).toBe(1);
  });

  it('数据库工作线程按旧库列映射任务并通过实际 MCP 游标翻页', async () => {
    const worker = await createDbClient({ transport: 'worker-thread', useInlineWorker: true, dbPath: ':memory:' });
    try {
      const tables = raw.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table'").pluck().all();
      for (const sql of tables) await worker.exec(String(sql));
      await worker.exec(`
        INSERT INTO sessions (id, title, status, source, created_at, updated_at) VALUES
          ('caller', '第一条', 'active', 'desktop', 1, 1),
          ('next', '第二条', 'active', 'desktop', 2, 2)
      `);
      await worker.exec('PRAGMA query_only=ON');
      setCurrentDbClient(worker, 'worker-owner');
      const first = await call('caller', { limit: 1 });
      expect(first).toMatchObject({ ok: true, totalMatching: 2, hasMore: true, tasks: [{ id: 'next' }] });
      expect(await call('caller', { cursor: first.nextCursor, limit: 1 })).toMatchObject({
        ok: true, tasks: [{ id: 'caller' }],
      });
    } finally {
      clearCurrentDbClient(worker);
      await worker.dispose();
    }
  });

  it('BOT 范围、未知会话和受限来访者不能扩大到全部任务', async () => {
    const restricted = {
      authorizeCall: async () => ({ ok: false as const, errorCode: 'PERMISSION_DENIED', message: '未获得账号级授权' }),
    };
    expect(await call('bot', { scope: 'all' })).toMatchObject({ ok: true, totalMatching: 5 });
    const page = await call('bot', { scope: 'all' }, restricted);
    expect(page).toMatchObject({ ok: true, ownershipScoped: true });
    expect(page.tasks.map(row => row.id).sort()).toEqual(['bot', 'child']);
    expect(await call('bot', { teammate_id: 'hidden-bot' }, restricted)).toMatchObject({ errorCode: 'HISTORY_SCOPE_DENIED' });
    const counts = vi.fn();
    expect(await call('unknown', { view: 'archived' }, { listQueuedCounts: counts })).toMatchObject({
      ok: true, view: 'archived', counts: { archived: 0 }, tasks: [],
    });
    expect(counts).not.toHaveBeenCalled();
    state.blocked = true;
    expect(await call('caller', { scope: 'all' })).toMatchObject({ ok: true, tasks: [{ id: 'caller' }] });
  });

  it('历史权限查询期间重新绑定同一数据库连接会使授权失效', async () => {
    const response = await call('caller', {}, {
      authorizeCall: async () => {
        setCurrentDbClient(getDbClient(), 'other-account');
        return { ok: true };
      },
    });
    expect(response).toMatchObject({ ok: false, errorCode: 'HOST_NOT_READY' });
    expect(response).not.toHaveProperty('tasks');
  });

  it('跨设备结果返回前调用者转为受限时，整页丢弃', async () => {
    const response = await call('caller', { device: 'other' }, {
      remote: {
        captureAccess: () => () => {},
        listDevices: async () => [{ deviceId: 'other', deviceName: '测试机', local: false, available: true }],
        query: async () => {
          state.blocked = true;
          return { ok: true, tasks: [{ id: 'other-task' }] };
        },
      },
    });
    expect(response).toMatchObject({ ok: false, errorCode: 'HISTORY_SCOPE_DENIED' });
    expect(response).not.toHaveProperty('groups');
  });

  it('读取队列期间若同一连接重新绑定账号或权限收窄，丢弃已读结果', async () => {
    const rebinding = await call('caller', {}, {
      listQueuedCounts: async () => { setCurrentDbClient(getDbClient(), 'next-owner'); return null; },
    });
    expect(rebinding).toMatchObject({ ok: false, errorCode: 'HOST_NOT_READY' });
    expect(rebinding).not.toHaveProperty('tasks');
    const blocked = await call('caller', {}, {
      listQueuedCounts: async () => { state.blocked = true; return null; },
    });
    expect(blocked).toMatchObject({ ok: false, errorCode: 'HISTORY_SCOPE_DENIED' });
  });

  it('切换期禁止读取，内部异常不回传路径，恢复后可以重试', async () => {
    const history = callbacks();
    state.pending = true;
    await expect(history.resolveCallerTaskOwner?.({ callerSessionId: 'caller' })).resolves.toMatchObject({ errorCode: 'HOST_NOT_READY' });
    state.pending = false;
    const failed = await call('caller', {}, { listQueuedCounts: async () => { throw new Error(state.root); } });
    expect(failed).toMatchObject({ ok: false, errorCode: 'INTERNAL' });
    expect(JSON.stringify(failed)).not.toContain(state.root);
    expect(await call('caller', { query: '本机协作' })).toMatchObject({ tasks: [{ id: 'remote-lead' }] });
  });

  it('同账号来源机强制隐藏远程主控和不可见 BOT，拒绝覆盖可见性及再次转发', async () => {
    registerHistoryQueryIpc();
    const handler = state.handlers.get(DL_HISTORY_QUERY_CHANNEL)!;
    setRemoteBotSessionLookup(readRemoteBotSessionAccess, readRemoteBotSessionAccessBatch);
    // 与 dispatch 的发送路径一致，来源机在读取前、交付前及交付结果中分别检查可见性。
    const invoke = async (args: Record<string, unknown>) => {
      const channel = DL_HISTORY_QUERY_CHANNEL;
      const request = { tool: 'list_tasks', args };
      await assertRemoteBotInvocationAllowed([request], channel);
      const result = await runDeviceLinkInvokeContext(
        { controllerDeviceId: 'owner', channel },
        () => handler({}, request),
      );
      await assertRemoteBotInvocationAllowed([request], channel);
      return projectRemoteSessionResult(channel, result);
    };
    await expect(handler({}, { tool: 'list_tasks', args: {} })).rejects.toThrow('authorized device link');
    const page = await invoke({});
    expect(page).toMatchObject({ ok: true, totalMatching: 4 });
    expect(JSON.stringify(page)).not.toMatch(/remote-lead|hidden|review/);
    await expect(invoke({ origin_session_id: 'caller' })).resolves.toMatchObject({
      ok: true, totalMatching: 1, tasks: [{ id: 'child' }],
    });
    const remote: HistoryRemoteDeps = {
      captureAccess: () => () => {},
      listDevices: async () => [{ deviceId: 'studio', deviceName: '测试机', local: false, available: true }],
      query: async (_deviceId, tool, args) => {
        expect(tool).toBe('list_tasks');
        return await invoke(args) as Record<string, unknown>;
      },
    };
    expect(await call('caller', { device: 'studio', origin_session_id: 'caller' }, { remote })).toMatchObject({
      ok: true, partial: false, groups: [{ ok: true, tasks: [{ id: 'studio::child' }] }],
    });
    await expect(invoke({ teammate_id: 'hidden-bot' })).rejects.toThrow('[NOT_FOUND]');
    await expect(invoke({ query: '不存在的工单' })).resolves.toMatchObject({
      queryMatched: false, tasks: [], recentInView: expect.any(Array),
    });
    await expect(invoke({ remoteVisibleOnly: false })).resolves.toMatchObject({ errorCode: 'INVALID_ARGS' });
    await expect(invoke({ device: 'all' })).rejects.toThrow('cannot forward');
  });
});
