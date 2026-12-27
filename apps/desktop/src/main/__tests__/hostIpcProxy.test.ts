// Copyright 2026 XD Inc. Apache-2.0。适配 v0.1.198 hostDelegation、hostIpcProxy 的窗口与代次回归。
// 桌面 unit。真实注册器绑定到窗口自己的 ipc，未接入和远程调用必须继续找到原处理器。
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareAttachedClientDataDir, WINDOW_THEME_FILE } from '../attachedClientDataCore.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { beforeAll, expect, it, vi } from 'vitest';
import { ipcMain } from 'electron';
import { dispatchLocalInvoke, installInvokeCapture } from '../device-link/invoke-registry.js';
import { runDeviceLinkInvokeContext } from '../device-link/invoke-context.js';
import { setHostClientMode } from '../host-client-mode.js';
import { registerHostIpcProxies } from '../host-ipc-proxy.js';
import type { DesktopHostSession } from '../host-delegation.js';

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
const state = vi.hoisted(() => ({
  global: new Map<string, Listener>(),
  local: { dataOwnerId: 'owner' as string | null, ownerGeneration: 3 },
  invalidations: new Set<() => void>(),
  pending: false,
}));
vi.mock('electron', () => ({
  nativeTheme: { shouldUseDarkColors: false },
  BrowserWindow: { fromWebContents: () => ({}) },
  ipcMain: {
    handle: (name: string, handler: Listener) => state.global.set(name, handler),
    removeHandler: (name: string) => state.global.delete(name),
  },
}));
vi.mock('../logger.js', () => ({ createLogger: () => ({ info: vi.fn() }) }));
vi.mock('../appSessionState.js', () => ({
  isAppSessionBoundaryPending: () => state.pending,
  getActiveDataOwnerPushStamp: () => state.local,
  onAppSessionInvalidated: (fn: () => void) => {
    state.invalidations.add(fn);
    return () => state.invalidations.delete(fn);
  },
}));
vi.mock('../security/trustedAppRenderer.js', () => ({
  isTrustedAppRendererWindow: () => true,
  isTrustedAppRendererEvent: (e: IpcMainInvokeEvent) => !!e.sender && e.senderFrame === e.sender.mainFrame,
}));

const list = 'local-db:sessions:list';
const get = 'local-db:sessions:get';
const move = 'maker:input:move';
const merge = 'maker:input:merge';
const summary = 'local-db:sessions:startup-auto-resume-summary';
const owner = { dataOwnerId: 'owner', ownerGeneration: 12 };
const embedded = vi.fn(() => 'embedded');
beforeAll(() => {
  installInvokeCapture();
  for (const name of [list, move, get]) ipcMain.handle(name, embedded);
});

function windowFixture() {
  const handlers = new Map<string, Listener>();
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: { parent: null }, isDestroyed: () => false, send: vi.fn(),
    ipc: {
      handle(name: string, handler: Listener) {
        if (handlers.has(name)) throw new Error('重复注册');
        handlers.set(name, handler);
      },
      removeHandler: (name: string) => handlers.delete(name),
    },
  });
  const event = { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent;
  async function call(channel: string, ...args: unknown[]) {
    return (handlers.get(channel) ?? state.global.get(channel))!(event, ...args);
  }
  function bind(session: DesktopHostSession, edit = true, settings = false, onInvalidated?: () => void) {
    return registerHostIpcProxies(sender as unknown as WebContents, session,
      { allowQueueEdits: edit, allowSettingsEdits: settings, allowStartupResume: true }, onInvalidated);
  }
  return { handlers, event, sender, call, bind };
}

function fixture(ownerStamp = owner) {
  const endpoint = { instanceId: randomUUID(), baseUrl: 'http://127.0.0.1:9123', pid: 97 };
  const attachment = { ...endpoint, ready: true, protocol: 1, capabilities: ['startup-resume-v1'] };
  const request = vi.fn<DesktopHostSession['request']>(async path => {
    if (path === '/control/attachment') return attachment;
    if (path === '/api/auth/state') return { canEnterApp: true, ...ownerStamp };
    if (path === '/api/sessions/get') return { owner, session: { id: 'task' } };
    return ['host'];
  });
  const invoke = vi.fn<DesktopHostSession['invoke']>(async channel =>
    channel === summary ? { mode: 'resumed', count: 1 }
      : { sessionId: 'task', queuePaused: true, turnInProgress: false, pendingQueue: [] });
  const session = { endpoint, request, invoke, owner: ownerStamp, assertCurrent: vi.fn() };
  return { session, attachment, request, invoke };
}

