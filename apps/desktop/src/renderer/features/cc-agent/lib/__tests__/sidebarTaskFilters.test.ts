import { describe, expect, it } from 'vitest';

import type { Session } from '@/lib/ccAgent.types';
import { filterSidebarTasks } from '../sidebarTaskFilters';

interface FilterSession extends Session {
  imChannel?: string;
  companion?: { id: string; role: string; routineId?: string; channel?: string };
  createdBySession?: { kind: string; sessionId: string; title: string };
}

function makeSession(overrides: Partial<FilterSession> & { id: string }): FilterSession {
  return {
    userId: '',
    title: overrides.id,
    workingDir: '/repo',
    workspaceKind: 'project',
    model: 'claude-sonnet-4-6',
    effort: 'high',
    permissionMode: 'ask',
    status: 'active',
    sdkSessionId: null,
    totalTokenUsage: 0,
    totalCostUsd: 0,
    contextTokens: 0,
    contextWindow: 0,
    fastMode: false,
    clearedAt: null,
    pinnedAt: null,
    userSendAt: '2026-11-26T10:00:00.000Z',
    agentKind: 'cc',
    source: 'desktop',
    orcaRole: null,
    parentSessionId: null,
    forkedAtMessageId: null,
    worktreePath: null,
    usedProjectContext: false,
    extraDirs: [],
    createdAt: '2026-11-26T10:00:00.000Z',
    updatedAt: '2026-11-26T10:00:00.000Z',
    ...overrides,
  };
}

describe('filterSidebarTasks', () => {
  it('hides scheduler, legacy [Schedule] prefix, and teammate routine tasks when hideAutomations is enabled', () => {
    const tasks: Session[] = [
      makeSession({ id: 'user-task', title: 'Normal work' }),
      makeSession({ id: 'sched-source', title: 'Daily digest', source: 'scheduler' }),
      makeSession({ id: 'sched-legacy', title: '[Schedule] Nightly build', source: 'desktop' }),
      makeSession({
        id: 'bot-routine',
        title: 'Morning check',
        source: 'bot',
        companion: { id: 'bot-1', role: 'routine', routineId: 'r-1' },
      }),
      makeSession({
        id: 'bot-routine-legacy-host',
        title: 'Legacy routine',
        source: 'bot',
        companion: { id: 'bot-1', role: 'routine' },
      }),
      makeSession({
        id: 'bot-convo',
        title: 'Chat with buddy',
        source: 'bot',
        companion: { id: 'bot-1', role: 'conversation' },
      }),
      makeSession({
        id: 'task-created',
        title: 'PR #42',
        createdBySession: { kind: 'session', sessionId: 'user-task', title: 'Normal work' },
      }),
    ];

    const filtered = filterSidebarTasks(
      tasks,
      { hideAutomations: true, lastActivity: 'all' },
    );
    expect(filtered.map((s) => s.id)).toEqual(['user-task', 'bot-convo', 'task-created']);
  });

  it('filters IM tasks across all origins with hideIm', () => {
    const tasks: Session[] = [
      makeSession({ id: 'desktop', source: 'desktop' }),
      makeSession({ id: 'personal-feishu', source: 'feishu' }),
      makeSession({ id: 'official-x', source: 'x' }),
      makeSession({ id: 'official-slack', source: 'desktop', imChannel: 'slack' }),
      makeSession({ id: 'plugin-wechat', source: 'plugin', imChannel: 'wechat' }),
      makeSession({ id: 'plugin-plain', source: 'plugin' }),
      makeSession({ id: 'bot-im', source: 'bot', companion: { id: 'b1', role: 'channel', channel: 'telegram' } }),
      makeSession({ id: 'bot-group', source: 'bot', companion: { id: 'b1', role: 'group' } }),
    ];

    const kept = filterSidebarTasks(
      tasks,
      { hideAutomations: false, hideIm: true, lastActivity: 'all' },
    );
    expect(kept.map((s) => s.id)).toEqual(['desktop', 'plugin-plain', 'bot-group']);
  });

  it('keeps manual follow-up desktop tasks visible when hideAutomations is enabled while hiding scheduler tasks', () => {
    const prFollowUp = makeSession({
      id: 'pr-15717',
      title: '#15717 PR follow-up',
      source: 'desktop',
    });
    const remoteFollowUp = makeSession({
      id: 'pr-1961',
      title: '#1961 Remote PR follow-up',
      source: 'desktop',
      deviceLinkDeviceId: 'remote-mac',
    });
    const scheduled = makeSession({
      id: 'sched-daily',
      title: 'Daily digest',
      source: 'scheduler',
    });

    const kept = filterSidebarTasks(
      [prFollowUp, remoteFollowUp, scheduled],
      { hideAutomations: true, hideIm: false, lastActivity: 'all' },
    );
    expect(kept.map((s) => s.id)).toEqual(['pr-15717', 'pr-1961']);

  });

  it('只按当前筛选去掉已绑定的 IM 任务，普通桌面任务不受影响', () => {
    const tasks = [
      makeSession({ id: 'regular', source: 'desktop' }),
      makeSession({ id: 'bound', source: 'desktop', imInboxBound: true }),
      makeSession({ id: 'hook', source: 'feishu-hook' }),
    ];
    const filters = { hideAutomations: false, hideIm: false, lastActivity: 'all' } as const;
    expect(filterSidebarTasks(tasks, filters)).toBe(tasks);
    expect(filterSidebarTasks(tasks, { ...filters, hideIm: true })).toEqual([tasks[0]]);
  });

  it('最近一天含截止时刻，保留已归档任务，隐藏设置与时间取交集', () => {
    const cutoff = '2026-11-26T10:00:00.000Z';
    const stale = '2026-11-26T09:59:59.999Z';
    const tasks = [
      makeSession({ id: 'archived', status: 'archived', userSendAt: cutoff }),
      makeSession({ id: 'old', userSendAt: stale, updatedAt: stale, createdAt: stale }),
      makeSession({ id: 'im', source: 'slack' }),
      makeSession({ id: 'auto', source: 'scheduler' }),
    ];
    expect(filterSidebarTasks(tasks, {
      hideAutomations: true, hideIm: true, lastActivity: '1d',
    }, Date.parse('2026-11-27T10:00:00.000Z'))).toEqual([tasks[0]]);
  });
});
