import { describe, expect, it } from 'vitest';

import { isRestorableQueuedMessage } from '../agentInputQueueSnapshots.js';

function queued(agentKind: 'claude-code' | 'codex' | 'pi' | 'acp') {
  return {
    clientId: 'client-1',
    text: 'continue',
    persistedContent: 'continue',
    chatMessage: { role: 'user', content: 'continue' },
    createOpts: { agentKind },
  };
}

describe('agent input queue snapshot restore', () => {
  it.each(['claude-code', 'codex', 'pi', 'acp'] as const)('accepts the %s agent kind', (agentKind) => {
    expect(isRestorableQueuedMessage(queued(agentKind))).toBe(true);
  });

  it('rejects an unknown agent kind', () => {
    expect(
      isRestorableQueuedMessage({ ...queued('pi'), createOpts: { agentKind: 'unknown' } }),
    ).toBe(false);
  });
});

// OLUME 补测恢复范围。不能把 Array.filter 的下标当成可恢复的调用来源。
it('只在默认和网络恢复范围接收 ACP，未知来源不能绕过筛选', () => {
  const acp = queued('acp');
  expect(isRestorableQueuedMessage(acp, 'network-recovery')).toBe(true);
  expect(isRestorableQueuedMessage({ ...acp, clientId: '' }, 'network-recovery')).toBe(false);
  expect(Reflect.apply(isRestorableQueuedMessage, undefined, [acp, 1])).toBe(false);
});
