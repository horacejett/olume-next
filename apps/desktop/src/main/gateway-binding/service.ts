import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  GatewayBindingErrorCode,
  GatewayBindingResult,
  GatewayBindingSnapshot,
} from '../../shared/gatewayBinding.js';

export class GatewayBindingError extends Error {
  constructor(readonly code: GatewayBindingErrorCode) {
    super(code);
  }
}
export interface BindingSession {
  owner: string;
  token: string;
  baseUrl: string;
}
export interface GatewayBindingDeps {
  session(): BindingSession;
  fetch(url: string, init: RequestInit): Promise<Response>;
  suspendCredentials(owner: string, signal: AbortSignal): void | Promise<void>;
  refreshCredentials(owner: string): Promise<void>;
  timeoutMs?: number;
}
const snapshotSchema = z.object({
  deploymentId: z.string().min(1).max(256),
  binding: z
    .object({
      id: z.string().uuid(),
      gatewayUserId: z.number().int().positive(),
      username: z.string().min(1).max(128),
    })
    .nullable(),
});
const submissionSchema = z
  .object({
    viewId: z.string().uuid(),
    intent: z.enum(['reauthorize', 'replace']),
    username: z.string().trim().min(1).max(128),
    password: z.string().min(1).max(1024),
  })
  .strict();
interface PreparedView {
  id: string;
  caller: number;
  session: BindingSession;
  snapshot: GatewayBindingSnapshot;
}
interface Operation {
  caller: number;
  session: BindingSession;
  controller: AbortController;
  submitted: boolean;
}

