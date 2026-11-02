/** 只运行固定公开消费者的原测试；不安装依赖、不访问服务端。 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const commit = '727afb1ad6902176e2ec55254154b900c489a998';
const repository = process.env.OLUME_UPSTREAM_GIT ?? root;
const temporary = realpathSync(mkdtempSync(path.join(tmpdir(), 'olume-share-upstream-')));
try {
  const files = execFileSync('git', ['-C', repository, 'ls-tree', '-r', '--name-only', commit, '--',
    'packages/device-link/src', 'packages/device-link-protocol/src'], { encoding: 'utf8' }).trim().split('\n');
  for (const name of files) {
    const target = path.join(temporary, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, execFileSync('git', ['-C', repository, 'show', `${commit}:${name}`]));
  }
  const config = path.join(temporary, 'vitest.config.mjs');
  const direct = process.argv.includes('--direct');
  const tests = direct ? ['client', 'directRuntimeBridge'] : ['providerShare', 'sharedTask', 'sharedTaskApi', 'sharedTaskEnvelope', 'sharedTaskInvitation', 'chatInvitation'];
  writeFileSync(config, 'export default ' + JSON.stringify({
    root: temporary,
    resolve: { alias: { '@cindy/device-link-protocol': path.join(temporary, 'packages/device-link-protocol/src/index.ts') } },
    test: { environment: 'node', include: tests.map((name) => `packages/device-link/src/__tests__/${name}.test.ts`), ...(direct ? { testNamePattern: 'automatic LAN connection through platform bridges|direct path|DirectRuntime|direct runtime|bridge' } : {}) },
  }));
  const result = spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', config, '--maxWorkers=1'], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('固定上游分享测试失败');
  console.log(`固定上游分享原测试通过：${commit}`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
