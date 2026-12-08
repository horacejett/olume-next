import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import JSZip from 'jszip';
import { expect, it, vi } from 'vitest';
import { supportsCindyVersion } from '@cindy/plugin-protocol';

import { approvedGhostHarnesses, isUserInstallReservedGhostId } from '../../../shared/ghost.js';
import { installedGhostPhysicalRelId, installedGhostStoragePart } from '../../../shared/pluginIdentity.js';
import { downloadVerifiedPlugin } from '../../plugin-market/download.js';
import { GhostManager } from '../GhostManager.js';
import { packGhostDir } from '../forge.js';
import { assertGhostInstallConsent, confirmedHarnesses, obtainGhostInstallConsent } from '../ghostInstallConsent.js';
import { createPluginHarnessRegistry } from '../pluginHarnesses.js';
import { handleGhostHarnessesRequest } from '../runtime/ghostHarnessesEndpoint.js';
import { shouldRejectReservedGhostIds } from '../reservedGhostIdGate.js';

const developmentMarket = vi.hoisted(() => ({ origin: '' }));
vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('../../clientEndpointsService.js', () => ({
  getClientEndpoint: () => developmentMarket.origin,
}));
vi.mock('../../downloader/http.js', () => ({
  requestResponse: (url: string, init: RequestInit) => fetch(url, { ...init, redirect: 'manual' }),
}));

const source = fileURLToPath(new URL(
  '../../../../../../plugins/olume-antigravity', import.meta.url,
));

const releaseCandidateSha256 = 'e6b0916ad5be3ffe62d4b512d59fa350f42bcde7fae96338e3e096028eebdbbb';

async function packFixture(root: string): Promise<string> {
  const project = path.join(root, 'source');
  await fs.cp(source, project, { recursive: true });
  const packed = await packGhostDir(project, { sessionWorkdir: root });
  if (!packed.ok) throw new Error(JSON.stringify(packed));
  return packed.cindyPath;
}

