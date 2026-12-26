import { EventEmitter } from 'node:events';
import type { IpcMainInvokeEvent } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';
import { captureTaskProjectWindow } from '../taskProjectWindow.js';

const state = vi.hoisted(() => ({
  owner: 'local',
  realm: 'test',
  pending: false,
  client: false,
  trusted: true,
  invalidate: () => {},
}));

vi.mock('../authManager.js', () => ({
  getActiveAuthRealm: () => state.realm,
  getAuthState: () => ({}),
}));
vi.mock('../appSessionState.js', () => ({
  activeOwnerScopeKey: () => state.owner,
  getActiveAppSession: () => ({ dataOwnerId: state.owner }),
  isAppSessionBoundaryPending: () => state.pending,
  onAppSessionInvalidated: (invalidate: () => void) => { state.invalidate = invalidate; },
}));
vi.mock('../host-client-mode.js', () => ({ isHostClientMode: () => state.client }));
vi.mock('../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent() {
    if (!state.trusted) throw new Error('PERMISSION_DENIED');
  },
}));

function taskWindow() {
  const frame = {};
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false });
  const choose = vi.fn(async () => '/picked');
  const capture = () => captureTaskProjectWindow(
    { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent,
    choose,
  );
  return { capture, sender, choose };
}

beforeEach(() => {
  Object.assign(state, { owner: 'local', realm: 'test', pending: false, client: false, trusted: true });
});

it('同一主文档可复用选取目录，另一个窗口和整页重载均不可复用', () => {
  const { sender, capture } = taskWindow();
  const before = capture();
  sender.emit('did-start-navigation', {}, '#edit', true, true);
  sender.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  expect(capture().document).toBe(before.document);
  expect(taskWindow().capture().document).not.toBe(before.document);
  sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  expect(before.assertCurrent).toThrow('PRECONDITION_FAILED');
  sender.emit('did-navigate');
  expect(capture().document).not.toBe(before.document);
  expect(sender.listenerCount('did-start-navigation')).toBe(1);
});

it.each(['destroyed', 'render-process-gone', 'did-navigate'])('窗口事件 %s 发生后丢弃未返回的结果', (event) => {
  const { sender, capture } = taskWindow();
  const before = capture();
  sender.emit(event);
  expect(before.assertDelivery).toThrow('PRECONDITION_FAILED');
});

it('切换账户、区域及同账户重新初始化都会撤回上一个文档的选择', () => {
  const { capture } = taskWindow();
  const before = capture();
  state.owner = 'second';
  expect(before.assertDelivery).toThrow('PRECONDITION_FAILED');
  const next = capture();
  state.realm = 'second';
  expect(next.assertCurrent).toThrow('PRECONDITION_FAILED');
  const current = capture();
  state.invalidate();
  expect(capture().document).not.toBe(current.document);
  expect(current.assertCurrent).toThrow('PRECONDITION_FAILED');
});

it('拒绝非信任页面、切号中、已退出和独立 Host 客户端的本机请求', () => {
  const { capture, choose } = taskWindow();
  const before = capture();
  state.trusted = false;
  expect(before.assertCurrent).toThrow('PERMISSION_DENIED');
  expect(capture).toThrow('PERMISSION_DENIED');
  state.trusted = true;
  state.pending = true;
  expect(capture).toThrow('PRECONDITION_FAILED');
  state.pending = false;
  state.client = true;
  expect(capture).toThrow('PRECONDITION_FAILED');
  state.client = false;
  state.owner = '';
  expect(capture).toThrow('PRECONDITION_FAILED');
  expect(choose).not.toHaveBeenCalled();
});
