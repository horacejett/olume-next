import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleForgeGuide, type CindyGhostsMcpDeps } from 'cindy-tools';
import { GHOST_SCHEME, ghostPartition, ghostWebviewEntryPaths, type InstalledGhost } from '../../../shared/ghost.js';
import { findInstalledGhostForDeliveryTarget, installedGhostMutationTargetToken, installedGhostStoragePart } from '../../../shared/pluginIdentity.js';
import { FORGE_GUIDE, packGhostDir } from '../forge.js';
import { GhostManager } from '../GhostManager.js';
import {
  assertGhostInstallConsent, confirmedCindyModelActions, confirmedControlPoints, confirmedEventTopics, confirmedHarnesses,
  confirmedTaskCapability, obtainGhostInstallConsent,
} from '../ghostInstallConsent.js';
import { runGhostSnapshotWorkerRequest } from '../ghostSnapshotWorkerProcess.js';
import { ownerScopedGhostPartitionForInstalledGhost, resolveGhostWebviewPartitionClaim } from '../ghostWebviewPartition.js';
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

function page(installation?: {
  id: string;
  lookup: (instanceId: string) => InstalledGhost | null;
  target: (instanceId: string) => string | null;
  current: () => boolean;
}) {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', new EventTarget());
  const guest = Object.assign(new EventEmitter(), {
    id: 31, ipc: Object.assign(new EventEmitter(), { handle: vi.fn() }),
    mainFrame: {}, isDestroyed: () => false, getZoomFactor: () => 1.5, focus: vi.fn(),
  });
  const host = Object.assign(new EventEmitter(), {
    id: 8, mainFrame: {}, isDestroyed: () => false, getZoomFactor: () => 1,
  });
  const install = installation?.id ?? '_ns__acme__demo';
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
    findGhostForInstanceId: installation?.lookup ?? ((id: string) => id === install ? ghost : null),
    ghostInstallMutationTargetFor: installation?.target ?? ((id: string) => id === install ? 'install-1' : null),
    listDecisionPickerLocalModels: list, listDecisionPickerRemoteModels: remote, sendGhostContentsPush: push,
  });
  attachGhostPageModelPicker(host, guest, install, installation?.current ?? (() => true));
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

