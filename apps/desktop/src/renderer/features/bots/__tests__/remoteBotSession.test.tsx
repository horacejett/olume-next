// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseRemoteResourceGetRequest } from '@cindy/device-link';
import { resolveBotChatIdentity } from '../botChatPresentation';
import type { BotChatBinding } from '../botChatPresentation';
const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  markCompanion: vi.fn(), canRebind: vi.fn(), rebind: vi.fn(), navigate: vi.fn(),
  origin: undefined as string | undefined, existingOrigin: undefined as string | undefined,
  readHome: vi.fn(), readCurrent: true, localOrigin: false,
  requestedSessionId: undefined as string | undefined,
  rosterSessionId: 'old-canonical', extraBots: [] as Array<Record<string, unknown>>, search: '?keep=1',
  markRead: vi.fn(),
  pin: vi.fn(),
  merge: vi.fn(),
  view: vi.fn(),
  online: true,
  lastReplyAt: 0,
  cloud: { enabled: false, selfDeviceId: null, humanActorId: null, actors: [], demotedBotIds: [] } as import('../../../../shared/companionCloud').CompanionCloudSnapshot,
  cloudView: vi.fn(),
}));
vi.mock('../companionCloudStore', () => ({ useCompanionCloud: () => h.cloud, companionCloudApi: () => ({ getCompanionCloudState: h.readHome }) }));
vi.mock('../CloudCompanionOfflineView', () => ({
  CloudCompanionOfflineView: (props: unknown) => { h.cloudView(props); return <div>cloud-offline-view</div>; },
}));
vi.mock('react-router-dom', () => ({
  useParams: () => ({ deviceId: 'home', botId: 'writer', sessionId: h.requestedSessionId }),
  useLocation: () => ({ search: h.search, state: { searchJump: { messageClientId: 'reply' } } }),
  Navigate: (props: unknown) => { h.navigate(props); return <div>original-task</div>; },
}));
vi.mock('../botStore', () => ({ hasLoadedBotProfiles: () => true, useBotProfiles: () => [{ id: 'writer' }] }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../useRemoteBots', () => ({
  markRemoteBotRead: h.markRead,
  readRemoteBots: () => h.extraBots,
  useRemoteBots: () => [
    ...h.extraBots,
    {
      id: 'writer',
      deviceId: 'home',
      deviceName: 'Home',
      name: 'Writer',
      avatar: '',
      avatarColor: '',
      sessionId: h.rosterSessionId,
      online: h.online,
      lastReplyAt: h.lastReplyAt,
    },
  ],
}));
vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  remoteProjectsStore: {
    pinSessionOrigin: h.pin,
    getSessionDeviceId: () => h.origin ?? h.existingOrigin,
    markCompanionSessionOrigin: h.markCompanion,
    hasLocalCompanionSessionOrigin: () => h.localOrigin,
    canRebindCompanionSessionOrigin: h.canRebind,
    rebindCompanionSessionOrigin: h.rebind,
    mergeDeviceSessions: h.merge,
    getDeviceSessions: () => [],
    captureSessionRead: () => Object.assign(() => h.readCurrent, { mergeActivity: <T,>(detail: T) => detail }),
  },
}));
vi.mock('@/features/cc-agent/CCAgentSessionView', () => ({
  CCAgentSessionView: (props: unknown) => {
    h.view(props);
    return <div>remote-conversation</div>;
  },
}));
import { CLOUD_HOME_GRACE_MS, RemoteBotSessionView } from '../RemoteBotSessionView';
beforeEach(() => {
  h.markRead.mockClear();
  h.origin = h.existingOrigin = h.requestedSessionId = undefined;
  h.navigate.mockClear();
  h.readCurrent = true;
  h.localOrigin = false;
  h.search = '?keep=1';
  h.rosterSessionId = 'old-canonical';
  h.extraBots = [];
  h.readHome.mockReset().mockImplementation(async () => h.cloud);
  h.canRebind.mockReset().mockReturnValue(true);
  h.rebind.mockReset().mockReturnValue(true);
  h.markCompanion.mockReset();
  h.online = true;
  h.lastReplyAt = 0;
  h.cloud = { enabled: false, selfDeviceId: null, humanActorId: null, actors: [], demotedBotIds: [] };
  h.cloudView.mockReset();
  h.pin.mockReset();
  h.merge.mockReset();
  h.view.mockReset();
  h.invoke.mockReset().mockImplementation(async (_device, channel, args) => {
    if (channel === 'maker:remote-resources:get') {
      expect(parseRemoteResourceGetRequest(args[0])).not.toBeNull();
      return {
        ref: { collectionId: 'teammates', kind: 'bot', id: 'writer' },
        display: { title: 'Writer' },
        links: [{ rel: 'conversation', target: { kind: 'session', sessionId: 'new-canonical' } }],
      };
    }
    if (!h.origin) expect(h.pin).toHaveBeenCalledWith('home', 'new-canonical');
    expect(args).toEqual(['new-canonical']);
    return { id: 'new-canonical', source: 'bot', status: 'active' };
  });
  window.electronAPI = { deviceLink: { invoke: h.invoke } } as unknown as Window['electronAPI'];
});
afterEach(cleanup);
// Unit regression: a host conversation link + active bot session must reach the shared
// parent chat as canonical, or its post-send follow-up invitation can never appear.
it('resolves the latest canonical task and passes its verified identity to writable chat', async () => {
  const { rerender } = render(<RemoteBotSessionView />);
  await screen.findByText('remote-conversation');
  expect(h.merge).toHaveBeenCalledWith('home', 'Home', [
    expect.objectContaining({ id: 'new-canonical' }),
  ]);
  expect(h.view).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sessionIdProp: 'new-canonical', routeOwner: true, readOnly: false,
      botIdentity: expect.objectContaining({ id: 'writer', sessionId: 'new-canonical', canonicalChat: true }),
    }),
  );
  expect(h.markRead).not.toHaveBeenCalled();
  const identity = h.view.mock.lastCall![0].botIdentity;
  expect(resolveBotChatIdentity(identity as BotChatBinding, 'new-canonical')?.canonicalChat).toBe(true);
  const requestCount = h.invoke.mock.calls.length;
  h.lastReplyAt = 123;
  rerender(<RemoteBotSessionView />);
  expect(h.view.mock.lastCall![0].botIdentity).toBe(identity);
  expect(h.invoke).toHaveBeenCalledTimes(requestCount);
  act(() => h.view.mock.lastCall![0].onBotReadThrough(100));
  expect(h.markRead).toHaveBeenLastCalledWith('home', 'writer', 100);
  h.online = false;
  rerender(<RemoteBotSessionView />);
  await waitFor(() =>
    expect(h.view).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: true })),
  );
  expect(h.view.mock.lastCall![0].botIdentity).toBe(identity);
});
it('never mounts a task with a mismatched authoritative source', async () => {
  h.invoke
    .mockImplementationOnce(async () => ({
      ref: { collectionId: 'teammates', kind: 'bot', id: 'writer' },
      display: { title: 'Writer' },
      links: [{ rel: 'conversation', target: { kind: 'session', sessionId: 'new-canonical' } }],
    }))
    .mockResolvedValueOnce({ id: 'new-canonical', source: 'desktop' });
  await act(async () => {
    render(<RemoteBotSessionView />);
  });
  await screen.findByText('bots.sessionLoadFailedDescription');
  expect(h.view).not.toHaveBeenCalled();
});
it('keeps the open chat through a brief drop, then shows the cloud conversation when the main computer stays offline', async () => {
  h.cloud = { enabled: true, selfDeviceId: 'desk', humanActorId: 'human', demotedBotIds: [], actors: [
    { id: 'a-writer', externalId: 'writer', name: 'Writer', avatar: null, homeDeviceId: 'home' }] };
  const { rerender } = render(<RemoteBotSessionView />);
  await screen.findByText('remote-conversation');
  vi.useFakeTimers();
  try {
    h.online = false;
    rerender(<RemoteBotSessionView />);
    act(() => { vi.advanceTimersByTime(CLOUD_HOME_GRACE_MS - 1); });
    expect(screen.queryByText('cloud-offline-view')).toBeNull();
    expect(screen.getByText('remote-conversation')).toBeTruthy();
    // Back before the grace ends: nothing changed for the reader.
    h.online = true;
    rerender(<RemoteBotSessionView />);
    h.online = false;
    rerender(<RemoteBotSessionView />);
    act(() => { vi.advanceTimersByTime(CLOUD_HOME_GRACE_MS - 1); });
    expect(screen.queryByText('cloud-offline-view')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
  } finally {
    vi.useRealTimers();
  }
  expect(await screen.findByText('cloud-offline-view')).toBeTruthy();
  expect(h.cloudView).toHaveBeenLastCalledWith(expect.objectContaining({ botId: 'writer', deviceId: 'home', name: 'Writer', deviceName: 'Home' }));
  // Another computer as the cloud home keeps the existing offline behaviour.
  h.cloud = { ...h.cloud, actors: [{ ...h.cloud.actors[0]!, homeDeviceId: 'elsewhere' }] };
  rerender(<RemoteBotSessionView />);
  await waitFor(() => expect(h.view).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: true })));
});

