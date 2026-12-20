import type { AgentEvent, Session } from '@cindy/maker-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bindPeerInboxTurnOutcome, peerInboxSilentStopContinuation, preparePeerInboxTurn,
} from '../peerInboxTurn.js';

const db = vi.hoisted(() => ({ current: {} }));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: () => db.current }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: vi.fn() }) }));

const dispose: (() => void)[] = [];
afterEach(() => { for (const stop of dispose.splice(0).reverse()) stop(); });

function harness() {
  const sink = vi.fn();
  dispose.push(bindPeerInboxTurnOutcome(sink));
  let generation = 1;
  let notify: ((event: AgentEvent) => void) | undefined;
  const session = {
    id: 'session',
    getTurnGeneration: () => generation,
    onEvent: (cb: typeof notify) => { notify = cb; return () => { notify = undefined; }; },
    onStatusChange: () => () => {},
    getObservedCurrentTurnTerminal: () => ({ generation, kind: 'done' }),
  } as unknown as Session;
  const authorizeDelivery = vi.fn(async () => () => {});
  const turn = preparePeerInboxTurn({
    getSession: () => session,
    onSilentStopSettled: () => () => {},
    authorizeDelivery,
  }, session, session.id, 'message', 'claim');
  dispose.push(turn.stop);
  return {
    session, turn, sink, authorizeDelivery,
    adopt() {
      const next = peerInboxSilentStopContinuation(session, generation)!;
      next.adopt(++generation);
      return next;
    },
    event(type: 'text' | 'done', data: unknown, extras: Partial<AgentEvent> = {}) {
      notify?.({ type, data, source: 'pi', sessionTurnGeneration: generation, ...extras } as AgentEvent);
    },
  };
}

describe('收件箱访客回合', () => {
  it('静默续跑保持访客身份并续签原领取，仅将同代前台最终正文回给原请求', async () => {
    const h = harness();
    expect(h.turn.policy).toMatchObject({
      origin: { kind: 'im', channel: 'olume', taskId: 'message' },
      autoReviewContext: { requesterAuthority: 'guest' }, confirmationSurface: 'desktop',
    });
    expect(h.turn.assertCurrent).toThrow('CLAIM_REQUIRED');
    await h.turn.beforeStart();
    h.event('done', { silentStop: true });
    const next = h.adopt();
    expect(next.policy).toEqual(h.turn.policy);
    await next.beforeStart();
    next.assertCurrent();
    expect(h.authorizeDelivery).toHaveBeenCalledTimes(2);
    expect(h.authorizeDelivery).toHaveBeenLastCalledWith('message', 'claim');
    h.event('text', { text: '上轮', isFinal: true }, { sessionTurnGeneration: 1 });
    h.event('text', { text: '后台', isFinal: true }, { turnScope: 'background' });
    h.event('text', { text: '任务完成', isFinal: true });
    h.event('done', { status: 'completed' });
    await Promise.resolve();
    expect(h.sink).toHaveBeenCalledExactlyOnceWith('message', 'session', { kind: 'reply', text: '任务完成' }, 'claim');
    expect(peerInboxSilentStopContinuation(h.session, 2)).toBeUndefined();
  });
  it('换号时不降级成普通用户续跑，旧订阅不能给新账号发回执', async () => {
    const h = harness();
    await h.turn.beforeStart();
    db.current = {};
    const replacement = vi.fn();
    dispose.push(bindPeerInboxTurnOutcome(replacement));
    const next = h.adopt();
    await expect(next.beforeStart()).rejects.toThrow('SESSION_UNAVAILABLE');
    expect(next.assertCurrent).toThrow('SESSION_UNAVAILABLE');
    h.event('text', { text: '账号已切换', isFinal: true });
    h.event('done', {});
    await Promise.resolve();
    expect(replacement).not.toHaveBeenCalled();
    expect(h.sink).not.toHaveBeenCalled();
  });
  it('授权等待时撤销接收器，不安装过期订阅', async () => {
    const h = harness();
    const pending = h.turn.beforeStart();
    dispose.push(bindPeerInboxTurnOutcome(vi.fn()));
    await expect(pending).rejects.toThrow('SESSION_UNAVAILABLE');
    expect(peerInboxSilentStopContinuation(h.session, 1)).toBeUndefined();
  });
  it.each(['cancelled', 'interrupted', 'aborted'])('%s 不回传中途正文', async status => {
    const h = harness();
    await h.turn.beforeStart();
    h.event('text', { text: '中途', isFinal: true });
    h.event('done', { [status]: true });
    await Promise.resolve();
    expect(h.sink).not.toHaveBeenCalled();
  });
});
