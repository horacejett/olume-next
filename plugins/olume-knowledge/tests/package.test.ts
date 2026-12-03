import { equal, ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GhostManager } from '../../../apps/desktop/src/main/cindy-brain/GhostManager.js';
import { runGhostSnapshotWorkerRequest } from '../../../apps/desktop/src/main/cindy-brain/ghostSnapshotWorkerProcess.js';

test('Desktop GhostManager inspects and installs the packaged node entry in a temporary directory', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'olume-knowledge-install-')));
  try {
    const file = join(dir, 'knowledge.olume');
    const build = fileURLToPath(new URL('../build.mjs', import.meta.url));
    const packaged = spawnSync(process.execPath, [build, file], { encoding: 'utf8', timeout: 15_000 });
    equal(packaged.status, 0, packaged.stderr);
    const installedRoot = join(dir, 'plugins');
    const manager = new GhostManager({
      getRootDir: () => installedRoot,
      getLocale: () => 'zh-CN',
      mutateSnapshot: async ({ parentDir, ...request }) => runGhostSnapshotWorkerRequest(request, parentDir),
    });
    const inspected = await manager.inspect(file);
    ok(!('rejection' in inspected), 'rejection' in inspected && inspected.rejection.reason || undefined);
    const installed = await manager.install(file, { expectedPackageSha256: inspected.packageSha256 });
    ok(!('rejection' in installed), 'rejection' in installed && installed.rejection.reason || undefined);
    equal(installed.ghost.manifest.name, '知识库');
    equal(installed.ghost.manifest.node?.entry, 'node/worker.cjs');
    const entry = join(installed.ghost.dir, installed.ghost.manifest.node!.entry);
    const view = await readFile(join(installed.ghost.dir, 'main-view.html'), 'utf8');
    ok(view.includes('view.js'));
    const generation = '11111111-1111-1111-1111-111111111234';
    const request = {
      jsonrpc: '2.0', id: 42, method: 'bisheng/probe', params: { generation },
      cindy: { secrets: { bisheng_connection: JSON.stringify({
        version: 1, url: 'https://127.0.0.1', username: 'mock-account', credential: 'test-only', revision: generation,
      }) } },
    };
    const worker = spawnSync(process.execPath, [entry], { cwd: dir, input: `${JSON.stringify(request)}\n`, encoding: 'utf8', timeout: 10_000 });
    equal(worker.status, 0, worker.stderr);
    equal(worker.stdout.trim(), JSON.stringify({ jsonrpc: '2.0', id: 42, result: { ok: false, error: 'connectionFailed' } }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
