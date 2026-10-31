import { buildRelease } from '../apps/account-service/scripts/build-release.mjs';

try {
  console.info(JSON.stringify(await buildRelease(process.argv[2], { cloud: true })));
} catch {
  console.error('OLUME 云服务产物构建失败，请检查新输出路径与依赖。');
  process.exitCode = 1;
}
