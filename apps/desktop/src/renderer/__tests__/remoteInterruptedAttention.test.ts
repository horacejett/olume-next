import { describe, expect, it, vi } from 'vitest';
import {
  projectSidebarSessionActivity,
  resolveSidebarRightStatus,
} from '../features/cc-agent/sidebar/sidebarRightStatus';
import { resolveCollapsedAttention } from '../features/cc-agent/sidebar/projectCollapsedAttention';

const awaitingAnswer = vi.hoisted(() => new Set<string>());
vi.mock('@/hooks/usePendingAlertAttention', () => ({
  isInterruptedAwaitingAnswer: (sessionId: string) => awaitingAnswer.has(sessionId),
}));

const interruption = {
  status: 'active',
  activeTurnStartedAt: 1000,
  interruptedTurnStartedAt: 1000,
  lastTurnEndedAt: 900,
};

describe('persisted interruption on remote Desktop', () => {
  it('keeps the red dot after reading without relying on the local notification store', () => {
    const input = {
      sessionId: 'remote',
      interruption,
      attentionKind: undefined,
      isUrgentFromContext: false,
      isRunning: false,
      hasAttentionNotification: false,
    };
    expect(resolveSidebarRightStatus(projectSidebarSessionActivity(input))).toBe('error');
    expect(
      resolveSidebarRightStatus(
        projectSidebarSessionActivity({
          ...input,
          interruption: { ...interruption, lastTurnEndedAt: 1000 },
        }),
      ),
    ).toBe('time');
  });

  it('exposes an older interrupted child in collapsed projects and automation groups', () => {
    const input = {
      sessions: [{ id: 'old', ...interruption }, { id: 'new' }],
      runningSessionIds: new Set<string>(),
      notifications: new Set<string>(),
      attentionKinds: new Map(),
      urgentSessionIds: new Set<string>(),
      remotePhaseOf: () => undefined,
    };
    expect(resolveCollapsedAttention(input)).toEqual({ tone: 'error', errorSessionIds: ['old'] });
    expect(
      resolveCollapsedAttention({
        ...input,
        sessions: [{ id: 'old', ...interruption, lastTurnEndedAt: 1000 }],
      }),
    ).toEqual({ tone: null, errorSessionIds: [] });
  });

  it('shows an interruption that stopped on an unanswered question as waiting, until a new turn', () => {
    awaitingAnswer.add('asking');
    try {
      const input = {
        sessionId: 'asking',
        interruption,
        attentionKind: undefined,
        isUrgentFromContext: false,
        isRunning: false,
        hasAttentionNotification: false,
      };
      expect(resolveSidebarRightStatus(projectSidebarSessionActivity(input))).toBe('awaiting');
      expect(resolveSidebarRightStatus(projectSidebarSessionActivity({
        ...input,
        interruption: { ...interruption, activeTurnStartedAt: 2000 },
        isRunning: true,
      }))).toBe('running');
      expect(resolveCollapsedAttention({
        sessions: [{ id: 'asking', ...interruption }],
        runningSessionIds: new Set<string>(),
        notifications: new Set<string>(),
        attentionKinds: new Map(),
        urgentSessionIds: new Set<string>(),
        remotePhaseOf: () => undefined,
      })).toEqual({ tone: null, errorSessionIds: [] });
    } finally {
      awaitingAnswer.clear();
    }
  });

  it('本机待答卡片不会覆盖同 ID 的远程中断', () => {
    awaitingAnswer.add('collision');
    try {
      const session = { id: 'collision', ...interruption, deviceLinkDeviceId: 'remote' };
      expect(resolveSidebarRightStatus(projectSidebarSessionActivity({
        sessionId: session.id,
        interruption: session,
        attentionKind: 'awaiting',
        isUrgentFromContext: false,
        isRunning: false,
        hasAttentionNotification: true,
      }))).toBe('error');
      expect(resolveCollapsedAttention({
        sessions: [session],
        runningSessionIds: new Set<string>(),
        notifications: new Set([session.id]),
        attentionKinds: new Map([[session.id, 'awaiting']]),
        urgentSessionIds: new Set<string>(),
        remotePhaseOf: () => undefined,
      })).toEqual({ tone: 'error', errorSessionIds: [session.id] });
    } finally {
      awaitingAnswer.clear();
    }
  });
});
