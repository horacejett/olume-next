import { describe, expect, it, vi } from 'vitest';
import type { FireContext, Schedule } from '@cindy/maker-scheduler';
import { screenScheduleRun } from '../scheduleControlPointGate';

const schedule = { id: 's1', name: 'Daily', prompt: 'go', preRunPlugin: { pluginId: 'p', onFailure: 'block' } } as unknown as Schedule;
const ctx = { runId: 'r1', firedAt: 1, signal: new AbortController().signal } as unknown as FireContext;
const stop = (action: 'skip' | 'block') => async () =>
  ({ action, ghostId: 'p', ghostName: 'Gate', reason: 'off hours', failure: false }) as const;

describe('screenScheduleRun', () => {
  it('meters an explicit stop on a scheduled run, excluding fallback and resume', async () => {
    const notify = vi.fn(async () => {});
    const applied = vi.fn();
    const timed = { ...ctx, timed: true };
    await screenScheduleRun(stop('skip'), schedule, timed, notify, applied);
    await screenScheduleRun(async () => ({ ...(await stop('skip')()), failure: true }),
      schedule, timed, notify, applied);
    await screenScheduleRun(stop('skip'), schedule, { ...timed, resumeSessionId: 'existing-task' }, notify, applied);
    expect(applied).toHaveBeenCalledExactlyOnceWith('p', 'automatic');
  });
  it('sends the failure notification once before stopping the run', async () => {
    const notify = vi.fn(async () => {});
    await expect(screenScheduleRun(stop('block'), schedule, ctx, notify)).rejects.toThrow('off hours');
    expect(notify).toHaveBeenCalledExactlyOnceWith('插件「Gate」已停止本次运行（off hours）。');
  });

  it('does not notify a skip, which keeps its reason in the run record', async () => {
    const notify = vi.fn(async () => {});
    await expect(screenScheduleRun(stop('skip'), schedule, ctx, notify)).resolves
      .toMatchObject({ skipped: true, resultText: '插件「Gate」已跳过本次运行（off hours）。', preRunCheckSucceeded: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('scopes a plugin skip to the plugin when a script hook still has to run', async () => {
    const notify = vi.fn(async () => {});
    const onPreRunHookCompleted = vi.fn<NonNullable<FireContext['onPreRunHookCompleted']>>();
    const withHook = { ...schedule, preRunHook: { command: 'check' } };

    const result = await screenScheduleRun(stop('skip'), withHook, { ...ctx, onPreRunHookCompleted }, notify);

    expect(result).toEqual({
      sessionId: '', skipped: true, resultText: '插件「Gate」已跳过本次运行（off hours）。', preRunCheckSucceeded: true,
    });
    expect(onPreRunHookCompleted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: 'skipped',
      decision: 'skip',
      checkSource: 'plugin',
      checkSucceeded: true,
    }));
    expect(notify).not.toHaveBeenCalled();
  });

  it('records structured pre-run hook outcomes for plugin block, clean skip, fallback skip, and allow', async () => {
    const notify = vi.fn(async () => {});
    const onPreRunHookCompleted = vi.fn(async () => {});
    const trackedCtx = { ...ctx, onPreRunHookCompleted } as unknown as FireContext;

    await expect(screenScheduleRun(stop('block'), schedule, trackedCtx, notify)).rejects.toThrow('off hours');
    expect(onPreRunHookCompleted).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'failed',
      decision: 'block',
      checkSource: 'plugin',
      stderr: '',
      error: '插件「Gate」已停止本次运行（off hours）。',
    }));

    const cleanSkip = await screenScheduleRun(stop('skip'), schedule, trackedCtx, notify);
    expect(cleanSkip).toMatchObject({ skipped: true, preRunCheckSucceeded: true });
    expect(onPreRunHookCompleted).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'skipped',
      decision: 'skip',
      checkSucceeded: true,
    }));

    onPreRunHookCompleted.mockClear();
    const fallbackSkip = await screenScheduleRun(
      async () => ({ ...(await stop('skip')()), failure: true }),
      schedule,
      trackedCtx,
      notify,
    );
    expect(fallbackSkip).toMatchObject({ skipped: true });
    expect(fallbackSkip).not.toHaveProperty('preRunCheckSucceeded');
    expect(onPreRunHookCompleted).not.toHaveBeenCalled();

    onPreRunHookCompleted.mockClear();
    await expect(screenScheduleRun(
      async () => ({ action: 'allow' }),
      schedule,
      trackedCtx,
      notify,
    )).resolves.toBeNull();
    expect(onPreRunHookCompleted).not.toHaveBeenCalled();
  });
});

it('leaves an ordinary schedule, a resumed task and a routine alone', async () => {
  const screen = vi.fn(stop('block'));
  expect(await screenScheduleRun(screen, { ...schedule, preRunPlugin: undefined }, ctx, vi.fn())).toBeNull();
  expect(await screenScheduleRun(screen, schedule, { ...ctx, resumeSessionId: 'resume' }, vi.fn())).toBeNull();
  expect(await screenScheduleRun(screen, { ...schedule, id: 'routine-t', source: 'bot' }, ctx, vi.fn())).toBeNull();
  expect(screen).not.toHaveBeenCalled();
});

it('cancellation wins over an in-flight block and suppresses notifications', async () => {
  const controller = new AbortController();
  const notify = vi.fn();
  const abort = async () => { controller.abort(); return stop('block')(); };
  await expect(screenScheduleRun(abort, schedule, { ...ctx, signal: controller.signal }, notify))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(notify).not.toHaveBeenCalled();
});

it('never exposes a script or its prompt to the selected plugin', async () => {
  const screen = vi.fn(async () => ({ action: 'allow' as const }));
  await screenScheduleRun(screen, { ...schedule, executionMode: 'script' }, ctx, vi.fn());
  expect(screen).toHaveBeenCalledWith('will-schedule-run', expect.objectContaining({ prompt: '', executionMode: 'script' }),
    schedule.preRunPlugin, ctx.signal);
});
