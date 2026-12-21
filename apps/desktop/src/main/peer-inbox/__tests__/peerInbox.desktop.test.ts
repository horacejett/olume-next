import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createDesktopPeerProvider } from '../peerInboxCaller.desktop.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  root: '',
  owner: 'one',
  generation: 1,
  dbOwner: 'one',
  epoch: 1,
  boundary: false,
  mode: 'local',
  invalidated: new Set<() => void>(),
  authChanged: new Set<() => void>(),
  signedIn: true,
  endpoint: 'https://chat.example',
  fetch: vi.fn<(url: string, init: RequestInit, beforeDispatch: () => void) => Promise<Response>>(),
}));

vi.mock('../../maker-ipc/register.js', () => ({
  getTaskActionSession: vi.fn(), getTaskActionInputState: vi.fn(), isActiveInputAccountScoped: () => false,
}));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ mode: h.mode, dataOwnerId: h.owner }),
  activeOwnerScopeKey: () => h.owner + ':' + h.generation,
  isAppSessionBoundaryPending: () => h.boundary,
  onAppSessionInvalidated: (f: () => void) => { h.invalidated.add(f); return () => h.invalidated.delete(f); },
  ownerScopedUserDataPath: (file: string) => path.join(h.root, h.owner, file),
}));
vi.mock('../../localDb/client/current.js', () => ({
  getCurrentDbClientSnapshot: () => ({ userId: h.dbOwner, clientEpoch: h.epoch }),
}));
vi.mock('../../authManager.js', () => ({
  getAccessToken: () => 'test-' + h.owner, refresh: async () => false,
  getAuthState: () => ({ dataOwnerId: h.owner, isAuthenticated: h.signedIn, mode: h.mode }),
  onAuthStateChange: (f: () => void) => { h.authChanged.add(f); return () => h.authChanged.delete(f); },
}));
vi.mock('../../maker-host/newMakerDefaultsCache.js', () => ({ getSelectedNewMakerRoute: () => undefined }));
vi.mock('../../i18n.js', () => ({ t: () => '{{name}} 的消息' }));
vi.mock('../../localDb/sessionOpening.js', () => ({ openSession: vi.fn() }));
vi.mock('../../localDb/provisionalSessions.js', () => ({ deleteUnsentSessionRow: vi.fn(), removeEmptyDialogueDir: vi.fn() }));
vi.mock('../../clientEndpointsService.js', () => ({ getClientEndpoint: () => h.endpoint }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }));
vi.mock('../../maker-host/outbound-fetch.js', () => ({ outboundFetch: h.fetch }));

import { createDesktopPeerInboxHost } from '../peerInboxBootstrap.js';
import { connectDesktopPeerInbox, type DesktopPeerInboxServices } from '../peerInboxServices.js';
import { createDesktopPeerInboxHolder, readDesktopPeerInbox } from '../peerInbox.desktop.js';

test('桌面收件箱只有云账号与数据库一致时才收发，换号后旧实例失效', async t => {
  h.root = await mkdtemp(path.join(tmpdir(), 'olume-inbox-desktop-'));
  t.onTestFinished(() => rm(h.root, { recursive: true, force: true }));
  h.fetch.mockImplementation(async (url, init, beforeDispatch) => {
    beforeDispatch();
    expect(init.headers).toMatchObject({ authorization: 'Bearer test-' + h.owner });
    const route = new URL(url).pathname;
    if (route === '/v1/inbox/settings') return Response.json({ enabled: false, thisDevice: 'device' });
    if (route === '/v1/inbox/messages') return Response.json({ messages: [], people: {}, nextBefore: null });
    if (route === '/v1/preferences' || route === '/v1/inbox/contacts') return Response.json([]);
    throw new Error('unexpected request');
  });
  const unbind = vi.fn();
  expect(readDesktopPeerInbox()).toBeNull();
  const holder = createDesktopPeerInboxHolder({
    send: vi.fn(),
    defaultRoute: () => undefined,
    taskTitle: name => name,
    isSessionUsable: async () => false,
    hasPendingInput: async () => false,
    broadcast: vi.fn(),
  }, () => unbind);
  try {
    expect(holder.inbox()).toBeNull();
    h.mode = 'cloud';
    h.dbOwner = 'two';
    expect(holder.inbox()).toBeNull();
    expect(h.fetch).not.toHaveBeenCalled();
    h.dbOwner = h.owner;
    const first = holder.inbox()!;
    await first.sync();
    expect(first.snapshot().available).toBe(true);
    expect(readDesktopPeerInbox()).toBe(first);
    h.boundary = true;
    for (const invalidate of h.invalidated) invalidate();
    expect(holder.inbox()).toBeNull();
    h.owner = h.dbOwner = 'two';
    h.generation++;
    h.epoch++;
    h.boundary = false;
    h.fetch.mockClear();
    await expect(first.act({ kind: 'card' })).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
    expect(h.fetch).not.toHaveBeenCalled();
    const second = holder.inbox()!;
    await second.sync();
    expect(second).not.toBe(first);
    expect(second.snapshot().available).toBe(true);
  } finally {
    holder.dispose();
  }
  expect(readDesktopPeerInbox()).toBeNull();
  expect(holder.inbox()).toBeNull();
  holder.dispose();
  expect(h.invalidated.size).toBe(0);
  expect(unbind).toHaveBeenCalledTimes(2);
});

