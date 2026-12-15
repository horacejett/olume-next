import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { eq, getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { ScriptTarget, transpileModule } from 'typescript';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createCompanionHomeRegistry } from '../../companion-cloud/homes.js';
import { sessions, botSessionLinks, botProfiles } from '../../localDb/schema.js';
import { throwIpcError } from '../../utils/ipcValidate.js';
import { isIpcError } from '../../../shared/ipc-errors.js';
import { runSchedulerQueuedPreparation } from '../schedulerQueuedPreparation.js';
import { canContinueContextRecovery, type ContextOverflowRolloverDeps } from '../contextOverflowRollover.js';
import {
  botSessionInputBlockReason,
  isShadowedCompanionCanonical,
  SHADOWED_COMPANION_INPUT_MESSAGE,
} from '../botSessionInputGuard.js';

describe('Bot task input guard', () => {
  it('does not affect ordinary Cindy tasks', () => {
    expect(
      botSessionInputBlockReason({ source: 'desktop', role: null, profileStatus: null }),
    ).toBeNull();
  });

  it('blocks a canonical task while its Bot is paused', () => {
    expect(
      botSessionInputBlockReason({ source: 'bot', role: 'canonical', profileStatus: 'paused' }),
    ).toContain('未启用');
  });

  it('keeps archived history read-only even after the Bot resumes', () => {
    expect(
      botSessionInputBlockReason({ source: 'bot', role: 'history', profileStatus: 'active' }),
    ).toContain('只读');
  });

  it('fails closed when a Bot task loses its ownership link', () => {
    expect(
      botSessionInputBlockReason({ source: 'bot', role: null, profileStatus: null }),
    ).toContain('归属信息不完整');
  });
});

describe('shadowed companion guard', () => {
  const shadowed = (botId: string) => botId === 'bot_mia';
  it.each(['canonical', 'thread'])('blocks the %s task of a demoted copy', (role) => {
    expect(isShadowedCompanionCanonical({ role, botId: 'bot_mia' }, shadowed)).toBe(
      true,
    );
    expect(isShadowedCompanionCanonical({ role: 'delegation', botId: 'bot_mia' }, shadowed)).toBe(
      false,
    );
    expect(isShadowedCompanionCanonical({ role, botId: 'bot_other' }, shadowed)).toBe(
      false,
    );
    expect(isShadowedCompanionCanonical(null, shadowed)).toBe(false);
  });
});

// 发送、插话与溢出重放是 register.ts 内部闭包。沿用同目录的转译夹具，执行真实查询与发送前的检查。
const source = readFileSync(new URL('../register.ts', import.meta.url), 'utf8');
function closure(start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to <= from) throw new Error('未找到发送入口');
  return source.slice(from, to);
}
const compiled = transpileModule([
  closure('const sendToAgentAccepted: typeof', 'prepareBotSessionForImSendHolder ='),
  closure('const steerToAgentAccepted = async', 'const trustedDesktopSteerText ='),
  closure('const readContextRecoverySession = async', 'contextOverflowRolloverHolder = createContextOverflowRollover('),
  'return { send: sendToAgentAccepted, steer: steerToAgentAccepted, getSessionRow: readContextRecoverySession,',
  closure('replayUserMessage: async (sessionId,', 'withSessionLock: withSendToSessionLock,'),
  '};',
].join('\n'), { compilerOptions: { target: ScriptTarget.ES2022 } }).outputText;

