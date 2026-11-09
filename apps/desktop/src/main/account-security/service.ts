import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AccountSecurityView } from '../../shared/accountSecurity.js';
import { isIpcError } from '../../shared/ipc-errors.js';
import { throwIpcError } from '../utils/ipcValidate.js';

export interface AccountSecuritySession {
  owner: string;
  token: string;
  baseUrl: string;
}
interface Dependencies {
  session(): AccountSecuritySession;
  readRecoveryAvailability?(session: AccountSecuritySession): Promise<boolean>;
  fetch(url: string, init: RequestInit): Promise<Response>;
  signOut(session: AccountSecuritySession): Promise<void>;
  timeoutMs?: number;
}
interface PreparedView {
  id: string;
  session: AccountSecuritySession;
  recoveryAvailable?: true;
}
interface Operation extends PreparedView {
  caller: number;
  controller: AbortController;
}
interface Outcome {
  outcome: AccountSecurityView['outcome'];
  retryAt?: number;
}
const fields = { viewId: z.string().uuid(), currentPassword: z.string().min(1).max(1024) };
const inputSchema = z.discriminatedUnion('intent', [
  z
    .object({ ...fields, intent: z.literal('password'), newPassword: z.string().min(1).max(1024) })
    .strict(),
  z.object({ ...fields, intent: z.literal('sessions') }).strict(),
  z.object({ ...fields, intent: z.literal('recovery-issue') }).strict(),
  z.object({ ...fields, intent: z.literal('recovery-revoke') }).strict(),
]);
const confirmationSchema = z
  .object({ status: z.literal('ok'), reauthenticationRequired: z.literal(true) })
  .strict();
