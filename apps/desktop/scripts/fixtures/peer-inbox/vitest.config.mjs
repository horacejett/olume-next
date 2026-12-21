import path from 'node:path';
import { fileURLToPath } from 'node:url';
import desktop from '../../../vitest.config.ts';
const directory = path.dirname(fileURLToPath(import.meta.url));
const cloud = process.env.OLUME_CLOUD_SOURCE;
const temp = process.env.OLUME_INBOX_TLS_DIR;
if (!temp) throw new Error('请通过同目录 run.mjs 准备临时证书');
if (!cloud || !path.isAbsolute(cloud)) throw new Error('请指定独立云源码绝对路径 OLUME_CLOUD_SOURCE');
export default {
  ...desktop,
  root: path.resolve(directory, '../../..'),
  cacheDir: path.join(temp, 'vite-cache'),
  resolve: {
    ...desktop.resolve,
    alias: {
      ...desktop.resolve.alias,
      'olume-test-cloud': path.join(cloud, 'services/companion-cloud'),
    },
  },
  test: {
    environment: 'node',
    include: [path.join(directory, 'host.integration.test.ts')],
    minWorkers: 1, maxWorkers: 1,
    pool: 'forks',
    testTimeout: 10000,
  },
};
