import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = process.env.OLUME_CLOUD_SOURCE;
if (!source || !isAbsolute(source) || !existsSync(join(source, 'services/companion-cloud/inbox.ts'))) {
  throw new Error('请将 OLUME_CLOUD_SOURCE 指向包含收件箱实现的 OLUME 云仓绝对路径。');
}
export default {
  root: fileURLToPath(new URL('../../../', import.meta.url)),
  resolve: {
    alias: { 'olume-test-cloud': join(source, 'services/companion-cloud') },
    dedupe: ['vitest'],
  },
  test: {
    include: ['docs/olume/peer-inbox-v192/loopback.ts'],
    environment: 'node',
    maxWorkers: 1,
    minWorkers: 1,
    testTimeout: 10_000,
  },
};