it('packages Antigravity with the approved engine identity and localized OLUME copy', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-antigravity-package-'));
  try {
    const packagePath = await packFixture(root);

    const manager = new GhostManager({ getRootDir: () => root, getLocale: () => 'zh-CN' });
    const inspected = await manager.inspect(packagePath);
    if ('rejection' in inspected) throw new Error(JSON.stringify(inspected.rejection));
    expect(inspected.manifest).toMatchObject({
      id: 'cindy-antigravity-acp',
      name: 'Antigravity',
      version: '0.7.2',
      launch: 'resident',
      description: expect.stringContaining('OLUME'),
      node: { entry: 'worker.js', entries: ['agy-acp.js'], protocol: 'json-rpc-stdio' },
      harnesses: [{ id: 'agy', protocol: 'acp', entry: 'agy-acp.js' }],
    });
    expect(isUserInstallReservedGhostId(inspected.manifest.id)).toBe(true);

    const zip = await JSZip.loadAsync(await fs.readFile(packagePath));
    const files = Object.keys(zip.files);
    expect(files).toEqual(expect.arrayContaining([
      'LICENSE', 'NOTICE', 'main.js', 'worker.js', 'settings.html', 'resolve-agy.js', 'agy-acp.js',
    ]));
    expect(files).not.toContain('agy');
    for (const locale of ['en', 'zh-CN', 'ko', 'ja']) {
      const localized = zip.file(`locales/${locale}.json`);
      if (!localized) throw new Error(`Missing Antigravity localization: ${locale}`);
      expect(JSON.parse(await localized.async('text')).description).toContain('OLUME');
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});


// Tests the trusted server-delivery host boundary with the real pre-built candidate
// (or a fresh Forge export). The catalog row and responses from the external agy
// process are fixtures. No installed app, local Google account, or cloud is used.
it('downloads, prompts, installs and registers the fixed Antigravity candidate in an isolated Host', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'olume-antigravity-market-')));
  const server = createServer();
  try {
    const candidate = process.env.OLUME_TEST_ANTIGRAVITY_PACKAGE;
    const bytes = await fs.readFile(candidate ?? await packFixture(root));
    const expected = { sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    if (candidate) expect(expected.sha256).toBe(releaseCandidateSha256);
    server.on('request', (request, response) => {
      if (request.url !== '/dev-local/object?key=antigravity-test-release') {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'content-length': bytes.length }).end(bytes);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    developmentMarket.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const packageUrl = developmentMarket.origin + '/dev-local/object?key=antigravity-test-release';
    const downloaded = path.join(root, 'delivery.olume');
    await downloadVerifiedPlugin(packageUrl, expected, downloaded);

    const manager = new GhostManager({ getRootDir: () => path.join(root, 'plugins'), getLocale: () => 'zh-CN' });
    const inspected = await manager.inspect(downloaded);
    if ('rejection' in inspected) throw new Error(JSON.stringify(inspected.rejection));
    expect(inspected.packageSha256).toBe(expected.sha256);
    expect(inspected.manifest).toMatchObject({ id: 'cindy-antigravity-acp', version: '0.7.2', minCindyVersion: '0.1.148' });
    expect(shouldRejectReservedGhostIds(true, '0')).toBe(true);
    expect(isUserInstallReservedGhostId(inspected.manifest.id)).toBe(true);
    expect(supportsCindyVersion('0.1.121', inspected.manifest.minCindyVersion)).toBe(false);
    expect(supportsCindyVersion('0.1.148', inspected.manifest.minCindyVersion)).toBe(true);

    const prompt = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const userInstall = { mode: 'prompt', initiator: 'user', origin: 'market', prompt } as const;
    await expect(obtainGhostInstallConsent(userInstall, undefined, inspected.manifest, expected.sha256))
      .rejects.toMatchObject({ code: 'MUTATION_CANCELLED' });
    expect(manager.list()).toEqual([]);
    const consent = await obtainGhostInstallConsent(userInstall, undefined, inspected.manifest, expected.sha256);
    expect(prompt).toHaveBeenLastCalledWith(expect.objectContaining({
      facts: expect.objectContaining({ permissions: expect.arrayContaining([expect.objectContaining({ key: 'harnesses' })]) }),
    }));
    expect(() => assertGhostInstallConsent(consent, undefined, inspected.manifest, '0'.repeat(64)))
      .toThrow(/插件内容/);
    assertGhostInstallConsent(consent, undefined, inspected.manifest, expected.sha256);
    expect(confirmedHarnesses({ mode: 'exempt', reason: 'server-default-install' }, undefined, inspected.manifest)).toEqual([]);

    const installed = await manager.install(downloaded, {
      expectedPackageSha256: expected.sha256,
      approvedHarnesses: confirmedHarnesses(consent, undefined, inspected.manifest),
      registrySource: 'market',
      pluginId: 'c0123456789abcdef01234567',
      namespace: null,
    });
    if ('rejection' in installed) throw new Error(JSON.stringify(installed.rejection));
    expect(installed.ghost).toMatchObject({
      approval: { state: 'approved' }, approvedHarnesses: ['agy'], trust: { level: 'unverified' },
    });

    const ghostId = installedGhostStoragePart(installed.ghost);
    let owner = 'install-owner';
    const ownerCanUsePlugin = () => owner === 'install-owner';
    const currentPlugin = () => manager.list().find((ghost) => installedGhostStoragePart(ghost) === ghostId);
    const runtimeStore = new Map<string, Record<string, unknown>>();
    const registry = createPluginHarnessRegistry({
      listGhosts: () => manager.list(),
      ownerScopeKey: () => owner,
      isAvailable: ownerCanUsePlugin,
      readAvailability: (id) => runtimeStore.get(id),
      uiLocale: () => 'zh-CN',
      spawn: vi.fn(), // External CLI execution is covered independently.
    });
    const states = vi.fn();
    registry.onChange(states);
    const fetchFromInstalledPlugin = async (url: string, request?: { method?: string; body?: string }) => {
      if (url === '/kv') return Response.json({});
      if (url !== '/harnesses') throw new Error(`Unexpected plugin request ${url}`);
      const result = await handleGhostHarnessesRequest({
        ghostId,
        method: request?.method ?? 'GET',
        readBodyText: async () => request?.body ?? '',
        isCurrent: ownerCanUsePlugin,
        declared: () => {
          const current = currentPlugin();
          return current ? approvedGhostHarnesses(current) : null;
        },
        store: {
          read: id => runtimeStore.get(id) ?? {},
          write: (id, payload) => { runtimeStore.set(id, payload); },
        },
        onChanged: () => registry.reconcile(),
      });
      return new Response(result.body, { status: result.status });
    };
    const workerRequest = vi.fn(async ({ method }: { method: string }) => {
      if (method === 'detect') return { ok: true, result: { available: true, version: '1.5.26' } };
      if (method === 'listModels') return { ok: true, result: { supported: true, models: [{ id: 'fixture-gemini', name: 'Gemini' }] } };
      throw new Error(`Unexpected worker method ${method}`);
    });
    const installedEntry = await fs.readFile(path.join(installed.ghost.dir, installed.ghost.manifest.entry), 'utf8');
    runInNewContext(installedEntry, {
      cindy: {
        request: async () => ({ ok: true, context: { uiLocale: 'zh-CN' } }),
        node: { request: workerRequest },
        onHostMessage: vi.fn(),
      },
      fetch: fetchFromInstalledPlugin,
    }, { filename: 'installed-antigravity-main.js', timeout: 500 });
    await vi.waitFor(() => {
      expect(registry.list()).toMatchObject([{
        key: `${ghostId}:agy`, ghostId, name: 'Antigravity', protocol: 'acp',
        availability: { state: 'available', version: '1.5.26' },
        accounts: { methods: [{ id: 'oauth-personal', kind: 'browser' }] },
        models: [{ id: 'fixture-gemini', name: 'Gemini' }],
      }]);
    });
    expect(workerRequest.mock.calls.map(([request]) => request.method)).toEqual(['detect', 'listModels']);
    expect(states).toHaveBeenCalled();
    owner = 'other-owner';
    expect(registry.list()).toEqual([]);
    expect((await fetchFromInstalledPlugin('/harnesses')).status).toBe(403);
    owner = 'install-owner';
    await manager.uninstall(installedGhostPhysicalRelId(installed.ghost));
    registry.reconcile();
    expect(registry.list()).toEqual([]);
    expect((await fetchFromInstalledPlugin('/harnesses')).status).toBe(404);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    developmentMarket.origin = '';
    await fs.rm(root, { recursive: true, force: true });
  }
});