function localInputs() {
  const sqlite = new Database(':memory:');
  onTestFinished(() => { sqlite.close(); });
  const sessionColumns = Object.values(getTableColumns(sessions)).map(column => `"${column.name}"`);
  sqlite.exec(`
    CREATE TABLE sessions(${sessionColumns.join(', ')});
    CREATE TABLE bot_profiles(id TEXT PRIMARY KEY, status TEXT, hidden_at INTEGER);
    CREATE TABLE bot_session_links(session_id TEXT PRIMARY KEY, bot_id TEXT, role TEXT, archived_at INTEGER);
    INSERT INTO sessions(id,source) VALUES ('root','bot'),('topic','bot'),('ordinary','desktop'),('child','bot'),('old','bot');
    UPDATE sessions SET status='active', working_dir='/fixture', agent_kind='codex';
    INSERT INTO bot_profiles VALUES ('mia','active',NULL);
    INSERT INTO bot_session_links(session_id,bot_id,role) VALUES ('root','mia','canonical'),('topic','mia','thread'),('child','mia','delegation'),('old','mia','history');
  `);
  const db = drizzle(sqlite);
  const homes = createCompanionHomeRegistry();
  const deliver = vi.fn(async () => ({ accepted: true }));
  const prepareProject = vi.fn(async () => {});
  const owner = { generation: 1, clientEpoch: 1 };
  const normalize = vi.fn(async () => 'message');
  const prepareVision = vi.fn(async () => {});
  const noop = () => undefined;
  const runtime = {
    isTurnRunning: () => true, getTurnGeneration: () => 1,
    capabilities: { sameTurnSteer: { supported: true } },
    steer: async (_text: string, opts: { beforeProviderStart?: () => Promise<void> }) => {
      await prepareVision();
      await opts.beforeProviderStart?.();
      deliver();
    },
  };
  const deps = {
    getDbClient: () => ({ drizzle: db }), sessions, botProfiles, botSessionLinks, eq,
    getCurrentDbClientSnapshot: () => ({ client: { drizzle: db }, clientEpoch: owner.clientEpoch }),
    captureDataOwnerBroadcastScope: () => owner.generation,
    isDataOwnerBroadcastScopeCurrent: (generation: number) => generation === owner.generation,
    botSessionInputBlockReason, isShadowedCompanionCanonical, isCompanionShadowed: homes.isShadowed,
    SHADOWED_COMPANION_INPUT_MESSAGE, throwIpcError, isIpcError,
    agentPrewarmer: { markUsed: noop }, isProvisionalSession: noop, cindyMakeManager: { isTaskPreparing: noop },
    assertReviewExternalInputAllowed: noop, reconcileBotModelRoute: noop, refreshBotCapabilityEpochBeforeSend: noop,
    maker: { getSession: () => runtime, getSessionMeta: async () => null },
    withSendToSessionLock: (_id: string, run: () => Promise<void>) => run(),
    assertCindyMakeSessionAvailable: noop, CINDY_MAKE_SESSION_SOURCE: 'make', isDeviceLinkInvoke: noop,
    inputCoordinator: { isExecutionPaused: noop }, runSchedulerQueuedPreparation, schedulerQueuedPromptPreparations: new Map(),
    withCindyMakeProjectUse: async (_dir: string, _cwd: string, run: () => Promise<void>) => {
      await prepareProject();
      return run();
    },
    buildCreateOptsWithStderr: () => ({ extraDirs: [], writableDirs: [] }), dbToMakerAgentKind: noop,
    canContinueContextRecovery, isHeadlessGhostSetupTurn: noop, bindingStore: { findByTarget: noop },
    restoreAutoReviewUserIntent: noop, readAutoReviewHistory: noop, readAutoReviewUserText: noop,
    persistedUserContentToWireMessage: (value: string) => value,
    PI_CACHE_RECOVERY_EXPECTATION: Symbol(), INHERITED_CAPABILITY_SELECTION: Symbol(),
    app: { getPath: noop }, sendToAgentAcceptedUnlocked: deliver,
    log: { info: noop, warn: noop, debug: noop }, prepareUserMessageForAgent: normalize,
    summarizeIpcUserMessage: noop, shouldPrependMobileClientPromptNote: noop, restoreAutoReviewSteerIntent: noop,
    readWireSourceDevice: noop, assertRemoteInputClearNotInFlight: noop,
    readRemoteInputClearBoundaryPrecondition: () => ({ present: false }),
    assertCurrentInputGeneration: noop, readExpectedInputGeneration: noop,
    noteInteractionRouteSteer: noop, publishUiSessionIntervention: noop,
    MCP_APP_MESSAGE_GUARD: Symbol(), MAIN_OWNED_SEND_CONTEXT: Symbol(), AUTO_REVIEW_SOURCE_CONTENT: Symbol(),
    AUTO_REVIEW_DELEGATED_CONTINUATION: Symbol(), AUTO_REVIEW_USER_INTENT: Symbol(),
  };
  interface LocalInputs extends Pick<ContextOverflowRolloverDeps, 'getSessionRow' | 'replayUserMessage'> {
    send(id: string, text: string): Promise<void>;
    steer(id: string, text: string, opts?: { beforeProviderStart(): Promise<void> }): Promise<void>;
  }
  const inputs = new Function(...Object.keys(deps), compiled)(...Object.values(deps)) as LocalInputs;
  return { ...inputs, homes, deliver, normalize, prepareVision, prepareProject, owner };
}