it('packs the Forge guide example and opens the picker only for the approved, installed page', async () => {
  const deps = { forgeGuide: async () => FORGE_GUIDE } as CindyGhostsMcpDeps;
  const toc = await handleForgeGuide(deps);
  expect(toc.content[0]?.text).toContain('4.0.3c');
  const byId = await handleForgeGuide(deps, { section: '4.0.3c' });
  const byName = await handleForgeGuide(deps, { section: 'pickDecisionModel' });
  const chapter = byId.content[0]!.text;
  expect(byName.content[0]!.text).toBe(chapter);
  expect(chapter).toContain('window.cindyUI.pickDecisionModel');
  const example = JSON.parse(chapter.match(/```json\n([\s\S]*?)\n```/)![1]);
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'olume-guide-package-')));
  try {
    const dir = path.join(root, 'src');
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'ghost.json'), JSON.stringify({
      schemaVersion: 3, minCindyVersion: '0.0.0', version: '1.0.0', id: 'demo', name: 'Demo', entry: 'main.js',
      panel: { html: 'panel.html' }, mainView: { html: 'main-view.html' }, ...example,
    }));
    await fs.writeFile(path.join(dir, 'main.js'), '// test plugin');
    const pages = ['panel.html', 'settings.html', 'main-view.html'];
    for (const file of pages) await fs.writeFile(path.join(dir, file), '<button>选择模型</button>');
    const packed = await packGhostDir(dir, { sessionWorkdir: root });
    if (!packed.ok) throw new Error(packed.message);
    expect(path.extname(packed.cindyPath)).toBe('.olume');

    const manager = new GhostManager({
      getRootDir: () => path.join(root, 'plugins'),
      mutateSnapshot: async ({ parentDir, ...request }) => runGhostSnapshotWorkerRequest(request, parentDir),
    });
    const candidate = await manager.inspect(packed.cindyPath);
    if ('rejection' in candidate) throw new Error(candidate.rejection.reason);
    const { manifest, packageSha256 } = candidate;
    const consent = await obtainGhostInstallConsent({
      mode: 'prompt', initiator: 'agent', origin: 'forge',
      prompt: async ({ facts }) => {
        if (facts.kind !== 'install') throw new Error('Expected fresh install');
        const grant = facts.permissions.find(item => item.key === 'cindy:models.decisions');
        if (!grant?.detailKey) throw new Error('Decision picker consent is missing');
        const { settings } = JSON.parse(await fs.readFile(
          path.join(__dirname, '../../../renderer/i18n/locales/zh-CN/common.json'), 'utf8',
        ));
        const { perm } = settings.ghosts;
        expect(chapter).toContain(perm[grant.labelKey]);
        expect(perm[grant.detailKey]).toContain('仅获得所选模型和来源的信息');
        return true;
      },
    }, null, manifest, packageSha256);
    const host = createGhostProductionCallbacks<{
      installAndDockLocked: (manager: GhostManager, path: string, options: {
        expectedPackageSha256: string; enable: true; installOrigin: 'agent-forge'; ghostId: string; namespace: null;
        consent: { decision: typeof consent; manifest: typeof manifest };
      }) => Promise<InstalledGhost>;
      findGhostForInstanceId: (key: string) => InstalledGhost | null;
      ghostInstallMutationTargetFor: (key: string) => string | null;
      resolveGhostWebviewAttach: (partition: string, src: string) => { ghost: InstalledGhost } | null;
    }>({ functions: ['installAndDockLocked', 'findGhostForInstanceId', 'ghostInstallMutationTargetFor', 'resolveGhostWebviewAttach'] })({
      assertGhostInstallConsent, confirmedCindyModelActions, confirmedControlPoints, confirmedEventTopics, confirmedHarnesses,
      confirmedTaskCapability, findInstalledGhostForDeliveryTarget, recordGhostAdded: vi.fn(),
      spawnIfResident: vi.fn(), bindPluginUsage: vi.fn(), throwInstallError: (error: Error) => { throw error; },
      getGhostManager: () => manager, isAppSessionBoundaryPending: () => false, isGhostAvailableForActiveSession: () => true,
      activeOwnerScopeKey: () => 'owner-1', installedGhostMutationTargetToken, GHOST_SCHEME,
      getActiveAppSession: () => ({ mode: 'cloud', generation: 1, dataOwnerId: 'owner-1' }),
      resolveGhostWebviewPartitionClaim, ownerScopedGhostPartitionForInstalledGhost, ghostWebviewEntryPaths,
      ensureGhostProtocolRegistered: vi.fn(),
    });
    const installed = await host.installAndDockLocked(manager, packed.cindyPath, {
      expectedPackageSha256: packageSha256, enable: true, installOrigin: 'agent-forge',
      ghostId: manifest.id, namespace: null, consent: { decision: consent, manifest },
    });
    const id = installedGhostStoragePart(installed);
    const resolve = (file: string) => host.resolveGhostWebviewAttach(ghostPartition(id), `${GHOST_SCHEME}://demo/${file}`);
    for (const file of pages) expect(resolve(file)?.ghost.approvedCindyModelActions).toEqual(['decisions']);
    expect(resolve('other.html')).toBeNull();
    const actual = page({
      id, lookup: host.findGhostForInstanceId, target: host.ghostInstallMutationTargetFor,
      current: () => resolve('settings.html') !== null,
    });
    expect(electron.contextBridge.exposeInMainWorld.mock.calls[0][0]).toBe('cindyUI');
    const pending = actual.bridge.pickDecisionModel(actual.options);
    expect(await actual.choose()).toMatchObject({ accepted: true });
    expect(await pending).toMatchObject({ ok: true, selection: { source: 'own', providerId: 'own', model: 'system/one' } });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
