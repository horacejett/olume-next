/** 置顶归档是整理动作；既有摘要补齐不能把归档内容自动发送给模型。 */
import { afterEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  db: vi.fn(() => {
    throw new Error('DB_ACCESSED');
  }),
  maker: vi.fn(() => {
    throw new Error('MAKER_ACCESSED');
  }),
  utility: vi.fn(),
  chain: vi.fn(() => ({ source: 'auto' })),
}));
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }));
vi.mock('../../localDb/client/current.js', () => ({ getDbClient: h.db }));
vi.mock('../../maker-host/index.js', () => ({ getMaker: h.maker }));
vi.mock('../../maker-host/model-route-guard-live.js', () => ({
  isAgentOneShotRouteDisabled: vi.fn(),
}));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => 'synthetic-owner',
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../utility-model/oneShotCandidates.js', () => ({
  agentSupportsOneShot: vi.fn(),
  requestUtilityText: h.utility,
}));
vi.mock('../../utility-model/resolveAuxiliaryModelChain.js', () => ({
  getEffectiveAuxiliaryModelChain: h.chain,
  getEffectiveAuxiliaryModelChainSnapshot: () => 'synthetic-chain',
}));
vi.mock('../../device-link/broadcast-tap.js', () => ({
  captureDataOwnerBroadcastScope: () => null,
  isDataOwnerBroadcastScopeCurrent: () => true,
  tapWindowBroadcast: vi.fn(),
}));

import { maybeGenerateSessionTaskSummary, setPinnedSectionCardMode } from '../../sessionTaskSummary';

afterEach(() => setPinnedSectionCardMode(false));

it.each([false, true])(
  'Given 只读归档 When 置顶摘要触发（卡片=%s） Then 不读历史、不配置或调用模型',
  async (cardMode) => {
    // 切换卡片触发的全局回填以独立的不可访问 DB 结束；本例只观察归档任务入口。
    setPinnedSectionCardMode(cardMode);
    vi.clearAllMocks();
    await maybeGenerateSessionTaskSummary('legacy-olume-' + 'd'.repeat(32), { force: true });
    expect(h.db).not.toHaveBeenCalled();
    expect(h.chain).not.toHaveBeenCalled();
    expect(h.maker).not.toHaveBeenCalled();
    expect(h.utility).not.toHaveBeenCalled();
  },
);