it('仅绑定窗口查 Host，未绑定、原始远程及其重注册各走原处理器', async () => {
  const { session, request } = fixture();
  const bound = windowFixture();
  const local = windowFixture();
  expect(await bound.call(list)).toBe('embedded');
  const binding = await bound.bind(session);
  try {
    expect(binding.readWindowThemeSnapshot()).toEqual({ mode: 'system' });
    expect(await bound.call(list, undefined, undefined, undefined)).toEqual(['host']);
    expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual(['/api/sessions/list', null]);
    expect(await local.call(list)).toBe('embedded');
    expect(await dispatchLocalInvoke(list, [])).toBe('embedded');
    ipcMain.removeHandler(list);
    ipcMain.handle(list, () => 'new local');
    expect(await local.call(list)).toBe('new local');
    expect(await dispatchLocalInvoke(list, [])).toBe('new local');
    expect(await bound.call(list)).toEqual(['host']);
  } finally {
    ipcMain.removeHandler(list);
    ipcMain.handle(list, embedded);
    binding.revoke();
  }
});

it('先确认实例和账号才声明启动恢复，按 Host 代次校验只读查询回执', async () => {
  const { session, request } = fixture();
  const win = windowFixture();
  const binding = await win.bind(session);
  expect(request.mock.calls.slice(0, 3).map(c => c.slice(0, 2))).toEqual([
    ['/control/attachment', null], ['/api/auth/state', {}],
    ['/control/attachment', { capabilities: ['startup-resume-v1'] }],
  ]);
  expect(await win.call(summary)).toEqual({ mode: 'resumed', count: 1 });
  expect(await win.call(get, 'task', owner)).toEqual({ id: 'task' });
  expect(request.mock.calls.at(-1)?.[1]).toEqual({ sessionId: 'task', owner });
  request.mockResolvedValueOnce({ session: { id: 'task' } });
  await expect(win.call(get, 'task', owner)).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  await expect(win.call(get, 'task', state.local)).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
  binding.revoke();
});

it('实例或账号不匹配不得声明启动能力或落回原本机资料', async () => {
  for (const mismatch of ['instance', 'owner']) {
    const win = windowFixture();
    const { session, request, attachment } = fixture();
    if (mismatch === 'instance') request.mockResolvedValueOnce({ ...attachment, pid: 22 });
    else request.mockResolvedValueOnce(attachment).mockResolvedValueOnce({ ...owner, canEnterApp: false });
    await expect(win.bind(session)).rejects.toHaveProperty('code');
    expect(request.mock.calls.some(c => c[0] === '/control/attachment' && c[1] !== null)).toBe(false);
    await expect(win.call(list)).rejects.toHaveProperty('code');
  }
});

it('子框架、其他窗口和合成来源不得获得窗口权限', async () => {
  const win = windowFixture();
  const { session, request } = fixture();
  const binding = await win.bind(session);
  request.mockClear();
  for (const event of [{ ...win.event, senderFrame: {} }, windowFixture().event, { sender: undefined }]) {
    await expect(Promise.resolve().then(() => win.handlers.get(list)!(event as IpcMainInvokeEvent)))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  }
  await expect(runDeviceLinkInvokeContext({ channel: list, controllerDeviceId: 'other' }, () => win.call(list)))
    .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(request).not.toHaveBeenCalled();
  binding.revoke();
});

it.each(['reload', 'navigation', 'render-process-gone', 'destroyed', 'owner', 'revoke'])(
  '窗口失效后丢弃正在等待的读结果，继续调用不会落回原库 %s', async reason => {
    const win = windowFixture();
    const { session, request } = fixture();
    const binding = await win.bind(session);
    const started = Promise.withResolvers<void>();
    const wait = Promise.withResolvers<unknown>();
    request.mockImplementationOnce(() => { started.resolve(); return wait.promise; });
    const pending = win.call(list);
    await started.promise;
    if (reason === 'owner') for (const invalidate of [...state.invalidations]) invalidate();
    else if (reason === 'revoke') binding.revoke();
    else if (reason === 'navigation') win.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    else if (reason === 'reload') win.sender.emit('did-start-navigation', {}, 'app', false, true);
    else win.sender.emit(reason);
    wait.resolve(['old']);
    await expect(pending).rejects.toHaveProperty('code');
    await expect(win.call(list)).rejects.toHaveProperty('code');
    binding.revoke();
  },
);

