import type { FireContext, FireResult, PreRunPluginConfig, Schedule } from '@cindy/maker-scheduler';
import type { PluginUsageSource } from '@cindy/plugin-protocol';
import type { GhostControlPointResult, GhostScheduleRunPointData } from '../../shared/ghost.js';

function isRoutineBackingSchedule(schedule: Schedule): boolean {
  return schedule.source === 'bot' && schedule.id.startsWith('routine-');
}

export async function screenScheduleRun(
  screen: (
    point: 'will-schedule-run',
    data: GhostScheduleRunPointData,
    target: PreRunPluginConfig,
    signal?: AbortSignal,
  ) => Promise<GhostControlPointResult>,
  schedule: Schedule,
  ctx: FireContext,
  notifyStopped: (errorMsg: string) => Promise<void>,
  onApplied?: (pluginId: string, source: PluginUsageSource) => void,
): Promise<FireResult | null> {
  const target = schedule.preRunPlugin;
  if (!target || ctx.resumeSessionId || isRoutineBackingSchedule(schedule)) return null;
  ctx.signal.throwIfAborted();
  ctx.assertFireContext?.();
  const startedAt = Date.now();
  const gate = await screen('will-schedule-run', {
    scheduleId: schedule.id,
    runId: ctx.runId,
    name: schedule.name,
    prompt: schedule.executionMode === 'script' ? '' : schedule.prompt,
    executionMode: schedule.executionMode === 'script' ? 'script' : 'agent',
    trigger: schedule.manual ? 'manual' : schedule.intervalMs ? 'interval' : schedule.recurring === false ? 'once' : 'cron',
    firedAt: ctx.firedAt,
  }, target, ctx.signal);
  ctx.assertFireContext?.();
  if (ctx.signal.aborted) throw new DOMException('aborted', 'AbortError');
  const durationMs = Math.max(0, Date.now() - startedAt);
  if (gate.action === 'allow') return null;
  if (!gate.failure && onApplied) {
    try {
      ctx.assertFireContext?.();
      onApplied(target.pluginId, ctx.timed || ctx.trigger || ctx.webhook ? 'automatic' : 'unspecified');
    } catch { }
  }
  const action = gate.action === 'skip' ? '跳过' : '停止';
  const who = gate.failure
    ? `插件「${gate.ghostName}」不可用或未响应，已按任务设置${action}本次运行。`
    : `插件「${gate.ghostName}」已${action}本次运行${gate.reason ? '（' + gate.reason + '）' : ''}。`;
  if (gate.action === 'skip') {
    if (!gate.failure) {
      await ctx.onPreRunHookCompleted?.({
        status: 'skipped',
        decision: 'skip',
        exitCode: null,
        durationMs,
        checkSucceeded: true,
        checkSource: 'plugin',
        stdout: who,
        stderr: '',
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false,
        aborted: false,
      });
      return {
        sessionId: '',
        skipped: true,
        resultText: who,
        preRunCheckSucceeded: true,
      };
    }
    return { sessionId: '', skipped: true, resultText: who };
  }
  await ctx.onPreRunHookCompleted?.({
    status: 'failed',
    decision: 'block',
    checkSource: 'plugin',
    exitCode: null,
    durationMs,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    timedOut: false,
    aborted: false,
    error: who,
  });
  ctx.signal.throwIfAborted();
  ctx.assertFireContext?.();
  await notifyStopped(who);
  throw new Error(who);
}
