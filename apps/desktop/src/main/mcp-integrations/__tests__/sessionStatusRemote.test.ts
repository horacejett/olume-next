import { describe, expect, it, vi } from 'vitest';
import { DeviceLinkError, providerShareHostPeer, sharedTaskHostPeer, type InvokeResultPayload } from '@cindy/device-link';
import { createRemoteSessionsCompleter, createRemoteSessionsStatusSetter, remoteSessionMutationFailure } from '../sessionStatusRemote.js';
import { TASK_BUSY_ARCHIVE_BLOCKED_MESSAGE } from '../../localDb/archiveBusyGuard.js';
import { createDeviceUnresponsiveError } from '../../device-link/responsivenessTracker.js';
import { admitTaskAction } from '../../maker-ipc/taskActionAuthorization.js';

const request = { deviceId: 'studio', sessionIds: ['s1', 's2', 's3'], status: 'active' as const };
const row = (id: string) => ({ ok: true as const, result: { id, status: 'active', title: 'remote title', workingDir: null } });
function setup(outcome: InvokeResultPayload | Error) {
  const invoke = vi.fn(async () => {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  return { invoke, setStatus: createRemoteSessionsStatusSetter({ invoke, captureAccess: () => () => {} }) };
}

describe('remote session archive status', () => {
  // #6399, unit: invocation admission precedes transport queue/connection waits.
  // Exercise its actual preSend callback, preserving earlier receipts on rejection.
  it.each(['active', 'archived'] as const)('rechecks %s action at the final transport send', async status => {
    let current = true;
    const check = () => { if (!current) throw new Error('TASK_ACTION_AUTHORIZATION_EXPIRED'); };
    const decision = await admitTaskAction(
      { server: 'cindy_helper', tool: status === 'active' ? 'unarchive_sessions' : 'archive_sessions', sessionId: 'caller', args: {} },
      { key: 'input', ownerInput: true, delegated: false, assertCurrent: async () => check(), assertCurrentSync: check },
    );
    if (!decision.ok || !decision.run) throw new Error('Expected admission');
    const send = vi.fn();
    const setStatus = createRemoteSessionsStatusSetter({
      captureAccess: () => () => {},
      invoke: async (_device, _channel, args, options) => {
        if (args[0] === 's2') current = false; // connection wait completed after input replacement
        options?.preSend?.();
        send(args[0]);
        return { ok: true, result: { id: args[0], status, title: 'private title' } };
      },
    });
    expect(await decision.run(() => setStatus({ ...request, status }))).toMatchObject({
      ok: false, errorCode: 'TASK_ACTION_AUTHORIZATION_EXPIRED',
      changed: [{ sessionId: 's1', status, title: null }],
      failedSessionId: 's2', remainingSessionIds: ['s3'],
    });
    expect(send.mock.calls).toEqual([['s1']]);
  });

  // #6399, unit: account-only guards missed input replacement between remote
  // batch items. Preserve the first receipt while refusing later invocations.
  it('stops a batch when input authorization expires after the first receipt', async () => {
    let current = true;
    const decision = await admitTaskAction(
      { server: 'cindy_helper', tool: 'unarchive_sessions', sessionId: 'caller', args: {} },
      { key: 'input', ownerInput: true, delegated: false, assertCurrent: async () => {
        if (!current) throw new Error('TASK_ACTION_AUTHORIZATION_EXPIRED');
      } },
    );
    if (!decision.ok || !decision.run) throw new Error('Expected admission');
    const s = setup(row('s2'));
    s.invoke.mockImplementationOnce(async () => { current = false; return row('s1'); });
    expect(await decision.run(() => s.setStatus(request))).toMatchObject({
      ok: false, errorCode: 'TASK_ACTION_AUTHORIZATION_EXPIRED',
      changed: [{ sessionId: 's1', status: 'active' }],
      failedSessionId: 's2', remainingSessionIds: ['s3'],
    });
    expect(s.invoke).toHaveBeenCalledOnce();
  });

  it('uses only the existing patch-meta channel with the stripped id and status', async () => {
    const s = setup(row('s1'));
    expect(await s.setStatus({ ...request, sessionIds: ['s1'] })).toEqual({ ok: true, changed: [
      { sessionId: 's1', status: 'active', title: 'remote title', workingDir: null },
    ] });
    expect(s.invoke).toHaveBeenCalledExactlyOnceWith('studio', 'local-db:sessions:patch-meta', ['s1', { status: 'active' }], { preSend: expect.any(Function) });
  });

  it.each([
    ['DEVICE_OFFLINE', '', 'REMOTE_DEVICE_OFFLINE'],
    ['REMOTE_DISABLED', '', 'REMOTE_DISABLED'],
    ['ACCESS_REVOKED', '', 'REMOTE_ACCESS_REVOKED'],
    ['CHANNEL_NOT_ALLOWED', '', 'REMOTE_UNSUPPORTED'],
    ['VERSION_MISMATCH', '', 'REMOTE_UNSUPPORTED'],
    ['NOT_CONNECTED', '', 'REMOTE_UNAVAILABLE'],
    ['BACKPRESSURE', 'db worker RPC queue overloaded', 'REMOTE_RESULT_UNKNOWN'],
    ['IPC_ERROR', '[BACKPRESSURE] db worker RPC queue overloaded', 'REMOTE_RESULT_UNKNOWN'],
    ['IPC_ERROR', '[DEVICE_LINK_CONTROL_DISABLED] off', 'REMOTE_DISABLED'],
    ['IPC_ERROR', '[PRECONDITION_FAILED] 已删除的任务不能恢复或归档', 'PRECONDITION_FAILED'],
    ['IPC_ERROR', `[PRECONDITION_FAILED] ${TASK_BUSY_ARCHIVE_BLOCKED_MESSAGE}`, 'PRECONDITION_FAILED'],
    ['IPC_ERROR', `Error invoking remote method 'local-db:sessions:patch-meta': Error: [PRECONDITION_FAILED] ${TASK_BUSY_ARCHIVE_BLOCKED_MESSAGE}`, 'PRECONDITION_FAILED'],
    ['IPC_ERROR', '[PRECONDITION_FAILED] Bot task lifecycle is managed by teammate recovery and history controls', 'PRECONDITION_FAILED'],
    ['IPC_ERROR', '[PRECONDITION_FAILED] Worktree is busy or its recovery record could not be saved', 'REMOTE_RESULT_UNKNOWN'],
    ['IPC_ERROR', '[NOT_FOUND] Session 不存在', 'NOT_FOUND'],
    ['IPC_ERROR', '[NOT_FOUND] Session does not exist', 'REMOTE_RESULT_UNKNOWN'],
    ['IPC_ERROR', '[INTERNAL] failure after write', 'REMOTE_RESULT_UNKNOWN'],
    ['INVOKE_TIMEOUT', '', 'REMOTE_RESULT_UNKNOWN'],
  ] as const)('classifies %s / %s without retry or local fallback', async (code, message, expected) => {
    const s = setup({ ok: false, error: { code, message } });
    expect(await s.setStatus(request)).toMatchObject({ ok: false, errorCode: expected, changed: [], failedSessionId: 's1', remainingSessionIds: ['s2', 's3'] });
    expect(s.invoke).toHaveBeenCalledOnce();
  });

  it('classifies bare PRECONDITION_FAILED busy archive refusals without returning REMOTE_RESULT_UNKNOWN', () => {
    expect(remoteSessionMutationFailure('PRECONDITION_FAILED', TASK_BUSY_ARCHIVE_BLOCKED_MESSAGE)).toEqual({
      errorCode: 'PRECONDITION_FAILED',
      message: '目标任务仍在运行或准备运行，无法归档。',
    });
  });

  it('classifies the local responsiveness breaker rejection without sending another item', async () => {
    const s = setup(createDeviceUnresponsiveError('studio'));
    expect(await s.setStatus(request)).toMatchObject({
      ok: false, errorCode: 'REMOTE_UNAVAILABLE', changed: [],
      failedSessionId: 's1', remainingSessionIds: ['s2', 's3'],
    });
    expect(s.invoke).toHaveBeenCalledOnce();
  });

  it.each([false, true])('distinguishes local backpressure with inFlight=%s', async (inFlight) => {
    const s = setup(Object.assign(new DeviceLinkError('BACKPRESSURE', 'queue full'), { inFlight }));
    expect(await s.setStatus(request)).toMatchObject({
      ok: false, errorCode: inFlight ? 'REMOTE_RESULT_UNKNOWN' : 'REMOTE_UNAVAILABLE',
      changed: [], failedSessionId: 's1', remainingSessionIds: ['s2', 's3'],
    });
    expect(s.invoke).toHaveBeenCalledOnce();
  });

  it('keeps a timeout/disconnect after sending uncertain even when its code looks like a rejection', async () => {
    const s = setup(Object.assign(new DeviceLinkError('NOT_CONNECTED', ''), { inFlight: true }));
    expect(await s.setStatus(request)).toMatchObject({ errorCode: 'REMOTE_RESULT_UNKNOWN' });
    expect(s.invoke).toHaveBeenCalledOnce();
  });

  it('stops at the first failure, retains successful receipts, and never rolls them back', async () => {
    const s = setup({ ok: false, error: { code: 'DEVICE_OFFLINE', message: '' } });
    s.invoke.mockResolvedValueOnce(row('s1'));
    expect(await s.setStatus(request)).toMatchObject({ ok: false, errorCode: 'REMOTE_DEVICE_OFFLINE',
      changed: [{ sessionId: 's1', status: 'active' }], failedSessionId: 's2', remainingSessionIds: ['s3'],
    });
    expect(s.invoke).toHaveBeenCalledTimes(2);
  });

  it.each([null, {}, { id: 's1', status: 'archived' }, { id: 'other', status: 'active' }])('rejects an untrusted success receipt %j', async (result) => {
    const s = setup({ ok: true, result });
    expect(await s.setStatus(request)).toMatchObject({ errorCode: 'REMOTE_RESULT_UNKNOWN', changed: [] });
  });

  it('checks the same account snapshot before every send and after every receipt', async () => {
    let current = true;
    const check = vi.fn(() => { if (!current) throw new Error('owner changed'); });
    const captureAccess = vi.fn(() => check);
    const invoke = vi.fn(async (_device: string, _channel: string, args: unknown[], options?: { preSend?: () => void }) => {
      options?.preSend?.();
      if (args[0] === 's2') current = false;
      return row(String(args[0]));
    });
    const setStatus = createRemoteSessionsStatusSetter({ invoke, captureAccess });
    const result = await setStatus(request);
    expect(result).toMatchObject({ ok: false, errorCode: 'REMOTE_RESULT_UNKNOWN', failedSessionId: 's2', remainingSessionIds: ['s3'],
      changed: [{ sessionId: 's1', title: null, workingDir: null }],
    });
    expect(captureAccess).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result)).not.toContain('remote title');
  });

  it('does not send while the account boundary is unavailable', async () => {
    const invoke = vi.fn();
    const setStatus = createRemoteSessionsStatusSetter({ invoke, captureAccess: () => { throw new Error('switching'); } });
    expect(await setStatus(request)).toMatchObject({ errorCode: 'HOST_NOT_READY', changed: [] });
    expect(invoke).not.toHaveBeenCalled();
  });
});