/** 单次提交：无 token 刷新重放；CAS 参数由主进程读取的快照提供。 */
export function createGatewayBindingService(deps: GatewayBindingDeps) {
  let prepared: PreparedView | null = null;
  let operation: Operation | null = null;
  const uncertainOwners = new Set<string>();

  function current(session: BindingSession): boolean {
    try {
      const now = deps.session();
      return (
        now.owner === session.owner &&
        now.token === session.token &&
        now.baseUrl === session.baseUrl
      );
    } catch {
      return false;
    }
  }
  function assertCurrent(op: Operation): void {
    if (!current(op.session)) throw new GatewayBindingError('STALE_VIEW');
    if (op.controller.signal.aborted) throw new GatewayBindingError('CANCELLED');
  }
  function present(
    session: BindingSession,
    snapshot: GatewayBindingSnapshot,
    connectionReady?: boolean,
  ) {
    return {
      ok: true as const,
      view: {
        ...snapshot,
        viewId: randomUUID(),
        outcomeUnknown: uncertainOwners.has(session.owner),
        connectionReady,
      },
    };
  }
  async function request(op: Operation, body?: string): Promise<GatewayBindingSnapshot> {
    assertCurrent(op);
    const controller = op.controller;
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 20_000);
    try {
      // redirect:error 防止 Bearer 或密码被服务重定向到另一目的地。
      const response = await deps.fetch(
        `${op.session.baseUrl.replace(/\/$/, '')}/api/olume/gateway-binding`,
        {
          method: body === undefined ? 'GET' : 'POST',
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${op.session.token}`,
            'Content-Type': 'application/json',
          },
          ...(body === undefined ? {} : { body }),
          signal: controller.signal,
        },
      );
      assertCurrent(op);
      const raw: unknown = await response.json();
      assertCurrent(op);
      if (!response.ok) {
        const code = z.object({ error: z.object({ code: z.string() }) }).safeParse(raw);
        const serverCode = code.success ? code.data.error.code : '';
        if (response.status >= 500) throw new Error('service unavailable');
        if (serverCode === 'INVALID_CREDENTIALS')
          throw new GatewayBindingError('INVALID_CREDENTIALS');
        if (serverCode === 'MFA_REQUIRED') throw new GatewayBindingError('MFA_REQUIRED');
        if (serverCode === 'ACCOUNT_DISABLED') throw new GatewayBindingError('ACCOUNT_DISABLED');
        if (serverCode === 'USER_CANCELLED') throw new GatewayBindingError('CANCELLED');
        if (response.status === 401) throw new GatewayBindingError('UNAUTHENTICATED');
        if (response.status === 404) throw new GatewayBindingError('UNAVAILABLE');
        if (response.status === 409) throw new GatewayBindingError('CONFLICT');
        if (response.status === 429) throw new GatewayBindingError('RATE_LIMITED');
        throw new GatewayBindingError('SERVICE_ERROR');
      }
      return snapshotSchema.parse(raw);
    } finally {
      clearTimeout(timer);
    }
  }
  async function recover(op: Operation): Promise<boolean> {
    assertCurrent(op);
    try {
      await deps.refreshCredentials(op.session.owner);
      assertCurrent(op);
      return true;
    } catch (error) {
      assertCurrent(op);
      if (
        error instanceof GatewayBindingError &&
        ['ROTATION_PENDING', 'ROTATION_RESULT_UNKNOWN'].includes(error.code)
      )
        throw error;
      return false;
    }
  }
  async function run(
    caller: number,
    work: (op: Operation) => Promise<GatewayBindingResult>,
  ): Promise<GatewayBindingResult> {
    if (operation) return { ok: false, code: 'BUSY' };
    let op: Operation | null = null;
    try {
      op = { caller, session: deps.session(), controller: new AbortController(), submitted: false };
      operation = op;
      return await work(op);
    } catch (error) {
      // 断网/超时/取消/切号时，服务端可能已经提交；错误消息和响应正文不穿过 IPC。
      if (
        op?.submitted &&
        (!(error instanceof GatewayBindingError) ||
          !current(op.session) ||
          op.controller.signal.aborted)
      ) {
        uncertainOwners.add(op.session.owner);
        return { ok: false, code: 'RESULT_UNKNOWN' };
      }
      return { ok: false, code: error instanceof GatewayBindingError ? error.code : 'OFFLINE' };
    } finally {
      if (operation === op) operation = null;
    }
  }
  return {
    read(caller: number, input: unknown = {}) {
      const options = z.object({ recover: z.boolean().optional() }).strict().safeParse(input);
      if (!options.success)
        return Promise.resolve<GatewayBindingResult>({ ok: false, code: 'INVALID_INPUT' });
      return run(caller, async (op) => {
        prepared = null;
        const snapshot = await request(op);
        const ready = options.data.recover ? await recover(op) : undefined;
        assertCurrent(op);
        const result = present(op.session, snapshot, ready);
        prepared = { id: result.view.viewId, caller, session: op.session, snapshot };
        return result;
      });
    },
    submit(caller: number, input: unknown) {
      const parsed = submissionSchema.safeParse(input);
      if (!parsed.success)
        return Promise.resolve<GatewayBindingResult>({ ok: false, code: 'INVALID_INPUT' });
      return run(caller, async (op) => {
        const view = prepared;
        const data = parsed.data;
        if (!view || view.caller !== caller || view.id !== data.viewId || !current(view.session)) {
          throw new GatewayBindingError('STALE_VIEW');
        }
        if (data.intent === 'reauthorize' && data.username !== view.snapshot.binding?.username) {
          throw new GatewayBindingError('INVALID_INPUT');
        }
        prepared = null;
        assertCurrent(op);
        await deps.suspendCredentials(op.session.owner, op.controller.signal);
        assertCurrent(op);
        const body = JSON.stringify({
          deploymentId: view.snapshot.deploymentId,
          expectedBindingId: view.snapshot.binding?.id ?? null,
          username: data.username,
          password: data.password,
        });
        data.password = '';
        op.submitted = true;
        const snapshot = await request(op, body);
        // POST 已明确成功。后续 GET 凭据失败不能误报为需要重新提交。
        op.submitted = false;
        uncertainOwners.delete(op.session.owner);
        const ready = await recover(op);
        return present(op.session, snapshot, ready);
      }).finally(() => {
        parsed.data.password = '';
      });
    },
    cancel(caller: number) {
      if (prepared?.caller === caller) prepared = null;
      if (operation?.caller === caller) operation.controller.abort();
    },
    invalidate() {
      prepared = null;
      if (operation && !current(operation.session)) operation.controller.abort();
    },
  };
}
export type GatewayBindingService = ReturnType<typeof createGatewayBindingService>;