function migratedCompanion() {
  h.origin = 'former-home';
  h.cloud = { enabled: true, selfDeviceId: 'desk', humanActorId: 'human', demotedBotIds: [], actors: [
    { id: 'a-writer', externalId: 'writer', name: 'Writer', avatar: null, homeDeviceId: 'home' }] };
}

it.each(['partner-list', 'session-link'])('opens a migrated canonical chat from %s after verifying both the live home and the session', async entry => {
  migratedCompanion();
  if (entry === 'session-link') {
    h.requestedSessionId = 'new-canonical';
    h.rosterSessionId = 'new-canonical';
    h.search = '?companionChat=1';
  }
  h.readHome.mockImplementation(async () => {
    expect(h.pin).not.toHaveBeenCalled();
    expect(h.merge).not.toHaveBeenCalled();
    return h.cloud;
  });
  render(<RemoteBotSessionView />);
  await screen.findByText('remote-conversation');
  expect(h.readHome).toHaveBeenCalledTimes(2);
  expect(h.invoke).toHaveBeenCalledWith('home', 'local-db:sessions:get', ['new-canonical']);
  expect(h.rebind).toHaveBeenCalledExactlyOnceWith('home', 'Home', { id: 'new-canonical', source: 'bot', status: 'active' }, { merge: true });
  expect(h.view).toHaveBeenLastCalledWith(expect.objectContaining({ sessionIdProp: 'new-canonical', readOnly: false }));
});

