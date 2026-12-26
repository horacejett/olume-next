import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exposePluginPageModelPicker } from '../../../preload/ghostPageModelPickerBridge.js';
import type { PluginDecisionModelPickerResult, PluginPageDecisionModelPickerOptions } from '../../../shared/pluginModelPicker.js';
import { installGhostPageModelPicker } from '../ghostPageModelPicker.js';
import { GhostModelPicker } from '../ghostModelPicker.js';
import { createPluginWindowReplies, resolvePluginWindowReply } from '../pluginWindowRepliesCore.js';
import { createGhostProductionCallbacks } from './ghostProductionCallbacksFixture.js';
import { listDecisionPickerLocalModels } from '../../cindy-evaluate/decisionPickerModels.js';

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), send: vi.fn() },
}));
vi.mock('electron', () => electron);
vi.mock('../../cindy-evaluate/models.js', () => ({
  listEvaluationModels: () => [{ id: 'system/one', provider_id: 'xd', name: 'System One', internal: 'blocked' }],
}));
vi.mock('../../cindy-evaluate/ownModels.js', () => ({
  listOwnDecisionModels: () => [{
    id: 'system/one', provider_id: 'own', name: 'Local · Team', subscription: true,
    internal: 'blocked', agentKind: 'codex', execution_mode: 'native',
  }],
}));
vi.mock('../../cindy-evaluate/remoteDecisions.js', () => ({ listRemoteDecisionModels: vi.fn() }));

const makeCallbacks = createGhostProductionCallbacks<{
  attachGhostPageModelPicker(host: unknown, guest: unknown, id: string, current: () => boolean): void;
  reply(event: unknown, raw: unknown): Promise<{ accepted: boolean; handled: boolean }>;
}>({
  initialize: 'let modelPickerSingleton = null;',
  functions: ['issuePluginReply', 'attachGhostPageModelPicker', 'getGhostModelPicker'],
  callbacks: { reply: ['ipcMain.handle', 'ghosts:model-picker:resolve'] },
});

