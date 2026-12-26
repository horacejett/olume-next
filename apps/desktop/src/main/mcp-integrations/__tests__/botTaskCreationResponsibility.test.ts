import { readFileSync } from 'node:fs';
import { DL_SESSION_HANDOFF_CHANNEL, isScopedPeer, sharedTaskHostPeer } from '@cindy/device-link';
import { permissionModeOrAsk } from '@cindy/maker-shared/permission-mode';
import type { SendToSessionCallback, XdtHelperMcpDeps } from '@cindy/mcps';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import type { captureBotCreatedTaskResponsibility } from '../../maker-ipc/botWorkbenchTools.js';
import { withRemotePluginTaskCreation } from '../../maker-ipc/remotePluginTaskReturn.js';
import { clearRemoteTaskActionReceipts, renewTaskActionLeases, setTaskActionLeaseTransport } from '../../maker-ipc/remoteTaskActionReceipt.js';
import { createRemoteSessionHandoff, type RemoteSessionHandoffRequest } from '../sessionHandoffRemote.js';

vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: vi.fn() }) }));

// v0.1.198：旧用例只覆盖本机新建。用 device=peer 经过实际回调、发送端和插件锁，
// 观测发出的请求和落下的责任地址。只在内存里模拟设备、数据库和动态加载的宿主（unit）。
const source = readFileSync(new URL('../mcp-providers.ts', import.meta.url), 'utf8');
const handoffSetup = source.slice(source.indexOf('  const replyAccessPrompted ='), source.indexOf('  const workbenchHost:'));
const start = source.indexOf('      ...(remoteSessionHandoff');
const callback = source.slice(start, source.indexOf('      sessionTasks:', start));
// 把动态 import 转为注入的 require，禁止测试加载真实 register / Electron。
const wired = ts.transpileModule(`${handoffSetup} return {${callback}};`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

const child = '11111111-1111-4111-8111-111111111111';
const qualified = `peer::${child}`;
const create = { dispatcherSessionId: 'opener', device: 'peer', message: 'Fixture' };
const receipts: string[] = [];
afterEach(() => {
  receipts.length = 0;
  clearRemoteTaskActionReceipts();
  setTaskActionLeaseTransport(null);
});

function fixture(options: {
  noHost?: boolean;
  legacy?: boolean;
  lease?: boolean;
  role?: 'group';
  source?: 'shared' | 'plugin';
  remoteHostId?: string;
  agentDeviceId?: string;
  shared?: boolean;
  disabled?: boolean;
  switchDuringRenewal?: boolean;
  noSource?: boolean;
  switchOwnerAt?: 'capture' | 'import' | 'receipt' | 'record';
  revokeBeforeSend?: 'control' | 'shared';
  revoked?: boolean;
  failure?: 'DELIVERY_UNKNOWN' | 'CREATED_NOT_DELIVERED';
} = {}) {
  let owner = 'original';
  let controlEnabled = !options.disabled;
  let sourceShared = options.shared;
  function captureAccess() {
    const before = owner;
    const check = () => {
      if (owner !== before) throw new Error('OWNER_SCOPE_CHANGED');
    };
    if (options.switchOwnerAt === 'capture') owner = 'changed';
    check();
    return check;
  }
  const record = vi.fn<(id: string) => Promise<void>>(async () => {
    if (options.switchOwnerAt === 'record') {
      owner = 'changed';
      throw new Error('OWNER_SCOPE_CHANGED');
    }
  });
  const capture = vi.fn<typeof captureBotCreatedTaskResponsibility>().mockResolvedValue(record);
  const send = vi.fn(async (_params: unknown) => { void _params; return { ok: true, wakeKind: 'created', targetSessionId: 'new-task' }; });
  const noteRemote = vi.fn<(id: string) => Promise<void>>(async () => {
    if (options.switchOwnerAt === 'receipt') owner = 'changed';
  });
  const captureRemote = vi.fn<(caller: string) => typeof noteRemote>(() => noteRemote);
  const register = {
    captureRemotePluginTaskOpener: captureRemote,
    captureSessionAgentRequest: async (_id: string, message: string) => ({
      message, autoReviewUserText: { kind: 'agent-request' },
    }),
  };
  const writes: RemoteSessionHandoffRequest[] = [];
  const renewals: unknown[] = [];
  const invoke = vi.fn<Parameters<typeof createRemoteSessionHandoff>[0]['invoke']>(async (_device, _channel, args, hooks) => {
    const action = (args[0] as { action?: string }).action;
    if (action === 'task-action-capability') {
      hooks?.preSend?.();
      return { ok: true, result: { taskActionVersion: 1, ordinaryCreateVersion: options.legacy ? undefined : 1,
        ...(options.lease ? { taskActionLease: 1 } : {}) } };
    }
    if (action === 'task-action-lease') {
      if (options.switchDuringRenewal) owner = 'changed';
      hooks?.preSend?.();
      renewals.push(args[0]);
      return { ok: true, result: { settled: [], unknown: [] } };
    }
    const request = args[0] as RemoteSessionHandoffRequest;
    if (request.taskActionReceipt) receipts.push(request.taskActionReceipt);
    // 探测已完成，真实通道在写入第一帧前才运行 preSend。
    if (options.revokeBeforeSend === 'control') controlEnabled = false;
    if (options.revokeBeforeSend === 'shared') sourceShared = true;
    hooks?.preSend?.();
    writes.push(request);
    hooks?.onRequestWritten?.();
    if (!action) return { ok: true, result: {
      ok: true, wakeKind: 'queued', agentKind: 'codex', targetTitle: 'Review', targetLastUserSendAt: null,
    } };
    if (options.failure === 'DELIVERY_UNKNOWN') return { ok: true, result: null };
    if (options.failure) return { ok: true, result: { ok: false, errorCode: options.failure, message: 'Not delivered' } };
    return { ok: true, result: {
      ok: true, wakeKind: 'created', targetSessionId: child, agentKind: 'codex', targetTitle: 'Review',
      projectDir: '/project', workspaceKind: 'project', workingDir: '/checkout', worktreePath: '/checkout',
      model: 'model-a', providerId: 'provider', effort: 'high', fastMode: false,
    } };
  });
  const query = {
    select() { return this; },
    from() { return this; },
    leftJoin() { return this; },
    where() { return this; },
    limit: async () => options.noSource ? [] : [{
      title: 'Source', source: options.source ?? 'chat', role: options.role, permissionMode: 'plan',
      remoteHostId: options.remoteHostId, agentDeviceId: options.agentDeviceId,
    }],
  };
  const db = { drizzle: query };
  const resolveProject = vi.fn(async () => ({ ok: true, message: '' }));
  const dependencies = {
    deps: { historyRemote: options.noHost ? null : { captureAccess }, invokeRemote: invoke },
    require: (path: string) => {
      if (path !== '../maker-ipc/register.js') throw new Error(`未注入模块 ${path}`);
      if (options.switchOwnerAt === 'import') owner = 'changed';
      return register;
    },
    DL_SESSION_HANDOFF_CHANNEL, setTaskActionLeaseTransport,
    activeOwnerScopeKey: () => owner,
    botSessionLinks: { role: 'role', sessionId: 'sessionId' },
    createRemoteSessionHandoff, withRemotePluginTaskCreation, permissionModeOrAsk, isScopedPeer,
    tryGetOrcaCollabService: () => ({ sendToSession: send }),
    captureBotCreatedTaskResponsibility: capture,
    getDeviceId: () => 'this-device',
    randomUUID: () => child,
    isSessionSharedTaskActive: (id: string) => id === 'shared' || (sourceShared && id === create.dispatcherSessionId),
    readDeviceLinkSettings: () => ({ remoteControlEnabled: controlEnabled, revokedControllers: options.revoked ? ['peer'] : [] }),
    sessions: { id: 'id', title: 'title', permissionMode: 'permissionMode', source: 'source' },
    eq: vi.fn(), tryGetDbClient: () => db,
    resolveHandoffProject: resolveProject,
    isAppSessionBoundaryPending: () => false,
  };
  const callbacks = new Function(...Object.keys(dependencies), wired)(...Object.values(dependencies)) as {
    sendToSession: SendToSessionCallback;
    sendToRemoteSession: NonNullable<XdtHelperMcpDeps['sendToRemoteSession']>;
  };
  return {
    call: callbacks.sendToSession, append: callbacks.sendToRemoteSession, record, capture, send, invoke, writes,
    renewals, noteRemote, captureRemote, resolveProject, share: () => { sourceShared = true; },
  };
}

it('records only a successful fresh creation, using the original caller and the returned ID', async () => {
  const f = fixture();
  const result = await f.call({ dispatcherSessionId: 'canonical-bot', message: 'Work', workingDir: '/other-project' });
  expect(result).toMatchObject({ ok: true, targetSessionId: 'new-task' });
  expect(f.capture).toHaveBeenCalledWith('canonical-bot');
  expect(f.send).toHaveBeenCalledWith(expect.objectContaining({ dispatcherSessionId: 'canonical-bot' }), true);
  expect(f.record).toHaveBeenCalledWith('new-task');
  expect(f.send).toHaveBeenCalledOnce();
});

it('does not turn a message to an existing task into responsibility', async () => {
  const f = fixture();
  f.send.mockResolvedValueOnce({ ok: true, wakeKind: 'queued', targetSessionId: 'existing' });
  await f.call({ targetSessionId: 'existing', dispatcherSessionId: 'canonical-bot', message: 'A message' });
  expect(f.send).toHaveBeenCalledWith(expect.objectContaining({ targetSessionId: 'existing' }), true);
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
});

it('preserves creation success if the relationship write fails, without replaying execution', async () => {
  const f = fixture();
  f.record.mockRejectedValueOnce(new Error('OWNER_SCOPE_CHANGED'));
  expect(await f.call({ dispatcherSessionId: 'canonical-bot', message: 'Work' }))
    .toMatchObject({ ok: true, targetSessionId: 'new-task', responsibilityRecorded: false });
  expect(f.send).toHaveBeenCalledOnce();
});

it('records no relationship when creation fails', async () => {
  const f = fixture();
  f.send.mockResolvedValueOnce({ ok: false, wakeKind: 'created', targetSessionId: 'missing' });
  expect(await f.call({ dispatcherSessionId: 'canonical-bot', message: 'Work' })).toMatchObject({ ok: false });
  expect(f.record).not.toHaveBeenCalled();
});

it('跨机新建将任务、执行配置和权限发到目标电脑，插件和伙伴绑定同一个完整地址', async () => {
  const f = fixture();
  const result = await f.call({
    ...create, title: ' Review ', projectDir: '/project', workingDir: '/project', useWorktree: true,
    agentKind: 'codex', model: 'model-a', effort: 'high', fast: false,
  });
  expect(result).toMatchObject({
    ok: true, wakeKind: 'created', targetDeviceId: 'peer', targetSessionId: qualified, workingDir: '/checkout',
  });
  expect(f.invoke).toHaveBeenCalledTimes(2);
  expect(f.invoke).toHaveBeenLastCalledWith('peer', DL_SESSION_HANDOFF_CHANNEL, [{
    action: 'create', sessionId: child, message: 'Fixture', taskActionReceipt: expect.any(String),
    sender: { sessionId: 'opener', title: 'Source' },
    create: {
      title: 'Review', projectDir: '/project', workingDir: '/project', useWorktree: true,
      agentKind: 'codex', model: 'model-a', effort: 'high', fast: false, permissionMode: 'plan',
    },
  }], expect.any(Object));
  expect(f.captureRemote).toHaveBeenCalledExactlyOnceWith('opener');
  expect(f.noteRemote).toHaveBeenCalledExactlyOnceWith(qualified);
  expect(f.capture).toHaveBeenCalledExactlyOnceWith('opener', { remoteDeviceId: 'peer' });
  expect(f.record).toHaveBeenCalledExactlyOnceWith(qualified);
  expect(f.send).not.toHaveBeenCalled();
});

it('旧版电脑只收到能力探测，绝不在本机补建或绑定任务', async () => {
  const f = fixture({ legacy: true });
  expect(await f.call(create)).toMatchObject({ ok: false, errorCode: 'REMOTE_UNSUPPORTED' });
  expect(f.invoke).toHaveBeenCalledExactlyOnceWith('peer', DL_SESSION_HANDOFF_CHANNEL,
    [{ action: 'task-action-capability', sessionId: child }], expect.any(Object));
  expect(f.noteRemote).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

it.each([
  { options: { noHost: true }, args: {}, errorCode: 'REMOTE_UNSUPPORTED' },
  { options: {}, args: { dispatcherSessionId: undefined }, errorCode: 'REMOTE_UNSUPPORTED' },
  { options: { noSource: true }, args: {}, errorCode: 'HOST_NOT_READY' },
  { options: {}, args: { dispatcherSessionId: 'shared' }, errorCode: 'PERMISSION_DENIED' },
  { options: {}, args: { device: sharedTaskHostPeer('shared', 'peer') }, errorCode: 'INVALID_ARGS' },
  { options: {}, args: { targetSessionId: 'existing' }, errorCode: 'INVALID_ARGS' },
])('宿主、来源或目标不合法时拒绝创建：$options $args', async ({ options, args, errorCode }) => {
  const f = fixture(options);
  expect(await f.call({ ...create, ...args })).toMatchObject({ ok: false, errorCode });
  expect(f.invoke).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.noteRemote).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
});

const append = { dispatcherSessionId: 'opener', deviceId: 'peer', sessionId: 'existing', message: 'Fixture' };

it('旧设备不能单向建档，允许无正文探测，拒发时每次提示', async () => {
  const f = fixture({ revoked: true });
  for (let i = 0; i < 2; i++) {
    expect(await f.call(create)).toMatchObject({
      ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', replyAccess: 'controller-revoked', replyAccessPrompt: true,
    });
  }
  expect(f.invoke).toHaveBeenCalledTimes(2);
  for (const [, , args] of f.invoke.mock.calls) expect(args).toEqual([{ action: 'task-action-capability', sessionId: child }]);
  expect(f.writes).toHaveLength(0);
  expect(f.noteRemote).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
});

it('新设备可单向建档和追加，同一来源会话与设备只提示一次', async () => {
  const f = fixture({ lease: true, revoked: true });
  expect(await f.call(create)).toMatchObject({
    ok: true, wakeKind: 'created', targetSessionId: qualified, replyAccess: 'controller-revoked', replyAccessPrompt: true,
  });
  const next = await f.append(append);
  expect(next).toMatchObject({ ok: true, wakeKind: 'queued', replyAccess: 'controller-revoked' });
  expect(next).not.toHaveProperty('replyAccessPrompt');
  expect(await f.append({ ...append, dispatcherSessionId: 'other' })).toMatchObject({ replyAccessPrompt: true });
  expect(f.writes).toHaveLength(3);
  for (const request of f.writes) {
    expect(request).toMatchObject({ taskActionLease: 1, sender: { replyUnavailable: true } });
    expect(request.sender).not.toHaveProperty('requireReverseValidation');
  }
  await renewTaskActionLeases();
  expect(f.renewals).toEqual([{ action: 'task-action-lease', renew: receipts, revoke: [] }]);
  f.share();
  await renewTaskActionLeases();
  expect(f.renewals[1]).toMatchObject({ revoke: receipts.slice(0, 2) });
});

it('续租等待写出时切号，不用新身份发出旧回执', async () => {
  const f = fixture({ lease: true, disabled: true, switchDuringRenewal: true });
  expect(await f.append(append)).toMatchObject({ ok: true, replyAccess: 'remote-control', replyAccessPrompt: true });
  await renewTaskActionLeases();
  expect(f.invoke).toHaveBeenCalledTimes(3);
  expect(f.renewals).toHaveLength(0);
});

it.each([
  { role: 'group' as const }, { shared: true }, { source: 'shared' as const }, { source: 'plugin' as const },
  { remoteHostId: 'remote' }, { agentDeviceId: 'other' }, { noSource: true },
])('特殊来源不借普通任务租约 %#', async options => {
  const f = fixture({ ...options, lease: true, disabled: true });
  expect(await f.append(append)).toMatchObject({ ok: false, errorCode: 'REMOTE_DISABLED' });
  expect(f.writes).toHaveLength(0);
});

it.each(['capture', 'import'] as const)('账号在 %s 阶段切换时，拒绝接入已失效的发起任务', async switchOwnerAt => {
  const f = fixture({ switchOwnerAt });
  expect(await f.call(create)).toMatchObject({ ok: false, errorCode: 'HOST_NOT_READY' });
  expect(f.invoke).not.toHaveBeenCalled();
  expect(f.captureRemote).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

it.each([
  ['control', 'REMOTE_DISABLED'],
  ['shared', 'UNSUPPORTED_CAPABILITY'],
] as const)('请求写出前关闭远控或转为共享任务时不发送正文：%s', async (revokeBeforeSend, errorCode) => {
  const f = fixture({ revokeBeforeSend });
  const result = await f.call(create);
  expect(result).toMatchObject({ ok: false, errorCode });
  expect(result).not.toHaveProperty('recoverySessionId');
  expect(f.writes).toHaveLength(0);
  expect(f.noteRemote).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

it.each(['receipt', 'record'] as const)('远端创建后 %s 阶段切换账号不向新账号暴露地址', async switchOwnerAt => {
  const f = fixture({ switchOwnerAt });
  const result = await f.call(create);
  expect(result).toMatchObject({ ok: false, errorCode: 'DELIVERY_UNKNOWN' });
  expect(JSON.stringify(result)).not.toContain(child);
  expect(f.record).toHaveBeenCalledTimes(switchOwnerAt === 'record' ? 1 : 0);
  expect(f.send).not.toHaveBeenCalled();
});

it.each(['DELIVERY_UNKNOWN', 'CREATED_NOT_DELIVERED'] as const)('远端返回 %s 时保留原地址和插件关联，不重放', async failure => {
  const f = fixture({ failure });
  expect(await f.call(create)).toMatchObject({ ok: false, errorCode: failure, recoverySessionId: qualified });
  expect(f.noteRemote).toHaveBeenCalledExactlyOnceWith(qualified);
  expect(f.invoke).toHaveBeenCalledTimes(2);
  expect(f.send).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
});

it('远端创建后插件关联失败时提供同一恢复地址', async () => {
  const f = fixture();
  f.noteRemote.mockRejectedValueOnce(new Error('无法确认插件关联'));
  expect(await f.call(create)).toMatchObject({ ok: false, errorCode: 'DELIVERY_UNKNOWN', recoverySessionId: qualified });
  expect(f.invoke).toHaveBeenCalledTimes(2);
  expect(f.send).not.toHaveBeenCalled();
});

it('远端创建成功后写责任失败只标记回执，不重建', async () => {
  const f = fixture();
  f.record.mockRejectedValueOnce(new Error('OWNER_SCOPE_CHANGED'));
  expect(await f.call(create)).toMatchObject({ ok: true, targetSessionId: qualified, responsibilityRecorded: false });
  expect(f.invoke).toHaveBeenCalledTimes(2);
  expect(f.send).not.toHaveBeenCalled();
});

it('本机设备别名接受已登记项目，拒绝空项目或不兼容目录', async () => {
  const f = fixture();
  expect(await f.call({ ...create, device: 'local', projectDir: null })).toMatchObject({ errorCode: 'INVALID_ARGS' });
  f.resolveProject.mockResolvedValueOnce({ ok: false, message: '工作目录不同' });
  expect(await f.call({ ...create, device: 'this-device', projectDir: '/project', workingDir: '/other' }))
    .toMatchObject({ errorCode: 'INVALID_ARGS' });
  expect(f.resolveProject).toHaveBeenCalledWith({ projectDir: '/project', workingDir: '/other' }, expect.any(Function));
  expect(f.send).not.toHaveBeenCalled();
  expect(await f.call({ ...create, device: 'this-device', projectDir: '/project' }))
    .toMatchObject({ ok: true, targetSessionId: 'new-task' });
  expect(f.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workingDir: '/project' }), true);
  expect(f.invoke).not.toHaveBeenCalled();
});

const captureSource = readFileSync(new URL('../../maker-ipc/botWorkbenchTools.ts', import.meta.url), 'utf8');
const begin = captureSource.indexOf('export async function captureBotCreatedTaskResponsibility');
const chunk = captureSource.slice(begin, captureSource.indexOf('type Failure = {', begin)).replace('export ', '');
const js = ts.transpileModule(`${chunk}; return captureBotCreatedTaskResponsibility;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function responsibilityFixture(reason?: string) {
  let owner = 'owner-one';
  const save = vi.fn(async () => {});
  const deps = {
    isAppSessionBoundaryPending: () => false,
    activeOwnerScopeKey: () => owner,
    ownerScopedUserDataPath: () => '/synthetic-owner-home',
    resolveWorkbenchCaller: async () => reason === 'ordinary-caller' ? { ok: false } : { ok: true, botId: 'creator' },
    readWorkbenchTarget: async () => ({
      status: 'active', botLinked: false,
      remoteHostId: reason === 'remote-target' ? 'remote' : null,
      orcaRole: reason === 'worker-target' ? 'worker' : null,
    }),
    setTaskResponsibility: save,
    broadcastBotWorkbenchChanged: vi.fn(),
  };
  const capture = new Function(...Object.keys(deps), js)(...Object.values(deps)) as typeof captureBotCreatedTaskResponsibility;
  return { capture, save, broadcast: deps.broadcastBotWorkbenchChanged, switchOwner: () => { owner = 'owner-two'; } };
}

it.each(['ordinary-caller', 'remote-target', 'worker-target'])('非伙伴或非本机普通任务不记录责任：%s', async reason => {
  const f = responsibilityFixture(reason);
  const recorder = await f.capture('caller');
  await recorder?.('new-task');
  expect(f.save).not.toHaveBeenCalled();
});

it.each([undefined, 'peer'])('账号切换后不记录设备 %s 的新任务', async remoteDeviceId => {
  const f = responsibilityFixture();
  const recorder = await f.capture('caller', remoteDeviceId ? { remoteDeviceId } : undefined);
  f.switchOwner();
  await expect(recorder!(remoteDeviceId ? qualified : 'new-task')).rejects.toThrow('OWNER_SCOPE_CHANGED');
  expect(f.save).not.toHaveBeenCalled();
});

it('跨机责任只认发起时选定电脑的完整任务地址', async () => {
  const f = responsibilityFixture();
  const recorder = await f.capture('caller', { remoteDeviceId: 'peer' });
  for (const invalid of [child, `other::${child}`, 'peer::', 'peer::other::child']) await recorder!(invalid);
  expect(f.save).not.toHaveBeenCalled();
  await recorder!(qualified);
  expect(f.save).toHaveBeenCalledExactlyOnceWith('/synthetic-owner-home', 'creator', qualified, true, expect.any(Function));
  expect(f.broadcast).toHaveBeenCalledExactlyOnceWith('creator');
});
