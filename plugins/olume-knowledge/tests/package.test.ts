import { ghostInstallApprovalToken } from '../../../apps/desktop/src/shared/ghost.js';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, realpath, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GhostManager } from '../../../apps/desktop/src/main/cindy-brain/GhostManager.js';
import { runGhostSnapshotWorkerRequest } from '../../../apps/desktop/src/main/cindy-brain/ghostSnapshotWorkerProcess.js';

const sourceDir = fileURLToPath(new URL('../', import.meta.url));
const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const generation = '11111111-1111-1111-1111-111111111234';

function buildPackage(source: string, output: string) {
  return spawnSync(process.execPath, [join(source, 'build.mjs'), output], { encoding: 'utf8', timeout: 90_000 });
}

test('Desktop GhostManager inspects and installs the packaged node entry in a temporary directory', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'olume-knowledge-install-')));
  try {
    const file = join(dir, 'knowledge.olume');
    const packaged = buildPackage(sourceDir, file);
    equal(packaged.status, 0, packaged.stderr);
    const installedRoot = join(dir, 'plugins');
    const manager = new GhostManager({
      getRootDir: () => installedRoot,
      getLocale: () => 'zh-CN',
      mutateSnapshot: async ({ parentDir, ...request }) => runGhostSnapshotWorkerRequest(request, parentDir),
    });
    const inspected = await manager.inspect(file);
    ok(!('rejection' in inspected), 'rejection' in inspected && inspected.rejection.reason || undefined);
    const upgradeFrom = process.env.OLUME_KNOWLEDGE_UPGRADE_PACKAGE;
    const previous = upgradeFrom ? await manager.install(upgradeFrom) : undefined;
    if (previous) {
      ok(!('rejection' in previous), 'rejection' in previous && previous.rejection.reason || undefined);
      ok(['0.1.0', '0.1.1', '0.2.4', '0.2.5', '0.2.6', '0.2.7', '0.2.8', '0.2.9', '0.2.10', '0.2.11', '0.2.12', '0.2.13', '0.2.14', '0.2.15', '0.2.16', '0.2.17', '0.2.18'].includes(previous.ghost.manifest.version));
      const instance = previous.ghost.instanceKey!;
      const oldEntry = join(previous.ghost.dir, previous.ghost.manifest.node!.entry);
      const oldWorker = await readFile(oldEntry);
      const approval = ghostInstallApprovalToken(previous.ghost.approval);
      const failure = '模拟插件更新提交失败';
      const rejected = await manager.update(file, { expectedPackageSha256: inspected.packageSha256,
        expectedInstalledApproval: approval, beforePackageCommit: () => { throw new Error(failure); } });
      deepEqual(rejected, { rejection: { code: 'io', reason: failure } });
      const recovered = manager.findInstalledInstance(instance);
      ok(recovered);
      equal(recovered.manifest.version, previous.ghost.manifest.version);
      equal(recovered.enabled, previous.ghost.enabled);
      equal(ghostInstallApprovalToken(recovered.approval), approval);
      deepEqual(await readFile(oldEntry), oldWorker);
    }
    const installed = previous && !('rejection' in previous)
      ? await manager.update(file, { expectedPackageSha256: inspected.packageSha256,
        expectedInstalledApproval: ghostInstallApprovalToken(previous.ghost.approval) })
      : await manager.install(file, { expectedPackageSha256: inspected.packageSha256 });
    ok(!('rejection' in installed), 'rejection' in installed && installed.rejection.reason || undefined);
    equal(installed.ghost.manifest.name, '知识库');
    equal(installed.ghost.manifest.node?.entry, 'node/worker.cjs');
    equal(installed.ghost.manifest.version, '0.2.19');
    equal(installed.ghost.manifest.node?.idleTimeoutSeconds, 300);
    match(installed.ghost.manifest.description, /bisheng/);
    equal(installed.ghost.manifest.node?.secretBindings?.find(binding => binding.key === 'bisheng_connection')?.label, 'bisheng 连接');
    match(installed.ghost.manifest.releaseNotes ?? '', /\p{Script=Han}/u);
    equal(installed.ghost.manifest.library, true);
    ok(!Object.hasOwn(installed.ghost.manifest.node!, 'olumeKnowledgeSourceVault'));
    if (previous && !('rejection' in previous)) {
      equal(installed.ghost.instanceKey, previous.ghost.instanceKey);
      const previousKeys = previous.ghost.manifest.node?.secretBindings?.map(binding => binding.key) ?? [];
      ok(previousKeys.every(key => installed.ghost.manifest.node?.secretBindings?.some(binding => binding.key === key)));
    }
    const entry = join(installed.ghost.dir, installed.ghost.manifest.node!.entry);
    const view = await readFile(join(installed.ghost.dir, 'main-view.html'), 'utf8');
    ok(view.includes('view.js'));
    const layout = await readFile(join(installed.ghost.dir, 'view.js'), 'utf8');
    for (const label of ['知识图谱', '腾讯 WeKnora', '腾讯 ima', 'RAGFlow', 'Dify', 'Microsoft LLM Wiki']) {
      ok(layout.includes(label));
    }
    ok(layout.includes('知识源管理'));
    for (const label of ['新增文档','上传文件','写入文字','导入网页','管理文档','管理分块','删除文档','编辑正文','替换文件','保存修改','整库管理','预览影响范围','继续确认']) ok(layout.includes(label));
    ok(!layout.includes('window.electronAPI'));
    ok(!layout.includes('/secrets/knowledge-sources'));
    ok(view.includes('lang="zh-CN"'));
    ok(!layout.includes("from 'd3-force'"));
    const licenses = await readFile(join(installed.ghost.dir, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    match(licenses, /@antv\/g6@5\.1\.1/u);
    match(licenses, /d3-force@3\.0\.0 \(ISC\)/u);
    ok(licenses.includes('dify-client@3.1.0 (MIT)'));
    ok(licenses.includes('jszip@3.10.1') && licenses.includes('Copyright (c) 2013 Julian Gruber'));
    for (const name of ['microsoft-llmwiki', 'fs-safe-MIT']) {
      ok((await readFile(join(installed.ghost.dir, 'licenses', name + '.txt'), 'utf8')).includes('Permission is hereby granted'));
    }
    const request = {
      jsonrpc: '2.0', id: 42, method: 'bisheng/probe', params: { generation },
      cindy: { secrets: { bisheng_connection: JSON.stringify({
        version: 1, url: 'https://127.0.0.1', username: 'mock-account', credential: 'test-only', revision: generation,
      }) } },
    };
    const worker = spawnSync(process.execPath, [entry], { cwd: dir, input: `${JSON.stringify(request)}\n`, encoding: 'utf8', timeout: 10_000 });
    equal(worker.status, 0, worker.stderr);
    equal(worker.stdout.trim(), JSON.stringify({ jsonrpc: '2.0', id: 42, result: { ok: false, error: 'connectionFailed' } }));
    await exercisePackagedUpload(entry, dir, generation);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Integration：正常工作区包测不到共享目录软链。实际打包、安装并访问回环服务，
// 同时验证漏打运行时须在打包阶段用中文失败，不能覆盖已有制品。
test('共享运行时经符号链接打包后可连接回环服务，漏打时保留原制品并给出中文提示', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'olume-knowledge-linked-')));
  try {
    const source = join(dir, 'plugins', 'olume-knowledge');
    await mkdir(join(dir, 'plugins'));
    await cp(sourceDir, source, { recursive: true, filter: path => basename(path) !== 'node_modules' });
    await symlink(join(workspace, 'apps'), join(dir, 'apps'), 'junction');
    await symlink(join(workspace, 'packages'), join(dir, 'packages'), 'junction');
    await symlink(join(workspace, 'node_modules'), join(dir, 'node_modules'), 'junction');
    await symlink(join(sourceDir, 'node_modules'), join(source, 'node_modules'), 'junction');
    await symlink(join(sourceDir, 'workbench/node_modules'), join(source, 'workbench/node_modules'), 'junction');
    const file = join(dir, 'knowledge.olume');
    const packaged = buildPackage(source, file);
    equal(packaged.status, 0, packaged.stderr);
    const manager = new GhostManager({ getRootDir: () => join(dir, 'installed'),
      mutateSnapshot: async ({ parentDir, ...request }) => runGhostSnapshotWorkerRequest(request, parentDir) });
    const installed = await manager.install(file);
    ok(!('rejection' in installed), 'rejection' in installed && installed.rejection.reason || undefined);
    await exercisePackagedUpload(join(installed.ghost.dir, installed.ghost.manifest.node!.entry), dir, generation);

    const previous = await readFile(file);
    await writeFile(join(source, 'node', 'worker.ts'), 'export {};\n');
    const rejected = buildPackage(source, file);
    equal(rejected.status, 1, rejected.stderr);
    match(rejected.stderr, /知识库网络运行时未打入插件包，请检查共享依赖路径。/u);
    deepEqual(await readFile(file), previous);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function exercisePackagedUpload(entry: string, cwd: string, generation: string) {
  const requests: string[] = [];
  let uploaded = '';
  const provider = createServer(async (req, res) => {
    const route = new URL(req.url ?? '/', 'http://localhost').pathname;
    requests.push(route);
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(chunk);
    if (route.endsWith('/public_key')) {
      res.writeHead(404).end();
      return;
    }
    const values: Record<string, unknown> = {
      '/api/v1/user/login': { access_token: 'loopback-only' },
      '/api/v1/knowledge': { data: [{ id: 7, name: 'Plant procedures' }] },
      '/api/v1/knowledge/upload/7': { file_path: 'fixtures/maintenance.pdf' },
      '/api/v1/knowledge/process': {},
    };
    if (route.endsWith('/upload/7')) uploaded = Buffer.concat(body).toString('utf8');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ status_code: 200, data: values[route] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const address = provider.address();
  ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const worker = spawn(process.execPath, [entry], { cwd, stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000 });
  let errors = '';
  worker.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  const exited = once(worker, 'close');
  const lines = createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method: string, args: Record<string, unknown> = {}) {
    worker.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method: `bisheng/${method}`,
      params: { ...args, generation }, cindy: { secrets: { bisheng_connection: JSON.stringify({
        version: 2, kind: 'bisheng', url: origin, privateOrigin: origin, username: 'mock-account',
        credential: 'test-only', revision: generation,
      }) } } })}\n`);
    const received = await lines.next();
    ok(!received.done, errors);
    const reply = JSON.parse(received.value);
    equal(reply.id, id);
    return reply.result;
  }
  try {
    deepEqual(await rpc('probe'), { ok: true, value: true });
    const bytes = Buffer.from(`%PDF-1.4\n${'x'.repeat(131_000)}\n%%EOF`);
    const start = await rpc('createBegin', { targetId: '7', title: 'Fixture', filename: 'maintenance.pdf', size: bytes.length });
    ok(start.ok, JSON.stringify(start));
    const { uploadId } = start.value;
    deepEqual(await rpc('createChunk', { uploadId, offset: 0, chunk: bytes.toString('base64') }), {
      ok: true, value: { received: bytes.length },
    });
    const finish = await rpc('createFinish', { uploadId });
    equal(finish.ok && finish.value.status, 'processing', JSON.stringify(finish));
    match(uploaded, /%PDF-1\.4\nxxx/u);
    deepEqual(requests.slice(-2), ['/api/v1/knowledge/upload/7', '/api/v1/knowledge/process']);
  } finally {
    worker.stdin.end();
    await exited;
    await new Promise<void>((resolve, reject) => provider.close(error => error ? reject(error) : resolve()));
  }
}
