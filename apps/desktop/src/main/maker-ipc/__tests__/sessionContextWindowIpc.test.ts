import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ScriptTarget, transpileModule } from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { dbToMakerAgentKind } from '../../../shared/agentKindConversion.js';
import { normalizeSessionContextWindowBoundsRoute } from '../../../shared/sessionContextWindowBounds.js';
import { MAX_CONTEXT_WINDOW_BUDGET, MIN_CONTEXT_WINDOW_BUDGET } from '../../../shared/sessionContextWindowBudget.js';
import { contextWindowBudgetSettledElsewhere } from '../../maker-host/sessionContextBudgetCore.js';
import { MAKER_INVOKE } from '../channels.js';
import { resolveRemoteSessionContextWindowBounds } from '../sessionContextWindowControl.js';

const register = readFileSync(resolve(__dirname, '../register.ts'), 'utf8').replace(/\r\n?/g, '\n');
const start = register.indexOf('  ipcMain.handle(\n    MAKER_INVOKE.SET_CONTEXT_WINDOW_BUDGET,');
const end = register.indexOf('  ipcMain.handle(MAKER_INVOKE.SET_EFFORT,', start);
const adapter = transpileModule(register.slice(start, end), { compilerOptions: { target: ScriptTarget.ES2022 } }).outputText;

function setup(remote = false) {
  const handlers = new Map<string, (event: unknown, session: string, value: unknown) => Promise<unknown>>();
  let owner = 1;
  const updateSessionInDb = vi.fn();
  const admit = vi.fn();
  const assertReviewSettingsUnlocked = vi.fn();
  const assertTrustedAppRendererEvent = vi.fn();
  const resolveSessionContextWindowBounds = vi.fn((value: unknown) => value);
  const readDeviceProviderViews = vi.fn(async () => [{
    id: 'provider', routing: { pi: {} },
    models: { pi: [{ id: 'model', contextWindow: 400_000, contextWindowMax: 1_000_000, contextWindowVerified: true }] },
  }]);
  const select = {
    from: () => select,
    where: () => select,
    limit: () => [{ agentKind: 'pi', model: 'model', providerId: 'provider', agentDeviceId: remote ? 'other' : null }],
  };
  const deps = {
    ipcMain: { handle: handlers.set.bind(handlers) }, MAKER_INVOKE,
    isDeviceLinkInvoke: () => remote, assertTrustedAppRendererEvent, assertReviewSettingsUnlocked,
    throwIpcError: (code: string) => { throw new Error(code); },
    captureSessionRuntimeControlOwnerEpoch: () => owner,
    sessionRuntimeControlOwnerEpochMatches: (expected: number) => expected === owner,
    captureSharedTaskSettingGuard: () => Object.assign(vi.fn(), { admit }),
    MAX_CONTEXT_WINDOW_BUDGET, MIN_CONTEXT_WINDOW_BUDGET, updateSessionInDb,
    getDbClient: () => ({ drizzle: { select: () => select } }), sessions: {}, eq: vi.fn(),
    normalizeSessionContextWindowBoundsRoute, dbToMakerAgentKind, getSessionProvider: () => null,
    readSessionContextWindowBudget: () => 200_000, isSessionContextWindowBudgetCustomized: () => true,
    contextWindowBudgetSettledElsewhere, resolveSessionContextWindowBounds, resolveRemoteSessionContextWindowBounds,
    getActiveCatalog: () => ({}), remoteBackgroundInvoke: vi.fn(), readDeviceProviderViews, log: { warn: vi.fn() },
  };
  new Function(...Object.keys(deps), adapter)(...Object.values(deps));
  return {
    get: (route?: unknown) => handlers.get(MAKER_INVOKE.GET_CONTEXT_WINDOW_BOUNDS)!({}, 's', route),
    set: (value: unknown) => handlers.get(MAKER_INVOKE.SET_CONTEXT_WINDOW_BUDGET)!({}, 's', value),
    changeOwner: () => { owner += 1; }, readDeviceProviderViews, assertReviewSettingsUnlocked,
    updateSessionInDb, resolveSessionContextWindowBounds, assertTrustedAppRendererEvent, admit,
  };
}

describe('task window IPC', () => {
  it('reads the displayed route and commits only integer budgets and resets', async () => {
    const h = setup();
    expect(await h.get({ agent: 'codex', providerId: 'next', model: 'new' })).toMatchObject({
      agent: 'codex', providerId: 'next', modelId: 'new', budget: 200_000, budgetCustomized: true,
    });
    await expect(h.set(99.5)).rejects.toThrow('INVALID_PARAMS');
    await h.set(50_000);
    await h.set(null);
    expect(h.assertTrustedAppRendererEvent).toHaveBeenCalledTimes(4);
    expect(h.updateSessionInDb.mock.calls).toEqual([
      ['s', { contextWindowBudget: 50_000 }], ['s', { contextWindowBudget: null }],
    ]);
  });

  it('uses the execution device catalog, never a local same-name provider', async () => {
    const h = setup(true);
    expect(await h.get()).toMatchObject({ budget: 200_000, maxWindow: 1_000_000, defaultWindow: 400_000 });
    expect(h.readDeviceProviderViews).toHaveBeenCalledWith(expect.any(Function), 'other');
    expect(h.resolveSessionContextWindowBounds).not.toHaveBeenCalled();
    h.readDeviceProviderViews.mockRejectedValueOnce(new Error('offline'));
    expect(await h.get()).toBeNull();
  });

  it('drops late reads and refuses writes across owner changes', async () => {
    const h = setup(true);
    h.readDeviceProviderViews.mockImplementationOnce(async () => { h.changeOwner(); return []; });
    expect(await h.get()).toBeNull();
    h.assertReviewSettingsUnlocked.mockImplementationOnce(h.changeOwner);
    await expect(h.set(100_000)).rejects.toThrow('PRECONDITION_FAILED');
    expect(h.admit).not.toHaveBeenCalled();
    expect(h.updateSessionInDb).not.toHaveBeenCalled();
  });
});