test('仅完整宿主和当前授权账号能启动收件箱，撤权使接收器失效', async t => {
  h.root = await mkdtemp(path.join(tmpdir(), 'olume-inbox-scoped-'));
  t.onTestFinished(() => rm(h.root, { recursive: true, force: true }));
  h.mode = 'cloud';
  h.boundary = false;
  h.dbOwner = h.owner = 'new';
  h.fetch.mockReset().mockImplementation(async url => {
    const route = new URL(url).pathname;
    if (route === '/v1/inbox/settings') return Response.json({ enabled: false, thisDevice: 'device' });
    if (route === '/v1/inbox/messages') return Response.json({ messages: [], people: {} });
    return Response.json([]);
  });
  let scope: string | null = 'old';
  let changed!: () => void;
  const stop = vi.fn();
  const services: DesktopPeerInboxServices = {
    authorizedAccountScope: () => scope,
    defaultRoute: () => ({ agentKind: 'codex', model: 'test' }),
    createId: () => 'id',
    createTask: vi.fn(),
    discardTask: vi.fn(),
    taskTitle: name => name,
    subscribe: cb => { changed = cb; return stop; },
    noteChanged: () => changed(),
  };
  const queue = { enqueue: vi.fn(), isSessionUsable: vi.fn(), hasPendingInput: vi.fn() };
  const publish = vi.fn();
  expect(connectDesktopPeerInbox({} as DesktopPeerInboxServices, queue, publish)).toBeNull();
  expect(connectDesktopPeerInbox(services, { ...queue, enqueue: undefined } as unknown as typeof queue, publish)).toBeNull();
  const service = connectDesktopPeerInbox(services, queue, publish)!;
  try {
    expect(service.inbox()).toBeNull();
    expect(h.fetch).not.toHaveBeenCalled();
    scope = h.owner + ':' + h.generation;
    changed();
    const inbox = service.inbox()!;
    await inbox.sync();
    expect(inbox.snapshot().available).toBe(true);
    expect(readDesktopPeerInbox()).toBe(inbox);
    scope = null;
    changed();
    expect(readDesktopPeerInbox()).toBeNull();
    expect(publish).toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  } finally {
    service.dispose();
  }
  expect(stop).toHaveBeenCalledOnce();
});

test('启动与换号都需要本次完整授权和数据库就绪，失效或退出后不再补扫', async t => {
  h.root = await mkdtemp(path.join(tmpdir(), 'olume-inbox-boot-'));
  h.owner = h.dbOwner = 'first';
  h.mode = 'cloud';
  h.boundary = false;
  h.fetch.mockReset().mockImplementation(async (url, _init, check) => {
    check();
    const route = new URL(url).pathname;
    if (route === '/v1/inbox/settings') return Response.json({ enabled: false, thisDevice: 'here' });
    if (route === '/v1/inbox/messages') return Response.json({ messages: [], people: {} });
    return Response.json([]);
  });
  const host = createDesktopPeerInboxHost();
  const queue = { enqueue: vi.fn(), isSessionUsable: vi.fn(), hasPendingInput: vi.fn() };
  const grant = () => ({ ownerScope: h.owner + ':' + h.generation, clientEpoch: h.epoch, endpoint: h.endpoint,
    cloud: true, guestApproval: true, personalOutbound: true });
  const first = grant();
  const service = connectDesktopPeerInbox(host.services, queue, vi.fn())!;
  t.onTestFinished(async () => {
    service.dispose();
    h.signedIn = true;
    h.endpoint = 'https://chat.example';
    await rm(h.root, { recursive: true, force: true });
  });
  const client = new Client({ name: 'desktop-inbox-fixture', version: '1' });
  const changed = vi.fn();
  client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
  const { instance } = createDesktopPeerProvider().toClaudeSdkConfig({ agentKind: 'claude-code', workingDir: '/fixture' });
  const [tx, sx] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(tx), instance.connect(sx)]);
  t.onTestFinished(async () => { await client.close(); await instance.close(); });
  expect((await client.listTools()).tools).toEqual([]);
  host.setAuthorization(first);
  host.accountReady('other');
  expect(h.fetch).not.toHaveBeenCalled();
  host.accountReady(h.owner);
  expect(h.fetch).toHaveBeenCalled();
  const inbox = service.inbox()!;
  expect(inbox.snapshot().available).toBe(false);
  await inbox.sync();
  expect(inbox.snapshot().available).toBe(true);
  expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['list_targets', 'send_message']);
  expect(changed).toHaveBeenCalledOnce();
  host.setAuthorization({ ...first, guestApproval: false });
  expect((await client.listTools()).tools).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(2);
  host.setAuthorization(first);
  await service.inbox()!.sync();
  expect((await client.listTools()).tools).toHaveLength(2);
  h.boundary = true;
  for (const invalidate of h.invalidated) invalidate();
  h.boundary = false;
  h.owner = h.dbOwner = 'second';
  h.generation++;
  h.epoch++;
  h.fetch.mockClear();
  host.accountReady(h.owner);
  host.setAuthorization(first);
  host.services.noteChanged();
  for (const key of ['cloud', 'guestApproval', 'personalOutbound']) {
    host.setAuthorization({ ...grant(), [key]: false });
    expect(service.inbox()).toBeNull();
  }
  h.endpoint = '';
  host.setAuthorization(grant());
  expect(h.fetch).not.toHaveBeenCalled();
  h.endpoint = 'https://chat.example';
  host.services.noteChanged();
  expect(service.inbox()).toBeNull();
  host.setAuthorization(grant());
  expect(h.fetch).toHaveBeenCalled();
  const second = service.inbox()!;
  await second.sync();
  expect((await client.listTools()).tools).toEqual([]);
  host.setAuthorization({ ...first, cloud: false });
  expect(service.inbox()).toBe(second);
  h.signedIn = false;
  for (const change of h.authChanged) change();
  expect(service.inbox()).toBeNull();
  h.signedIn = true;
  for (const change of h.authChanged) change();
  expect(service.inbox()).toBeNull();
  service.dispose();
  expect(h.authChanged.size + h.invalidated.size).toBe(0);
});