const recoveryCodeSchema = z.object({
  status: z.literal('ok'),
  recoveryCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();
const recoveryRevokedSchema = z.object({ status: z.literal('ok') }).strict();
const writeTargets = {
  password: { method: 'POST', route: 'password' },
  sessions: { method: 'POST', route: 'sessions/revoke' },
  'recovery-issue': { method: 'PUT', route: 'recovery-code' },
  'recovery-revoke': { method: 'DELETE', route: 'recovery-code' },
} as const;

/** 本机固定动作，无自动重放；密码只在本次调用和请求正文中短暂存在。 */
export function createAccountSecurityService(deps: Dependencies) {
  const views = new Map<number, PreparedView>();
  const outcomes = new Map<string, Outcome>();
  let operation: Operation | null = null;

  function current(session: AccountSecuritySession): boolean {
    try {
      const active = deps.session();
      // 正常refresh不换owner代次，不能把token轮换误判成换号。
      return active.owner === session.owner && active.baseUrl === session.baseUrl;
    } catch {
      return false;
    }
  }
  function assertCurrent(session: AccountSecuritySession): void {
    if (!current(session)) throwIpcError('AUTH_FLOW_SUPERSEDED', '账户已变化，请重新打开账户安全');
  }
  function viewFor(caller: number, viewId: unknown): PreparedView {
    const view = views.get(caller);
    if (!view || view.id !== viewId) throwIpcError('AUTH_FLOW_SUPERSEDED', '账户安全窗口已失效');
    assertCurrent(view.session);
    return view;
  }
  function cancel(caller: number): void {
    views.delete(caller);
    if (operation?.caller === caller) operation.controller.abort();
  }
  async function signOut(view: PreparedView): Promise<void> {
    assertCurrent(view.session);
    try {
      await deps.signOut(view.session);
    } catch {
      assertCurrent(view.session);
      throwIpcError('ACCOUNT_SECURITY_SIGNOUT_FAILED', '服务端操作已结束，本机退出尚未完成');
    }
    outcomes.delete(view.session.owner);
    for (const [caller, prepared] of views) {
      if (prepared.session.owner === view.session.owner) views.delete(caller);
    }
  }
  async function request(op: Operation, input: z.infer<typeof inputSchema>): Promise<string | void> {
    const body =
      input.intent === 'password'
        ? { currentPassword: input.currentPassword, newPassword: input.newPassword }
        : { currentPassword: input.currentPassword };
    const { method, route } = writeTargets[input.intent];
    const response = await deps.fetch(
      `${op.session.baseUrl.replace(/\/$/, '')}/api/olume/account/${route}`,
      {
        method,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${op.session.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: op.controller.signal,
      },
    );
    assertCurrent(op.session);
    if (op.controller.signal.aborted)
      throwIpcError('ACCOUNT_SECURITY_RESULT_UNKNOWN', '请求已发出，结果尚未确认');
    if (response.status === 429) {
      const header = response.headers.get('retry-after');
      const seconds = header && /^\d+$/.test(header) ? Number(header) : NaN;
      const deadline = Number.isFinite(seconds)
        ? Date.now() + seconds * 1000
        : Date.parse(header ?? '');
      // 缺失/无效头时沿当前服务的10分钟预算；不允许通过重新打开绕过等待。
      outcomes.set(op.session.owner, {
        outcome: 'ready',
        retryAt:
          Number.isFinite(deadline) && deadline > Date.now() ? deadline : Date.now() + 600_000,
      });
      await response.body?.cancel();
      throwIpcError('ACCOUNT_SECURITY_RATE_LIMITED', '操作过于频繁，请等待后再提交');
    }
    if (response.status >= 500) {
      await response.body?.cancel();
      throwIpcError('ACCOUNT_SECURITY_RESULT_UNKNOWN', '服务端结果尚未确认');
    }
    const raw: unknown = await response.json();
    assertCurrent(op.session);
    if (op.controller.signal.aborted)
      throwIpcError('ACCOUNT_SECURITY_RESULT_UNKNOWN', '请求已发出，结果尚未确认');
    if (response.ok) {
      if (input.intent === 'recovery-issue') {
        const code = recoveryCodeSchema.safeParse(raw);
        if (code.success) return code.data.recoveryCode;
        throwIpcError('ACCOUNT_SECURITY_RESULT_UNKNOWN', '服务端未返回可确认的恢复码');
      }
      const confirmation = input.intent === 'recovery-revoke' ? recoveryRevokedSchema : confirmationSchema;
      if (!confirmation.safeParse(raw).success)
        throwIpcError('ACCOUNT_SECURITY_RESULT_UNKNOWN', '服务端未返回可确认的结果');
      return;
    }
    const parsed = z.object({ error: z.object({ code: z.string() }) }).safeParse(raw);
    const code = parsed.success ? parsed.data.error.code : '';
    if (code === 'INVALID_CURRENT_PASSWORD')
      throwIpcError('ACCOUNT_SECURITY_CURRENT_PASSWORD_WRONG', '当前密码不正确');
    if (code === 'INVALID_PASSWORD')
      throwIpcError('ACCOUNT_SECURITY_NEW_PASSWORD_INVALID', '新密码不符合要求');
    if (code === 'PASSWORD_NOT_ENROLLED')
      throwIpcError('ACCOUNT_SECURITY_PASSWORD_NOT_ENROLLED', '当前账户尚未设置独立密码');
    if (response.status === 401)
      throwIpcError('ACCOUNT_SECURITY_UNAUTHENTICATED', '需要重新登录账户');
    if (response.status === 403 || response.status === 404)
      throwIpcError('ACCOUNT_SECURITY_UNAVAILABLE', '当前账户服务不支持此操作');
    if (response.status === 409) throwIpcError('ACCOUNT_SECURITY_CONFLICT', '账户状态已变化');
    throwIpcError('INVALID_PARAMS', '账户服务拒绝了本次输入');
  }

  return {
    async prepare(caller: number): Promise<AccountSecurityView> {
      const session = deps.session();
      const view: PreparedView = { id: randomUUID(), session };
      views.set(caller, view);
      if (deps.readRecoveryAvailability) {
        const available = await deps.readRecoveryAvailability(session).catch(() => false);
        viewFor(caller, view.id);
        if (available === true) view.recoveryAvailable = true;
      }
      return {
        viewId: view.id,
        ...(outcomes.get(session.owner) ?? { outcome: 'ready' }),
        ...(view.recoveryAvailable ? { recoveryAvailable: true } : {}),
      };
    },
    async submit(caller: number, raw: unknown): Promise<string | void> {
      const parsed = inputSchema.safeParse(raw);
      if (!parsed.success) throwIpcError('INVALID_PARAMS', '账户安全输入无效');
      const view = viewFor(caller, parsed.data.viewId);
      const recovery = parsed.data.intent === 'recovery-issue' || parsed.data.intent === 'recovery-revoke';
      if (recovery && !view.recoveryAvailable)
        throwIpcError('ACCOUNT_SECURITY_UNAVAILABLE', '当前账户未启用恢复码');
      if (operation) throwIpcError('DEVICE_BUSY', '另一项账户安全操作正在进行');
      const previous = outcomes.get(view.session.owner);
      if (previous?.outcome === 'unknown')
        throwIpcError('ACCOUNT_SECURITY_RESULT_UNKNOWN', '请重新登录核对结果');
      if (previous?.outcome === 'changed')
        throwIpcError('ACCOUNT_SECURITY_SIGNOUT_FAILED', '请先完成本机退出');
      if (previous?.retryAt && previous.retryAt > Date.now())
        throwIpcError('ACCOUNT_SECURITY_RATE_LIMITED', '请等待后再提交');
      const op: Operation = {
        ...view,
        session: deps.session(),
        caller,
        controller: new AbortController(),
      };
      operation = op;
      views.delete(caller);
      const timer = setTimeout(() => op.controller.abort(), deps.timeoutMs ?? 20_000);
      try {
        const result = await request(op, parsed.data);
        if (recovery) {
          // 请求解析与返回 IPC 之间也可能发生换号或关闭。
          assertCurrent(op.session);
          if (op.controller.signal.aborted)
            throwIpcError('ACCOUNT_SECURITY_RESULT_UNKNOWN', '请求已发出，结果尚未确认');
          return result;
        }
        outcomes.set(op.session.owner, { outcome: 'changed' });
        await signOut(op);
      } catch (error) {
        const code = isIpcError(error) ? error.code : 'ACCOUNT_SECURITY_RESULT_UNKNOWN';
        if (recovery && code === 'ACCOUNT_SECURITY_RESULT_UNKNOWN')
          throwIpcError('ACCOUNT_SECURITY_RECOVERY_RESULT_UNKNOWN', '恢复码操作结果尚未确认');
        if (!recovery && (code === 'ACCOUNT_SECURITY_RESULT_UNKNOWN' || code === 'AUTH_FLOW_SUPERSEDED')) {
          if (outcomes.get(op.session.owner)?.outcome !== 'changed')
            outcomes.set(op.session.owner, { outcome: 'unknown' });
        }
        throwIpcError(code, '账户安全操作未完成，请按界面提示处理');
      } finally {
        clearTimeout(timer);
        if (operation === op) operation = null;
      }
    },
    cancel,
    invalidate(): void {
      for (const [caller, view] of views) if (!current(view.session)) views.delete(caller);
      if (operation && !current(operation.session)) operation.controller.abort();
    },
    async signOut(caller: number, viewId: unknown): Promise<void> {
      if (operation) throwIpcError('DEVICE_BUSY', '账户安全操作尚未结束');
      await signOut(viewFor(caller, viewId));
    },
  };
}
export type AccountSecurityService = ReturnType<typeof createAccountSecurityService>;
