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
  invalidated: undefined as (() => void) | undefined,
  fetch: vi.fn<(url: string, init: RequestInit, beforeDispatch: () => void) => Promise<Response>>(),
}));

vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ mode: h.mode, dataOwnerId: h.owner }),
  activeOwnerScopeKey: () => h.owner + ':' + h.generation,
  isAppSessionBoundaryPending: () => h.boundary,
  onAppSessionInvalidated: (f: () => void) => { h.invalidated = f; return () => { h.invalidated = undefined; }; },
  ownerScopedUserDataPath: (file: string) => path.join(h.root, h.owner, file),
}));
vi.mock('../../localDb/client/current.js', () => ({
  getCurrentDbClientSnapshot: () => ({ userId: h.dbOwner, clientEpoch: h.epoch }),
}));
vi.mock('../../authManager.js', () => ({ getAccessToken: () => 'test-' + h.owner, refresh: async () => false }));
vi.mock('../../clientEndpointsService.js', () => ({ getClientEndpoint: () => 'https://chat.example' }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: vi.fn() }) }));
vi.mock('../../maker-host/outbound-fetch.js', () => ({ outboundFetch: h.fetch }));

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
    h.invalidated!();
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
  expect(h.invalidated).toBeUndefined();
  expect(unbind).toHaveBeenCalledOnce();
});