it.each(['disabled', 'missing-actor', 'other-bot', 'other-actor', 'other-home', 'other-account', 'unavailable'])(
  'keeps duplicate-id protection when the live cloud home is %s', async condition => {
    migratedCompanion();
    const live = { ...h.cloud, actors: h.cloud.actors.map(actor => ({ ...actor })) };
    if (condition === 'disabled') live.enabled = false;
    if (condition === 'missing-actor') live.actors = [];
    if (condition === 'other-bot') live.actors[0]!.externalId = 'other-bot';
    if (condition === 'other-actor') live.actors[0]!.id = 'other-actor';
    if (condition === 'other-home') live.actors[0]!.homeDeviceId = 'elsewhere';
    if (condition === 'other-account') live.humanActorId = 'other-human';
    h.readHome.mockResolvedValue(condition === 'unavailable' ? undefined : live);
    render(<RemoteBotSessionView />);
    await screen.findByText('bots.sessionLoadFailedDescription');
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.pin).not.toHaveBeenCalled();
    expect(h.merge).not.toHaveBeenCalled();
    expect(h.view).not.toHaveBeenCalled();
  },
);

it.each(['no-cloud', 'historical-task'])('does not rebind a conflicting %s', async condition => {
  migratedCompanion();
  if (condition === 'no-cloud') h.cloud.enabled = false;
  else h.requestedSessionId = 'new-canonical';
  render(<RemoteBotSessionView />);
  await screen.findByText(condition === 'no-cloud' ? 'bots.sessionLoadFailedDescription' : 'original-task');
  expect(h.readHome).not.toHaveBeenCalled();
  expect(h.invoke).toHaveBeenCalledTimes(1);
  expect(h.pin).not.toHaveBeenCalled();
  expect(h.merge).not.toHaveBeenCalled();
});

