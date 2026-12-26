import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ghostCindyModelActionApproved, ghostControlPointActive, ghostInstallApprovalToken } from '../../../shared/ghost.js';
import { GhostManager, type GhostManagerOptions } from '../GhostManager.js';
import { runGhostSnapshotWorkerRequest } from '../ghostSnapshotWorkerProcess.js';
import { writeTestCindyPackage } from './cindyPackageFixture.js';
import { describe, expect, it, vi } from 'vitest';
import type { InstalledGhost } from '../../../shared/ghost.js';
import type { GhostInstallConsentRequest } from '../../../shared/ghostInstallConsent.js';
import { findInstalledGhostForDeliveryTarget, installedGhostStoragePart } from '../../../shared/pluginIdentity.js';
import { assertGhostInstallConsent, confirmedCindyModelActions, confirmedControlPoints, confirmedEventTopics, confirmedHarnesses, confirmedTaskCapability, obtainGhostInstallConsent } from '../ghostInstallConsent.js';
import { createGhostProductionCallbacks } from './ghostProductionCallbacksFixture.js';

const createCallbacks = createGhostProductionCallbacks<{
  install: (event: unknown, file: string, options: unknown) => Promise<{ ghost: InstalledGhost }>;
}>({
  functions: ['installAndDock', 'installAndDockLocked'],
  callbacks: { install: ['ipcMain.handle', 'ghosts:install'] },
});

describe('local root installation consent identity', () => {
  it.each([true, false])('confirms an independent root beside an approved organization (allow=%s)', async (allow) => {
    const manifest: InstalledGhost['manifest'] = {
      schemaVersion: 3, minCindyVersion: '0.0.0', id: 'helper', name: 'Helper',
      version: '1.0.0', kind: 'chip', entry: 'main.js',
      node: { entry: 'node/worker.cjs', protocol: 'json-rpc-stdio', lifecycle: 'resident' },
    };
    const organization: InstalledGhost = {
      manifest, namespace: 'acme', dir: '/plugins/_ns/acme/helper', enabled: true,
      approval: { state: 'approved', revision: '11111111-1111-4111-8111-111111111111' },
    };
    const root: InstalledGhost = { ...organization, namespace: null, dir: '/plugins/_ns/_root/helper' };
    const packageSha256 = 'a'.repeat(64);
    const prompt = vi.fn<(request: Omit<GhostInstallConsentRequest, 'requestId'>) => Promise<boolean>>(async () => allow);
    const release = vi.fn();
    const manager = {
      list: () => [organization],
      inspect: vi.fn(async () => ({ manifest, packageSha256 })),
      install: vi.fn(async () => ({ ghost: root })),
    };
    const callbacks = createCallbacks({
      manager, assertTrustedAppRendererEvent: vi.fn(), captureGhostMutationOwner: () => 'owner',
      beginGhostMutation: () => release, rejectReservedGhostId: vi.fn(),
      rejectBrokerWithoutDeclaredRedirectPort: vi.fn(), rejectUnauthorizedTokenBroker: vi.fn(),
      throwIpcError: (code: string) => { throw new Error(code); },
      throwInstallError: () => { throw new Error('install rejected'); },
      obtainGhostInstallConsent, assertGhostInstallConsent, confirmedCindyModelActions, confirmedControlPoints, confirmedEventTopics, confirmedHarnesses, confirmedTaskCapability,
      createWindowGhostInstallConsentPrompt: () => prompt,
      findInstalledGhostForDeliveryTarget, installedGhostStoragePart,
      withGhostInstallLock: async (_id: string, operation: () => unknown) => operation(),
      getLayoutStore: () => ({ getLayout: () => ({}) }), layoutWithGhostPanel: () => null,
      spawnIfResident: vi.fn(), bindPluginUsage: vi.fn(async () => {}),
      markGhostRecommendationInstalled: vi.fn(), log: { warn: vi.fn() },
    });
    const installing = callbacks.install({ sender: {} }, '/tmp/helper.cindy', { enable: true, expectedPackageSha256: packageSha256 });
    if (allow) {
      await expect(installing).resolves.toMatchObject({ ghost: root });
      expect(manager.install).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
    } else {
      await expect(installing).rejects.toThrow();
      expect(manager.install).not.toHaveBeenCalled();
    }
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({ facts: { kind: 'install' } });
  });
});

