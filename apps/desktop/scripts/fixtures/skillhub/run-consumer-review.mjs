import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  readdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  appendFileSync,
} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const clientSource = path.resolve(directory, '../../../../..');
const cloudSource = process.env.OLUME_CLOUD_SOURCE;
if (!cloudSource || !path.isAbsolute(cloudSource))
  throw new Error(
    'OLUME_CLOUD_SOURCE 必须指向包含固定 SkillHub 服务提交及已安装依赖的云仓绝对路径',
  );
const cloudCommit = 'af4c2071c8f0ce964be457b74ccc0b5077da1533';
const upstreamCommit = '727afb1ad6902176e2ec55254154b900c489a998';
const clientCommit =
  process.env.OLUME_SKILLHUB_CLIENT_TREE ??
  process.env.OLUME_SKILLHUB_CLIENT_COMMIT ??
  upstreamCommit;
const fixedRecovery = process.env.OLUME_SKILLHUB_RECOVERY_FIXED === '1';
if (!/^[0-9a-f]{40}$/.test(clientCommit)) throw new Error('客户端验收基线必须为完整 Git commit');
const clientObjectType = execFileSync('git', ['cat-file', '-t', clientCommit], {
  cwd: clientSource,
  encoding: 'utf8',
}).trim();
if (!['commit', 'tree'].includes(clientObjectType))
  throw new Error('客户端基线必须是 commit 或已暂存 tree');
const temporary = mkdtempSync(path.join(os.tmpdir(), 'olume-skillhub-review-'));
try {
  // 两端均读取不可变 Git tree，不在服务 checkout 写缓存或生成文件。
  const archive = execFileSync(
    'git',
    [
      'archive',
      cloudCommit,
      'services/skillhub-cloud',
      'services/companion-cloud/pinnedClient.ts',
      'services/cloud-contract.ts',
      'package.json',
    ],
    { cwd: cloudSource, maxBuffer: 16 * 1024 * 1024 },
  );
  execFileSync('tar', ['-xf', '-', '-C', temporary], { input: archive });
  for (const relative of ['node_modules', 'services/skillhub-cloud/node_modules']) {
    const target = path.join(temporary, relative);
    mkdirSync(target, { recursive: true });
    for (const name of readdirSync(path.join(cloudSource, relative))) {
      // 仅复用已安装的依赖，Vite 缓存、工具状态和隐藏目录留在隔离目录。
      if (!name.startsWith('.'))
        symlinkSync(
          path.join(cloudSource, relative, name),
          path.join(target, name),
          process.platform === 'win32' ? 'junction' : 'dir',
        );
    }
  }
  const builder = path.join(temporary, 'services/skillhub-cloud/verify-consumer.ts');
  const baseline = `const baseline = "${upstreamCommit}";`;
  const source = readFileSync(builder, 'utf8');
  if (!source.includes(baseline)) throw new Error('固定消费者构建器的基线声明不匹配');
  writeFileSync(builder, source.replace(baseline, `const baseline = "${clientCommit}";`));
  // 复用 C 的完整 HTTP 环境与六项断言；只导出夹具供额外恢复检查使用。
  const consumer = path.join(temporary, 'services/skillhub-cloud/consumer-interop.test.ts');
  appendFileSync(consumer, '\nexport { fixture };\n');
  const probe = path.join(temporary, 'recovery.integration.test.ts');
  writeFileSync(probe, readFileSync(path.join(directory, 'recovery.integration.test.ts')));
  writeFileSync(
    path.join(temporary, 'vitest.config.mjs'),
    `export default ${JSON.stringify({
      cacheDir: path.join(temporary, '.vite'),
      resolve: { alias: { 'olume-skillhub-review/consumer': consumer } },
      test: {
        environment: 'node',
        include: ['recovery.integration.test.ts'],
        maxWorkers: 1,
        ...(fixedRecovery ? { testNamePattern: '^(?!.*如实保留原发布器丢回执).*$' } : {}),
      },
    })};`,
  );
  console.log(
    JSON.stringify({
      cloudCommit,
      clientCommit,
      clientObjectType,
      fixedRecovery,
      engine: 'Node + HTTP loopback',
      source: '完整发布器、市场服务、安装器与下载器；合成 Electron/账户/端点/原生链接边界',
    }),
  );
  const result = spawnSync(
    process.execPath,
    [
      path.join(temporary, 'node_modules/vitest/vitest.mjs'),
      'run',
      '--config',
      'vitest.config.mjs',
    ],
    {
      cwd: temporary,
      env: { ...process.env, OLUME_CLIENT_SOURCE: clientSource },
      stdio: 'inherit',
    },
  );
  const evidence = path.join(clientSource, '.codex-audit/upstream-v121/skillhub');
  mkdirSync(evidence, { recursive: true });
  const manifest = JSON.parse(
    readFileSync(path.join(temporary, '.codex-audit/skillhub-consumer-source.json'), 'utf8'),
  );
  writeFileSync(
    path.join(evidence, `consumer-source-${clientCommit}.json`),
    JSON.stringify({ ...manifest, clientObjectType }, null, 2),
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