const originalMainFrame = Object.getOwnPropertyDescriptor(process, 'isMainFrame');
afterEach(() => {
  if (originalMainFrame) Object.defineProperty(process, 'isMainFrame', originalMainFrame);
  else Reflect.deleteProperty(process, 'isMainFrame');
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function page() {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', new EventTarget());
  const guest = Object.assign(new EventEmitter(), {
    id: 31, ipc: Object.assign(new EventEmitter(), { handle: vi.fn() }),
    mainFrame: {}, isDestroyed: () => false, getZoomFactor: () => 1.5, focus: vi.fn(),
  });
  const host = Object.assign(new EventEmitter(), {
    id: 8, mainFrame: {}, isDestroyed: () => false, getZoomFactor: () => 1,
  });
  const install = '_ns__acme__demo';
  const ghost = { enabled: true, approval: { state: 'approved' }, approvedCindyModelActions: ['decisions'],
    manifest: { id: 'demo', name: 'Demo', cindy: { models: ['decisions'] } } };
  const push = vi.fn();
  const list = vi.fn(listDecisionPickerLocalModels);
  const remote = vi.fn(async () => []);
  let owner = 'owner-1';
  let trusted = true;
  const { attachGhostPageModelPicker, reply } = makeCallbacks({
    installGhostPageModelPicker, GhostModelPicker, resolvePluginWindowReply, windowReplies: createPluginWindowReplies(),
    BrowserWindow: { fromWebContents: (sender: unknown) => sender === host ? host : null },
    captureInteraction: () => () => {}, captureGhostMutationOwner: () => owner,
    assertTrustedAppRendererEvent: (e: { sender: unknown }) => { if (e.sender !== host) throw new Error('untrusted'); },
    getGhostOwnerPushStamp: () => owner, isGhostOwnerStampCurrent: (stamp: string) => owner === stamp,
    isTrustedAppRendererWindow: () => trusted,
    findGhostForInstanceId: (id: string) => id === install ? ghost : null,
    ghostInstallMutationTargetFor: (id: string) => id === install ? 'install-1' : null,
    listDecisionPickerLocalModels: list, listDecisionPickerRemoteModels: remote, sendGhostContentsPush: push,
  });
  attachGhostPageModelPicker(host, guest, install, () => true);
  const [channel, handle] = guest.ipc.handle.mock.calls[0];
  const event = { sender: guest, senderFrame: guest.mainFrame };
  electron.ipcRenderer.invoke.mockImplementation((name, raw) => {
    expect(name).toBe(channel);
    return handle(event, raw);
  });
  electron.ipcRenderer.send.mockImplementation((name) => guest.ipc.emit(name, event));
  Object.defineProperty(process, 'isMainFrame', { configurable: true, value: true });
  exposePluginPageModelPicker();
  const bridge = electron.contextBridge.exposeInMainWorld.mock.calls[0][1] as {
    pickDecisionModel(options: PluginPageDecisionModelPickerOptions): Promise<PluginDecisionModelPickerResult>;
  };
  const options = { anchor: { x: 2, y: 8, width: 40, height: 40 }, allowRemote: false };
  const choose = (senderFrame = host.mainFrame, providerId = 'own') =>
    reply({ sender: host, senderFrame }, {
      requestId: push.mock.calls[0][2].requestId, route: null,
      decisionChoice: { kind: 'model', model: 'system/one', providerId },
    });
  return { guest, host, options, bridge, choose, push, list, remote, ghost, handle,
    swapOwner: () => { owner = 'owner-2'; }, distrust: () => { trusted = false; } };
}

describe('decision picker production page and reply callbacks', () => {
  it('publishes nothing to a subframe', () => {
    Object.defineProperty(process, 'isMainFrame', { configurable: true, value: false });
    exposePluginPageModelPicker();
    expect(electron.contextBridge.exposeInMainWorld).not.toHaveBeenCalled();
  });

  it('allows only the original host document to return the chosen item without passing internal data', async () => {
    const h = page();
    const pending = h.bridge.pickDecisionModel(h.options);
    expect(h.remote).not.toHaveBeenCalled();
    expect(h.push.mock.calls[0][2]).toMatchObject({ ghostId: '_ns__acme__demo', pageAnchor: { guestId: 31, zoomFactor: 1.5 } });
    expect(JSON.stringify(h.push.mock.calls[0][2])).not.toContain('blocked');
    expect(await h.choose({})).toMatchObject({ handled: false });
    expect(await h.choose(h.host.mainFrame, 'other')).toMatchObject({ accepted: false });
    expect(await h.choose(h.host.mainFrame, 'xd')).toMatchObject({ accepted: true });
    expect(await pending).toStrictEqual({ ok: true, selection: {
      source: 'olume', model: 'system/one', name: 'System One', providerId: 'xd',
    } });
    expect(await h.choose()).toMatchObject({ handled: false });
    expect(h.guest.ipc.listenerCount('ghost-page:cancel-model-picker')).toBe(0);
  });

  it('does not read model lists for cross-frame or untrusted requests', async () => {
    const h = page();
    await expect(h.handle({ sender: h.guest, senderFrame: {} }, { kind: 'decisions', ...h.options }))
      .resolves.toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
    h.distrust();
    await expect(h.bridge.pickDecisionModel(h.options)).resolves.toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
    expect(h.list).not.toHaveBeenCalled();
    expect(h.remote).not.toHaveBeenCalled();
  });

  it.each(['owner', 'disabled', 'revoked', 'navigation', 'scroll'])('rejects stale choices after %s', async (change) => {
    const h = page();
    const pending = h.bridge.pickDecisionModel(h.options);
    if (change === 'owner') h.swapOwner();
    if (change === 'disabled') h.ghost.enabled = false;
    if (change === 'revoked') h.ghost.approvedCindyModelActions = [];
    if (change === 'navigation') h.guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    if (change === 'scroll') window.dispatchEvent(new Event('scroll'));
    expect(await h.choose()).toMatchObject({ accepted: false });
    h.guest.emit('destroyed');
    expect(await pending).toMatchObject({ ok: false });
    expect(h.guest.ipc.listenerCount('ghost-page:cancel-model-picker')).toBe(0);
  });
});
