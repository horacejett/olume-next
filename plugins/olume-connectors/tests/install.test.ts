import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { ghostInstallApprovalToken } from '../../../apps/desktop/src/shared/ghost';
import { GhostManager } from '../../../apps/desktop/src/main/cindy-brain/GhostManager';
import { runGhostSnapshotWorkerRequest } from '../../../apps/desktop/src/main/cindy-brain/ghostSnapshotWorkerProcess';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary: string[] = [];
afterEach(() => { temporary.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })); });

function makeManagerOptions() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-connectors-install-'));
  temporary.push(dir);
  return {
    getRootDir: () => path.join(dir, 'plugins'),
    getLocale: () => 'zh-CN',
    mutateSnapshot: async (request: Parameters<typeof runGhostSnapshotWorkerRequest>[0] & { parentDir: string }) => {
      const { parentDir, ...workerRequest } = request;
      await runGhostSnapshotWorkerRequest(workerRequest, parentDir);
    },
  };
}

it('原安装器安装真实候选包、重载保持；重复安装不新增实例', async () => {
  const options = makeManagerOptions();
  const manager = new GhostManager(options);
  const manifest = JSON.parse(fs.readFileSync(`${root}ghost.json`, 'utf8'));
  const pkg = `${root}dist/olume-connectors-${manifest.version}.olume`;
  const installed = await manager.install(pkg);
  expect(installed).toHaveProperty('ghost');
  if (!('ghost' in installed)) throw new Error(JSON.stringify(installed));
  expect(installed.ghost.manifest.id).toBe('olume-connectors');
  expect(fs.readFileSync(path.join(installed.ghost.dir, 'node/worker.cjs'))).toEqual(fs.readFileSync(`${root}node/worker.cjs`));
  const reloaded = new GhostManager(options);
  expect(reloaded.list()).toHaveLength(1);
  expect(reloaded.list()[0]!.manifest.mainView?.title).toBe('连接器');
  const repeated = await reloaded.install(pkg);
  expect(repeated).toHaveProperty('rejection');
  expect(reloaded.list()).toHaveLength(1);
});

const compatFrom = process.env.OLUME_CONNECTOR_COMPAT_FROM;
const compatTo = process.env.OLUME_CONNECTOR_COMPAT_TO;
it.skipIf(!compatFrom || !compatTo)('旧宿主兼容包原位升级，工作进程和密钥绑定保持', async () => {
  const manager = new GhostManager(makeManagerOptions());
  const previous = await manager.install(compatFrom!);
  const inspected = await manager.inspect(compatTo!);
  if (!('ghost' in previous) || !('manifest' in inspected)) throw new Error('无法读取兼容包');
  const worker = fs.readFileSync(path.join(previous.ghost.dir, 'node/worker.cjs'));
  const result = await manager.update(compatTo!, {
    expectedPackageSha256: inspected.packageSha256,
    expectedInstalledApproval: ghostInstallApprovalToken(previous.ghost.approval),
  });
  if (!('ghost' in result)) throw new Error(JSON.stringify(result));
  expect(result.ghost.instanceKey).toBe(previous.ghost.instanceKey);
  expect(result.ghost.manifest.version).toBe('0.1.2');
  expect(result.ghost.manifest.node?.secretBindings).toEqual(previous.ghost.manifest.node?.secretBindings);
  expect(fs.readFileSync(path.join(result.ghost.dir, 'node/worker.cjs'))).toEqual(worker);
});