// 移植自 Cindy v0.1.206，Apache-2.0，Copyright 2026 XD Inc.。上游原测锁定逐项协议和失败停发。
describe('createRemoteSessionsCompleter', () => {
  it('uses only the target-side completion operation and returns its ordered receipts', async () => {
    const handledAt = '2026-12-11T04:00:00.000Z';
    const items = [
      { sessionId: 'pinned', title: 'Pinned', workingDir: '/repo', mode: 'handled', inboxHandledAt: handledAt },
      { sessionId: 'ordinary', title: 'Ordinary', workingDir: '/repo', mode: 'archived' },
    ];
    const invoke = vi.fn().mockResolvedValueOnce({ ok: true, result: { ok: true, changed: [items[0]] } })
      .mockResolvedValueOnce({ ok: true, result: { ok: true, changed: [items[1]] } });
    const complete = createRemoteSessionsCompleter({ invoke, captureAccess: () => () => {} });

    expect(await complete('studio', ['pinned', 'ordinary'])).toEqual({ ok: true, changed: items });
    expect(invoke.mock.calls).toEqual(['pinned', 'ordinary'].map((id) => [
      'studio', 'local-db:sessions:patch-meta', [id, { completeInbox: true }], { preSend: expect.any(Function), onRequestWritten: expect.any(Function) },
    ]));
  });

  it.each([
    ['an older target', { ok: false, error: { code: 'IPC_ERROR', message: '[INVALID_PARAMS] field not allowed in patch-meta: completeInbox' } }, 'REMOTE_UNSUPPORTED'],
    ['a target precondition failure', { ok: true, result: { ok: false, errorCode: 'PRECONDITION_FAILED', message: 'Inbox activity changed before completion', changed: [], failedSessionId: 'pinned' } }, 'PRECONDITION_FAILED'],
    ['a confirmed refusal before the write', { ok: false, error: { code: 'IPC_ERROR', message: '[OWNER_CHANGED] Host account changed before inbox completion' } }, 'OWNER_CHANGED'],
    ['a sanitized unknown write outcome', { ok: false, error: { code: 'IPC_ERROR', message: '[REMOTE_RESULT_UNKNOWN] Inbox completion result cannot be confirmed' } }, 'REMOTE_RESULT_UNKNOWN'],
    ['a discarded reply with no proof of refusal', { ok: false, error: { code: 'IPC_ERROR', message: '[NOT_FOUND] Host account changed' } }, 'REMOTE_RESULT_UNKNOWN'],
    ['an invalid receipt', { ok: true, result: { id: 'pinned', status: 'archived' } }, 'REMOTE_RESULT_UNKNOWN'],
  ])('stops without falling back to archive on %s', async (_scenario, reply, errorCode) => {
    const invoke = vi.fn().mockResolvedValue(reply);
    const complete = createRemoteSessionsCompleter({ invoke, captureAccess: () => () => {} });
    expect(await complete('studio', ['pinned', 'next'])).toMatchObject({
      ok: false, errorCode, failedSessionId: 'pinned', remainingSessionIds: ['next'], changed: [],
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

// 上游只测最小回执。这里用两项以上模拟连接等待、发后失联或回包换号，
// 真实执行 Host 授权与重验，保证不重复完成、错误回执不泄露上一账号的标题。unit，无网络。
describe('远程完成的来源与回执', () => {
  const archive = (sessionId: string) => ({
    ok: true as const,
    result: { ok: true, changed: [{ sessionId, mode: 'archived', title: 'private-title', workingDir: '/private-repo' }] },
  });
  const captureAccess = () => () => {};

  it.each([
    sharedTaskHostPeer('task', 'studio'), providerShareHostPeer('share', 'studio'), 'local', 'all', 'studio::other',
  ])('不向非同账号或含设备分隔符的目标发送请求 %#', async deviceId => {
    const invoke = vi.fn();
    const complete = createRemoteSessionsCompleter({ invoke, captureAccess });
    expect(await complete(deviceId, ['s1'])).toMatchObject({ ok: false, changed: [] });
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ['跨设备声称', { ok: true, deviceId: 'other', changed: [{ sessionId: 's1', mode: 'archived' }] }],
    ['错误任务', { ok: true, changed: [{ sessionId: 's2', mode: 'archived' }] }],
    ['条目来源不符', { ok: true, changed: [{ sessionId: 's1', deviceId: 'other', mode: 'archived' }] }],
    ['无确认时间', { ok: true, changed: [{ sessionId: 's1', mode: 'handled' }] }],
    ['非法模式', { ok: true, changed: [{ sessionId: 's1', mode: 'deleted' }] }],
    ['无效时间', { ok: true, changed: [{ sessionId: 's1', mode: 'handled', inboxHandledAt: 'invalid' }] }],
    ['同时声称失败', { ok: true, failedSessionId: 's1', changed: [{ sessionId: 's1', mode: 'archived' }] }],
    ['额外任务', { ok: true, changed: [{ sessionId: 's1', mode: 'archived' }, { sessionId: 's2', mode: 'archived' }] }],
    ['拒绝涉及其他任务', {
      ok: false, failedSessionId: 's1', remainingSessionIds: ['s2'], changed: [], errorCode: 'NOT_FOUND', message: 'secret',
    }],
    ['异常错误码', { ok: false, failedSessionId: 's1', changed: [], errorCode: 'secret', message: 'secret' }],
  ])('拒绝不可信回执，停止后续写入（%s）', async (_, result) => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, result });
    const complete = createRemoteSessionsCompleter({ invoke, captureAccess });
    expect(await complete('studio', ['s1', 's2'])).toMatchObject({
      errorCode: 'REMOTE_RESULT_UNKNOWN', failedSessionId: 's1', remainingSessionIds: ['s2'], changed: [],
    });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it.each([
    [{ ...archive('s2'), error: { code: 'OWNER_CHANGED', message: 'secret' } }, 'REMOTE_RESULT_UNKNOWN'],
    [{ ok: false, error: { code: 'ACCESS_REVOKED', message: 'secret' } }, 'REMOTE_ACCESS_REVOKED'],
    [{ ok: false, error: { code: 'IPC_ERROR', message: '[OWNER_CHANGED] Host account changed before inbox completion' } }, 'OWNER_CHANGED'],
  ] as const)('目标撤权或回包自相矛盾时，保留已确认的编号和结果，隐藏旧元数据 %#', async (reply, errorCode) => {
    const invoke = vi.fn().mockResolvedValueOnce(archive('s1')).mockResolvedValueOnce(reply);
    const complete = createRemoteSessionsCompleter({ invoke, captureAccess });
    expect(await complete('studio', request.sessionIds)).toMatchObject({
      ok: false, errorCode, failedSessionId: 's2', remainingSessionIds: ['s3'],
      changed: [{ sessionId: 's1', mode: 'archived', title: null, workingDir: null }],
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('目标拒绝时只返回可识别的错误语义，不暴露原始错误', async () => {
    const result = { ok: false, changed: [], failedSessionId: 's1', errorCode: 'PRECONDITION_FAILED', message: 'secret' };
    const invoke = vi.fn().mockResolvedValue({ ok: true, result });
    const response = await createRemoteSessionsCompleter({ invoke, captureAccess })('studio', ['s1']);
    expect(response).toMatchObject({ ok: false, errorCode: 'PRECONDITION_FAILED' });
    expect(JSON.stringify(response)).not.toContain('secret');
  });

  it.each(['排队', '发出后重验', '回执'] as const)('%s时撤回输入授权，区分未发送与结果未知', async stage => {
    let current = true;
    const check = () => { if (!current) throw new Error('TASK_ACTION_AUTHORIZATION_EXPIRED'); };
    const decision = await admitTaskAction(
      { server: 'cindy_helper', tool: 'complete_sessions', sessionId: 'caller', args: {} },
      { key: 'input', ownerInput: true, delegated: false, assertCurrent: async () => check(), assertCurrentSync: check },
    );
    if (!decision.ok || !decision.run) throw new Error('未授权');
    const sent: string[] = [];
    const complete = createRemoteSessionsCompleter({
      captureAccess,
      invoke: async (_device, _channel, args, options) => {
        if (stage === '排队' && args[0] === 's2') current = false;
        options?.preSend?.();
        options?.onRequestWritten?.();
        sent.push(String(args[0]));
        if (args[0] === 's2') current = false;
        if (stage === '发出后重验') options?.preSend?.();
        return archive(String(args[0]));
      },
    });
    const result = await decision.run(() => complete('studio', request.sessionIds));
    expect(result).toMatchObject({
      ok: false, errorCode: stage === '排队' ? 'TASK_ACTION_AUTHORIZATION_EXPIRED' : 'REMOTE_RESULT_UNKNOWN',
      changed: [{ sessionId: 's1', title: null, workingDir: null }], failedSessionId: 's2', remainingSessionIds: ['s3'],
    });
    expect(sent).toEqual(stage === '排队' ? ['s1'] : ['s1', 's2']);
  });

  it('异步检查发现回执时已切号，首项保留但不交付旧任务详情', async () => {
    let switched = false;
    const invoke = vi.fn(async (_device: string, _channel: string, args: unknown[]) => {
      switched = args[0] === 's2';
      return archive(String(args[0]));
    });
    const complete = createRemoteSessionsCompleter({
      invoke, captureAccess,
      verifyAccess: async () => { if (switched) throw new Error('Account changed'); },
    });
    const result = await complete('studio', request.sessionIds);
    expect(result).toMatchObject({
      ok: false, errorCode: 'REMOTE_RESULT_UNKNOWN', failedSessionId: 's2', remainingSessionIds: ['s3'],
      changed: [{ sessionId: 's1', mode: 'archived', title: null, workingDir: null }],
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('断线时区分已发与未发，收到用户重试才重新请求，inFlight=%s', async inFlight => {
    const failure = Object.assign(new DeviceLinkError('NOT_CONNECTED', 'secret'), { inFlight });
    const invoke = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(archive('s1'));
    const complete = createRemoteSessionsCompleter({ invoke, captureAccess });
    expect(await complete('studio', ['s1', 's2'])).toMatchObject({
      ok: false, errorCode: inFlight ? 'REMOTE_RESULT_UNKNOWN' : 'REMOTE_UNAVAILABLE', failedSessionId: 's1',
    });
    expect(invoke).toHaveBeenCalledOnce();
    expect(await complete('studio', ['s1'])).toMatchObject({ ok: true, changed: [{ sessionId: 's1' }] });
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
