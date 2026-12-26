import { randomUUID } from 'node:crypto';
import type { FireContext, Schedule, ScheduleRunner } from '@cindy/maker-scheduler';
import type { PluginAutomationHostCheck, PreRunHookRunResult } from '@cindy/maker-scheduler/types';

interface Account {
  readonly deviceId?: string;
  onInvalidated?(listener: () => void): () => void;
  accountCurrent?(): boolean;
  read?(signal?: AbortSignal): Promise<{ selected: boolean; isPrimary: boolean; deviceName: string | null }>;
  run(action: 'acquire' | 'renew' | 'release', runId: string, signal?: AbortSignal): Promise<{ granted?: boolean; validForMs?: number }>;
}

export function primaryHostTargetIsRemote(schedule: Pick<Schedule, 'primaryHostKey'>,
  target?: { agentDeviceId?: string | null; remoteHostId?: string | null } | null): boolean {
  return !!schedule.primaryHostKey && !!(target?.agentDeviceId || target?.remoteHostId);
}

function standaloneHostCheck(diagnosis: PluginAutomationHostCheck): PreRunHookRunResult {
  const passed = diagnosis.reason === 'HOST_VERIFIED';
  return {
    status: passed ? 'passed' : 'skipped', decision: passed ? 'run' : 'skip',
    automationHost: { ...diagnosis, hostOnly: true },
    exitCode: null, durationMs: 0, stdout: '', stderr: '', stdoutTruncated: false,
    stderrTruncated: false, timedOut: false, aborted: false,
  };
}

export async function skipPrimaryHostRun(ctx: FireContext, resultText: string, sessionId = '',
  diagnosis: PluginAutomationHostCheck = { reason: 'HOST_EXECUTION_TARGET_INVALID' },
) {
  if (ctx.resumeSessionId) throw new Error(resultText);
  await ctx.onPreRunHookCompleted?.(standaloneHostCheck(diagnosis));
  return { skipped: true, sessionId, resultText };
}

export function withPluginAutomationHost(runner: ScheduleRunner, accountFor?: (key: string) => Account): ScheduleRunner {
  return { async fire(schedule, ctx) {
    if (!schedule.primaryHostKey) return runner.fire(schedule, ctx);
    const modelDeviceId = schedule.modelAgentDeviceId ?? schedule.agentDeviceId;
    if (!accountFor || modelDeviceId || (schedule.targetSessionId && !schedule.persistentSession)) {
      return skipPrimaryHostRun(ctx, '请在选定的自动化主机上运行此任务。');
    }
    return runOnPrimary(runner, schedule, ctx, accountFor(schedule.primaryHostKey));
  } };
}

async function runOnPrimary(runner: ScheduleRunner, schedule: Schedule, ctx: FireContext, account: Account) {
  const runId = randomUUID();
  const stop = new AbortController();
  const signal = AbortSignal.any([ctx.signal, stop.signal]);
  let deadline = 0;
  let monotonicDeadline = 0;
  const remaining = () => Math.min(deadline - Date.now(), monotonicDeadline - performance.now());
  let renewTimer: ReturnType<typeof setTimeout> | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  async function extend(action: 'acquire' | 'renew') {
    const started = Date.now();
    const startedMono = performance.now();
    const lease = await account.run(action, runId, signal);
    if (finished || signal.aborted || lease.granted !== true || typeof lease.validForMs !== 'number' ||
        !Number.isFinite(lease.validForMs) || lease.validForMs <= 5000 || lease.validForMs > 120_000) return false;
    const until = started + lease.validForMs - 5000;
    const untilMono = startedMono + lease.validForMs - 5000;
    if (Date.now() >= until || performance.now() >= untilMono || (action === 'renew' && remaining() <= 0)) return false;
    deadline = until;
    monotonicDeadline = untilMono;
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(() => stop.abort(), remaining());
    renewTimer = setTimeout(() => {
      void extend('renew').then(ok => { if (!ok) stop.abort(); }, () => stop.abort());
    }, Math.max(1, Math.floor(remaining() / 3)));
    return true;
  }
  ctx.signal.throwIfAborted();
  ctx.assertFireContext?.();
  let granted: boolean;
  try {
    granted = await extend('acquire');
  } catch {
    ctx.signal.throwIfAborted();
    return skipPrimaryHostRun(ctx, '无法确认自动化主机，已跳过本次任务。', '',
      { reason: 'HOST_UNAVAILABLE', attemptedDeviceId: account.deviceId });
  }
  if (!granted) {
    const selection = await account.read?.(ctx.signal).catch(() => null);
    ctx.signal.throwIfAborted();
    return skipPrimaryHostRun(ctx, '仅选定的自动化主机可启动此任务。', '', {
      reason: !selection ? 'HOST_LEASE_DENIED' : !selection.selected ? 'HOST_NOT_SELECTED'
        : selection.isPrimary ? 'HOST_LEASE_DENIED' : 'HOST_MISMATCH',
      attemptedDeviceId: account.deviceId, selectedDeviceName: selection?.deviceName,
    });
  }
  const unsubscribe = account.onInvalidated?.(() => stop.abort());
  const valid = () => !signal.aborted && remaining() > 0 && account.accountCurrent?.() !== false;
  try {
    ctx.assertFireContext?.();
    if (!valid() || ctx.canDispatch?.() === false) return skipPrimaryHostRun(ctx, '运行环境已变更，已跳过本次任务。', '',
      { reason: 'HOST_CONTEXT_CHANGED', attemptedDeviceId: account.deviceId });
    const hostVerified: PluginAutomationHostCheck = { reason: 'HOST_VERIFIED', attemptedDeviceId: account.deviceId };
    const persistCheck = ctx.onPreRunHookCompleted;
    await persistCheck?.(standaloneHostCheck(hostVerified));
    if (!valid() || ctx.canDispatch?.() === false) return skipPrimaryHostRun(ctx, '运行环境已变更，已跳过本次任务。', '',
      { reason: 'HOST_CONTEXT_CHANGED', attemptedDeviceId: account.deviceId });
    return await runner.fire(schedule, { ...ctx, signal, canDispatch: () => valid() && (ctx.canDispatch?.() ?? true),
      ...(persistCheck ? { onPreRunHookCompleted: (result: PreRunHookRunResult) => persistCheck({
        ...result, automationHost: { ...hostVerified, ...result.automationHost },
      }) } : {}),
      assertFireContext() {
        ctx.assertFireContext?.();
        if (!valid()) { stop.abort(); throw new DOMException('自动化主机的授权已过期。', 'AbortError'); }
      } });
  } finally {
    finished = true;
    unsubscribe?.();
    clearTimeout(renewTimer);
    clearTimeout(expiryTimer);
    stop.abort();
    await account.run('release', runId).catch(() => {});
  }
}
