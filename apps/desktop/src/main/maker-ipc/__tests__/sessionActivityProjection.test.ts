import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { projectSessionActivity, type SessionActivitySnapshot } from '@cindy/maker-shared/session-activity';
import {
  createCanonicalSessionActivityBatchReader,
  createSessionActivityReader,
  readCanonicalSessionActivity,
  type PersistedSessionActivityFacts,
} from '../sessionActivityProjection.js';

const { getDbClient, snapshots } = vi.hoisted(() => ({
  getDbClient: vi.fn(),
  snapshots: vi.fn<() => SessionActivitySnapshot[]>(() => []),
}));

vi.mock('../../agent-island/service.js', () => ({
  getAgentIslandService: () => ({
    getSessionActivitySnapshots: snapshots,
    getSessionActivitySnapshot: () => null,
  }),
}));
vi.mock('../../localDb/client/current.js', () => ({ getDbClient }));

function facts(
  patch: Partial<PersistedSessionActivityFacts> = {},
): PersistedSessionActivityFacts {
  return {
    status: 'active',
    title: '任务',
    startedAt: null,
    endedAt: null,
    clearedAt: null,
    ...patch,
  };
}

function setup(opts?: {
  live?: ReturnType<typeof projectSessionActivity> | null;
  persisted?: PersistedSessionActivityFacts | null;
  terminal?: { status: 'error'; createdAt?: number };
  turnRunning?: boolean;
}) {
  const deps = {
    getLiveSnapshot: vi.fn(() => opts?.live ?? null),
    getPersistedFacts: vi.fn(async () =>
      opts && 'persisted' in opts ? (opts.persisted ?? null) : facts(),
    ),
    getLatestTerminal: vi.fn(async () => opts?.terminal),
    isTurnRunning: vi.fn(() => opts?.turnRunning === true),
  };
  return { deps, read: createSessionActivityReader(deps) };
}

describe('canonical session activity reader', () => {
  it('uses the live Agent Island snapshot without consulting cold storage', async () => {
    const live = projectSessionActivity({
      sessionId: 'live',
      recordStatus: 'active',
      source: 'live',
      livePhase: 'needs-interaction',
      startedAtMs: 10,
      lastActivityAtMs: 20,
      currentActionSummary: '等待用户确认',
      attention: true,
    });
    const { deps, read } = setup({ live });

    await expect(read('live')).resolves.toBe(live);
    expect(deps.getPersistedFacts).not.toHaveBeenCalled();
    expect(deps.getLatestTerminal).not.toHaveBeenCalled();
  });

  it('projects a durable normal completion, record lifecycle and title workflow', async () => {
    const { read } = setup({
      persisted: facts({
        status: 'archived',
        title: '🚧#2804 会话控制面 · 待bot',
        startedAt: 100,
        endedAt: 200,
      }),
    });

    await expect(read('completed')).resolves.toMatchObject({
      sessionId: 'completed',
      recordStatus: 'archived',
      phase: 'completed',
      source: 'persisted',
      startedAtMs: 100,
      lastActivityAtMs: 200,
      currentActionSummary: '上次运行已正常结束',
      attention: false,
      workflow: {
        key: 'awaiting-bot',
        label: '待bot',
        waitingOn: 'automation',
      },
    });
  });

  it('projects an error terminal without exposing its persisted body', async () => {
    const { deps, read } = setup({
      persisted: facts({ startedAt: 100, endedAt: 150, clearedAt: 80 }),
      terminal: { status: 'error', createdAt: 175 },
    });

    await expect(read('failed')).resolves.toMatchObject({
      phase: 'error',
      lastActivityAtMs: 175,
      currentActionSummary: '上次运行出错',
      attention: true,
    });
    expect(deps.getLatestTerminal).toHaveBeenCalledWith('failed', 80);
  });

  it('marks a started turn beyond every durable close boundary as interrupted', async () => {
    const { read } = setup({
      persisted: facts({ startedAt: 300, endedAt: 200, clearedAt: 250 }),
    });

    await expect(read('interrupted')).resolves.toMatchObject({
      phase: 'error',
      startedAtMs: 300,
      lastActivityAtMs: 300,
      currentActionSummary: '上次运行未正常结束',
      attention: true,
    });
  });

  it('keeps a deleted task idle even with an unmatched persisted start', async () => {
    const { read } = setup({
      persisted: facts({ status: 'deleted', startedAt: 301, endedAt: 300 }),
    });

    await expect(read('deleted')).resolves.toMatchObject({
      recordStatus: 'deleted',
      phase: 'idle',
      currentTurnActive: false,
      attention: false,
      currentActionSummary: null,
    });
  });

  it('does not read a turn that is still running as an interrupted one', async () => {
    const { read } = setup({
      persisted: facts({ startedAt: 300, endedAt: 200, clearedAt: 250 }),
      turnRunning: true,
    });

    await expect(read('working')).resolves.toMatchObject({
      phase: 'running',
      currentTurnActive: true,
      currentActionSummary: null,
      attention: false,
    });
  });

  it('keeps the durable error in phase while the newer turn is active', async () => {
    const { read } = setup({
      persisted: facts({ startedAt: 300, endedAt: 200, clearedAt: 250 }),
      terminal: { status: 'error', createdAt: 260 },
      turnRunning: true,
    });

    await expect(read('working')).resolves.toMatchObject({
      phase: 'error',
      currentTurnActive: true,
      currentActionSummary: '上次运行出错',
    });
  });

  it('does not resurrect terminal state from before the clear boundary', async () => {
    const { deps, read } = setup({
      persisted: facts({
        status: 'deleted',
        title: '任务 · 等待外部系统',
        startedAt: 100,
        endedAt: 150,
        clearedAt: 200,
      }),
    });

    await expect(read('cleared')).resolves.toMatchObject({
      recordStatus: 'deleted',
      phase: 'idle',
      attention: false,
      currentActionSummary: null,
      workflow: { key: 'title:等待外部系统' },
    });
    expect(deps.getLatestTerminal).toHaveBeenCalledWith('cleared', 200);
  });

  it('fails closed to an idle fallback when the session row disappears', async () => {
    const { read } = setup({ persisted: null });
    await expect(read('missing')).resolves.toMatchObject({
      sessionId: 'missing',
      phase: 'idle',
      source: 'fallback',
    });
  });
});

