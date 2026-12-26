import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DL_SESSION_HANDOFF_CHANNEL,
  DeviceLinkError,
  REMOTE_INVOKE_ALLOWLIST,
  resolveRemoteInvokeTimeoutMs,
  type InvokeResultPayload,
} from '@cindy/device-link';
import { creationOperation } from '../../../shared/remoteSessionCreation.js';
import { createRemoteSessionHandoff, LEGACY_TARGET_NEEDS_INBOUND_MESSAGE } from '../sessionHandoffRemote.js';
import { assertRemoteTaskActionReceiptCurrent, releaseRemoteTaskActionReceipt, renewTaskActionLeases, setTaskActionLeaseTransport, validateRemoteTaskActionReceipt } from '../../maker-ipc/remoteTaskActionReceipt.js';
import { AgentNetSessionLinks, type SessionHandle, type SessionRequestOptions, type SessionResult } from '@cindy/agent-net';
import { admitTaskAction } from '../../maker-ipc/taskActionAuthorization.js';

const issued: string[] = [];
afterEach(() => { issued.splice(0).forEach(releaseRemoteTaskActionReceipt); });

const accepted = {
  ok: true,
  agentKind: 'codex',
  wakeKind: 'queued',
  targetTitle: 'remote',
  targetLastUserSendAt: null,
};
function setup(outcome: unknown = { ok: true, result: accepted }) {
  const invoke = vi.fn(async (_device: string, _channel: string, args: unknown[]): Promise<InvokeResultPayload> => {
    if ((args[0] as { action?: string }).action === 'task-action-capability') return { ok: true, result: { taskActionVersion: 1 } };
    issued.push((args[0] as { taskActionReceipt: string }).taskActionReceipt);
    if (outcome instanceof Error) throw outcome;
    return outcome as InvokeResultPayload;
  });
  const send = createRemoteSessionHandoff({ invoke, captureAccess: () => () => {} });
  return {
    invoke,
    send: () =>
      send(
        { deviceId: 'mbp', sessionId: 's9' },
        { message: 'hi', sender: async () => ({ sessionId: 'me', title: 'T' }) },
      ),
  };
}

// v206 的写入边界用插件授权模拟撤销。此处走普通会话相同的授权上下文。
async function admitSessionAction(approved: () => boolean) {
  const assertCurrentSync = () => {
    if (!approved()) throw new Error('TASK_ACTION_AUTHORIZATION_EXPIRED');
  };
  const decision = await admitTaskAction({
    sessionId: 'me', server: 'cindy_helper', tool: 'send_to_session', args: {},
  }, {
    key: 'author', delegated: false, ownerInput: true,
    assertCurrent: async () => assertCurrentSync(), assertCurrentSync,
  });
  if (!decision.ok || !decision.run) throw new Error('Expected task action admission');
  return decision.run;
}

