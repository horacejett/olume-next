import fs from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { ghostInstallApprovalToken } from '../../../apps/desktop/src/shared/ghost';
import { installedGhostStoragePart } from '../../../apps/desktop/src/shared/pluginIdentity';
import { createGhostKvStore } from '../../../apps/desktop/src/main/cindy-brain/ghostKvStore';
import { GhostManager } from '../../../apps/desktop/src/main/cindy-brain/GhostManager';
import { GhostNodeRuntimeBroker, type NodeWorkerProcess } from '../../../apps/desktop/src/main/cindy-brain/nodeRuntimeBroker';
import { runGhostSnapshotWorkerRequest } from '../../../apps/desktop/src/main/cindy-brain/ghostSnapshotWorkerProcess';
import { olumePluginHostFeatures } from '../../../apps/desktop/src/main/plugin-market/hostCompatibility';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(fs.readFileSync(`${root}ghost.json`, 'utf8'));
const pkg = `${root}dist/olume-connectors-${manifest.version}.olume`;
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
  const installed = await manager.install(pkg);
  expect(installed).toHaveProperty('ghost');
  if (!('ghost' in installed)) throw new Error(JSON.stringify(installed));
  expect(installed.ghost.manifest.id).toBe('olume-connectors');
  expect(installed.ghost.manifest.releaseNotes?.trim()).toBeTruthy();
  expect(fs.readFileSync(path.join(installed.ghost.dir, 'node/worker.cjs'))).toEqual(fs.readFileSync(`${root}node/worker.cjs`));
  const reloaded = new GhostManager(options);
  expect(reloaded.list()).toHaveLength(1);
  expect(reloaded.list()[0]!.manifest.mainView?.title).toBe('连接器');
  const repeated = await reloaded.install(pkg);
  expect(repeated).toHaveProperty('rejection');
  expect(reloaded.list()).toHaveLength(1);
});

it('重开后只允许用宿主授予的目录加载完整平台，缺少授权时不读取密钥', async () => {
  const options = makeManagerOptions();
  const manager = new GhostManager(options);
  const result = await manager.install(pkg);
  if (!('ghost' in result)) throw new Error(JSON.stringify(result));
  const [ghost] = new GhostManager(options).list();
  if (!ghost?.instanceKey) throw new Error('重开后安装实例丢失');
  const id = ghost.instanceKey;
  const dataDir = path.join(options.getRootDir(), '..', 'runtime', id);
  const reads: string[] = [];
  let granted = false;
  const broker = new GhostNodeRuntimeBroker({
    getGhost: key => key === id ? ghost : null,
    resolveConnectorDataDir: () => granted ? dataDir : null,
    readSecret: (_id, key) => {
      reads.push(key);
      return key === 'connector_runtime_key' ? 'a'.repeat(64) : null;
    },
    spawnProcess: entry => spawn(process.execPath, [`${root}tests/provider-bootstrap.cjs`, entry, 'http://127.0.0.1:0'],
      { stdio: ['pipe', 'pipe', 'pipe'] }) as unknown as NodeWorkerProcess,
  });
  const catalog = () => broker.handleRequest(id, {
    type: 'node-request', method: 'connector-platform/providers', params: { query: 'github' },
  });
  try {
    await expect(catalog()).resolves.toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
    expect(reads).toEqual([]);
    expect(fs.existsSync(dataDir)).toBe(false);
    granted = true;
    const response = await catalog();
    expect(reads).toEqual(['connector_runtime_key']);
    // 模拟桌面内嵌本次测试的 Node，验证市场能力判断和真实工作进程的版本要求一致。
    if (!olumePluginHostFeatures({ electron: 'test', node: process.versions.node })) {
      expect(response).toMatchObject({ ok: false, errorCode: 'PROTOCOL_ERROR', message: 'RUNTIME_UPDATE_REQUIRED' });
      expect(fs.existsSync(dataDir)).toBe(false);
      return;
    }
    expect(response).toMatchObject({
      ok: true, result: { entries: expect.arrayContaining([expect.objectContaining({ id: 'github' })]) },
    });
    expect(fs.readdirSync(dataDir).length).toBeGreaterThan(0);
  } finally {
    await broker.stopAndWait(id);
  }
});

// integration：原兼容包用例只覆盖 0.1.1 → 0.1.2。完整工作台更新失败后须保留原先的任务账号和授权。
const upgradeFrom = process.env.OLUME_CONNECTOR_UPGRADE_PACKAGE;
it.skipIf(!upgradeFrom)('完整工作台升级中断后保留原实例、已同步账号和简版设置，可重试升级', async () => {
  const options = makeManagerOptions();
  const manager = new GhostManager(options);
  const previous = await manager.install(upgradeFrom!);
  const inspected = await manager.inspect(pkg);
  if (!('ghost' in previous) || !('manifest' in inspected)) throw new Error('无法读取升级包');
  const original = previous.ghost;
  const key = installedGhostStoragePart(original);
  const kv = createGhostKvStore({ getRootDir: () => path.join(options.getRootDir(), '..', 'kv') });
  const state = {
    connectorPlatformEnabled: true,
    connectorSourcesV1: [{ id: 'source-a', providerId: 'github', label: '原有连接', state: 'connected' }],
    connections: { abstract: { generation: crypto.randomUUID(), state: 'ready' } },
  };
  kv.write(key, state);
  const update = {
    expectedPackageSha256: inspected.packageSha256,
    expectedInstalledApproval: ghostInstallApprovalToken(original.approval),
  };
  const failed = await manager.update(pkg, {
    ...update, beforePackageCommit: () => { throw new Error('模拟更新中断'); },
  });
  expect(failed).toMatchObject({ rejection: { code: 'io', reason: '模拟更新中断' } });
  const reopened = new GhostManager(options);
  const [restored] = reopened.list();
  expect(restored).toMatchObject({
    instanceKey: original.instanceKey, enabled: original.enabled, manifest: { version: original.manifest.version },
  });
  expect(ghostInstallApprovalToken(restored!.approval)).toBe(update.expectedInstalledApproval);
  expect(kv.readStrict(key)).toEqual(state);
  const result = await reopened.update(pkg, update);
  if (!('ghost' in result)) throw new Error(JSON.stringify(result.rejection));
  const [current] = new GhostManager(options).list();
  expect(current).toMatchObject({
    instanceKey: original.instanceKey, enabled: original.enabled, approval: { state: 'approved' },
    manifest: { version: manifest.version, node: { secretBindings: original.manifest.node?.secretBindings } },
  });
  expect(current?.manifest.releaseNotes).toMatch(/\p{Script=Han}/u);
  expect(kv.readStrict(installedGhostStoragePart(current!))).toEqual(state);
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
