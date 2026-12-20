// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_PEER_INBOX_PREFERENCES, type PeerInboxSnapshot } from '@/../shared/peerInbox';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { MAKER_INVOKE } from '../../../../main/maker-ipc/channels.js';
import type { IpcHandler } from '../../../../main/maker-ipc/ipcHandlerRegistry.js';
import type { PeerInbox } from '../../../../main/peer-inbox/peerInboxCore.js';
import { registerPeerInboxIpc } from '../../../../main/peer-inbox/peerInboxIpc.js';
import { PeerInboxBell } from '../PeerInboxBell';
import { PeerInboxFeatureLayout } from '../PeerInboxFeatureLayout';

vi.mock('@/features/cc-agent/useRegisterCCAgentSidebar', () => ({ useRegisterCCAgentSidebar: () => undefined }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) }));

const id = '00000000-0000-4000-8000-000000000002';
const snapshot: PeerInboxSnapshot = {
  available: true, handlesHere: true, preferences: DEFAULT_PEER_INBOX_PREFERENCES,
  settings: { enabled: true, deviceId: 'local', thisDevice: 'local', revision: 1, seenAt: null, unseen: 0 },
  messages: [{
    id, seq: '1', threadId: id, fromId: 'sender', toId: 'me', replyToId: null, text: '巡检记录',
    createdAt: new Date(1000).toISOString(), recalled: false, state: 'handled',
  }],
  people: {}, contacts: [], sessions: { [id]: 'target' }, processing: [], capped: [],
};

function Back() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>返回</button>;
}

function fixture() {
  const handlers = new Map<string, IpcHandler>();
  const trusted = {};
  const host = {
    snapshot: vi.fn(() => snapshot),
    thread: vi.fn(async () => ({ messages: snapshot.messages })),
    act: vi.fn(async () => null),
  };
  let active: typeof host | null = null;
  registerPeerInboxIpc({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    assertTrustedCaller: event => { if (event !== trusted) throw new Error('PERMISSION_DENIED'); },
    inbox: () => active as unknown as PeerInbox | null,
  });
  const read = handlers.get(MAKER_INVOKE.PEER_INBOX_SNAPSHOT)!;
  const load = handlers.get(MAKER_INVOKE.PEER_INBOX_THREAD)!;
  const send = handlers.get(MAKER_INVOKE.PEER_INBOX_ACT)!;
  let changed: (() => void) | null = null;
  const bridge = {
    getPeerInboxSnapshot: vi.fn(async () => read(trusted)),
    getPeerInboxThread: (threadId: string) => load(trusted, { threadId }),
    runPeerInboxAction: (action: unknown) => send(trusted, action),
    onPeerInboxChanged: (cb: () => void) => { changed = cb; return () => { changed = null; }; },
  };
  vi.stubGlobal('electronAPI', bridge);
  return { read, load, send, bridge, host, enable: (open: boolean) => { active = open ? host : null; changed?.(); } };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('未授权不显示铃铛，授权后通过真实 IPC 处理器打开任务并返回，撤权后移除消息', async () => {
  const h = fixture();
  render(<MemoryRouter initialEntries={['/']}>
    <PeerInboxBell />
    <Routes>
      <Route path="/" element={<div>首页</div>} />
      <Route path="/messages" element={<PeerInboxFeatureLayout />} />
      <Route path="/cc-agent/target" element={<Back />} />
    </Routes>
  </MemoryRouter>);
  await act(async () => {});
  expect(screen.queryByRole('button', { name: 'peerInbox.title' })).toBeNull();
  expect(h.host.snapshot).not.toHaveBeenCalled();
  await act(async () => h.enable(true));
  fireEvent.click(await screen.findByRole('button', { name: 'peerInbox.title' }));
  expect((await screen.findByRole('article')).textContent).toContain('巡检记录');
  expect(h.host.thread).toHaveBeenCalledWith(id);
  fireEvent.click(await screen.findByText('peerInbox.detail.openTask'));
  fireEvent.click(await screen.findByText('返回'));
  expect((await screen.findByRole('article')).textContent).toContain('巡检记录');
  await act(async () => h.enable(false));
  await screen.findByText('peerInbox.unavailable.title');
  expect(screen.queryByText('巡检记录')).toBeNull();
  expect(screen.queryByRole('button', { name: 'peerInbox.title' })).toBeNull();
});

it('主进程拒绝非本机、畸形动作、未授权宿主及撤权后返回的详情', async () => {
  const h = fixture();
  expect(() => h.read({})).toThrow('PERMISSION_DENIED');
  await expect(h.load({}, { threadId: id })).rejects.toThrow('PERMISSION_DENIED');
  await expect(h.send({}, { kind: 'refresh' })).rejects.toThrow('PERMISSION_DENIED');
  await expect(h.bridge.runPeerInboxAction({ kind: 'refresh' })).resolves.toMatchObject({ code: 'UNAVAILABLE' });
  h.enable(true);
  await expect(h.bridge.runPeerInboxAction({ kind: 'handle', messageId: 'invalid' })).resolves.toMatchObject({ ok: false });
  expect(h.host.act).not.toHaveBeenCalled();
  const pending = h.bridge.getPeerInboxThread(id);
  h.enable(false);
  await expect(pending).resolves.toEqual({ ok: false, code: 'UNAVAILABLE' });
});

it('切号后旧账号的迟到快照不能重新显示消息', async () => {
  const h = fixture();
  let resolve!: (value: unknown) => void;
  h.bridge.getPeerInboxSnapshot.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  render(<MemoryRouter><PeerInboxBell /></MemoryRouter>);
  await act(async () => setDataOwnerGeneration('new-owner'));
  await act(async () => resolve(snapshot));
  expect(screen.queryByRole('button', { name: 'peerInbox.title' })).toBeNull();
});