describe('收件箱活动读取', () => {
  it('同批只读取一次实时快照，忽略未授权的活动，冷任务仅使用本批时间和运行状态', async () => {
    const live = projectSessionActivity({ sessionId: 'live', livePhase: 'needs-interaction' });
    const outside = projectSessionActivity({ sessionId: 'outside', title: '不可见', livePhase: 'running' });
    snapshots.mockClear().mockReturnValueOnce([live, outside]);
    const rows = new Map([
      ['live', facts()],
      ['cold', facts({ startedAt: 300, clearedAt: 250 })],
    ]);
    const terminal = vi.fn(async () => undefined);
    const running = vi.fn(async () => true);
    const read = createCanonicalSessionActivityBatchReader(rows, terminal, running);

    await expect(read('live')).resolves.toBe(live);
    await expect(read('outside')).resolves.toMatchObject({ phase: 'idle', source: 'fallback' });
    await expect(read('cold')).resolves.toMatchObject({ phase: 'running', currentTurnActive: true });
    expect(snapshots).toHaveBeenCalledOnce();
    expect(terminal).toHaveBeenCalledExactlyOnceWith('cold', 250);
    expect(running).toHaveBeenCalledExactlyOnceWith('cold');
    expect(getDbClient).not.toHaveBeenCalled();
  });

  it('运行检查失败后可重试，未注入检查的下一批不继承旧任务状态', async () => {
    const rows = new Map([['task', facts({ startedAt: 300 })]]);
    const terminal = vi.fn(async () => undefined);
    const running = vi.fn(async () => true).mockRejectedValueOnce(new Error('状态不可用'));
    const read = createCanonicalSessionActivityBatchReader(rows, terminal, running);
    await expect(read('task')).rejects.toThrow('状态不可用');
    await expect(read('task')).resolves.toMatchObject({ phase: 'running' });
    const next = createCanonicalSessionActivityBatchReader(rows, terminal);
    await expect(next('task')).resolves.toMatchObject({ phase: 'error', currentTurnActive: false });
  });

  it('工作树筹备中使用公开摘要，归档后不再给出筹备状态', async () => {
    const { deps } = setup({ persisted: facts() });
    const read = createSessionActivityReader({
      ...deps,
      getProvisioningSnapshot: () => ({ status: 'provisioning', stage: 'queued', startedAt: 30 }),
    });
    await expect(read('draft')).resolves.toMatchObject({
      phase: 'provisioning', source: 'live', currentActionSummary: '排队等待创建 worktree',
    });
    expect(deps.getLatestTerminal).not.toHaveBeenCalled();
    deps.getPersistedFacts.mockResolvedValue(facts({ status: 'archived' }));
    await expect(read('draft')).resolves.toMatchObject({ phase: 'idle', source: 'persisted' });
  });

  it('按当前数据库读取活动字段，清空前的失败和已忽略的错误不会复活', async () => {
    const sqlite = new Database(':memory:');
    onTestFinished(() => {
      sqlite.close();
      getDbClient.mockReset();
    });
    sqlite.exec(`CREATE TABLE sessions (id TEXT, status TEXT, title TEXT, active_turn_started_at INTEGER,
      last_turn_ended_at INTEGER, cleared_at INTEGER);
      CREATE TABLE messages (session_id TEXT, role TEXT, content TEXT, created_at INTEGER, rewind_at INTEGER);
      INSERT INTO sessions VALUES ('same', 'active', '标题', 50, 100, 120);
      INSERT INTO messages VALUES ('same', 'error', '不可见的错误', 110, NULL);`);
    getDbClient.mockReturnValue({ drizzle: drizzle(sqlite) });
    await expect(readCanonicalSessionActivity('missing')).resolves.toMatchObject({ source: 'fallback' });
    await expect(readCanonicalSessionActivity('same')).resolves.toMatchObject({ phase: 'idle' });
    sqlite.exec("INSERT INTO messages VALUES ('same', 'error', '不可见的错误', 150, NULL)");
    const activity = await readCanonicalSessionActivity('same');
    expect(activity).toMatchObject({ phase: 'error', lastActivityAtMs: 150 });
    expect(JSON.stringify(activity)).not.toContain('不可见的错误');
    sqlite.exec(`UPDATE messages SET content='{"dismissed":true}' WHERE created_at=150`);
    await expect(readCanonicalSessionActivity('same')).resolves.toMatchObject({ phase: 'idle' });
  });
});