it.each([{ models: ['decisions'] }, { models: ['rerank'] }])('reloads historical model declarations without revoking or expanding permissions: %j', async ({ models }) => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-model-consent-')));
  try {
    const raw = { schemaVersion: 3, minCindyVersion: '0.0.0', id: 'old-models', name: 'Old', version: '1.0.0', entry: 'main.js',
      cindy: { image: ['generate'], models } };
    const file = await writeTestCindyPackage(path.join(directory, 'old.cindy'), raw, { 'main.js': '// ok\n' });
    const options: GhostManagerOptions = { getRootDir: () => path.join(directory, 'plugins'),
      mutateSnapshot: async ({ parentDir, ...request }) => runGhostSnapshotWorkerRequest(request, parentDir) };
    const installed = await new GhostManager(options).install(file, { initiallyEnabled: true });
    if ('rejection' in installed) throw new Error(installed.rejection.reason);
    const restarted = new GhostManager(options);
    const old = restarted.list()[0]!;
    expect(old).toMatchObject({ enabled: true, approval: installed.ghost.approval, manifest: { cindy: { image: ['generate'] } } });
    expect(ghostCindyModelActionApproved(old, 'decisions')).toBe(false);
    const next = await writeTestCindyPackage(path.join(directory, 'next.cindy'), { ...raw, version: '2.0.0',
      cindy: { ...raw.cindy, models: ['decisions'] } }, { 'main.js': '// ok\n' });
    const updated = await restarted.update(next, { expectedInstalledApproval: ghostInstallApprovalToken(old.approval),
      approvedCindyModelActions: ['decisions'] });
    if ('rejection' in updated) throw new Error(updated.rejection.reason);
    const granted = new GhostManager(options).list()[0]!;
    expect(ghostCindyModelActionApproved(granted, 'decisions')).toBe(true);
    const without = await writeTestCindyPackage(path.join(directory, 'without.cindy'), {
      ...raw, version: '3.0.0', cindy: { image: ['generate'] },
    });
    const removed = await restarted.update(without, { expectedInstalledApproval: ghostInstallApprovalToken(granted.approval) });
    if ('rejection' in removed) throw new Error(removed.rejection.reason);
    const readd = await writeTestCindyPackage(path.join(directory, 'readd.cindy'), {
      ...raw, version: '4.0.0', cindy: { ...raw.cindy, models: ['decisions'] },
    });
    const restored = await restarted.update(readd, { expectedInstalledApproval: ghostInstallApprovalToken(removed.ghost.approval) });
    if ('rejection' in restored) throw new Error(restored.rejection.reason);
    expect(ghostCindyModelActionApproved(new GhostManager(options).list()[0], 'decisions')).toBe(false);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

it('keeps picker, schedule and engine grants independent across installs, removals and restarts', async () => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'olume-plugin-grants-')));
  try {
    const options: GhostManagerOptions = { getRootDir: () => path.join(directory, 'plugins'),
      mutateSnapshot: async ({ parentDir, ...request }) => runGhostSnapshotWorkerRequest(request, parentDir) };
    const manager = new GhostManager(options);
    const point = 'will-schedule-run' as const;
    const pack = (version: string, picker: boolean, schedule: boolean) => writeTestCindyPackage(
      path.join(directory, `v${version}.cindy`),
      { schemaVersion: 3, minCindyVersion: '0.0.0', id: 'multi-grant', name: 'Test', version, entry: 'main.js',
        node: { entry: 'worker.js', protocol: 'json-rpc-stdio', entries: ['engine.js'] },
        harnesses: [{ id: 'dsh', name: 'DeepSeek Harness', protocol: 'acp', entry: 'engine.js' }],
        ...(picker ? { cindy: { models: ['decisions'] } } : {}),
        ...(schedule ? { subscribe: { hooks: [point] } } : {}) },
      { 'main.js': '// ok', 'worker.js': '// ok', 'engine.js': '// ok' },
    );
    const file = await pack('1.0.0', true, true);
    const candidate = await manager.inspect(file);
    if ('rejection' in candidate) throw new Error(candidate.rejection.reason);
    const { manifest, packageSha256 } = candidate;
    const prompt = vi.fn<(request: Omit<GhostInstallConsentRequest, 'requestId'>) => Promise<boolean>>(async () => true);
    const policy = { mode: 'prompt' as const, prompt, initiator: 'user' as const, origin: 'market' as const };
    const consent = await obtainGhostInstallConsent(policy, null, manifest, packageSha256);
    assertGhostInstallConsent(consent, null, manifest, packageSha256);
    const initial = await manager.install(file, {
      initiallyEnabled: true, expectedPackageSha256: packageSha256,
      approvedCindyModelActions: confirmedCindyModelActions(consent, null, manifest),
      approvedControlPoints: confirmedControlPoints(consent, null, manifest),
      approvedHarnesses: confirmedHarnesses(consent, null, manifest),
    });
    if ('rejection' in initial) throw new Error(initial.rejection.reason);
    const reload = (picker: boolean, schedule: boolean) => {
      const ghost = new GhostManager(options).list()[0]!;
      expect(ghost.approvedHarnesses).toEqual(['dsh']);
      expect(ghostCindyModelActionApproved(ghost, 'decisions')).toBe(picker);
      expect(ghostControlPointActive(ghost, point)).toBe(schedule);
      return ghost;
    };
    const fresh = reload(true, true);
    expect(await obtainGhostInstallConsent(policy, fresh, manifest, packageSha256)).toEqual({ mode: 'unprompted' });
    const update = async (previous: InstalledGhost, nextFile: string) => {
      const updated = await manager.update(nextFile, { expectedInstalledApproval: ghostInstallApprovalToken(previous.approval) });
      if ('rejection' in updated) throw new Error(updated.rejection.reason);
    };
    await update(fresh, await pack('2.0.0', false, true));
    const removed = reload(false, true);
    const consentForPicker = await obtainGhostInstallConsent(policy, removed, manifest, packageSha256);
    expect(prompt.mock.calls.at(-1)![0].facts).toMatchObject({ kind: 'update', added: [{ key: 'cindy:models.decisions' }] });
    expect(confirmedCindyModelActions(consentForPicker, removed, manifest)).toEqual(['decisions']);
    expect(confirmedControlPoints(consentForPicker, removed, manifest)).toEqual([]);
    expect(confirmedHarnesses(consentForPicker, removed, manifest)).toEqual([]);
    await update(removed, await pack('3.0.0', true, false));
    const bothRemoved = reload(false, false);
    await update(bothRemoved, await pack('4.0.0', true, true));
    const declaredOnly = reload(false, false);
    await obtainGhostInstallConsent(policy, declaredOnly, manifest, packageSha256);
    expect(prompt.mock.calls.at(-1)![0].facts).toMatchObject({ kind: 'update', added: expect.arrayContaining([
      expect.objectContaining({ key: 'subscribe:hooks:schedule-run' }), expect.objectContaining({ key: 'cindy:models.decisions' }),
    ]) });
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