describe('cross-device send_to_session sender', () => {
  it.each(['normal', 'resume', 'revoked-after-write', 'revoked-before-write', 'refused', 'resume-refused'] as const)(
    'tracks actual Agent-Net continuation delivery and receipts (%s)', async mode => {
      let approved = true;
      let writes = 0;
      const requests: SessionRequestOptions[] = [];
      let session: SessionHandle;
      const makeSession = (): SessionHandle => ({
        bufferedAmount: 0, closedReason: null,
        open: async (_payload, _timeout, onSettled) => {
          const opened = { protocolVersion: 2, capabilities: [], agentNetResumeOnly: true, agentNetInvokeEpoch: 'fixture-epoch' };
          onSettled?.({ opened });
          return opened;
        },
        accept() {}, reject() {}, close() {}, presence() {}, respond() {}, push() {}, dispose() {}, cancelRequest() {},
        request: async (_channel, args, options): Promise<SessionResult> => {
          const wire = args[0] as { action?: string; taskActionReceipt?: string };
          if (wire.action === 'task-action-capability') {
            return { ok: true, result: { ok: true, result: { taskActionVersion: 1, taskActionLease: 1 } } };
          }
          if (!wire.taskActionReceipt || !options) throw new Error('Expected task-action request');
          if (!issued.includes(wire.taskActionReceipt)) issued.push(wire.taskActionReceipt);
          requests.push(options);
          writes += 1;
          if (writes === 1 && (mode === 'resume' || mode === 'revoked-after-write' || mode === 'resume-refused')) {
            if (mode === 'revoked-after-write') approved = false;
            session = makeSession();
            await links.openLink('mbp', {});
            return { ok: false, error: { code: 'SESSION_REPLACED', message: 'fixture replacement after write' } };
          }
          if (mode === 'refused' || mode === 'resume-refused') {
            return { ok: true, result: { ok: false, error: { code: 'REMOTE_DISABLED', message: 'remote control disabled' } } };
          }
          return { ok: true, result: { ok: true, result: accepted } };
        },
      });
      session = makeSession();
      const links = new AgentNetSessionLinks({
        session: () => session, connectionEpoch: () => 1, selfDeviceId: () => 'controller',
        log: { debug() {}, info() {}, warn() {}, error() {} },
      });
      const send = createRemoteSessionHandoff({
        captureAccess: () => () => {},
        invoke: (device, channel, args, options) => links.invoke(device, { channel, args }, 1000, {
          ...options,
          preSend: () => {
            const wire = args[0] as { taskActionReceipt?: string };
            if (wire.taskActionReceipt) {
              if (!issued.includes(wire.taskActionReceipt)) issued.push(wire.taskActionReceipt);
              if (mode === 'revoked-before-write') approved = false;
            }
            options?.preSend?.();
          },
        }),
      });
      const run = await admitSessionAction(() => approved);
      try {
        await links.openLink('mbp', {});
        const result = await run(() => send({ deviceId: 'mbp', sessionId: 's9' }, {
          message: 'hi', sender: async () => ({ sessionId: 'me' }),
        }));
        expect(result).toMatchObject(mode === 'revoked-after-write' || mode === 'resume-refused' ? { ok: false, errorCode: 'DELIVERY_UNKNOWN' }
          : mode === 'refused' ? { ok: false, errorCode: 'REMOTE_DISABLED' }
          : mode === 'revoked-before-write' ? { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY' } : accepted);
        expect(writes).toBe(mode === 'resume' || mode === 'resume-refused' ? 2 : mode === 'revoked-before-write' ? 0 : 1);
        if (mode === 'resume' || mode === 'resume-refused') {
          expect(requests[1]?.id).toBe(requests[0]?.id);
          expect(requests[1]?.extra).toMatchObject({ agentNetResumeOnly: true });
        }
        approved = true;
        if (mode === 'revoked-before-write' || mode === 'refused') {
          await expect(assertRemoteTaskActionReceiptCurrent(issued.at(-1)!)).rejects.toThrow('TASK_ACTION_AUTHORIZATION_EXPIRED');
        } else {
          await expect(assertRemoteTaskActionReceiptCurrent(issued.at(-1)!)).resolves.toBeUndefined();
        }
      } finally { links.stop(); }
    },
  );

  it('does not write a leased message when the task action loses authorization while waiting to send', async () => {
    let approved = true;
    let written = false;
    const send = createRemoteSessionHandoff({
      captureAccess: () => () => {},
      invoke: async (_device, _channel, args, options) => {
        const wire = args[0] as { action?: string; taskActionReceipt: string };
        if (wire.action === 'task-action-capability') return { ok: true, result: { taskActionVersion: 1, taskActionLease: 1 } };
        issued.push(wire.taskActionReceipt);
        approved = false;
        options?.preSend?.();
        written = true;
        return { ok: true, result: accepted };
      },
    });
    const run = await admitSessionAction(() => approved);
    const result = await run(() => send({ deviceId: 'mbp', sessionId: 's9' }, {
      message: 'hi', sender: async () => ({ sessionId: 'me' }),
    }));
    expect(result).toMatchObject({ ok: false, errorCode: 'UNSUPPORTED_CAPABILITY' });
    expect(written).toBe(false);
    approved = true;
    await expect(assertRemoteTaskActionReceiptCurrent(issued.at(-1)!)).rejects.toThrow('TASK_ACTION_AUTHORIZATION_EXPIRED');
  });

  it.each([true, false])('retains delivery uncertainty when authorization fails without a write callback (inFlight=%s)', async inFlight => {
    let approved = true;
    const send = createRemoteSessionHandoff({
      captureAccess: () => () => {},
      invoke: async (_device, _channel, args, options) => {
        const wire = args[0] as { action?: string; taskActionReceipt: string };
        if (wire.action === 'task-action-capability') return { ok: true, result: { taskActionVersion: 1 } };
        issued.push(wire.taskActionReceipt);
        options?.preSend?.();
        approved = false;
        try { options?.preSend?.(); } catch {
          throw Object.assign(new DeviceLinkError('LINK_NOT_OPEN', 'authorization refused'), { inFlight });
        }
        throw new Error('Expected authorization refusal');
      },
    });
    const run = await admitSessionAction(() => approved);
    expect(await run(() => send({ deviceId: 'mbp', sessionId: 's9' }, {
      message: 'hi', sender: async () => ({ sessionId: 'me' }),
    }))).toMatchObject({ ok: false, errorCode: inFlight ? 'DELIVERY_UNKNOWN' : 'UNSUPPORTED_CAPABILITY' });
    approved = true;
    expect(await validateRemoteTaskActionReceipt('mbp', {
      receiptId: issued.at(-1)!, sessionId: 'me', targetSessionId: 's9', message: 'hi',
    })).toBe(inFlight);
  });

  it.each(['send', 'create'] as const)('can revoke a leased %s that timed out before admission', async action => {
    let authorized = true;
    let receiptId = '';
    const deviceId = 'timeout-' + action;
    const send = createRemoteSessionHandoff({
      captureAccess: () => () => { if (!authorized) throw new Error('signed out'); },
      invoke: async (_device, _channel, args) => {
        const wire = args[0] as { action?: string; taskActionReceipt: string };
        if (wire.action === 'task-action-capability') {
          return { ok: true, result: { taskActionVersion: 1, taskActionLease: 1, ordinaryCreateVersion: 1 } };
        }
        receiptId = wire.taskActionReceipt;
        issued.push(receiptId);
        throw Object.assign(new DeviceLinkError('INVOKE_TIMEOUT', 'timed out before admission'), { inFlight: true });
      },
    });
    const updateLease = vi.fn(async (_device: string, request: Record<string, unknown>): Promise<InvokeResultPayload> =>
      ({ ok: true, result: { unknown: request.renew } }));
    try {
      expect(await send({ deviceId, sessionId: 'b79f8186-1a97-4bcf-98e7-43048c9ecfb4' }, {
        message: 'hi', sender: async () => ({ sessionId: 'me' }),
        ...(action === 'create' ? { create: async () => ({ permissionMode: 'ask' as const }) } : {}),
      })).toMatchObject({ ok: false, errorCode: 'DELIVERY_UNKNOWN' });
      setTaskActionLeaseTransport(updateLease);
      await renewTaskActionLeases();
      expect(updateLease).toHaveBeenCalledWith(deviceId, { action: 'task-action-lease', renew: [receiptId], revoke: [] });
      authorized = false;
      await renewTaskActionLeases();
      expect(updateLease).toHaveBeenCalledWith(deviceId, { action: 'task-action-lease', renew: [], revoke: [receiptId] });
    } finally {
      setTaskActionLeaseTransport(null);
    }
  });

  it.each(['probe-return', 'probe-throw', 'create-return'] as const)(
    'classifies creation failure at the actual send phase (%s)', async phase => {
      const failure = { ok: false as const, error: { code: 'IPC_ERROR' as const, message: 'Error: [PRECONDITION_FAILED] Task visibility is not ready' } };
      const invoke = vi.fn(async (_device: string, _channel: string, args: unknown[]): Promise<InvokeResultPayload> => {
        if ((args[0] as { action?: string }).action === 'task-action-capability') {
          if (phase === 'probe-throw') throw new Error(failure.error.message);
          return phase === 'probe-return' ? failure : { ok: true, result: { taskActionVersion: 1, ordinaryCreateVersion: 1 } };
        }
        issued.push((args[0] as { taskActionReceipt: string }).taskActionReceipt);
        return failure;
      });
      const send = createRemoteSessionHandoff({ invoke, captureAccess: () => () => {} });
      expect(await send({ deviceId: 'mbp', sessionId: 'new-id' }, {
        message: 'hi', sender: async () => ({ sessionId: 'me' }), create: async () => ({ permissionMode: 'ask' }),
      })).toMatchObject({ ok: false, errorCode: phase === 'create-return' ? 'DELIVERY_UNKNOWN' : 'REMOTE_UNAVAILABLE' });
      expect(invoke).toHaveBeenCalledTimes(phase === 'create-return' ? 2 : 1);
      if (phase !== 'create-return') expect(invoke.mock.calls[0]![2][0]).toEqual({ action: 'task-action-capability', sessionId: 'new-id' });
    },
  );

  it.each([
    ['timeout returned by the probe', { ok: false, error: { code: 'INVOKE_TIMEOUT', message: 'timed out' } }, 'REMOTE_UNAVAILABLE'],
    ['in-flight timeout thrown by the probe', Object.assign(new DeviceLinkError('INVOKE_TIMEOUT', 'timed out'), { inFlight: true }), 'REMOTE_UNAVAILABLE'],
    ['timeout thrown by the probe', new DeviceLinkError('INVOKE_TIMEOUT', 'timed out'), 'REMOTE_UNAVAILABLE'],
    ['host error thrown by the probe', new Error('Error: [PRECONDITION_FAILED] Task visibility is not ready'), 'REMOTE_UNAVAILABLE'],
    ['offline probe', { ok: false, error: { code: 'DEVICE_OFFLINE', message: '' } }, 'REMOTE_DEVICE_OFFLINE'],
    ['probe on an older computer', new DeviceLinkError('CHANNEL_NOT_ALLOWED', 'no'), 'REMOTE_UNSUPPORTED'],
  ] as const)('reports an existing-task message as not sent when only the capability probe failed (%s)', async (_name, probe, errorCode) => {
    const invoke = vi.fn(async (_device: string, _channel: string, args: unknown[]): Promise<InvokeResultPayload> => {
      if ((args[0] as { action?: string }).action !== 'task-action-capability') throw new Error('message must not be sent');
      if (probe instanceof Error) throw probe;
      return probe as InvokeResultPayload;
    });
    const result = await createRemoteSessionHandoff({ invoke, captureAccess: () => () => {} })(
      { deviceId: 'mbp', sessionId: 's9' }, { message: 'hi', sender: async () => ({ sessionId: 'me' }) });
    expect(result).toMatchObject({ ok: false, errorCode });
    expect(result.ok === false && result.message).toContain('没有发出');
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke.mock.calls[0]![2][0]).toEqual({ action: 'task-action-capability', sessionId: 's9' });
  });

  it('keeps an existing-task message uncertain when the timeout comes after the probe succeeded', async () => {
    const s = setup(Object.assign(new DeviceLinkError('INVOKE_TIMEOUT', 'timed out'), { inFlight: true }));
    expect(await s.send()).toMatchObject({ ok: false, errorCode: 'DELIVERY_UNKNOWN' });
    expect(s.invoke).toHaveBeenCalledTimes(2);
    expect(await validateRemoteTaskActionReceipt('mbp', {
      receiptId: issued.at(-1)!, sessionId: 'me', targetSessionId: 's9', message: 'hi',
    })).toBe(true);
  });

  it('旧电脑无建档能力时只探测，不发送正文', async () => {
    const { invoke } = setup();
    const send = createRemoteSessionHandoff({ invoke, captureAccess: () => () => {}, inboundAccessBlock: () => 'controller-revoked' });
    expect(await send({ deviceId: 'mbp', sessionId: 'new-id' }, {
      message: 'hi', sender: async () => ({ sessionId: 'me' }), create: async () => ({ permissionMode: 'ask' }),
    })).toMatchObject({ errorCode: 'REMOTE_UNSUPPORTED' });
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke.mock.calls[0]![2][0]).toEqual({ action: 'task-action-capability', sessionId: 'new-id' });
  });

  it('preserves an explicit budget-model creation rejection', async () => {
    const rejection = { ok: false as const, errorCode: 'BUDGET_MODEL_REQUIRES_API_MODE', message: '需切换到 API 模式' };
    const invoke = vi.fn(async (_device: string, _channel: string, args: unknown[]): Promise<InvokeResultPayload> => {
      if ((args[0] as { action?: string }).action === 'task-action-capability')
        return { ok: true, result: { taskActionVersion: 1, ordinaryCreateVersion: 1 } };
      issued.push((args[0] as { taskActionReceipt: string }).taskActionReceipt);
      return { ok: true, result: rejection };
    });
    const send = createRemoteSessionHandoff({ invoke, captureAccess: () => () => {} });
    const create = { permissionMode: 'ask' as const, model: 'codex/test-budget-model' };
    expect(await send({ deviceId: 'mbp', sessionId: 'new-id' }, {
      message: 'hi', sender: async () => ({ sessionId: 'me' }), create: async () => create,
    })).toEqual(rejection);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(await validateRemoteTaskActionReceipt('mbp', { receiptId: issued.at(-1)!, sessionId: 'me', targetSessionId: 'new-id',
      message: 'hi', operation: creationOperation(create) })).toBe(false);
  });

  it.each([
    ['older host', false, undefined, 'Fix login'],
    ['current host', true, undefined, undefined],
    ['explicit title on an older host', false, 'Ticket 42', 'Ticket 42'],
    ['explicit title on a current host', true, 'Ticket 42', 'Ticket 42'],
  ] as const)('negotiates ordinary creation and binds its exact title without retrying (%s)', async (_case, autoTitle, title, expectedTitle) => {
    const create = { permissionMode: 'ask' as const, projectDir: '/remote/project', model: 'selected', ...(title ? { title } : {}) };
    const expectedCreate = { ...create, ...(expectedTitle ? { title: expectedTitle } : {}) };
    const message = 'Fix\n  login';
    const sender = { sessionId: 'me' };
    let supported = false;
    const invoke = vi.fn(async (_device: string, _channel: string, args: unknown[]): Promise<InvokeResultPayload> => {
      const wire = args[0] as { action?: string; taskActionReceipt: string; create?: unknown };
      if (wire.action === 'task-action-capability') return { ok: true, result: {
        taskActionVersion: 1, ordinaryCreateVersion: supported ? 1 : undefined,
        ...(autoTitle ? { ordinaryCreateAutoTitle: 1 } : {}),
      } };
      issued.push(wire.taskActionReceipt);
      expect(wire.action).toBe('create');
      expect(wire.create).toEqual(expectedCreate);
      return { ok: true, result: { ...accepted, wakeKind: 'created', targetSessionId: '22222222-2222-4222-8222-222222222222', model: 'selected',
        workingDir: '/remote/project', projectDir: '/remote/project', workspaceKind: 'project',
        worktreePath: null, effort: null, providerId: null, fastMode: false } };
    });
    const send = createRemoteSessionHandoff({ invoke, captureAccess: () => () => {} });
    const run = () => send({ deviceId: 'mbp', sessionId: '22222222-2222-4222-8222-222222222222' }, {
      message, sender: async () => sender, create: async () => create,
    });
    expect(await run()).toMatchObject({ ok: false, errorCode: 'REMOTE_UNSUPPORTED' });
    expect(invoke).toHaveBeenCalledOnce();
    supported = true;
    expect(await run()).toMatchObject({ ok: true, wakeKind: 'created', model: 'selected' });
    expect(invoke).toHaveBeenCalledTimes(3);
    const receipt = { receiptId: issued.at(-1)!, sessionId: 'me', targetSessionId: '22222222-2222-4222-8222-222222222222', message };
    expect(await validateRemoteTaskActionReceipt('mbp', { ...receipt, operation: creationOperation(expectedCreate) })).toBe(true);
    expect(await validateRemoteTaskActionReceipt('mbp', receipt)).toBe(false);
    expect(await validateRemoteTaskActionReceipt('mbp', { ...receipt, operation: creationOperation({ ...expectedCreate, permissionMode: 'bypassPermissions' }) })).toBe(false);
    expect(await validateRemoteTaskActionReceipt('mbp', { ...receipt, operation: creationOperation({ ...expectedCreate, title: 'Changed' }) })).toBe(false);
  });

  it.each(['ACCESS_REVOKED', 'PERMISSION_DENIED'])('对端处理后复核返回 %s，追加消息保留原回执且不重发', async code => {
    const invoke = vi.fn<Parameters<typeof createRemoteSessionHandoff>[0]['invoke']>(async (_device, _channel, args, options) => {
      const wire = args[0] as { action?: string; taskActionReceipt: string };
      if (wire.action === 'task-action-capability') return { ok: true, result: { taskActionVersion: 1, taskActionLease: 1 } };
      issued.push(wire.taskActionReceipt);
      options?.preSend?.();
      options?.onRequestWritten?.();
      return { ok: false, error: { code: 'IPC_ERROR', message: `[${code}] expired` } };
    });
    const send = createRemoteSessionHandoff({ invoke, captureAccess: () => () => {} });
    expect(await send({ deviceId: 'mbp', sessionId: 's9' }, { message: 'hi', sender: async () => ({ sessionId: 'me' }) }))
      .toMatchObject({ ok: false, errorCode: 'DELIVERY_UNKNOWN' });
    expect(invoke).toHaveBeenCalledTimes(2);
    await expect(assertRemoteTaskActionReceiptCurrent(issued.at(-1)!)).resolves.toBeUndefined();
  });

  it.each(['disconnect', 'revoked'] as const)('keeps a written creation uncertain after %s', async phase => {
    const invoke = vi.fn<Parameters<typeof createRemoteSessionHandoff>[0]['invoke']>(async (_device, _channel, args, options) => {
      const wire = args[0] as { action?: string; taskActionReceipt: string };
      if (wire.action === 'task-action-capability')
        return { ok: true, result: { taskActionVersion: 1, ordinaryCreateVersion: 1 } };
      issued.push(wire.taskActionReceipt);
      options?.preSend?.();
      options?.onRequestWritten?.();
      if (phase === 'disconnect') throw new DeviceLinkError('LINK_NOT_OPEN', 'closed');
      return { ok: false, error: { code: 'IPC_ERROR', message: '[ACCESS_REVOKED] expired' } };
    });
    const create = { title: 'T', permissionMode: 'ask' as const };
    const send = createRemoteSessionHandoff({ invoke, captureAccess: () => () => {} });
    const target = { deviceId: 'mbp', sessionId: '22222222-2222-4222-8222-222222222222' };
    expect(await send(target, { message: 'hi', sender: async () => ({ sessionId: 'me' }), create: async () => create }))
      .toMatchObject({ ok: false, errorCode: 'DELIVERY_UNKNOWN' });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(await validateRemoteTaskActionReceipt('mbp', { receiptId: issued.at(-1)!, sessionId: 'me',
      targetSessionId: target.sessionId, message: 'hi', operation: creationOperation(create) })).toBe(true);
  });

  // #6399, unit: the existing result-code matrix did not inspect receipt lifetime.
  // Known-unsent attempts must not exhaust the 256 live delivery slots; unknown
  // attempts and accepted queued messages must remain verifiable by the receiver.
  it.each([
    [Object.assign(new DeviceLinkError('DEVICE_OFFLINE', ''), { inFlight: false }), false],
    [new Error('[DEVICE_LINK_CONTROL_DISABLED] off'), false],
    [{ ok: false, error: { code: 'DEVICE_OFFLINE', message: '' } }, false],
    [{ ok: true, result: { ok: false, errorCode: 'ARCHIVED' } }, false],
    [Object.assign(new DeviceLinkError('NOT_CONNECTED', ''), { inFlight: true }), true],
    [Object.assign(new DeviceLinkError('INVOKE_TIMEOUT', ''), { inFlight: true }), true],
    [new DeviceLinkError('INVOKE_TIMEOUT', ''), true],
    [{ ok: false, error: { code: 'BACKPRESSURE', message: 'receipt query overloaded' } }, true],
    [new Error('unknown transport failure'), true],
    [{ ok: true, result: accepted }, true],
    [{ ok: true, result: { ...accepted, wakeKind: 'future-mode' } }, true],
    [{ ok: true, result: { ...accepted, wakeKind: 'resumed' } }, false],
  ])('retains a receipt only while delivery may need it (%#)', async (outcome, retained) => {
    await setup(outcome).send();
    expect(await validateRemoteTaskActionReceipt('mbp', {
      receiptId: issued.at(-1)!, sessionId: 'me', targetSessionId: 's9', message: 'hi',
    })).toBe(retained);
  });

  it('keeps sending after more than 256 proven pre-send failures', async () => {
    const s = setup(Object.assign(new DeviceLinkError('DEVICE_OFFLINE', ''), { inFlight: false }));
    for (let attempt = 0; attempt < 260; attempt++) {
      expect(await s.send()).toMatchObject({ ok: false, errorCode: 'REMOTE_DEVICE_OFFLINE' });
    }
    expect(s.invoke).toHaveBeenCalledTimes(520);
  });

  it('sends one request on the same-account handoff channel and returns the remote acceptance', async () => {
    expect(REMOTE_INVOKE_ALLOWLIST.has(DL_SESSION_HANDOFF_CHANNEL)).toBe(true);
    // 慢恢复的任务不能被默认 30s 误报成结果未知。
    expect(resolveRemoteInvokeTimeoutMs(DL_SESSION_HANDOFF_CHANNEL)).toBe(65_000);
    const s = setup();
    expect(await s.send()).toEqual(accepted);
    expect(s.invoke).toHaveBeenCalledTimes(2);
    expect(s.invoke).toHaveBeenCalledWith(
      'mbp',
      DL_SESSION_HANDOFF_CHANNEL,
      [{ sessionId: 's9', message: 'hi', sender: { sessionId: 'me', title: 'T' }, taskActionReceipt: expect.any(String) }],
      { preSend: expect.any(Function), onRequestWritten: expect.any(Function) },
    );
  });

  function oneWay(capability: Record<string, number>) {
    const invoke = vi.fn(async (_device: string, _channel: string, args: unknown[]): Promise<InvokeResultPayload> => {
      if ((args[0] as { action?: string }).action === 'task-action-capability') return { ok: true, result: capability };
      issued.push((args[0] as { taskActionReceipt: string }).taskActionReceipt);
      return { ok: true, result: accepted };
    });
    const send = createRemoteSessionHandoff({ invoke, captureAccess: () => () => {}, inboundAccessBlock: () => 'remote-control' });
    return { invoke, send: () => send({ deviceId: 'mbp', sessionId: 's9' }, { message: 'hi', sender: async () => ({ sessionId: 'me', title: 'T' }) }) };
  }

  it('sends one way under a lease when this computer does not accept replies, and tells the target', async () => {
    const s = oneWay({ taskActionVersion: 1, taskActionLease: 1 });
    expect(await s.send()).toEqual({ ...accepted, replyAccess: 'remote-control' });
    expect(s.invoke.mock.calls[1]![2][0]).toMatchObject({
      taskActionLease: 1,
      sender: { sessionId: 'me', title: 'T', replyUnavailable: true },
    });
    expect(await validateRemoteTaskActionReceipt('mbp', { receiptId: issued.at(-1)!, sessionId: 'me', targetSessionId: 's9', message: 'hi' }))
      .toBe(false);
  });

  it('stops before sending to an older target that would have to call this computer back', async () => {
    const s = oneWay({ taskActionVersion: 1 });
    expect(await s.send()).toEqual({ ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: LEGACY_TARGET_NEEDS_INBOUND_MESSAGE, replyAccess: 'remote-control' });
    expect(s.invoke).toHaveBeenCalledOnce();
  });

  it('says an older computer does not support it instead of failing silently', async () => {
    for (const outcome of [
      { ok: false, error: { code: 'CHANNEL_NOT_ALLOWED', message: 'no' } },
      new DeviceLinkError('CHANNEL_NOT_ALLOWED', 'no'),
    ]) {
      const result = await setup(outcome).send();
      expect(result).toMatchObject({ ok: false, errorCode: 'REMOTE_UNSUPPORTED' });
      expect(result.ok === false && result.message).toContain('没有发出');
    }
  });

  it('separates not-sent failures from an unknown delivery', async () => {
    const cases: Array<[unknown, string]> = [
      [new DeviceLinkError('DEVICE_OFFLINE', ''), 'REMOTE_DEVICE_OFFLINE'],
      [new DeviceLinkError('REMOTE_DISABLED', ''), 'REMOTE_DISABLED'],
      [new Error('[DEVICE_LINK_CONTROL_DISABLED] off'), 'REMOTE_DISABLED'],
      [new DeviceLinkError('LINK_NOT_OPEN', ''), 'REMOTE_UNAVAILABLE'],
      [
        {
          ok: false,
          // 隧道层的 NOT_FOUND 也可能来自 handler 完成后的复核：无法证明没投递。
          error: { code: 'IPC_ERROR', message: 'Error: [NOT_FOUND] Session does not exist' },
        },
        'DELIVERY_UNKNOWN',
      ],
      // 目标任务不存在由 handler 以数据返回，是确定结果。
      [{ ok: true, result: { ok: false, errorCode: 'NOT_FOUND', message: 'gone' } }, 'NOT_FOUND'],
      [{ ok: true, result: { ok: false, errorCode: 'ARCHIVED', message: 'archived' } }, 'ARCHIVED'],
      [
        // Agent 没能启动时消息可能已记入目标任务，不能原样透传成可直接重试的错误。
        { ok: true, result: { ok: false, errorCode: 'AGENT_NOT_READY', message: 'x' } },
        'DELIVERY_UNKNOWN',
      ],
      // 已发出但没有可信回执:可能已送达,不能说「没有发出」。
      [new DeviceLinkError('INVOKE_TIMEOUT', ''), 'DELIVERY_UNKNOWN'],
      [
        Object.assign(new DeviceLinkError('NOT_CONNECTED', ''), { inFlight: true }),
        'DELIVERY_UNKNOWN',
      ],
      [
        {
          ok: false,
          error: { code: 'IPC_ERROR', message: 'Error: [INTERNAL] owner check failed' },
        },
        'DELIVERY_UNKNOWN',
      ],
      [
        { ok: true, result: { ok: true, agentKind: 'weird', wakeKind: 'queued' } },
        'DELIVERY_UNKNOWN',
      ],
      [{ ok: true, result: 'nope' }, 'DELIVERY_UNKNOWN'],
      // 目标电脑的内部错误可能发生在消息已记入任务之后。
      [
        { ok: true, result: { ok: false, errorCode: 'INTERNAL', message: 'x' } },
        'DELIVERY_UNKNOWN',
      ],
      [
        { ok: true, result: { ok: false, errorCode: 'SOMETHING_NEW', message: 'x' } },
        'DELIVERY_UNKNOWN',
      ],
    ];
    for (const [outcome, errorCode] of cases) {
      const s = setup(outcome);
      expect(await s.send()).toMatchObject({ ok: false, errorCode });
      // 任何失败都不自动重发。
      expect(s.invoke).toHaveBeenCalledTimes(2);
    }
  });

  it('does not send when the account scope is already changing', async () => {
    const invoke = vi.fn();
    const send = createRemoteSessionHandoff({
      invoke,
      captureAccess: () => {
        throw new Error('changing');
      },
    });
    expect(
      await send(
        { deviceId: 'mbp', sessionId: 's9' },
        { message: 'hi', sender: async () => ({ sessionId: 'me' }) },
      ),
    ).toMatchObject({ ok: false, errorCode: 'HOST_NOT_READY' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['send', 'create'] as const)('reports no dispatch for %s when the account changes during the capability check', async action => {
    let owner = 1;
    const invoke = vi.fn(async (): Promise<InvokeResultPayload> => {
      owner += 1;
      return { ok: true, result: { taskActionVersion: 1, ordinaryCreateVersion: 1 } };
    });
    const send = createRemoteSessionHandoff({
      invoke,
      captureAccess: () => {
        const captured = owner;
        return () => {
          if (captured !== owner) throw new Error('History owner changed');
        };
      },
    });
    const result = await send({ deviceId: 'mbp', sessionId: 's9' }, {
      message: 'hi',
      sender: async () => ({ sessionId: 'me' }),
      ...(action === 'create' ? { create: async () => ({ permissionMode: 'ask' as const }) } : {}),
    });
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith(
      'mbp', DL_SESSION_HANDOFF_CHANNEL, [{ action: 'task-action-capability', sessionId: 's9' }],
      { preSend: expect.any(Function) },
    );
    expect(result).toMatchObject({ ok: false, errorCode: 'HOST_NOT_READY', message: '账号正在切换，消息没有发出。' });
  });

  it.each(['send', 'create', 'written', 'in-flight'] as const)(
    'distinguishes account changes at the final handoff guard (%s)', async phase => {
      let generation = 1;
      let writes = 0;
      const send = createRemoteSessionHandoff({
        captureAccess: () => {
          const captured = generation;
          return () => {
            if (captured !== generation) throw new Error('History owner changed');
          };
        },
        invoke: async (_device, _channel, args, options) => {
          const wire = args[0] as { action?: string; taskActionReceipt: string };
          if (wire.action === 'task-action-capability') {
            return { ok: true, result: { taskActionVersion: 1, ordinaryCreateVersion: 1 } };
          }
          issued.push(wire.taskActionReceipt);
          options?.preSend?.();
          if (phase === 'written') {
            writes++;
            options?.onRequestWritten?.();
          }
          generation++;
          try {
            options?.preSend?.();
          } catch (error) {
            if (phase === 'in-flight') throw Object.assign(new DeviceLinkError('LINK_NOT_OPEN', ''), { inFlight: true });
            throw error;
          }
          writes++;
          return { ok: true, result: accepted };
        },
      });
      const result = await send({ deviceId: 'mbp', sessionId: 's9' }, {
        message: 'hi', sender: async () => ({ sessionId: 'me' }),
        ...(phase === 'create' ? { create: async () => ({ permissionMode: 'ask' as const }) } : {}),
      });
      expect(writes).toBe(phase === 'written' ? 1 : 0);
      expect(result).toMatchObject(phase === 'send' || phase === 'create'
        ? { ok: false, errorCode: 'HOST_NOT_READY', message: '账号正在切换，消息没有发出。' }
        : { ok: false, errorCode: 'DELIVERY_UNKNOWN' });
    },
  );

  it('holds one account record across the sender lookup, the send and the reply', async () => {
    let owner = 1;
    const captureAccess = () => {
      const captured = owner;
      return () => {
        if (captured !== owner) throw new Error('Owner changed');
      };
    };
    const target = { deviceId: 'mbp', sessionId: 's9' };
    // 读来源期间切换账号：还没发出。
    const beforeSend = vi.fn(async (): Promise<InvokeResultPayload> => ({
      ok: true,
      result: accepted,
    }));
    const early = await createRemoteSessionHandoff({ invoke: beforeSend, captureAccess })(target, {
      message: 'hi',
      sender: async () => {
        owner += 1;
        return { sessionId: 'me', title: 'old account title' };
      },
    });
    expect(early).toMatchObject({ ok: false, errorCode: 'HOST_NOT_READY' });
    expect(beforeSend).not.toHaveBeenCalled();
    // 发出后、回执前切换账号：结果未知，且不返回上一个账号的任务信息。
    const inFlight = vi.fn(async (_device: string, _channel: string, args: unknown[]): Promise<InvokeResultPayload> => {
      if ((args[0] as { action?: string }).action === 'task-action-capability') return { ok: true, result: { taskActionVersion: 1 } };
      issued.push((args[0] as { taskActionReceipt: string }).taskActionReceipt);
      owner += 1;
      return { ok: true, result: { ...accepted, targetTitle: 'old account task' } };
    });
    const late = await createRemoteSessionHandoff({ invoke: inFlight, captureAccess })(target, {
      message: 'hi',
      sender: async () => ({ sessionId: 'me' }),
    });
    expect(late).toMatchObject({ ok: false, errorCode: 'DELIVERY_UNKNOWN' });
    expect(JSON.stringify(late)).not.toContain('old account task');
  });
});