it.each([
  null,
  { id: 'other', source: 'bot', status: 'active' },
  { id: 'new-canonical', source: 'desktop', status: 'active' },
  { id: 'new-canonical', source: 'bot', status: 'archived' },
])('does not change a former origin for an invalid target session: %j', async session => {
  migratedCompanion();
  const invoke = h.invoke.getMockImplementation()!;
  h.invoke.mockImplementation((device, channel, args) => channel === 'local-db:sessions:get'
    ? Promise.resolve(session) : invoke(device, channel, args));
  render(<RemoteBotSessionView />);
  await screen.findByText('bots.sessionLoadFailedDescription');
  expect(h.pin).not.toHaveBeenCalled();
  expect(h.merge).not.toHaveBeenCalled();
  expect(h.view).not.toHaveBeenCalled();
});

it.each(['home-changed', 'origin-changed', 'read-invalidated', 'unmounted'])(
  'rejects a migrated session detail that becomes %s before home confirmation', async condition => {
    migratedCompanion();
    let finish!: (value: typeof h.cloud) => void;
    h.readHome.mockResolvedValueOnce(h.cloud).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = render(<RemoteBotSessionView />);
    await waitFor(() => expect(h.readHome).toHaveBeenCalledTimes(2));
    expect(h.pin).not.toHaveBeenCalled();
    const live = { ...h.cloud, actors: h.cloud.actors.map(actor => ({ ...actor })) };
    if (condition === 'home-changed') live.actors[0]!.homeDeviceId = 'elsewhere';
    if (condition === 'origin-changed') h.origin = 'third-home';
    if (condition === 'read-invalidated') h.readCurrent = false;
    if (condition === 'unmounted') view.unmount();
    await act(async () => finish(live));
    if (condition !== 'unmounted') expect(screen.getByText('bots.sessionLoadFailedDescription')).toBeTruthy();
    expect(h.pin).not.toHaveBeenCalled();
    expect(h.merge).not.toHaveBeenCalled();
    expect(h.view).not.toHaveBeenCalled();
  },
);

it.each(['remote', 'local'])('rebinds a migrated companion from a %s origin after verifying the new home', async origin => {
  h.localOrigin = origin === 'local';
  h.existingOrigin = h.localOrigin ? undefined : 'old-mac';
  h.cloud = {
    enabled: true, selfDeviceId: 'this-mac', humanActorId: 'human', demotedBotIds: [],
    actors: [{ id: 'actor', externalId: 'writer', name: 'Writer', avatar: null, homeDeviceId: 'home' }],
  };
  h.canRebind.mockReturnValue(true);
  h.rebind.mockReturnValue(true);
  h.invoke.mockImplementation(async (_device, channel) => {
    if (channel === 'maker:remote-resources:get') {
      return {
        ref: { collectionId: 'teammates', kind: 'bot', id: 'writer' },
        display: { title: 'Writer' },
        links: [{ rel: 'conversation', target: { kind: 'session', sessionId: 'old-canonical' } }],
      };
    }
    expect(h.pin).not.toHaveBeenCalled();
    return { id: 'old-canonical', source: 'bot', status: 'active' };
  });
  render(<RemoteBotSessionView />);
  await screen.findByText('remote-conversation');
  expect(h.canRebind).toHaveBeenCalledWith('old-canonical', 'home');
  expect(h.rebind).toHaveBeenCalledWith(
    'home',
    'Home',
    expect.objectContaining({ id: 'old-canonical', source: 'bot', status: 'active' }),
    { merge: true },
  );
  expect(h.view).toHaveBeenLastCalledWith(expect.objectContaining({
    sessionIdProp: 'old-canonical',
    readOnly: false,
  }));
});