describe('本机伙伴发送入口', () => {
  it('迁出后不重建或重放主对话和话题，普通任务与独立委派保留，迁回恢复', async () => {
    const h = localInputs();
    const replay = (id: string) => h.replayUserMessage(id, 'repeat', undefined, { signal: new AbortController().signal });
    h.homes.setPersistedShadows(['mia']);
    for (const id of ['root', 'topic']) {
      await expect(replay(id)).resolves.toEqual({ accepted: false });
      await expect(h.getSessionRow(id)).resolves.toBeNull();
    }
    expect(h.deliver).not.toHaveBeenCalled();
    for (const id of ['ordinary', 'child']) await expect(replay(id)).resolves.toEqual({ accepted: true });
    h.homes.setPersistedShadows([]);
    await expect(replay('topic')).resolves.toEqual({ accepted: true });
    await expect(replay('old')).resolves.toEqual({ accepted: false });
    expect(h.deliver).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])('重放准备期间迁出不再投递，历史续接 %s', async (history) => {
    const h = localInputs();
    const replay = () => h.replayUserMessage('root', 'continue', undefined, history ? {
      continueFromHistory: true, sourceUserContent: 'source', sourceUserClientId: 'm1', sourceCapabilitySelectionText: 'source',
    } : { signal: new AbortController().signal });
    h.prepareProject.mockImplementationOnce(async () => { h.homes.setPersistedShadows(['mia']); });
    await expect(replay()).resolves.toEqual({ accepted: false });
    expect(h.deliver).not.toHaveBeenCalled();
    h.homes.setPersistedShadows([]);
    await expect(replay()).resolves.toEqual({ accepted: true });
  });

  it.each(['generation', 'clientEpoch'] as const)('重放时 %s 变化不向同 ID 的新会话投递', async (key) => {
    const h = localInputs();
    h.prepareProject.mockImplementationOnce(async () => { h.owner[key]++; });
    await expect(h.replayUserMessage('root', 'continue')).resolves.toEqual({ accepted: false });
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it('历史续接保持原有主对话边界，普通任务可续接，取消后不投递', async () => {
    const h = localInputs();
    const controller = new AbortController();
    const replay = (id: string) => h.replayUserMessage(id, 'continue', undefined, {
      signal: controller.signal, continueFromHistory: true, sourceUserContent: 'source',
      sourceUserClientId: 'm1', sourceCapabilitySelectionText: 'source',
    });
    for (const id of ['child', 'topic']) await expect(replay(id)).resolves.toEqual({ accepted: false });
    await expect(replay('ordinary')).resolves.toEqual({ accepted: true });
    h.prepareProject.mockImplementationOnce(async () => { controller.abort(); });
    await expect(replay('root')).resolves.toEqual({ accepted: false });
    expect(h.deliver).toHaveBeenCalledTimes(1);
  });

  it.each(['send', 'steer'] as const)('迁出后 %s 拒绝已打开的话题，允许普通任务和委派，迁回自动恢复', async (method) => {
    const h = localInputs();
    const send = (id: string) => h[method](id, 'continue');
    await send('topic');
    h.homes.setPersistedShadows(['mia']);
    for (const id of ['topic', 'root']) await expect(send(id)).rejects.toThrow(SHADOWED_COMPANION_INPUT_MESSAGE);
    await expect(send('old')).rejects.toThrow('只读');
    expect(h.deliver).toHaveBeenCalledTimes(1);
    await send('ordinary');
    await send('child');
    h.homes.setPersistedShadows([]);
    await send('topic');
    expect(h.deliver).toHaveBeenCalledTimes(4);
  });

  it('插话准备期间迁出不投递，也不打断原轮次', async () => {
    const h = localInputs();
    h.normalize.mockImplementationOnce(async () => {
      h.homes.setPersistedShadows(['mia']);
      return 'message';
    });
    await expect(h.steer('topic', 'continue')).rejects.toThrow(SHADOWED_COMPANION_INPUT_MESSAGE);
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it('服务即将接收插话时仍复核主机', async () => {
    const h = localInputs();
    let checks = 0;
    await expect(h.steer('topic', 'continue', {
      async beforeProviderStart() {
        if (++checks === 2) h.homes.setPersistedShadows(['mia']);
      },
    })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining(SHADOWED_COMPANION_INPUT_MESSAGE) });
    expect(h.deliver).not.toHaveBeenCalled();
  });

  it('插话无额外回调时，视觉转换期间迁出也拒绝投递', async () => {
    const h = localInputs();
    h.prepareVision.mockImplementationOnce(async () => { h.homes.setPersistedShadows(['mia']); });
    await expect(h.steer('topic', 'continue')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(h.deliver).not.toHaveBeenCalled();
  });
});
