import path from 'node:path';
import { fileURLToPath } from 'node:url';
import desktop from '../../../vitest.config.ts';
const directory = path.dirname(fileURLToPath(import.meta.url));
const cloud = process.env.OLUME_CANCEL_CLOUD_SNAPSHOT;
if (!cloud) throw new Error('请通过 run-cancel-planning-review.mjs 运行固定云合同验收');
export default {
  ...desktop,
  root: path.resolve(directory, '../../..'),
  cacheDir: path.join(cloud, 'vite-cache'),
  resolve: {
    ...desktop.resolve,
    alias: {
      ...desktop.resolve.alias,
      'olume-cancel-review/cloud': path.join(cloud, 'services/companion-cloud/testHarness.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [path.join(directory, 'cancel-planning.integration.test.ts')],
    maxWorkers: 1,
    pool: 'forks',
    testTimeout: 10000,
  },
};