it('rejects a conflicting non-bot session owner without reading or rebinding', async () => {
  h.existingOrigin = 'old-mac';
  h.canRebind.mockReturnValue(false);
  h.invoke.mockImplementation(async (_device, channel) => {
    if (channel === 'maker:remote-resources:get') {
      return {
        ref: { collectionId: 'teammates', kind: 'bot', id: 'writer' },
        display: { title: 'Writer' },
        links: [{ rel: 'conversation', target: { kind: 'session', sessionId: 'old-canonical' } }],
      };
    }
    throw new Error('must not read session detail for rejected conflict');
  });
  render(<RemoteBotSessionView />);
  await screen.findByText('bots.sessionLoadFailedDescription');
  expect(h.canRebind).toHaveBeenCalledWith('old-canonical', 'home');
  expect(h.rebind).not.toHaveBeenCalled();
  expect(h.pin).not.toHaveBeenCalled();
  expect(h.view).not.toHaveBeenCalled();
});

it('redirects an offline former companion route to the unique online migrated copy when cloud is disabled', () => {
  h.online = false;
  h.extraBots = [{
    id: 'writer',
    deviceId: 'new-mini',
    deviceName: 'New Mini',
    name: 'Writer',
    avatar: '',
    avatarColor: '',
    sessionId: 'old-canonical',
    online: true,
    connectionKnown: true,
  }];
  render(<RemoteBotSessionView />);
  expect(h.navigate).toHaveBeenLastCalledWith({
    to: '/bots/remote/new-mini/writer?keep=1',
    state: { searchJump: { messageClientId: 'reply' } },
    replace: true,
  });
});

it('redirects a stale remote route to the local companion when cloud confirms it already runs here', () => {
  h.online = false;
  h.cloud = {
    enabled: true,
    selfDeviceId: 'desk',
    humanActorId: 'human',
    demotedBotIds: [],
    actors: [{ id: 'a-writer', externalId: 'writer', name: 'Writer', avatar: null, homeDeviceId: 'desk' }],
  };
  render(<RemoteBotSessionView />);

  expect(h.navigate).toHaveBeenLastCalledWith({ to: '/bots/writer', replace: true });
});

it('preserves the requested id and message anchor when the main chat is replaced', async () => {
  h.requestedSessionId = 'old-canonical';
  h.search = '?companionChat=1&keep=1';
  render(<RemoteBotSessionView />);
  await screen.findByText('original-task');
  expect(h.navigate).toHaveBeenCalledWith({
    to: '/cc-agent/old-canonical?keep=1&device=home',
    state: { searchJump: { messageClientId: 'reply' } },
    replace: true,
  });
  expect(h.invoke).toHaveBeenCalledTimes(1);
  expect(h.pin).not.toHaveBeenCalled();
  expect(h.rebind).not.toHaveBeenCalled();
  expect(h.view).not.toHaveBeenCalled();
});

it('does not redirect an offline former route when two online copies remain', () => {
  h.online = false;
  h.extraBots = ['one', 'two'].map(deviceId => ({ id: 'writer', deviceId, sessionId: h.rosterSessionId, online: true }));
  render(<RemoteBotSessionView />);
  expect(h.navigate).not.toHaveBeenCalled();
  expect(h.invoke).not.toHaveBeenCalled();
  expect(h.pin).not.toHaveBeenCalled();
});