it('移动合并剥离窗口代次，失效代次、只读授权或切换中的账号不发写请求', async () => {
  const win = windowFixture();
  const { session, invoke } = fixture();
  const binding = await win.bind(session);
  for (const stale of [{ ...owner, dataOwnerId: 'other' }, { ...owner, ownerGeneration: 1 }]) {
    await expect(win.call(move, 'task', 'b', 0, undefined, stale)).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
    await expect(win.call(merge, 'task', ['a', 'b'], {}, stale)).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
  }
  expect(invoke).not.toHaveBeenCalled();
  await win.call(move, 'task', 'b', 0, undefined, owner);
  expect(invoke.mock.calls[0]?.[1]).toEqual(['task', 'b', 0]);
  await win.call(merge, 'task', ['b', 'a'], {}, owner);
  expect(invoke.mock.calls[1]?.[1]).toEqual(['task', ['b', 'a'], {}]);
  state.pending = true;
  try { await expect(win.call(move, 'task', 'b', 0)).rejects.toMatchObject({ code: 'OWNER_CHANGED' }); }
  finally { state.pending = false; }
  binding.revoke();
  const readOnly = await win.bind(session, false);
  await expect(win.call(move, 'task', 'b', 0)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(invoke).toHaveBeenCalledTimes(2);
  readOnly.revoke();
});

it('写请求超时不重放，断线后只能显式重新绑定，旧窗口句柄不可复用或撤销新绑定', async () => {
  const win = windowFixture();
  const { session, invoke } = fixture();
  const old = await win.bind(session);
  const stale = win.handlers.get(list)!;
  embedded.mockClear();
  invoke.mockRejectedValueOnce(new Error('timeout'));
  await expect(win.call(move, 'task', 'b', 0, undefined, owner)).rejects.toMatchObject({ code: 'CONNECTION_FAILED' });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(embedded).not.toHaveBeenCalled();
  session.assertCurrent.mockImplementation(() => { throw new Error('lost'); });
  await expect(win.call(list)).rejects.toHaveProperty('code');
  session.assertCurrent.mockReset();
  await expect(win.call(list)).rejects.toMatchObject({ code: 'CONNECTION_FAILED' });
  expect(() => old.readWindowThemeSnapshot()).toThrow();
  const next = await win.bind(fixture().session);
  old.revoke();
  await expect(Promise.resolve().then(() => stale(win.event))).rejects.toHaveProperty('code');
  expect(await win.call(list)).toEqual(['host']);
  next.revoke();
});

it('未支持的继续任务、清除提醒和队列写入不能使用全局处理器，未绑定窗口仍可调用', async () => {
  const current = windowFixture();
  const local = windowFixture();
  const { session } = fixture();
  const binding = await current.bind(session);
  for (const channel of ['maker:send', 'maker:input:resume', 'maker:images:retry', 'maker:persist-turn-error-deferred',
    'local-db:sessions:ack-interrupted', 'local-db:sessions:dismiss-pending-alerts', 'local-db:sessions:error-tail-pending',
    'local-db:conversations:search']) {
    ipcMain.handle(channel, embedded);
    try {
      expect(await local.call(channel)).toBe('embedded');
      embedded.mockClear();
      await expect(current.call(channel)).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
      expect(embedded).not.toHaveBeenCalled();
    } finally { ipcMain.removeHandler(channel); }
  }
  binding.revoke();
});

it('未获启动授权不声明，旧契约与连接失败分别返回不同结果', async () => {
  const win = windowFixture();
  const { session, request, invoke } = fixture();
  const viewer = await registerHostIpcProxies(win.sender as unknown as WebContents, session);
  expect(await win.call(summary)).toEqual({ mode: 'disabled', count: 0 });
  expect(request.mock.calls.filter(c => c[0] === '/control/attachment')).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalled();
  viewer.revoke();
  const active = await win.bind(session);
  invoke.mockRejectedValueOnce(Object.assign(new Error('old'), { contractUnavailable: true }));
  expect(await win.call(summary)).toEqual({ mode: 'none', count: 0 });
  invoke.mockRejectedValueOnce(new Error('lost'));
  await expect(win.call(summary)).rejects.toMatchObject({ code: 'CONNECTION_FAILED' });
  active.revoke();
});

it('纯文本编辑保留清空边界，拒绝丢弃会话引用或其他不兼容参数', async () => {
  const win = windowFixture();
  const { session, request } = fixture();
  const binding = await win.bind(session);
  const edit = 'maker:input:update-text';
  const opts = { expectedClearBoundaryMs: 123 };
  const target = ['task', 'a', 'edited'];
  request.mockResolvedValueOnce({ sessionId: 'task', queuePaused: true, turnInProgress: false, pendingQueue: [] });
  const result = await win.call(edit, ...target, undefined, undefined, opts);
  expect(result).toMatchObject({ sessionId: 'task', queuePaused: true, queueInteractionLocks: [] });
  expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual(['/api/input/update-text', {
    sessionId: 'task', clientId: 'a', newText: 'edited', opts,
  }]);
  await expect(win.call(edit, ...target, ['other'])).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  await expect(win.call('maker:input:get-projection', 'task', ['delivery'])).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  binding.revoke();
});

it('只在账号核对后准备客户端目录，绑定窗口随系统读取 Host 主题，撤销后拒绝读取', async () => {
  const win = windowFixture();
  const { session, request } = fixture();
  const appDataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'olume-test-home-')));
  const profileDir = join(appDataDir, 'olume-host-settings');
  try {
    mkdirSync(profileDir, { mode: 0o700 });
    writeFileSync(join(profileDir, WINDOW_THEME_FILE), JSON.stringify({
      mode: 'system', systemIsDark: false, resolvedIsDark: true,
    }));
    const binding = await win.bind({
      ...session,
      prepareClientData(signal, assertCurrent) {
        expect(request.mock.calls.at(-1)?.[0]).toBe('/api/auth/state');
        return prepareAttachedClientDataDir({
          appDataDir, profileDir, platform: 'darwin', region: 'dev', sameDirectoryCutover: true, signal, assertCurrent,
        });
      },
    });
    expect(binding.readWindowThemeSnapshot().mode).toBe('dark');
    binding.revoke();
    expect(() => binding.readWindowThemeSnapshot()).toThrow();
  } finally { rmSync(appDataDir, { recursive: true, force: true }); }
});

