import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  root: '',
  owner: 'owner-a',
  generation: 1,
  endpoint: 'https://hub.invalid',
  refresh: vi.fn(),
  fetch: vi.fn(),
  snapshot: vi.fn(),
  addInstall: vi.fn(),
  updateInstall: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: (name: string) => path.join(state.root, name) },
  net: { fetch: state.fetch },
}));
vi.mock('../../logger', () => ({
  createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
  maskPath: () => '[测试路径]',
}));
vi.mock('../../i18n', () => ({ getResolvedMainLocale: () => 'zh-CN' }));
vi.mock('../../authManager', () => ({
  getCurrentDataOwnerId: () => state.owner,
  getCurrentUserId: () => `${state.owner}-membership`,
  getAccessToken: () => `synthetic-${state.owner}`,
  refresh: () => state.refresh(),
  invalidateSession: vi.fn(),
}));
vi.mock('../../appSessionState', () => ({
  activeOwnerScopeKey: () => `${state.owner}:${state.generation}`,
  isAppSessionBoundaryPending: () => false,
  ownerScopedUserDataPath: (...parts: string[]) =>
    path.join(state.root, 'userData', 'owners', state.owner, ...parts),
}));
vi.mock('../../appCapabilities.js', () => ({
  getAppCapabilities: () => ({ canUseSkillHubCloud: true }),
}));
vi.mock('../../clientEndpointsService', () => ({ getClientEndpoint: () => state.endpoint }));
vi.mock('../identityPolicy', () => ({
  currentSkillhubIdentityPolicy: () => ({
    canWrite: true,
    allowedVisibilities: ['PUBLIC', 'PRIVATE'],
  }),
}));
vi.mock('../snapshot', () => ({ writeSnapshot: state.snapshot }));
vi.mock('../registry', () => ({
  registryService: {
    getInstall: async () => null,
    addInstall: state.addInstall,
    updateInstall: state.updateInstall,
  },
}));

import { SkillPublishService, type PublishParams } from '../publishService';
import { PublishReceipts } from '../publishReceipts';

let suiteRoot: string;
let params: PublishParams;
let dropCommit: boolean;
let commitError: string | null;
let uploads: number;
let inits: number;
let commits: Record<string, unknown>[];
let onCommit: (() => Promise<void>) | undefined;
const publishers: SkillPublishService[] = [];
function publisher() {
  const service = new SkillPublishService();
  publishers.push(service);
  return service;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const receiptPath = () =>
  path.join(state.root, 'userData', 'owners', 'owner-a', 'skillhub', 'publish-receipts.json');

beforeAll(async () => {
  suiteRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-publish-recovery-'));
});
afterAll(async () => {
  await fs.rm(suiteRoot, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.clearAllMocks();
  state.snapshot.mockResolvedValue(undefined);
  state.refresh.mockResolvedValue(false);
  state.root = await fs.mkdtemp(path.join(suiteRoot, 'case-'));
  Object.assign(state, { owner: 'owner-a', generation: 1, endpoint: 'https://hub.invalid' });
  dropCommit = false;
  commitError = null;
  uploads = 0;
  inits = 0;
  commits = [];
  onCommit = undefined;
  params = {
    absolutePath: path.join(state.root, 'skill'),
    name: 'review-helper',
    isFirstPublish: true,
    version: '1.0.1',
    visibility: 'PRIVATE',
    summary: '原摘要',
  };
  await fs.mkdir(params.absolutePath);
  await fs.writeFile(
    path.join(params.absolutePath, 'SKILL.md'),
    '---\nname: review-helper\ndescription: 测试\nversion: 1.0.0\n---\n原正文\n',
  );
  state.fetch.mockImplementation(async (url: string, options: RequestInit) => {
    if (options.method === 'PUT') {
      uploads++;
      return new Response('', { status: 200 });
    }
    if (url.endsWith('/publish/init')) {
      inits++;
      return Response.json({
        nextVersion: '1.0.1',
        ossKey: `object-${inits}`,
        uploadUrl: 'https://upload.invalid/signed?secret=synthetic-ticket',
      });
    }
    if (url.endsWith('/publish/commit')) {
      commits.push(JSON.parse(String(options.body)) as Record<string, unknown>);
      const pause = onCommit;
      onCommit = undefined;
      await pause?.();
      if (dropCommit) {
        dropCommit = false;
        throw new Error('合成回包丢失');
      }
      if (commitError) {
        const code = commitError;
        commitError = null;
        return Response.json({ error: { code, message: '合成业务拒绝' } }, { status: 400 });
      }
      return Response.json({ releaseId: 'release-1', status: 'pending' });
    }
    throw new Error(`意外请求 ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const service of publishers.splice(0)) service.stopScanPoll();
});

// 正常入口、真实打包与回执文件；只替换外部网络、登录和完成后的既有投影。
// 历史缺口：commit 已落库但丢响应，下一次 publish 丢失 ossKey 并撞版本。