it('窗口已有其他处理器时，接入失败和重试均不得将其移除', async () => {
  const win = windowFixture();
  const existing = vi.fn();
  win.handlers.set(get, existing);
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(win.bind(fixture().session)).rejects.toThrow('重复注册');
    expect(win.handlers.get(get)).toBe(existing);
  }
});

// #24900 之前只验过常规列表。此处覆盖独立绑定后的窗口授权和远程调用隔离。
it('授权读取外部工具只作用于本机窗口，错误合同不得投影给页面', async () => {
  const channel = 'maker:mcp:custom:list';
  const win = windowFixture();
  const { session, invoke } = fixture();
  await win.bind(session, true, true);
  await expect(win.call(channel)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  const binding = await registerHostIpcProxies(win.sender as unknown as WebContents, session, { allowMcpSettings: true });
  try {
    await expect(runDeviceLinkInvokeContext({ channel, controllerDeviceId: 'other' }, () => win.call(channel)))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(invoke).not.toHaveBeenCalled();
    const server = { id: 'one', name: 'One', transport: 'http', url: 'https://example.org', headers: {} };
    invoke.mockResolvedValueOnce({ servers: [{ ...server, initializeIssue: { category: 'unauthorized', httpStatus: 401 } }] });
    expect(await win.call(channel)).toMatchObject({ servers: [{ initializeIssue: { category: 'unauthorized' } }] });
    invoke.mockResolvedValueOnce({ servers: [{ ...server, initializeIssue: { category: 'network', body: 'private' } }] });
    await expect(win.call(channel)).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  } finally { binding.revoke(); }
});

it('设置权限独立于队列，布局回执遵循桌面契约，跨账号或携带字段的复位不会发送', async () => {
  const win = windowFixture();
  const { session, request } = fixture();
  const appearance = { uiSize: 18 };
  const layout = { sidebar: { collapsed: true } };
  await win.bind(session);
  request.mockResolvedValueOnce({ appearance, layout, sources: ['fixture'] });
  expect(await win.call('appearance-settings:get')).toEqual({ value: appearance });
  expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual(['/api/profile', {}]);
  expect(win.sender.send).toHaveBeenCalledWith('appearance-settings:changed', appearance);
  const calls = [
    ['appearance-settings:set-patch', 'appearance/set', appearance],
    ['appearance-settings:reset', 'appearance/reset', undefined],
    ['layout:set', 'layout/set', layout],
    ['layout:reset', 'layout/reset', undefined],
  ] as const;
  request.mockClear();
  for (const [channel] of calls) {
    await expect(win.call(channel)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  }
  expect(request).not.toHaveBeenCalled();
  const binding = await win.bind(session, false, true);
  for (const [channel, path, value] of calls) {
    const isLayout = channel.startsWith('layout:');
    request.mockResolvedValueOnce(isLayout ? layout : appearance);
    expect(await win.call(channel, ...(value ? [value] : []))).toEqual(isLayout ? { layout, persisted: true } : appearance);
    expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      '/api/settings/' + path, value ? { [isLayout ? 'layout' : 'patch']: value } : {},
    ]);
  }
  request.mockClear();
  await expect(win.call('appearance-settings:reset', ['uiFont'])).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  await expect(win.call('layout:set', null)).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  await expect(win.call('appearance-settings:import-wallpaper')).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  await expect(win.call(move, 's', 'b', 0)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  state.local.ownerGeneration++;
  try { await expect(win.call('layout:reset')).rejects.toMatchObject({ code: 'OWNER_CHANGED' }); }
  finally { state.local.ownerGeneration--; binding.revoke(); }
  expect(win.sender.send).toHaveBeenCalledTimes(3);
  expect(request).not.toHaveBeenCalled();
});

it('外观写入期间切换账号，旧结果不推送给新页面，也不自动重试', async () => {
  const { session, request } = fixture();
  const win = windowFixture();
  const binding = await win.bind(session, false, true);
  const waiting = Promise.withResolvers<unknown>();
  request.mockClear().mockReturnValueOnce(waiting.promise);
  const pending = win.call('appearance-settings:set-patch', { uiSize: 18 });
  expect(request).toHaveBeenCalledTimes(1);
  binding.revoke();
  waiting.resolve({ uiSize: 18 });
  await expect(pending).rejects.toMatchObject({ code: 'CONNECTION_CANCELLED' });
  expect(win.sender.send).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(1);
});

it('全新签出进程仅在专用模式接收已核验的合成身份，失效后旧窗口不能复用', async () => {
  const initial = state.local;
  const probe = fixture({ ...owner, dataOwnerId: 'isolated-probe' });
  const win = windowFixture();
  const offline = vi.fn();
  try {
    state.local = { dataOwnerId: null, ownerGeneration: 0 };
    await expect(win.bind(probe.session)).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
    setHostClientMode(true);
    state.local = initial;
    await expect(win.bind(fixture().session)).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
    state.local = { dataOwnerId: null, ownerGeneration: 0 };
    await expect(win.bind(fixture().session)).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
    state.local.ownerGeneration = 2;
    await expect(win.bind(probe.session)).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
    state.local.ownerGeneration = 0;
    const startupResumeConfirmation = { ...probe.session.owner, instance: probe.session.endpoint.instanceId };
    const connect = () => registerHostIpcProxies(win.sender as unknown as WebContents, probe.session,
      { allowQueueEdits: false, startupResumeConfirmation }, offline);
    // 适配 v0.1.206 batch5g4b3a1-session-reads.test.ts。旧 Host 没有能力时保持 disabled，
    // 已确认且摘要契约不匹配时返回 none。两个分支均不能重新声明恢复。
    probe.request.mockResolvedValueOnce({ ...probe.attachment, capabilities: [] });
    const older = await connect();
    expect(await win.call(summary)).toEqual({ mode: 'disabled', count: 0 });
    expect(probe.invoke).not.toHaveBeenCalled();
    older.revoke();
    offline.mockClear();
    const binding = await connect();
    probe.invoke.mockRejectedValueOnce(Object.assign(new Error('old'), { contractUnavailable: true }));
    expect(await win.call(summary)).toEqual({ mode: 'none', count: 0 });
    expect(await win.call(summary)).toEqual({ mode: 'resumed', count: 1 });
    expect(probe.request.mock.calls.filter(c => c[0] === '/control/attachment').map(c => c[1])).toEqual([null, null]);
    expect(await win.call(list)).toEqual(['host']);
    await expect(win.call(move)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(offline).not.toHaveBeenCalled();
    state.local.ownerGeneration++;
    await expect(win.call(list)).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
    await expect(win.call(list)).rejects.toMatchObject({ code: 'CONNECTION_CANCELLED' });
    binding.revoke();
    expect(offline).toHaveBeenCalledTimes(1);
  } finally {
    setHostClientMode(false);
    state.local = initial;
  }
});

it('控制文件身份失效时通知专用窗口清屏，旧请求不得进入普通桌面', async () => {
  const { session } = fixture();
  const win = windowFixture();
  const offline = vi.fn();
  await win.bind(session, false, false, offline);
  session.assertCurrent.mockImplementation(() => { throw new Error('已失效'); });
  await expect(win.call(list)).rejects.toMatchObject({ code: 'CONNECTION_FAILED' });
  expect(offline).toHaveBeenCalledTimes(1);
  await expect(win.call(list)).rejects.toMatchObject({ code: 'CONNECTION_CANCELLED' });
});

// 专用 WebContents unit。旧测试只检查请求返回值，未覆盖跨进程事件送达时的文档撤销。
it('暂停队列只通知已绑定的专窗，不转发正文，失联和旧代次不再投递', async () => {
  const previous = state.local;
  const { session } = fixture({ ...owner, dataOwnerId: 'isolated-probe' });
  const win = windowFixture();
  const offline = vi.fn();
  let input!: ReadableStreamDefaultController<Uint8Array>;
  let canceled!: AbortSignal;
  const body = new ReadableStream<Uint8Array>({ start(controller) { input = controller; } });
  const connected = Promise.withResolvers<void>();
  function frame(payload: object) {
    input.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(payload) + '\n\n'));
  }
  const control = { type: 'host_stream', runtime: 'run-a', seq: 0, reason: 'initial' };
  const queue = { type: 'input_projection', sessionId: 'session', ownerStamp: session.owner, projection: { text: '正文' } };
  try {
    state.local = { dataOwnerId: null, ownerGeneration: 0 };
    setHostClientMode(true);
    const prompt = () => { connected.resolve(); };
    win.sender.send.mockImplementation(prompt);
    const binding = await registerHostIpcProxies(win.sender as unknown as WebContents, {
      ...session, async openEvents(_query, signal) {
        canceled = signal;
        return new Response(body, { headers: { 'x-cindy-event-protocol': '2' } });
      },
    }, {}, offline);
    frame({ ...control, phase: 'start' });
    frame({ ...control, phase: 'ready' });
    await connected.promise;
    const changed = Promise.withResolvers<void>();
    win.sender.send.mockImplementation(() => changed.resolve());
    frame({ ...queue, seq: 1, ownerStamp: owner });
    frame({ ...queue, seq: 2 });
    await changed.promise;
    expect(win.sender.send.mock.calls).toEqual([['host-client:queue-changed'], ['host-client:queue-changed']]);
    const revoked = Promise.withResolvers<void>();
    offline.mockImplementation(() => revoked.resolve());
    state.local.ownerGeneration++;
    frame({ ...queue, seq: 3 });
    await revoked.promise;
    expect(canceled.aborted).toBe(true);
    expect(win.sender.send.mock.calls).toHaveLength(2);
    await expect(win.call(list)).rejects.toMatchObject({ code: 'CONNECTION_CANCELLED' });
    binding.revoke();
    expect(offline).toHaveBeenCalledTimes(1);
  } finally {
    setHostClientMode(false);
    state.local = previous;
  }
});
